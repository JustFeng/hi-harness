import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  LiveSpeechSession,
  appendCaptions,
  chooseWord,
  correctCaption,
  discussionContext,
  handoffWaitMs,
  isCorrection,
  lastUserIndex,
  requestsHandoff,
  visibleContext,
  withHistory,
  type CallPhase,
  type Caption,
  type LiveCallbacks,
  type Proposal,
} from '@hi-harness/client-sdk/live-voice';
import type { ChatSnapshot } from '@hi-harness/contracts';
import type { ChatClientInstance, ChatCoordinatorValue } from '../../session/chat-coordinator';
import { readPreference, writePreference } from '../../storage/profiles';
import { useLocale, type MobileMessageKey } from '../../i18n/locale';
import {
  liveAvailable,
  MicrophoneDenied,
  voiceAudio,
  voiceModule,
  voiceService,
} from './voice-audio';

export function useVoiceEntry(
  client: ChatClientInstance | null,
  scope: string | undefined,
  online: boolean,
) {
  const [entry, setEntry] = useState<{
    client: ChatClientInstance;
    scope: string;
    opened: boolean;
    hidden: boolean;
  }>();
  useEffect(() => {
    if (!client || !scope || !online || !voiceModule()) {
      setEntry(undefined);
      return;
    }
    let current = true;
    void liveAvailable(client).then(
      (ready) => {
        if (current) setEntry(ready ? { client, scope, opened: false, hidden: true } : undefined);
      },
      () => {
        if (current) setEntry(undefined);
      },
    );
    return () => {
      current = false;
    };
  }, [client, scope, online]);
  const ready = entry && entry.client === client && entry.scope === scope && online;
  return {
    opened: !!ready && entry.opened,
    hidden: !ready || entry.hidden,
    show: ready ? () => setEntry({ ...entry, opened: true, hidden: !entry.hidden }) : undefined,
    hide: () => setEntry((old) => old && { ...old, hidden: true }),
  };
}
export type VoiceProps = {
  client: Pick<ChatClientInstance, 'pluginRequest'>;
  scope: string;
  snapshot: Pick<ChatSnapshot, 'messages'>;
  sendMessage: ChatCoordinatorValue['sendMessage'];
  hidden: boolean;
  hide(): void;
  show: (() => void) | undefined;
};

export function useVoiceConversation({ client, scope, snapshot, sendMessage, hidden }: VoiceProps) {
  const { language } = useLocale();
  const native = voiceModule()!;
  const service = voiceService(client, native, language);
  const [phase, setPhase] = useState<CallPhase | 'idle' | 'ending' | 'ended'>('idle');
  const [muted, setMuted] = useState(false);
  const [lines, setLines] = useState<Caption[]>([]);
  const [typed, setTyped] = useState('');
  const [editing, setEditing] = useState<{ index: number; text: string }>();
  const [proposal, setProposal] = useState<Proposal>();
  const [notice, setNotice] = useState<MobileMessageKey>();
  const [busy, setBusy] = useState(false);
  const [included, setIncluded] = useState(false);
  const preference = 'voice-confirm:' + scope;
  const [spoken, setSpoken] = useState(() => readPreference(preference) === '1');
  const call = useRef<LiveSpeechSession | null>(null);
  const alive = useRef(true);
  const ending = useRef(false);
  const locked = useRef(false);
  const context = useRef<Caption[]>([]);
  const transcript = useRef<Caption[]>([]);
  const handled = useRef(-1);
  const dismissed = useRef<Caption | undefined>(undefined);
  const current = useRef<Proposal | undefined>(undefined);
  const revision = useRef(0);
  const running = phase !== 'idle' && phase !== 'ended';
  const active = phase === 'talking' || phase === 'standby';
  const canSpeak =
    spoken && !hidden && !busy && !muted && !typed && !editing && phase === 'talking';
  const handler = useRef<{ enabled: boolean; receive: LiveCallbacks['proposal'] }>({
    enabled: false,
    receive: () => {},
  });
  function change(value?: Proposal) {
    revision.current++;
    current.current = value;
    setProposal(value);
  }
  function replace(next: Caption[]) {
    transcript.current = next;
    setLines(next);
  }
  useLayoutEffect(() => {
    handler.current = {
      enabled: canSpeak,
      receive: (text, decision, wordCheck) => {
        if (!alive.current || locked.current || editing || ending.current) return;
        const draft = current.current;
        const last = transcript.current[lastUserIndex(transcript.current)];
        if (last && (last === dismissed.current || isCorrection(last))) return;
        if (text) {
          if (draft?.text && !draft.voice) return;
          handled.current = lastUserIndex(transcript.current);
          change({
            kind: 'task',
            text,
            ...(wordCheck && { wordCheck }),
            ...(canSpeak && !wordCheck && decision?.state === 'reading' && { voice: decision }),
          });
          setNotice(undefined);
        } else if (canSpeak && decision && draft?.voice?.id === decision.id) {
          if (decision.state === 'ready' && draft.voice.state !== 'ready')
            change({ ...draft, voice: decision });
          if (decision.state === 'manual') change({ kind: draft.kind, text: draft.text });
          if (decision.state === 'cancel') change();
          if (
            decision.state === 'confirm' &&
            draft.voice.state === 'ready' &&
            call.current?.activeId
          )
            void send();
        }
      },
    };
    if (!canSpeak && current.current?.voice)
      change({ kind: current.current.kind, text: current.current.text });
  });
  useEffect(() => {
    alive.current = true;
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background') void end();
    });
    return () => {
      alive.current = false;
      listener.remove();
      void call.current?.end().catch(() => console.warn('Voice disconnect unconfirmed'));
      call.current = null;
    };
  }, []);

  async function perform(action: () => Promise<void>) {
    if (!alive.current || locked.current) return;
    locked.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
    } catch {
      if (alive.current) setNotice('voice.failed');
    } finally {
      locked.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function end(failure = false) {
    const session = call.current;
    if (!session || ending.current) return;
    ending.current = true;
    handler.current.enabled = false;
    setPhase('ending');
    const closed = await session.end().catch(() => false);
    if (call.current !== session) return;
    call.current = null;
    ending.current = false;
    setPhase('ended');
    if (!closed) setNotice('voice.unconfirmed');
    else if (failure) setNotice('voice.error');
  }
  async function start() {
    if (call.current || locked.current) return;
    setNotice(undefined);
    setPhase('checking');
    setMuted(false);
    const session = new LiveSpeechSession(
      {
        history: () => withHistory(context.current, transcript.current),
        progress: () => undefined,
        phase: setPhase,
        level: () => {},
        captions: (deltas) => {
          if (!alive.current) return;
          const next = appendCaptions(transcript.current, deltas);
          const index = lastUserIndex(next);
          if (index >= 0 && isCorrection(next[index]!)) {
            change();
            handled.current = index;
          }
          replace(next);
        },
        proposal: (...args) => handler.current.receive(...args),
        voice: () => {
          const reviewId = current.current?.voice?.id;
          return {
            enabled: handler.current.enabled && !ending.current,
            ...(reviewId && { reviewId }),
          };
        },
        stop: (failure) => void end(!!failure),
      },
      voiceAudio(native),
      service,
    );
    call.current = session;
    try {
      await session.start();
    } catch (error) {
      if (call.current !== session || ending.current) return;
      await end();
      if (alive.current)
        setNotice(error instanceof MicrophoneDenied ? 'voice.permission' : 'voice.error');
    }
  }
  async function review() {
    const input = discussionContext(transcript.current);
    handled.current = lastUserIndex(transcript.current);
    change({ kind: 'task', text: '' });
    setNotice(undefined);
    const request = revision.current;
    if (!input.some((l) => l.role === 'user')) return;
    try {
      const result = await service.request<Proposal>('/live/summary', {
        transcript: input,
        handoff: true,
      });
      if (
        alive.current &&
        request === revision.current &&
        result.kind !== 'none' &&
        result.kind !== 'memory'
      )
        change(result);
    } catch {
      if (alive.current && request === revision.current) setNotice('voice.failed');
    }
  }
  useEffect(() => {
    const index = lastUserIndex(lines);
    const user = lines[index];
    if (!user || index === handled.current || busy || editing || !active) return;
    if (!requestsHandoff(user) && !requestsHandoff(lines.at(-1)!)) return;
    handled.current = index;
    if (!current.current) change({ kind: 'task', text: '', waitingForTool: true });
  }, [lines, busy, editing, active]);
  useEffect(() => {
    if (!proposal?.waitingForTool || hidden || busy || editing) return;
    const timer = setTimeout(() => void review(), handoffWaitMs);
    return () => clearTimeout(timer);
  }, [proposal, hidden, busy, editing]);

  function correct(next: Caption[], draft?: Proposal) {
    change(draft);
    setEditing(undefined);
    if (next === transcript.current) return;
    replace(next);
    handled.current = lastUserIndex(next);
    if (call.current)
      void perform(async () => {
        await call.current?.refreshContext(true);
      });
  }
  function selectWord(use: boolean) {
    if (!current.current) return;
    const choice = chooseWord(current.current, transcript.current, use);
    correct(choice.lines, choice.proposal);
  }
  function toggleContext() {
    void perform(async () => {
      const previous = context.current;
      context.current = included ? [] : visibleContext(snapshot.messages);
      try {
        await call.current?.refreshContext();
        setIncluded(!included);
      } catch (error) {
        context.current = previous;
        throw error;
      }
    });
  }
  function reply() {
    const text = typed.trim();
    if (!text) return;
    void perform(async () => {
      change();
      const user: Caption = { role: 'user', text };
      const id = call.current?.activeId;
      const result = await service.request<{ text: string }>('/live/text', {
        ...(id && { id }),
        transcript: withHistory(context.current, [...transcript.current, user]),
      });
      if (!alive.current) return;
      replace([...transcript.current, user, { role: 'assistant', text: result.text }]);
      setTyped('');
    });
  }
  function dismiss() {
    dismissed.current = transcript.current[lastUserIndex(transcript.current)];
    change();
  }
  function send() {
    const draft = current.current;
    const text = draft?.text.trim();
    if (!text || draft?.wordCheck || editing || hidden || ending.current || !alive.current) return;
    return perform(async () => {
      // The coordinator owns retries and keeps the main composer's draft intact.
      dismiss();
      const ok = await sendMessage({ text });
      if (alive.current) setNotice(ok ? 'voice.sent' : 'voice.retry');
    });
  }
  return {
    phase,
    muted,
    lines,
    typed,
    setTyped,
    editing,
    setEditing,
    proposal,
    notice,
    busy,
    included,
    spoken,
    running,
    active,
    change,
    dismiss,
    start,
    end,
    review,
    selectWord,
    reply,
    send,
    toggleContext,
    apply: (text: string) => {
      if (editing) correct(correctCaption(transcript.current, editing.index, text));
    },
    toggleMuted: () => {
      call.current?.setMuted(!muted);
      setMuted(!muted);
    },
    toggleSpoken: () => {
      setSpoken(!spoken);
      writePreference(preference, spoken ? '0' : '1');
    },
  };
}
