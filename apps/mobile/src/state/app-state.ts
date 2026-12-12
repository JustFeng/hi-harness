/**
 * Lean 3-layer App State for @hi-harness/mobile:
 * 1. Connection scope (runtime, account, agent, monotonic epoch for stale-response isolation)
 * 2. Business state (active conversation projection, run/approval state)
 * 3. Local state (drafts, read-only cache, manually retryable failed sends with stable clientMessageId)
 *
 * All local cache and draft keys are strictly scoped by runtimeId + accountId + agentId,
 * and completely wiped on sign-out or device revocation.
 */

import type { MessageQuoteInput, MessageReference } from '@hi-harness/contracts';

export interface RuntimeScope {
  readonly runtimeId: string;
  readonly accountId: string;
  readonly agentId: string;
}

export interface ConnectionProfileRecord {
  readonly profileId: string;
  readonly runtimeId: string;
  readonly hostName: string;
  readonly endpoint: string;
  readonly trustMode: 'pin' | 'ca';
  readonly tlsFingerprintSha256?: string;
  readonly accountId: string;
  readonly accountEmail: string;
  readonly deviceId?: string;
  readonly lastAgentId: string;
}

export interface FailedSendItem {
  readonly clientMessageId: string;
  readonly conversationId: string;
  readonly text: string;
  readonly quote?: MessageQuoteInput | undefined;
  readonly quoteText?: string | undefined;
  readonly references?: readonly MessageReference[] | undefined;
  readonly attachmentIds?: readonly string[] | undefined;
  readonly failedAt: string;
  readonly errorMessage: string;
}

export interface CachedConversation {
  readonly conversationId: string;
  readonly updatedAt: string;
  readonly title: string;
  readonly messageCount: number;
}

export interface MobileAppStateSnapshot {
  readonly epoch: number;
  readonly activeScope: RuntimeScope | null;
  readonly connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  readonly profiles: readonly ConnectionProfileRecord[];
  readonly activeProfileId: string | null;
  readonly drafts: Readonly<Record<string, string>>;
  readonly cachedConversations: Readonly<Record<string, CachedConversation>>;
  readonly failedSends: Readonly<Record<string, readonly FailedSendItem[]>>;
}

export function scopePrefix(scope: RuntimeScope): string {
  return `${encodeURIComponent(scope.runtimeId)}::${encodeURIComponent(scope.accountId)}::${encodeURIComponent(scope.agentId)}`;
}

export function conversationScopeKey(scope: RuntimeScope, conversationId: string): string {
  return `${scopePrefix(scope)}::${encodeURIComponent(conversationId)}`;
}

export class MobileAppStateStore {
  private state: MobileAppStateSnapshot = {
    epoch: 0,
    activeScope: null,
    connectionStatus: 'disconnected',
    profiles: [],
    activeProfileId: null,
    drafts: {},
    cachedConversations: {},
    failedSends: {},
  };

  private readonly listeners = new Set<() => void>();

  getSnapshot(): MobileAppStateSnapshot {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(next: MobileAppStateSnapshot): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  /** Activate a runtime/account/agent scope and bump epoch to reject stale in-flight responses. */
  activateScope(
    profile: ConnectionProfileRecord,
    agentId = profile.lastAgentId,
  ): { readonly epoch: number; readonly scope: RuntimeScope } {
    const existing = this.state.profiles.filter((item) => item.profileId !== profile.profileId);
    const updatedProfile: ConnectionProfileRecord = { ...profile, lastAgentId: agentId };
    const scope: RuntimeScope = {
      runtimeId: profile.runtimeId,
      accountId: profile.accountId,
      agentId,
    };
    const epoch = this.state.epoch + 1;
    this.emit({
      ...this.state,
      epoch,
      activeScope: scope,
      activeProfileId: profile.profileId,
      connectionStatus: 'connecting',
      profiles: [updatedProfile, ...existing],
    });
    return { epoch, scope };
  }

  switchAgent(agentId: string): number {
    const current = this.state.activeScope;
    if (!current || current.agentId === agentId) return this.state.epoch;
    const epoch = this.state.epoch + 1;
    const profiles = this.state.profiles.map((profile) =>
      profile.profileId === this.state.activeProfileId
        ? { ...profile, lastAgentId: agentId }
        : profile,
    );
    this.emit({
      ...this.state,
      epoch,
      activeScope: { ...current, agentId },
      profiles,
    });
    return epoch;
  }

  isEpochCurrent(epoch: number): boolean {
    return this.state.epoch === epoch;
  }

  setConnectionStatus(epoch: number, status: MobileAppStateSnapshot['connectionStatus']): boolean {
    if (!this.isEpochCurrent(epoch)) return false;
    this.emit({ ...this.state, connectionStatus: status });
    return true;
  }

  setDraft(conversationId: string, text: string): void {
    const scope = this.state.activeScope;
    if (!scope) return;
    const key = conversationScopeKey(scope, conversationId);
    const drafts = { ...this.state.drafts };
    if (text.length === 0) delete drafts[key];
    else drafts[key] = text;
    this.emit({ ...this.state, drafts });
  }

  getDraft(conversationId: string): string {
    const scope = this.state.activeScope;
    if (!scope) return '';
    return this.state.drafts[conversationScopeKey(scope, conversationId)] ?? '';
  }

  saveCachedConversation(epoch: number, entry: CachedConversation): boolean {
    const scope = this.state.activeScope;
    if (!scope || !this.isEpochCurrent(epoch)) return false;
    const key = conversationScopeKey(scope, entry.conversationId);
    this.emit({
      ...this.state,
      cachedConversations: {
        ...this.state.cachedConversations,
        [key]: entry,
      },
    });
    return true;
  }

  getCachedConversation(conversationId: string): CachedConversation | undefined {
    const scope = this.state.activeScope;
    if (!scope) return undefined;
    return this.state.cachedConversations[conversationScopeKey(scope, conversationId)];
  }

  /** Record a failed send while keeping its original clientMessageId for idempotent manual retry. */
  recordFailedSend(epoch: number, item: FailedSendItem): boolean {
    const scope = this.state.activeScope;
    if (!scope || !this.isEpochCurrent(epoch)) return false;
    const key = conversationScopeKey(scope, item.conversationId);
    const current = this.state.failedSends[key] ?? [];
    const deduped = current.filter((entry) => entry.clientMessageId !== item.clientMessageId);
    this.emit({
      ...this.state,
      failedSends: {
        ...this.state.failedSends,
        [key]: [...deduped, item],
      },
    });
    return true;
  }

  consumeRetryItem(conversationId: string, clientMessageId: string): FailedSendItem | undefined {
    const scope = this.state.activeScope;
    if (!scope) return undefined;
    const key = conversationScopeKey(scope, conversationId);
    const current = this.state.failedSends[key] ?? [];
    const match = current.find((entry) => entry.clientMessageId === clientMessageId);
    if (!match) return undefined;
    const nextList = current.filter((entry) => entry.clientMessageId !== clientMessageId);
    const failedSends = { ...this.state.failedSends };
    if (nextList.length === 0) delete failedSends[key];
    else failedSends[key] = nextList;
    this.emit({ ...this.state, failedSends });
    return match;
  }

  getFailedSends(conversationId: string): readonly FailedSendItem[] {
    const scope = this.state.activeScope;
    if (!scope) return [];
    return this.state.failedSends[conversationScopeKey(scope, conversationId)] ?? [];
  }

  /**
   * Clear active session, drafts, cached snapshots, and failed sends for a runtime + account
   * on sign-out or device revocation. Optionally retain the saved profile metadata for quick re-login.
   */
  clearAccountSession(
    runtimeId: string,
    accountId: string,
    options: { readonly keepProfileForRelogin?: boolean } = {},
  ): void {
    const prefix = `${encodeURIComponent(runtimeId)}::${encodeURIComponent(accountId)}::`;
    const drafts: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.state.drafts)) {
      if (!key.startsWith(prefix)) drafts[key] = value;
    }
    const cachedConversations: Record<string, CachedConversation> = {};
    for (const [key, value] of Object.entries(this.state.cachedConversations)) {
      if (!key.startsWith(prefix)) cachedConversations[key] = value;
    }
    const failedSends: Record<string, readonly FailedSendItem[]> = {};
    for (const [key, value] of Object.entries(this.state.failedSends)) {
      if (!key.startsWith(prefix)) failedSends[key] = value;
    }
    const profiles = options.keepProfileForRelogin
      ? this.state.profiles
      : this.state.profiles.filter(
          (item) => !(item.runtimeId === runtimeId && item.accountId === accountId),
        );
    const activeRemoved =
      this.state.activeScope?.runtimeId === runtimeId &&
      this.state.activeScope?.accountId === accountId;
    this.emit({
      epoch: this.state.epoch + 1,
      activeScope: activeRemoved ? null : this.state.activeScope,
      activeProfileId: activeRemoved ? null : this.state.activeProfileId,
      connectionStatus: activeRemoved ? 'disconnected' : this.state.connectionStatus,
      profiles,
      drafts,
      cachedConversations,
      failedSends,
    });
  }
}
