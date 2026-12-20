import { useState, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { microphoneError } from './speech-capture.js';
import { useSpeechWork } from './use-speech-work.js';
import type { ChatSnapshot } from '@hi-harness/contracts';
import { t } from '../../i18n/locale.js';
import { IconButton } from '../../ui/components.js';
import { UiSwitch } from '../../ui/ui-switch.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { client } from '../../host/chat-client.js';
import { steeringStatus } from './steering.js';
import { speechRequest, useSpeechCapabilities } from './speech-client.js';
import { LiveSpeechSession, type CallFailure, type CallPhase } from './speech-live-session.js';
import {
  appendCaptions,
  isWorking,
  chooseWord,
  handoffWaitMs,
  type WordCheck,
  correctCaption,
  discussionContext,
  isCorrection,
  lastUserIndex,
  requestsHandoff,
  visibleContext,
  withHistory,
  type Caption,
  type Proposal,
  type SpokenDecision,
} from '@hi-harness/client-sdk/live-voice';
import { CaptionCorrection, LiveReview, type Action } from './speech-live-review.js';
import './speech-live.css';

type Actions = {
  scopeKey: string;
  snapshot: ChatSnapshot | undefined;
  captureBusy: boolean;
  onDraft(text: string): void;
  onRecording(value: boolean): void;
  onRecorded(): void;
};
function Wave({ level, running }: { level: RefObject<number>; running: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const svg = ref.current;
    if (!svg || !running) return;
    const bars = Array.from(svg.querySelectorAll('line'));
    let frame = 0,
      last = performance.now(),
      peak = 0,
      hold = 0;
    const values = bars.map(() => 0);
    const gains = [1.6, 2.1, 2.2, 1.8, 1.4];
    function draw(now: number) {
      const dt = Math.min(50, now - last);
      last = now;
      const current = level.current;
      if (current > 0.015) {
        peak = current;
        hold = now + 110;
      }
      if (now > hold) peak = 0;
      bars.forEach((bar, i) => {
        const tau = peak > values[i]! ? 58 + Math.abs(2 - i) * 22 : 165 + Math.abs(2 - i) * 24;
        const value = values[i]! + (peak - values[i]!) * (1 - Math.exp(-dt / tau));
        values[i] = value;
        const transform = 'scaleY(' + (1 + value * gains[i]!).toFixed(3) + ')';
        if (bar.style.transform !== transform) bar.style.transform = transform;
      });
      svg!.classList.toggle('audible', values[2]! > 0.045);
      frame = requestAnimationFrame(draw);
    }
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      svg.classList.remove('audible');
      for (const bar of bars) bar.style.removeProperty('transform');
    };
  }, [level, running]);
  return (
    <svg
      ref={ref}
      className="live-wave"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {[1.45, 2.7, 3.4, 2.5, 1.45].map((h, i) => (
        <line key={i} x1={4 + i * 4} x2={4 + i * 4} y1={12 - h} y2={12 + h} />
      ))}
    </svg>
  );
}

export function LiveSpeechButton({
  hidden,
  disabled,
  ...actions
}: Actions & { hidden: boolean; disabled: boolean }) {
  const { live, liveModel } = useSpeechCapabilities();
  const [open, setOpen] = useState(false);
  const [parked, setParked] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const ready = live === 'ready' && Boolean(liveModel);
  useEffect(() => {
    if (live && !ready) setOpen(false);
    if (hidden) setCollapsed(true);
  }, [hidden, live, ready]);
  // Keep an existing transcript through a failed refresh. Only a configured model gets a launcher.
  if (!ready && (live !== undefined || !open)) return null;
  if (hidden && !open) return null;
  return (
    <>
      <IconButton
        ref={anchor}
        icon="phone"
        hidden={hidden || !ready}
        className="speech-live-button"
        label={t('desktop.live.title')}
        aria-expanded={open && !parked && !collapsed}
        disabled={disabled}
        onClick={() => {
          if (open && !parked) setCollapsed(!collapsed);
          else {
            setParked(false);
            setCollapsed(false);
            setOpen(true);
          }
        }}
      />
      {open &&
        createPortal(
          <LivePopup
            {...actions}
            model={liveModel}
            hidden={hidden}
            anchor={anchor}
            collapsed={collapsed}
            collapse={setCollapsed}
            parked={parked}
            onHide={() => setParked(true)}
            onClose={() => setOpen(false)}
          />,
          document.body,
        )}
    </>
  );
}

type Phase = CallPhase | 'idle' | 'ending' | 'ended';
type Work = 'summary' | 'text' | 'commit' | 'context';
function LivePopup({
  scopeKey,
  snapshot,
  captureBusy,
  hidden,
  model,
  anchor,
  collapsed,
  collapse,
  onClose,
  onHide,
  parked,
  onDraft,
  onRecording,
  onRecorded,
}: Actions & {
  hidden: boolean;
  model: string | undefined;
  anchor: RefObject<HTMLButtonElement | null>;
  collapsed: boolean;
  collapse(value: boolean): void;
  onClose(): void;
  parked: boolean;
  onHide(): void;
}) {
  const messages = snapshot?.messages ?? [];
  const agent = useSpeechWork(snapshot, hidden, parked);
  const [phase, setPhase] = useState<Phase>('idle');
  const [muted, setMuted] = useState(false);
  const [contextCount, setContextCount] = useState(0);
  const included = contextCount > 0;
  const [error, setError] = useState('');
  const [work, setWork] = useState<Work | null>(null);
  const [notice, setNotice] = useState('');
  const [lines, setLines] = useState<Caption[]>([]);
  const [typed, setTyped] = useState('');
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const preferenceKey = 'hh.live.spoken-confirmation:' + scopeKey;
  const [voiceEnabled, setVoiceEnabled] = useState(() => {
    try {
      return localStorage.getItem(preferenceKey) === '1';
    } catch {
      return false;
    }
  });
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const handledCue = useRef(-1);
  const dismissed = useRef<Caption | undefined>(undefined);
  const hasReview = useRef(false);
  const speechReview = useRef<{
    enabled: boolean;
    reviewId?: string;
    receive(
      text: string | undefined,
      decision: SpokenDecision | undefined,
      wordCheck?: WordCheck,
    ): void;
  }>({ enabled: false, receive: () => {} });
  const [elapsed, setElapsed] = useState(0);
  const level = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const session = useRef<LiveSpeechSession | null>(null);
  const closed = useRef(false);
  const transcript = useRef<Caption[]>([]);
  const context = useRef<Caption[]>([]);
  const attempt = useRef<{ text: string; action: Action; id: string } | null>(null);
  const working = useRef<Work | null>(null);
  const revision = useRef(0);
  const locked = work !== null && work !== 'summary';
  const wakeHint = t(muted ? 'desktop.live.mutedHint' : 'desktop.live.wakeHint');
  const running = phase !== 'idle' && phase !== 'ended';
  const active = phase === 'talking' || phase === 'standby';
  const finished = phase === 'ended';
  const listenHint = t(phase === 'checking' ? 'desktop.live.checkingHint' : 'desktop.live.listen');
  const clock = Math.floor(elapsed / 60) + ':' + String(elapsed % 60).padStart(2, '0');
  const label = muted && phase === 'talking' ? t('desktop.live.muted') : t(`desktop.live.${phase}`);

  // Session callbacks outlive a render. Read the displayed review, never a
  // proposal captured by the callback from an earlier audio exchange.
  useLayoutEffect(() => {
    hasReview.current = Boolean(proposal);
    const enabled = voiceEnabled && !muted && phase === 'talking' && !typed && !parked && !editing;
    const reviewId = enabled && proposal?.voice?.id;
    speechReview.current = { enabled, ...(reviewId && { reviewId }), receive: propose };
    if (!enabled && proposal?.voice) setProposal({ kind: proposal.kind, text: proposal.text });
  }, [voiceEnabled, muted, phase, typed, parked, proposal, editing]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === preferenceKey || event.key === null)
        setVoiceEnabled(event.newValue === '1');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [preferenceKey]);
  useEffect(() => {
    const last = lines.at(-1);
    if (!last) return;
    const userIndex = lastUserIndex(lines);
    const user = lines[userIndex];
    if (!user || user.role !== 'user' || handledCue.current === userIndex) return;
    if (isCorrection(user)) {
      if (work !== 'commit' && !editing) {
        handledCue.current = userIndex;
        changeProposal(null);
      }
      return;
    }
    if (!requestsHandoff(last) && !requestsHandoff(user)) return;
    if (proposal || agent.pending || work === 'commit' || editing) {
      handledCue.current = userIndex;
      return;
    }
    if (work || !active || parked) return;
    handledCue.current = userIndex;
    setProposal({ kind: 'task', text: '', waitingForTool: true });
  }, [lines, proposal, agent.pending, work, active, parked, editing]);
  // Display an editable card immediately. A tool response, a dismissal or
  // a manual edit cancels the fallback before it makes a billable request.
  useEffect(() => {
    if (!proposal?.waitingForTool || editing || work || parked) return;
    const timer = setTimeout(() => review(true), handoffWaitMs);
    return () => clearTimeout(timer);
  }, [proposal, editing, work, parked]);

  useLayoutEffect(() => {
    const el = panel.current,
      trigger = anchor.current;
    if (!el || !trigger) return;
    const composer = trigger.closest('.composer') ?? trigger;
    const position = () => {
      if (hidden) {
        el.style.bottom = '16px';
        el.style.right = '16px';
        el.style.maxHeight = 'calc(100dvh - 32px)';
        return;
      }
      const rect = composer.getBoundingClientRect();
      const top = Math.max(140, rect.top - 8);
      el.style.bottom = Math.max(10, innerHeight - top) + 'px';
      el.style.right =
        Math.max(10, Math.min(innerWidth - el.offsetWidth - 10, innerWidth - rect.right)) + 'px';
      el.style.maxHeight = Math.min(innerHeight - 20, top - 12) + 'px';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    observer.observe(composer);
    if (composer.parentElement) observer.observe(composer.parentElement);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [anchor, hidden, parked]);
  useEffect(() => {
    const dispose = () => {
      closed.current = true;
      void session.current?.end().catch(() => {});
      session.current = null;
      onRecording(false);
    };
    const close = () => {
      dispose();
      onClose();
    };

    const playback = () => {
      if (session.current) void end(undefined, false);
    };
    closed.current = false;
    window.addEventListener('hh-identity-changed', close);

    window.addEventListener('pagehide', close);
    window.addEventListener('hh-speech-output-start', playback);
    return () => {
      dispose();
      window.removeEventListener('hh-identity-changed', close);

      window.removeEventListener('pagehide', close);
      window.removeEventListener('hh-speech-output-start', playback);
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [running]);
  useLayoutEffect(() => {
    if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [lines, collapsed, parked, proposal !== null]);

  useLayoutEffect(() => {
    if (proposal && panel.current) panel.current.scrollTop = panel.current.scrollHeight;
  }, [proposal !== null, collapsed]);

  function append(deltas: Caption[]) {
    if (closed.current) return;
    transcript.current = appendCaptions(transcript.current, deltas);
    setLines(transcript.current);
    setNotice('');
  }
  function history() {
    return withHistory(context.current, transcript.current);
  }
  async function perform(job: Work, fn: () => Promise<void>) {
    if (closed.current || (working.current && working.current !== 'summary')) return;
    const operation = ++revision.current;
    working.current = job;
    setWork(job);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch {
      if (!closed.current && operation === revision.current) {
        collapse(false);
        if (job === 'commit' && proposal?.voice)
          setProposal({ kind: proposal.kind, text: proposal.text });
        setError(t(`desktop.live.${job}Failed`));
      }
    } finally {
      if (operation === revision.current) {
        working.current = null;
        if (!closed.current) setWork(null);
      }
    }
  }
  function toggleContext() {
    void perform('context', async () => {
      const selected = included ? [] : visibleContext(messages);
      if (!included && !selected.length) {
        setNotice(t('desktop.live.noContext'));
        collapse(false);
        return;
      }
      const previous = context.current;
      context.current = selected;
      try {
        await session.current?.refreshContext();
        if (!closed.current) setContextCount(selected.length);
      } catch (error) {
        context.current = previous;
        throw error;
      }
    });
  }
  function propose(
    text: string | undefined,
    decision: SpokenDecision | undefined,
    wordCheck?: WordCheck,
  ) {
    if (closed.current || editing || isWorking(agent.latest.current?.progress)) return;
    const latestUser = transcript.current[lastUserIndex(transcript.current)];
    if (latestUser && (latestUser === dismissed.current || isCorrection(latestUser))) return;
    const { enabled, reviewId } = speechReview.current;
    if (text) {
      if (working.current && working.current !== 'summary') return;
      const voice = enabled && !wordCheck && decision?.state === 'reading' ? decision : undefined;
      if (proposal?.text && !proposal.voice) return;
      changeProposal({
        kind: 'task',
        text,
        ...(voice && { voice }),
        ...(wordCheck && { wordCheck }),
      });
      setNotice('');
      return;
    }
    if (
      working.current ||
      !decision ||
      !enabled ||
      !proposal?.voice ||
      reviewId !== decision.id ||
      proposal.voice.id !== decision.id
    )
      return;
    switch (decision.state) {
      case 'reading':
        return;
      case 'ready':
        if (proposal.voice.state !== 'ready') setProposal({ ...proposal, voice: decision });
        return;
      case 'manual':
        setProposal({ kind: proposal.kind, text: proposal.text });
        return;
      case 'cancel':
        setProposal(null);
        setNotice(t('desktop.live.dismissedTask'));
        return;
      case 'confirm':
        if (proposal.voice.state === 'ready') confirm('send', decision.id);
    }
  }
  function changeProposal(next: Proposal | null) {
    // An edit or dismissal takes precedence over a late summary.
    if (working.current === 'summary') {
      revision.current++;
      working.current = null;
      setWork(null);
    }
    setProposal(next);
  }
  function review(handoff = false) {
    const input = discussionContext(transcript.current);
    handledCue.current = lastUserIndex(transcript.current);
    if (handoff) {
      setProposal({ kind: 'task', text: '' });
      setNotice('');
    }
    if (!input.some((l) => l.role === 'user')) return;
    void perform('summary', async () => {
      const request = revision.current;
      const result = await speechRequest<Proposal>('openai-live', '/live/summary', {
        transcript: input,
        ...(handoff && { handoff: true }),
      });
      if (closed.current || request !== revision.current) return;
      if (result.kind === 'none')
        setNotice(t(handoff ? 'desktop.live.writeHandoff' : 'desktop.live.noTask'));
      else setProposal(result);
    });
  }
  function applyCorrection(text: string) {
    if (!editing) return;
    const corrected = correctCaption(transcript.current, editing.index, text);
    transcript.current = corrected;
    handledCue.current = lastUserIndex(corrected);
    setLines(corrected);
    setEditing(null);
    changeProposal(null);
    setNotice('');
    if (session.current)
      void perform('context', async () => {
        await session.current?.refreshContext(true);
      });
  }
  async function end(failure?: CallFailure, reviewAfter = true) {
    const current = session.current;
    if (!current) return;
    setPhase('ending');
    const confirmed = await current.end().catch(() => false);
    if (session.current !== current) return;
    session.current = null;
    onRecording(false);
    level.current = 0;
    setPhase(current.checkingMicrophone && !transcript.current.length ? 'idle' : 'ended');
    collapse(false);
    if (!confirmed || failure)
      setError(
        [
          failure ? t(`desktop.live.${failure}`) : '',
          !confirmed ? t('desktop.live.unconfirmed') : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
    else if (
      !current.checkingMicrophone &&
      reviewAfter &&
      !agent.latest.current &&
      !hasReview.current &&
      !working.current &&
      !editing
    )
      review();
  }
  async function start() {
    if (session.current || closed.current || captureBusy || locked) return;
    revision.current++;
    working.current = null;
    setWork(null);
    setError('');
    setMuted(false);
    setNotice('');
    setElapsed(0);
    setPhase('checking');
    follow.current = true;
    if (included) {
      const currentMessages = visibleContext(messages);
      if (currentMessages.length) context.current = currentMessages;
      setContextCount(context.current.length);
    }
    window.dispatchEvent(new CustomEvent('hh-speech-output-start', { detail: {} }));
    onRecording(true);
    let current: LiveSpeechSession | null = null;
    try {
      current = new LiveSpeechSession({
        captions: append,
        proposal: (text, decision, wordCheck) =>
          speechReview.current.receive(text, decision, wordCheck),
        voice: () => speechReview.current,
        progress: () => agent.latest.current?.progress,
        history,
        level: (value) => {
          level.current = value;
        },
        phase: setPhase,
        stop: (failure) => void end(failure),
      });
      session.current = current;
      await current.start();
      if (!closed.current && session.current === current) collapse(true);
    } catch (error) {
      if (closed.current || session.current !== current) return;
      void current?.end().catch(() => {});
      session.current = null;
      onRecording(false);
      setError(t(microphoneError(error)));
      setPhase(transcript.current.length ? 'ended' : 'idle');
    }
  }
  function reply() {
    const text = typed.trim();
    if (!text) return;
    void perform('text', async () => {
      const question: Caption = { role: 'user', text };
      follow.current = true;
      const id = session.current?.activeId;
      const result = await speechRequest<{ text: string }>('openai-live', '/live/text', {
        ...(id && { id }),
        ...(agent.task && { progress: agent.task.progress }),
        transcript: withHistory(context.current, [...transcript.current, question]),
      });
      if (closed.current) return;
      transcript.current = [
        ...transcript.current,
        question,
        { role: 'assistant', text: result.text },
      ];
      setLines(transcript.current);
      if (!session.current) setProposal(null);
      setTyped('');
    });
  }
  function confirm(action: Action, spokenId?: string) {
    const valid = () =>
      !closed.current &&
      (!spokenId || (speechReview.current.reviewId === spokenId && session.current?.activeId));
    const text = proposal?.text.trim();
    if (!text || proposal?.wordCheck || !valid()) return;
    void perform('commit', async () => {
      let result = t(`desktop.live.${action}Done`);
      if (action === 'remember') {
        await client.createMemoryEntry({
          type: 'user',
          title: text.slice(0, 60),
          content: text,
          certainty: 'confirmed',
          applicability: 'user',
        });
      } else {
        if (attempt.current?.text !== text || attempt.current.action !== action)
          attempt.current = { action, text, id: crypto.randomUUID() };
        const { id } = attempt.current;
        const { conversationId } = await client.mainConversation();
        if (!valid()) return;
        if (action === 'save') await client.recordNote(conversationId, text, id);
        else {
          if (running) {
            const main = await client.get(conversationId, 1);
            if (!valid()) return;
            if (
              !main.canSend ||
              ['queued', 'starting', 'running', 'awaiting_approval', 'unknown_outcome'].includes(
                main.status,
              )
            ) {
              setProposal({ kind: 'task', text });
              setNotice(t('desktop.live.mainBusy'));
              return;
            }
          }
          const receipt = await client.send(conversationId, text, id, { response: 'receipt' });
          if (receipt.steering) result = steeringStatus(receipt.steering);
          else if (!closed.current && proposal?.kind === 'task')
            agent.submitted(conversationId, receipt.messageId, text);
        }
        if (!closed.current) onRecorded();
      }
      if (closed.current) return;
      setProposal(null);
      attempt.current = null;
      setNotice(result);
    });
  }
  const voiceSwitch = (
    <div className="live-context live-voice-setting">
      <span>{t(collapsed ? 'desktop.live.voiceShort' : 'desktop.live.voiceEnabled')}</span>
      <UiSwitch
        size="sm"
        aria-label={t('desktop.live.voiceEnabled')}
        checked={voiceEnabled}
        onClick={() => {
          setVoiceEnabled(!voiceEnabled);
          try {
            localStorage.setItem(preferenceKey, voiceEnabled ? '0' : '1');
          } catch {
            setError(t('desktop.live.preferenceFailed'));
          }
        }}
      />
    </div>
  );
  return (
    <div
      className="speech-live-popup"
      hidden={parked}
      role="region"
      aria-label={t('desktop.live.title')}
      ref={panel}
      data-compact={collapsed}
      data-reviewing={finished && Boolean(proposal)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          collapse(true);
          anchor.current?.focus();
        }
      }}
    >
      {error && (
        <FeedbackToast blocking tone="danger" onDismiss={() => setError('')}>
          {error}
        </FeedbackToast>
      )}
      <div className="live-bar">
        <button
          className="live-status"
          type="button"
          aria-expanded={!collapsed}
          aria-label={t(collapsed ? 'desktop.live.expand' : 'desktop.live.collapse')}
          onClick={() => collapse(!collapsed)}
        >
          <Wave level={level} running={phase === 'talking'} />
          <strong>{running ? label : t('desktop.live.title')}</strong>
          {running ? <time>{clock}</time> : <small>{model}</small>}
        </button>
        {collapsed && running && voiceSwitch}
        {!running && (
          <IconButton
            icon="close"
            disabled={work === 'commit'}
            label={t('desktop.live.dismiss')}
            title={t('desktop.live.dismiss')}
            onClick={() => {
              onHide();
              anchor.current?.focus();
            }}
          />
        )}
      </div>
      {collapsed ? (
        <div className="live-current">
          {phase === 'standby'
            ? wakeHint
            : lines.length
              ? lines.slice(-2).map((line, index, arr) => (
                  <div
                    key={lines.length - arr.length + index}
                    className={'live-line ' + line.role}
                    data-current={index === arr.length - 1}
                  >
                    <span className="live-speaker">
                      {line.role === 'user' ? t('desktop.live.you') : 'GPT Live'}
                    </span>
                    <div className={'live-bubble ' + line.role}>
                      <div className="live-caption-window">
                        <span>{line.text.slice(-150)}</span>
                      </div>
                    </div>
                  </div>
                ))
              : phase === 'idle'
                ? t('desktop.live.idle')
                : finished
                  ? t('desktop.live.empty')
                  : listenHint}
          <button
            className="live-expand"
            type="button"
            aria-label={t('desktop.live.expand')}
            onClick={() => {
              follow.current = true;
              collapse(false);
            }}
          />
        </div>
      ) : (
        <>
          {lines.length > 0 && (
            <div
              className="live-transcript"
              ref={list}
              role="log"
              aria-label={t('desktop.live.transcript')}
              onScroll={(e) => {
                const el = e.currentTarget;
                follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 52;
              }}
            >
              {lines.map((line, index) => (
                <div key={index} className={'live-line ' + line.role}>
                  <span className="live-speaker">
                    {line.role === 'user' ? t('desktop.live.you') : 'GPT Live'}
                  </span>
                  {editing?.index === index ? (
                    <CaptionCorrection
                      text={editing.text}
                      original={line.text}
                      disabled={locked || (running && !active)}
                      onChange={(text) => setEditing({ index, text })}
                      cancel={() => setEditing(null)}
                      apply={applyCorrection}
                    />
                  ) : (
                    <>
                      {line.role === 'user' && (
                        <IconButton
                          icon="edit"
                          className="live-correct"
                          label={t('desktop.live.correct')}
                          disabled={locked || Boolean(editing) || (running && !active)}
                          onClick={() => {
                            follow.current = false;
                            setEditing({ index, text: line.text });
                          }}
                        />
                      )}
                      <p className={'live-bubble ' + line.role}>{line.text}</p>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
          {phase === 'idle' && <p>{t('desktop.live.intro')}</p>}
          {running && !lines.length && phase !== 'standby' && <p>{listenHint}</p>}
          {finished && !lines.length && <p>{t('desktop.live.empty')}</p>}
          <div className="live-context">
            <span>
              {work === 'context'
                ? t('desktop.live.contextPending')
                : included
                  ? t('desktop.live.contextCount', { count: contextCount })
                  : t('desktop.live.context')}
            </span>
            <UiSwitch
              size="sm"
              aria-label={t('desktop.live.context')}
              checked={included}
              disabled={Boolean(work) || (running && !active)}
              onClick={toggleContext}
            />
          </div>
          {voiceSwitch}
          {voiceEnabled && !proposal && <small>{t('desktop.live.voiceHelp')}</small>}
          {phase === 'idle' && notice && <small role="status">{notice}</small>}
          {phase === 'standby' ? (
            <div className="live-actions">
              <p>{wakeHint}</p>
              <IconButton
                icon="phone"
                label={t('desktop.live.resume')}
                onClick={() => {
                  session.current?.setMuted(false);
                  setMuted(false);
                  session.current?.wake();
                }}
              />
            </div>
          ) : (
            !finished && !proposal && <small>{t('desktop.live.charge')}</small>
          )}
          {phase === 'idle' && (
            <button
              type="button"
              className="pill primary"
              disabled={captureBusy}
              onClick={() => void start()}
            >
              {t('desktop.live.start')}
            </button>
          )}
        </>
      )}
      {collapsed && !running && voiceSwitch}
      {agent.task && (
        <div className="live-work-status" role="status">
          <span className="live-work-state" data-state={agent.task.progress.status}>
            {t(`desktop.live.work.${agent.task.progress.status}`)}
          </span>
          <span className="live-work-title" data-ui-tooltip={agent.task.text.slice(0, 240)}>
            {agent.task.text}
          </span>
          {agent.task.progress.toolCalls > 0 && (
            <small>{t('desktop.live.toolCount', { count: agent.task.progress.toolCalls })}</small>
          )}
        </div>
      )}
      {proposal && (running || finished) && (
        <LiveReview
          proposal={proposal}
          setProposal={(value) => {
            if (!value) dismissed.current = transcript.current[lastUserIndex(transcript.current)];
            changeProposal(value);
          }}
          selectWord={(alternative) => {
            const choice = chooseWord(proposal, transcript.current, alternative);
            changeProposal(choice.proposal);
            if (choice.lines === transcript.current) return;
            transcript.current = choice.lines;
            handledCue.current = lastUserIndex(choice.lines);
            setLines(choice.lines);
            if (session.current)
              void perform('context', async () => {
                await session.current?.refreshContext(true);
              });
          }}
          busy={locked || Boolean(editing)}
          inCall={running}
          voiceEnabled={voiceEnabled}
          confirm={confirm}
          onDraft={(text) => {
            onDraft(text);
            changeProposal(null);
            setNotice(t('desktop.live.drafted'));
          }}
        />
      )}
      {(finished || running) && (work || notice) && (
        <small role="status">{work ? t(`desktop.live.${work}Pending`) : notice}</small>
      )}
      {(running || finished) && !proposal && (
        <button
          type="button"
          className="live-handoff"
          disabled={locked || Boolean(editing) || phase === 'ending'}
          onClick={() => review(true)}
        >
          {t('desktop.live.handoff')}
        </button>
      )}
      {(running || (finished && !collapsed)) && (
        <div className="live-reply">
          <input
            aria-label={t('desktop.live.type')}
            placeholder={t(running ? 'desktop.live.inCallType' : 'desktop.live.type')}
            value={typed}
            disabled={locked || (running && !active)}
            maxLength={4000}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                reply();
              }
            }}
          />

          {running ? (
            <>
              {typed.trim() && (
                <IconButton
                  icon="arrow"
                  className="live-send-text"
                  label={t('desktop.live.reply')}
                  disabled={locked || !typed.trim()}
                  onClick={reply}
                />
              )}
              {collapsed && (
                <IconButton
                  icon="chat"
                  className="live-link-context"
                  label={
                    included
                      ? t('desktop.live.contextCount', { count: contextCount })
                      : t('desktop.live.context')
                  }
                  aria-pressed={included}
                  disabled={Boolean(work) || !active}
                  onClick={toggleContext}
                />
              )}
              <IconButton
                icon={muted ? 'mic-off' : 'mic'}
                className="live-mute"
                label={t(muted ? 'desktop.live.unmute' : 'desktop.live.mute')}
                aria-pressed={muted}
                disabled={!active}
                onClick={() => {
                  session.current?.setMuted(!muted);
                  setMuted(!muted);
                }}
              />
              <IconButton
                icon="phone"
                className="live-end"
                label={t('desktop.live.end')}
                disabled={phase === 'ending'}
                onClick={() => void end()}
              />
            </>
          ) : (
            <>
              <IconButton
                icon="mic"
                label={t('desktop.live.resume')}
                disabled={locked || captureBusy}
                onClick={() => void start()}
              />
              <IconButton
                icon="arrow"
                className="live-send-text"
                label={t('desktop.live.reply')}
                disabled={locked || !typed.trim()}
                onClick={reply}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
