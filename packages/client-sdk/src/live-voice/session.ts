import type { JsonValue } from '@hi-harness/contracts';
import { SpeechActivity, sampleRate } from './speech-activity.js';
import { SpeechTurns } from './speech-turns.js';
import type { VoiceProgress } from './speech-work.js';
import type { Caption, SpokenDecision, WordCheck } from './speech-discussion.js';

export interface LiveAudio {
  open(signal: AbortSignal): Promise<void>;
  read(): Promise<{ bytes: Uint8Array; playing: boolean; output: number }>;
  encode(bytes: Uint8Array): string;
  play(audio: string): void | Promise<void>;
  interrupt(): void;
  close(): void;
}

export interface LiveService {
  locale(): string;
  newId(): string;
  request<T>(path: string, body: JsonValue): Promise<T>;
}

export type CallPhase = 'checking' | 'starting' | 'talking' | 'pausing' | 'standby' | 'waking';
export type CallFailure = 'connectFailed' | 'interrupted';
type Exchange = {
  captions: Caption[];
  audio: string;
  busy: boolean;
  proposal?: string;
  decision?: SpokenDecision;
  wordCheck?: WordCheck;
};
export type LiveCallbacks = {
  captions(deltas: Caption[]): void;
  proposal(
    text: string | undefined,
    decision: SpokenDecision | undefined,
    wordCheck?: WordCheck,
  ): void;
  voice(): { enabled: boolean; reviewId?: string };
  progress(): VoiceProgress | undefined;
  history(): Caption[];
  phase(phase: CallPhase): void;
  level(value: number): void;
  stop(failure?: CallFailure): void;
};

// A single local microphone lifetime can span several provider connections.
// During standby only the local detector and a short pre-roll remain active.
export class LiveSpeechSession {
  private readonly abort = new AbortController();
  private readonly activity = new SpeechActivity();
  private readonly turns = new SpeechTurns();
  private timer?: ReturnType<typeof setTimeout>;
  private pending: Promise<void> = Promise.resolve();
  private transition: Promise<void> | undefined;
  private ending?: Promise<boolean>;
  private remoteId: string | undefined;
  private sequence = 0;
  private state: CallPhase = 'checking';
  private muted = false;
  private discardRead = false;
  private busy = false;
  private reported: VoiceProgress | undefined;
  private failedClose = false;
  private preRoll = new Uint8Array(0);
  private wakeRequested = false;

  constructor(
    private readonly callbacks: LiveCallbacks,
    private readonly audio: LiveAudio,
    private readonly service: LiveService,
  ) {}
  private enter(state: CallPhase) {
    this.state = state;
    if (!this.abort.signal.aborted) this.callbacks.phase(state);
  }
  get activeId() {
    return this.state === 'talking' ? this.remoteId : undefined;
  }
  get checkingMicrophone() {
    return this.state === 'checking';
  }
  setMuted(value: boolean) {
    if (this.muted === value) return;
    this.muted = value;
    this.activity.resetInput();
    this.discardRead = true;
    this.preRoll = new Uint8Array(0);
    this.wakeRequested = false;
  }
  async start() {
    await this.audio.open(this.abort.signal);
    if (this.abort.signal.aborted) {
      this.audio.close();
      return;
    }
    this.enter('starting');
    this.changeConnection(this.connect());
    this.pump();
  }
  private async connect() {
    this.sequence = 0;
    this.reported = undefined;
    this.wakeRequested = false;
    this.busy = false;
    this.remoteId = this.service.newId();
    await this.service.request('/live/start', {
      id: this.remoteId,
      locale: this.service.locale(),
      prior: this.callbacks.history(),
    });
    this.activity.wake();
    this.wakeRequested = false;
    this.enter('talking');
  }
  private async disconnect(discard = false) {
    const id = this.remoteId;
    if (!id) return;
    this.remoteId = undefined;
    this.failedClose = true;
    const result = await this.service.request<{ confirmed: boolean; captions: Caption[] }>(
      '/live/end',
      { id },
    );
    if (!discard) {
      const final = this.turns.receive(result.captions, '').captions;
      if (final.length) this.callbacks.captions(final);
    }
    if (!result.confirmed) throw new Error('live_close_unconfirmed');
    this.failedClose = false;
  }
  private async pause() {
    this.enter('pausing');
    await this.disconnect();
    this.turns.reset();
    this.activity.sleep();
    this.enter('standby');
  }
  private changeConnection(operation: Promise<void>) {
    this.transition = operation
      .catch(() => {
        if (!this.abort.signal.aborted)
          this.callbacks.stop(this.state === 'starting' ? 'connectFailed' : 'interrupted');
      })
      .finally(() => {
        this.transition = undefined;
      });
  }
  wake() {
    if (this.state !== 'standby' || this.transition || this.abort.signal.aborted) return;
    this.wakeRequested = false;
    this.enter('waking');
    this.changeConnection(this.connect());
  }
  // A new provider session seeds all selected messages before speech resumes.
  // Removing context also needs a new session to avoid retaining the previous input.
  async refreshContext(discard = false) {
    if (this.state === 'standby') return;
    if (this.state !== 'talking' || this.transition || this.abort.signal.aborted)
      throw new Error('live_not_ready');
    this.enter('waking');
    this.audio.interrupt();
    if (discard) {
      this.turns.reset();
      this.activity.resetInput();
      this.preRoll = new Uint8Array(0);
    }
    const restart = async () => {
      await this.pending;
      await this.disconnect(discard);
      if (!discard) this.turns.reset();
      if (!this.abort.signal.aborted) await this.connect();
    };
    const change = restart();
    this.changeConnection(change);
    await change;
  }
  private pump() {
    this.pending = this.exchange()
      .then(() => {
        if (!this.abort.signal.aborted) this.timer = setTimeout(() => this.pump(), 45);
      })
      .catch(() => {
        if (!this.abort.signal.aborted) this.callbacks.stop('interrupted');
      });
  }
  private async exchange() {
    const { bytes: raw, playing, output } = await this.audio.read();
    if (this.abort.signal.aborted) return;
    if (this.muted || this.discardRead) raw.fill(0);
    if (raw.length) this.discardRead = false;
    const { speaking, level, bytes } = this.activity.filter(raw);
    const interrupted = speaking && (playing || this.turns.hasQueuedAudio);
    if (speaking && !this.muted) {
      this.turns.callerSpeaking();
      this.audio.interrupt();
    }
    this.callbacks.level(Math.max(level, output > 0.003 ? Math.min(1, Math.sqrt(output * 6)) : 0));
    const next = this.activity.next(speaking, output > 0.003, this.busy);
    if (this.state !== 'talking') {
      if (speaking && !this.muted) this.wakeRequested = true;
      const keep = this.state === 'waking' || this.wakeRequested;
      this.buffer(bytes, keep);
      if (this.state === 'standby') {
        if (this.wakeRequested) this.wake();
        else if (next === 'stop') this.callbacks.stop();
      }
      return;
    }
    if (next === 'sleep' && !this.transition && !this.preRoll.length) {
      this.buffer(bytes, false);
      this.changeConnection(this.pause());
      return;
    }
    // 64,000 base64 characters allow one second of PCM16. Drain up to
    // 100 ms beyond the latest capture per exchange, even over slow links.
    const limit = sampleRate * 2;
    let frame = bytes;
    if (this.preRoll.length || bytes.length > limit) {
      this.buffer(bytes, true);
      frame = this.preRoll.subarray(0, Math.min(limit, bytes.length + limit / 10));
      this.preRoll = this.preRoll.subarray(frame.length);
    }
    const progress = this.callbacks.progress();
    const { enabled, reviewId } = this.callbacks.voice();
    const reply = await this.service.request<Exchange>('/live/exchange', {
      id: this.remoteId!,
      sequence: this.sequence++,
      audio: this.audio.encode(frame),
      ...(enabled &&
        !interrupted &&
        !this.muted && { voice: { speaking, playing, ...(reviewId && { reviewId }) } }),
      ...(progress && progress !== this.reported && { progress }),
    });
    if (this.state !== 'talking') return;
    const ready = this.turns.receive(reply.captions, reply.audio);
    if (ready.captions.length) {
      this.callbacks.captions(ready.captions);
      this.activity.touch();
    }
    if (this.abort.signal.aborted) return;
    this.reported = progress;
    if ((reply.proposal || reply.decision) && this.turns.heardCaller) {
      this.callbacks.proposal(
        reply.proposal,
        this.muted || reply.wordCheck ? undefined : reply.decision,
        reply.wordCheck,
      );
    }
    this.busy = reply.busy;
    for (const audio of ready.audio) {
      if (this.abort.signal.aborted || this.state !== 'talking') break;
      await this.audio.play(audio);
    }
  }
  private buffer(bytes: Uint8Array, keep: boolean) {
    if (!bytes.length) return;
    const pending = new Uint8Array(this.preRoll.length + bytes.length);
    pending.set(this.preRoll);
    pending.set(bytes, this.preRoll.length);
    if (keep && pending.length > sampleRate * 2 * 16) throw new Error('wake_buffer_full');
    this.preRoll = keep ? pending : pending.slice(-sampleRate);
  }
  end() {
    if (!this.ending) this.ending = this.finish();
    return this.ending;
  }
  private async finish() {
    clearTimeout(this.timer);
    this.abort.abort();
    this.audio.interrupt();
    this.audio.close();
    this.preRoll = new Uint8Array(0);
    this.callbacks.level(0);
    await this.pending;
    await this.transition;
    await this.disconnect();
    return !this.failedClose;
  }
}
