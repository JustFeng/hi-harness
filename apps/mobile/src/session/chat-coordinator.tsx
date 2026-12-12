import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  CardResponse,
  ChatProfile,
  ChatSnapshot,
  ConversationRun,
  GoalSummary,
  MessageQuoteInput,
  MessageReference,
  RuntimeModel,
  RuntimeModelSelection,
  RuntimePermission,
  RuntimeUserInputAnswers,
  SessionReferenceItem,
  SessionReferenceSource,
  SidechatCommand,
  SidechatWorkspace,
} from '@hi-harness/contracts';
import {
  GatewayClientError,
  createChatClient,
  type ChatSubscription,
  type SyncState,
} from '@hi-harness/client-sdk';
import { useConnection } from './connection-manager';
import { getMobileDatabase } from '../storage/profiles';
import { mergeEarlierMessages } from '../features/chat/chat-projection';
import type { FailedSendItem } from '../state/app-state';

export type ChatClientInstance = ReturnType<typeof createChatClient>;

export type ActiveChatTarget =
  | { kind: 'main' }
  | { kind: 'goal'; goalId: string; title?: string }
  | { kind: 'conversation'; conversationId: string; title?: string };

export interface OptimisticUserMessage {
  readonly clientMessageId: string;
  readonly text: string;
  readonly createdAt: string;
  readonly quoteText?: string | undefined;
}

export interface ChatCoordinatorValue {
  readonly client: ChatClientInstance | null;
  readonly target: ActiveChatTarget;
  readonly snapshot: ChatSnapshot | null;
  readonly loading: boolean;
  readonly loadingEarlier: boolean;
  readonly syncState: SyncState;
  readonly chatError: string | null;
  readonly profiles: readonly ChatProfile[];
  readonly models: readonly RuntimeModel[];
  readonly sidechats: SidechatWorkspace | null;
  readonly goals: readonly GoalSummary[];
  readonly unreadNotifications: number;
  readonly draft: string;
  readonly optimisticSends: readonly OptimisticUserMessage[];
  readonly failedSends: readonly FailedSendItem[];
  setDraft(text: string): void;
  openMainChat(): void;
  openGoalChat(goalId: string, title?: string): void;
  openConversation(conversationId: string, title?: string): void;
  refreshWorkspaceLists(): Promise<void>;
  refreshCurrentChat(): Promise<void>;
  loadEarlierMessages(): Promise<void>;
  sendMessage(input: {
    text: string;
    quote?: MessageQuoteInput | undefined;
    quotePreviewText?: string | undefined;
    references?: MessageReference[] | undefined;
    attachmentIds?: string[] | undefined;
    retryClientMessageId?: string | undefined;
  }): Promise<boolean>;
  retryFailedSend(clientMessageId: string): Promise<void>;
  dismissFailedSend(clientMessageId: string): void;
  steerRun(text: string): Promise<boolean>;
  interruptRun(): Promise<void>;
  respondApproval(approvalId: string, decision: 'allow' | 'deny' | 'allow-always'): Promise<void>;
  respondUserInput(
    runId: string,
    requestId: string,
    answers: RuntimeUserInputAnswers,
  ): Promise<void>;
  submitCard(response: CardResponse): Promise<void>;
  selectRuntime(input: {
    profileId: string;
    model?: RuntimeModelSelection | null | undefined;
    permission?: RuntimePermission | null | undefined;
  }): Promise<void>;
  createSidechat(profileId: string): Promise<string | null>;
  manageSidechats(command: SidechatCommand): Promise<void>;
  fetchRunDetail(runId: string): Promise<ConversationRun | null>;
  loadReferenceSources(): Promise<SessionReferenceSource[]>;
  listReferenceSessions(sourceId: string, query?: string): Promise<SessionReferenceItem[]>;
  prepareReference(sourceId: string, id: string): Promise<MessageReference | null>;
}

const ChatCoordinatorContext = createContext<ChatCoordinatorValue | null>(null);

function makeClientMessageId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `mob-${Date.now().toString(36)}-${rand}`;
}

function scopeKeyFor(runtimeId: string, accountId: string, agentId: string): string {
  return `${runtimeId}::${accountId}::${agentId}`;
}

function readCachedJson<T>(scopeKey: string, key: string): T | null {
  try {
    const db = getMobileDatabase();
    const row = db.getFirstSync<{ snapshot_json: string }>(
      'SELECT snapshot_json FROM scoped_snapshots WHERE scope_key = ? AND conversation_id = ?',
      [scopeKey, key],
    );
    if (!row?.snapshot_json) return null;
    return JSON.parse(row.snapshot_json) as T;
  } catch {
    return null;
  }
}

function writeCachedJson(scopeKey: string, key: string, value: unknown): void {
  try {
    const db = getMobileDatabase();
    db.runSync(
      `INSERT INTO scoped_snapshots (scope_key, conversation_id, snapshot_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(scope_key, conversation_id) DO UPDATE SET
         snapshot_json = excluded.snapshot_json,
         updated_at = excluded.updated_at`,
      [scopeKey, key, JSON.stringify(value), new Date().toISOString()],
    );
  } catch {
    // Best-effort offline cache
  }
}

function readCachedSnapshot(scopeKey: string, conversationKey: string): ChatSnapshot | null {
  return readCachedJson<ChatSnapshot>(scopeKey, conversationKey);
}

function writeCachedSnapshot(scopeKey: string, conversationKey: string, snap: ChatSnapshot): void {
  writeCachedJson(scopeKey, conversationKey, snap);
}

function readPersistedDraft(scopeKey: string, conversationKey: string): string {
  try {
    const db = getMobileDatabase();
    const row = db.getFirstSync<{ draft_text: string }>(
      'SELECT draft_text FROM scoped_drafts WHERE scope_key = ? AND conversation_id = ?',
      [scopeKey, conversationKey],
    );
    return row?.draft_text ?? '';
  } catch {
    return '';
  }
}

function writePersistedDraft(scopeKey: string, conversationKey: string, text: string): void {
  try {
    const db = getMobileDatabase();
    if (!text) {
      db.runSync('DELETE FROM scoped_drafts WHERE scope_key = ? AND conversation_id = ?', [
        scopeKey,
        conversationKey,
      ]);
      return;
    }
    db.runSync(
      `INSERT INTO scoped_drafts (scope_key, conversation_id, draft_text, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(scope_key, conversation_id) DO UPDATE SET
         draft_text = excluded.draft_text,
         updated_at = excluded.updated_at`,
      [scopeKey, conversationKey, text, new Date().toISOString()],
    );
  } catch {
    // Best-effort draft persistence
  }
}

function isAuthInvalidationError(error: unknown): boolean {
  if (error instanceof GatewayClientError) {
    return (
      error.status === 401 ||
      error.code === 'unauthorized' ||
      error.code === 'device_revoked' ||
      error.code === 'session_expired'
    );
  }
  return false;
}

export function ChatCoordinatorProvider({ children }: { children: ReactNode }) {
  const {
    session,
    activeProfile,
    isOfflineBrowsing,
    foregroundCount,
    appState,
    handleAuthInvalidated,
  } = useConnection();

  const [target, setTarget] = useState<ActiveChatTarget>({ kind: 'main' });
  const [snapshot, setSnapshot] = useState<ChatSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [syncState, setSyncState] = useState<SyncState>('disconnected');
  const [chatError, setChatError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ChatProfile[]>([]);
  const [models, setModels] = useState<RuntimeModel[]>([]);
  const [sidechats, setSidechats] = useState<SidechatWorkspace | null>(null);
  const [goals, setGoals] = useState<GoalSummary[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [draft, setDraftState] = useState('');
  const [optimisticSends, setOptimisticSends] = useState<OptimisticUserMessage[]>([]);
  const [failedSends, setFailedSends] = useState<readonly FailedSendItem[]>([]);

  const clientRef = useRef<ChatClientInstance | null>(null);
  const watchSubRef = useRef<ChatSubscription | null>(null);
  const loadedLimitRef = useRef(40);
  const snapshotRef = useRef<ChatSnapshot | null>(null);
  snapshotRef.current = snapshot;
  const targetRef = useRef<ActiveChatTarget>(target);
  targetRef.current = target;
  const profilesRef = useRef<ChatProfile[]>(profiles);
  profilesRef.current = profiles;

  const currentScopeKey = useMemo(() => {
    const prof = session?.profile ?? activeProfile;
    const aid = session?.agentId ?? activeProfile?.activeAgentId ?? 'default';
    if (!prof) return null;
    return scopeKeyFor(prof.runtimeId, prof.accountId, aid);
  }, [activeProfile, session]);

  const draftTargetKey = useMemo(() => {
    if (target.kind === 'main') return 'main';
    if (target.kind === 'goal') return `goal:${target.goalId}`;
    return target.conversationId;
  }, [target]);

  // Create one ChatClient per authenticated (runtime, account, agentId, epoch) scope
  const client = useMemo<ChatClientInstance | null>(() => {
    if (!session) return null;
    return createChatClient(session.transport, { includeEvents: true });
  }, [session]);

  useEffect(() => {
    const prev = clientRef.current;
    clientRef.current = client;
    return () => {
      watchSubRef.current?.close();
      watchSubRef.current = null;
      client?.close();
      if (prev && prev !== client) prev.close();
    };
  }, [client]);

  // Reset active target to main when session/agent epoch changes
  useEffect(() => {
    setTarget({ kind: 'main' });
    setSnapshot(null);
    setOptimisticSends([]);
    setChatError(null);
    setSyncState('disconnected');
  }, [session?.epoch]);

  // Sync draft & failed sends when scope or active conversation target changes
  useEffect(() => {
    if (!currentScopeKey) {
      setDraftState('');
      setFailedSends([]);
      return;
    }
    const storedDraft = readPersistedDraft(currentScopeKey, draftTargetKey);
    appState.setDraft(draftTargetKey, storedDraft);
    setDraftState(storedDraft);
    setFailedSends(appState.getFailedSends(draftTargetKey));
  }, [appState, currentScopeKey, draftTargetKey]);

  const setDraft = useCallback(
    (text: string) => {
      setDraftState(text);
      appState.setDraft(draftTargetKey, text);
      if (currentScopeKey) {
        writePersistedDraft(currentScopeKey, draftTargetKey, text);
      }
    },
    [appState, currentScopeKey, draftTargetKey],
  );

  const checkError = useCallback(
    (error: unknown) => {
      if (isAuthInvalidationError(error)) {
        void handleAuthInvalidated();
      }
    },
    [handleAuthInvalidated],
  );

  const refreshModelsForProfile = useCallback(
    async (profileId: string, expectedEpoch: number) => {
      const c = clientRef.current;
      if (!c || !profileId) return;
      try {
        const list = await c.models(profileId);
        if (session?.epoch !== expectedEpoch) return;
        setModels(list);
      } catch {
        // Non-fatal: some profiles may not expose dynamic model lists
      }
    },
    [session?.epoch],
  );

  const refreshWorkspaceLists = useCallback(async () => {
    const c = clientRef.current;
    const activeSession = session;
    if (!c || !activeSession) return;
    const epoch = activeSession.epoch;

    const [profilesRes, sidechatsRes, goalsRes, notifRes] = await Promise.allSettled([
      c.profiles(undefined, 'selection'),
      c.sidechats({ limit: 50 }),
      c.goals(undefined, 50),
      activeSession.transport.request('/v1/notifications') as Promise<{
        items?: readonly { seen?: boolean }[];
      }>,
    ]);

    if (session?.epoch !== epoch) return;

    if (profilesRes.status === 'fulfilled') {
      setProfiles(profilesRes.value);
    } else {
      checkError(profilesRes.reason);
    }

    if (sidechatsRes.status === 'fulfilled') {
      setSidechats(sidechatsRes.value);
      if (currentScopeKey) {
        writeCachedJson(currentScopeKey, '__workspace_sidechats', sidechatsRes.value);
      }
    } else {
      checkError(sidechatsRes.reason);
    }

    if (goalsRes.status === 'fulfilled') {
      const goalItems = [...goalsRes.value.items];
      setGoals(goalItems);
      if (currentScopeKey) {
        writeCachedJson(currentScopeKey, '__workspace_goals', goalItems);
      }
    } else {
      checkError(goalsRes.reason);
    }

    if (notifRes.status === 'fulfilled') {
      const items = notifRes.value?.items ?? [];
      setUnreadNotifications(items.filter((item) => !item.seen).length);
    }
  }, [checkError, currentScopeKey, session]);

  const applyLiveSnapshot = useCallback(
    (incoming: ChatSnapshot, expectedEpoch: number) => {
      if (session && session.epoch !== expectedEpoch) return;
      setSnapshot((prev) => {
        // Preserve already-loaded earlier history pages if live refresh returned only latest window
        const messages =
          prev &&
          prev.conversationId === incoming.conversationId &&
          prev.messages.length > incoming.messages.length &&
          loadedLimitRef.current > 40
            ? mergeEarlierMessages(
                prev.messages.slice(0, prev.messages.length - incoming.messages.length),
                incoming.messages,
              )
            : incoming.messages;
        const nextSnap: ChatSnapshot = { ...incoming, messages };
        if (currentScopeKey) {
          writeCachedSnapshot(currentScopeKey, incoming.conversationId, nextSnap);
          if (incoming.purpose === 'main' || targetRef.current.kind === 'main') {
            writeCachedSnapshot(currentScopeKey, 'main', nextSnap);
          }
          if (incoming.goalId) {
            writeCachedSnapshot(currentScopeKey, `goal:${incoming.goalId}`, nextSnap);
          }
        }
        return nextSnap;
      });

      // Clear any optimistic messages that are now reflected in server snapshot
      const committedIds = new Set(
        incoming.messages.map((m) => m.clientMessageId).filter((v): v is string => Boolean(v)),
      );
      if (committedIds.size > 0) {
        setOptimisticSends((prev) =>
          prev.filter((item) => !committedIds.has(item.clientMessageId)),
        );
      }
      setChatError(null);
    },
    [currentScopeKey, session],
  );

  const resolveConversationAndWatch = useCallback(
    async (chatTarget: ActiveChatTarget) => {
      watchSubRef.current?.close();
      watchSubRef.current = null;
      loadedLimitRef.current = 40;
      setChatError(null);

      // Immediately show cached snapshot if available (zero blank flash + offline viewing)
      const cacheKey =
        chatTarget.kind === 'main'
          ? 'main'
          : chatTarget.kind === 'goal'
            ? `goal:${chatTarget.goalId}`
            : chatTarget.conversationId;
      if (currentScopeKey) {
        const cached = readCachedSnapshot(currentScopeKey, cacheKey);
        if (cached) setSnapshot(cached);
        else setSnapshot(null);
      }

      const c = clientRef.current;
      const activeSession = session;
      if (!c || !activeSession || isOfflineBrowsing) {
        setLoading(false);
        setSyncState('disconnected');
        return;
      }

      const epoch = activeSession.epoch;
      setLoading(true);
      try {
        let initialSnap: ChatSnapshot;

        if (chatTarget.kind === 'main') {
          try {
            const info = await c.mainConversation();
            initialSnap = await c.get(info.conversationId, 40, { paged: true });
          } catch (err) {
            if (isAuthInvalidationError(err)) throw err;
            // Create main conversation lazily using first available runtime profile
            const availableProfiles =
              profilesRef.current.length > 0
                ? profilesRef.current
                : await c.profiles(undefined, 'selection').catch(() => []);
            const ready =
              availableProfiles.find((p) => p.availability === 'ready') ?? availableProfiles[0];
            if (!ready) {
              // No runtime profile yet; fall back to Gateway core main conversation if any
              const mainConv = await activeSession.transport.gateway.main();
              initialSnap = await c.get(mainConv.conversationId, 40, { paged: true });
            } else {
              initialSnap = await c.main(ready.profileId);
            }
          }
        } else if (chatTarget.kind === 'goal') {
          try {
            const info = await c.goalConversationInfo(chatTarget.goalId);
            initialSnap = await c.get(info.conversationId, 40, { paged: true });
          } catch (err) {
            if (isAuthInvalidationError(err)) throw err;
            const ready =
              profilesRef.current.find((p) => p.availability === 'ready') ?? profilesRef.current[0];
            if (!ready) throw err;
            initialSnap = await c.goalConversation(chatTarget.goalId, ready.profileId);
          }
        } else {
          initialSnap = await c.get(chatTarget.conversationId, 40, { paged: true });
        }

        if (session?.epoch !== epoch) return;
        applyLiveSnapshot(initialSnap, epoch);
        if (initialSnap.profileId) {
          void refreshModelsForProfile(initialSnap.profileId, epoch);
        }

        // Open real-time WSS invalidation subscription via @hi-harness/client-sdk watchChat
        const subscription = c.watch(initialSnap.conversationId, {
          ...(initialSnap.cursor ? { cursor: initialSnap.cursor } : {}),
          paged: true,
          limit: () => loadedLimitRef.current,
          onSnapshot: (updated) => applyLiveSnapshot(updated, epoch),
          onState: (state) => {
            if (session?.epoch === epoch) setSyncState(state);
          },
          onError: (err) => {
            if (session?.epoch !== epoch) return;
            if (
              err.message.includes('unauthorized') ||
              err.message.includes('device_revoked') ||
              isAuthInvalidationError(err)
            ) {
              void handleAuthInvalidated(err.message);
            }
          },
        });
        watchSubRef.current = subscription;
      } catch (error) {
        if (session?.epoch !== epoch) return;
        checkError(error);
        setChatError(error instanceof Error ? error.message : 'Unable to load conversation');
      } finally {
        if (session?.epoch === epoch) setLoading(false);
      }
    },
    [
      applyLiveSnapshot,
      checkError,
      currentScopeKey,
      handleAuthInvalidated,
      isOfflineBrowsing,
      refreshModelsForProfile,
      session,
    ],
  );

  // Hydrate cached workspace lists immediately for instant startup & offline browsing
  useEffect(() => {
    if (!currentScopeKey) return;
    const cachedGoals = readCachedJson<GoalSummary[]>(currentScopeKey, '__workspace_goals');
    if (cachedGoals) setGoals(cachedGoals);
    const cachedSidechats = readCachedJson<SidechatWorkspace>(
      currentScopeKey,
      '__workspace_sidechats',
    );
    if (cachedSidechats) setSidechats(cachedSidechats);
  }, [currentScopeKey]);

  // Load workspace lists & active chat whenever session or target changes
  useEffect(() => {
    if (!session) return;
    void refreshWorkspaceLists();
  }, [refreshWorkspaceLists, session]);

  // Catch up on foreground resume (background/lock-screen recovery)
  useEffect(() => {
    if (foregroundCount === 0 || !session) return;
    watchSubRef.current?.refresh();
    void refreshWorkspaceLists();
  }, [foregroundCount, refreshWorkspaceLists, session]);

  useEffect(() => {
    void resolveConversationAndWatch(target);
  }, [resolveConversationAndWatch, target]);

  const openMainChat = useCallback(() => setTarget({ kind: 'main' }), []);
  const openGoalChat = useCallback(
    (goalId: string, title?: string) =>
      setTarget({ kind: 'goal', goalId, ...(title ? { title } : {}) }),
    [],
  );
  const openConversation = useCallback(
    (conversationId: string, title?: string) =>
      setTarget({ kind: 'conversation', conversationId, ...(title ? { title } : {}) }),
    [],
  );

  const refreshCurrentChat = useCallback(async () => {
    if (watchSubRef.current) {
      watchSubRef.current.refresh();
      return;
    }
    await resolveConversationAndWatch(targetRef.current);
  }, [resolveConversationAndWatch]);

  const loadEarlierMessages = useCallback(async () => {
    const c = clientRef.current;
    const current = snapshotRef.current;
    const activeSession = session;
    if (!c || !current || !activeSession || loadingEarlier || !current.hasEarlier) return;
    setLoadingEarlier(true);
    try {
      const oldestMessage = current.messages[0];
      const page = await c.get(current.conversationId, 40, {
        paged: true,
        ...(current.messageWindow ? { beforeSeq: current.messageWindow.firstSeq } : {}),
        ...(oldestMessage ? { beforeMessageId: oldestMessage.id } : {}),
        ...(current.nativeWindow?.next ? { nativeCursor: current.nativeWindow.next } : {}),
      });
      if (session?.epoch !== activeSession.epoch) return;
      loadedLimitRef.current += 40;
      setSnapshot((prev) => {
        if (!prev || prev.conversationId !== current.conversationId) return prev;
        return {
          ...prev,
          messages: mergeEarlierMessages(page.messages, prev.messages),
          ...(page.messageWindow ? { messageWindow: page.messageWindow } : {}),
          ...(page.nativeWindow ? { nativeWindow: page.nativeWindow } : {}),
          hasEarlier: page.hasEarlier ?? false,
        };
      });
    } catch (error) {
      checkError(error);
    } finally {
      setLoadingEarlier(false);
    }
  }, [checkError, loadingEarlier, session]);

  const sendMessage = useCallback<ChatCoordinatorValue['sendMessage']>(
    async ({ text, quote, quotePreviewText, references, attachmentIds, retryClientMessageId }) => {
      const c = clientRef.current;
      const current = snapshotRef.current;
      const activeSession = session;
      const trimmed = text.trim();
      if (!c || !current || !activeSession || (!trimmed && !attachmentIds?.length)) return false;

      const epoch = activeSession.epoch;
      const clientMessageId = retryClientMessageId ?? makeClientMessageId();
      setOptimisticSends((prev) => [
        ...prev.filter((item) => item.clientMessageId !== clientMessageId),
        {
          clientMessageId,
          text: trimmed,
          createdAt: new Date().toISOString(),
          ...(quotePreviewText ? { quoteText: quotePreviewText } : {}),
        },
      ]);

      try {
        const updated = await c.send(
          current.conversationId,
          trimmed,
          clientMessageId,
          undefined,
          references?.length ? references : undefined,
          quote,
          undefined,
          attachmentIds?.length ? attachmentIds : undefined,
        );
        applyLiveSnapshot(updated, epoch);
        setOptimisticSends((prev) =>
          prev.filter((item) => item.clientMessageId !== clientMessageId),
        );
        return true;
      } catch (error) {
        checkError(error);
        setOptimisticSends((prev) =>
          prev.filter((item) => item.clientMessageId !== clientMessageId),
        );
        const errorMessage = error instanceof Error ? error.message : 'Failed to send';
        appState.recordFailedSend(epoch, {
          clientMessageId,
          conversationId: draftTargetKey,
          text: trimmed,
          ...(quotePreviewText ? { quoteText: quotePreviewText } : {}),
          failedAt: new Date().toISOString(),
          errorMessage,
        });
        setFailedSends(appState.getFailedSends(draftTargetKey));
        return false;
      }
    },
    [appState, applyLiveSnapshot, checkError, draftTargetKey, session],
  );

  const retryFailedSend = useCallback(
    async (clientMessageId: string) => {
      const item = appState.consumeRetryItem(draftTargetKey, clientMessageId);
      setFailedSends(appState.getFailedSends(draftTargetKey));
      if (!item) return;
      await sendMessage({
        text: item.text,
        retryClientMessageId: item.clientMessageId,
        ...(item.quoteText ? { quotePreviewText: item.quoteText } : {}),
      });
    },
    [appState, draftTargetKey, sendMessage],
  );

  const dismissFailedSend = useCallback(
    (clientMessageId: string) => {
      appState.consumeRetryItem(draftTargetKey, clientMessageId);
      setFailedSends(appState.getFailedSends(draftTargetKey));
    },
    [appState, draftTargetKey],
  );

  const steerRun = useCallback(
    async (text: string) => {
      const c = clientRef.current;
      const current = snapshotRef.current;
      const activeSession = session;
      const trimmed = text.trim();
      if (!c || !current?.runId || !activeSession || !trimmed) return false;
      try {
        const updated = await c.steer(
          current.conversationId,
          current.runId,
          trimmed,
          makeClientMessageId(),
        );
        applyLiveSnapshot(updated, activeSession.epoch);
        return true;
      } catch (error) {
        checkError(error);
        return false;
      }
    },
    [applyLiveSnapshot, checkError, session],
  );

  const interruptRun = useCallback(async () => {
    const c = clientRef.current;
    const current = snapshotRef.current;
    if (!c || !current) return;
    try {
      await c.interrupt(current.conversationId);
      watchSubRef.current?.refresh();
    } catch (error) {
      checkError(error);
    }
  }, [checkError]);

  const respondApproval = useCallback(
    async (approvalId: string, decision: 'allow' | 'deny' | 'allow-always') => {
      const c = clientRef.current;
      const current = snapshotRef.current;
      if (!c || !current) return;
      try {
        await c.respondApproval(current.conversationId, approvalId, decision);
        watchSubRef.current?.refresh();
      } catch (error) {
        checkError(error);
        throw error;
      }
    },
    [checkError],
  );

  const respondUserInput = useCallback(
    async (runId: string, requestId: string, answers: RuntimeUserInputAnswers) => {
      const c = clientRef.current;
      const current = snapshotRef.current;
      const activeSession = session;
      if (!c || !current || !activeSession) return;
      try {
        const updated = await c.respondUserInput(current.conversationId, runId, requestId, answers);
        applyLiveSnapshot(updated, activeSession.epoch);
      } catch (error) {
        checkError(error);
        throw error;
      }
    },
    [applyLiveSnapshot, checkError, session],
  );

  const submitCard = useCallback(
    async (response: CardResponse) => {
      const c = clientRef.current;
      const current = snapshotRef.current;
      const activeSession = session;
      if (!c || !current || !activeSession) return;
      try {
        const updated = await c.submitCard(current.conversationId, response);
        applyLiveSnapshot(updated, activeSession.epoch);
      } catch (error) {
        checkError(error);
      }
    },
    [applyLiveSnapshot, checkError, session],
  );

  const selectRuntime = useCallback<ChatCoordinatorValue['selectRuntime']>(
    async (input) => {
      const c = clientRef.current;
      const current = snapshotRef.current;
      const activeSession = session;
      if (!c || !current || !activeSession) return;
      try {
        const updated = await c.selectRuntime(current.conversationId, {
          profileId: input.profileId,
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.permission !== undefined ? { permission: input.permission } : {}),
        });
        applyLiveSnapshot(updated, activeSession.epoch);
        void refreshModelsForProfile(updated.profileId, activeSession.epoch);
      } catch (error) {
        checkError(error);
        throw error;
      }
    },
    [applyLiveSnapshot, checkError, refreshModelsForProfile, session],
  );

  const createSidechat = useCallback(
    async (profileId: string): Promise<string | null> => {
      const c = clientRef.current;
      const activeSession = session;
      if (!c || !activeSession) return null;
      try {
        const created = await c.create(profileId);
        await refreshWorkspaceLists();
        setTarget({
          kind: 'conversation',
          conversationId: created.conversationId,
          ...(created.title ? { title: created.title } : {}),
        });
        return created.conversationId;
      } catch (error) {
        checkError(error);
        return null;
      }
    },
    [checkError, refreshWorkspaceLists, session],
  );

  const manageSidechats = useCallback(
    async (command: SidechatCommand) => {
      const c = clientRef.current;
      if (!c) return;
      try {
        await c.manageSidechats(command);
        await refreshWorkspaceLists();
      } catch (error) {
        checkError(error);
        throw error;
      }
    },
    [checkError, refreshWorkspaceLists],
  );

  const fetchRunDetail = useCallback(
    async (runId: string): Promise<ConversationRun | null> => {
      const c = clientRef.current;
      const current = snapshotRef.current;
      if (!c || !current) return null;
      try {
        return await c.run(current.conversationId, runId);
      } catch (error) {
        checkError(error);
        return null;
      }
    },
    [checkError],
  );

  const loadReferenceSources = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return [];
    try {
      return await c.referenceSources();
    } catch (error) {
      checkError(error);
      return [];
    }
  }, [checkError]);

  const listReferenceSessions = useCallback(
    async (sourceId: string, query?: string) => {
      const c = clientRef.current;
      if (!c) return [];
      try {
        const page = await c.referenceSessions({
          sourceId,
          ...(query?.trim() ? { query: query.trim() } : {}),
        });
        return [...page.items];
      } catch (error) {
        checkError(error);
        return [];
      }
    },
    [checkError],
  );

  const prepareReference = useCallback(
    async (sourceId: string, id: string): Promise<MessageReference | null> => {
      const c = clientRef.current;
      if (!c) return null;
      try {
        const prepared = await c.prepareReference({ sourceId, id });
        return {
          id: prepared.id,
          sourceId: prepared.sourceId,
          sourceLabel: prepared.sourceLabel,
          title: prepared.title,
          ...(prepared.sourceUrl ? { sourceUrl: prepared.sourceUrl } : {}),
          ...(prepared.iconUrl ? { iconUrl: prepared.iconUrl } : {}),
        };
      } catch (error) {
        checkError(error);
        return null;
      }
    },
    [checkError],
  );

  const value = useMemo<ChatCoordinatorValue>(
    () => ({
      client,
      target,
      snapshot,
      loading,
      loadingEarlier,
      syncState,
      chatError,
      profiles,
      models,
      sidechats,
      goals,
      unreadNotifications,
      draft,
      optimisticSends,
      failedSends,
      setDraft,
      openMainChat,
      openGoalChat,
      openConversation,
      refreshWorkspaceLists,
      refreshCurrentChat,
      loadEarlierMessages,
      sendMessage,
      retryFailedSend,
      dismissFailedSend,
      steerRun,
      interruptRun,
      respondApproval,
      respondUserInput,
      submitCard,
      selectRuntime,
      createSidechat,
      manageSidechats,
      fetchRunDetail,
      loadReferenceSources,
      listReferenceSessions,
      prepareReference,
    }),
    [
      client,
      target,
      snapshot,
      loading,
      loadingEarlier,
      syncState,
      chatError,
      profiles,
      models,
      sidechats,
      goals,
      unreadNotifications,
      draft,
      optimisticSends,
      failedSends,
      setDraft,
      openMainChat,
      openGoalChat,
      openConversation,
      refreshWorkspaceLists,
      refreshCurrentChat,
      loadEarlierMessages,
      sendMessage,
      retryFailedSend,
      dismissFailedSend,
      steerRun,
      interruptRun,
      respondApproval,
      respondUserInput,
      submitCard,
      selectRuntime,
      createSidechat,
      manageSidechats,
      fetchRunDetail,
      loadReferenceSources,
      listReferenceSessions,
      prepareReference,
    ],
  );

  return (
    <ChatCoordinatorContext.Provider value={value}>{children}</ChatCoordinatorContext.Provider>
  );
}

export function useChatCoordinator(): ChatCoordinatorValue {
  const ctx = useContext(ChatCoordinatorContext);
  if (!ctx) throw new Error('useChatCoordinator must be used within ChatCoordinatorProvider');
  return ctx;
}
