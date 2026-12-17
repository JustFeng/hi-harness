import { desktopLanguage } from '../../i18n/locale.js';
import {
  audioBase64,
  audioBytes,
  startSpeechCapture,
  type SpeechCapture,
} from './speech-capture.js';
import { speechRequest } from './speech-client.js';
import { SpeechActivity, sampleRate } from './speech-activity.js';
import type { VoiceProgress } from './speech-work.js';
import type { Caption, SpokenDecision } from './speech-discussion.js';

export type CallPhase = 'checking' | 'starting' | 'talking' | 'pausing' | 'standby' | 'waking';
export type CallFailure = 'connectFailed' | 'interrupted';
type Exchange = {
  captions: Caption[];
  audio: string;
  busy: boolean;
  proposal?: string;
  decision?: SpokenDecision;
};
type Callbacks = {
  captions(deltas: Caption[]): void;
  proposal(text: string | undefined, decision: SpokenDecision | undefined): void;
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
  private readonly playback = new AudioContext();
  private readonly meter = this.playback.createAnalyser();
  private readonly samples = new Float32Array(1024);
  private readonly activity = new SpeechActivity();
  private playAt = 0;
  private capture?: SpeechCapture;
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

  constructor(private readonly callbacks: Callbacks) {
    this.meter.fftSize = this.samples.length;
    this.meter.connect(this.playback.destination);
  }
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
    await this.playback.resume();
    if (this.abort.signal.aborted) return;
    const capture = await startSpeechCapture(sampleRate, this.abort.signal, true);
    if (this.abort.signal.aborted) {
      capture.close();
      return;
    }
    this.capture = capture;
    this.enter('starting');
    this.changeConnection(this.connect());
    this.pump();
  }
  private async connect() {
    this.sequence = 0;
    this.reported = undefined;
    this.wakeRequested = false;
    this.busy = false;
    this.remoteId = crypto.randomUUID();
    await speechRequest('openai-live', '/live/start', {
      id: this.remoteId,
      locale: desktopLanguage(),
      prior: this.callbacks.history(),
    });
    this.activity.wake();
    this.wakeRequested = false;
    this.enter('talking');
  }
  private async disconnect() {
    const id = this.remoteId;
    if (!id) return;
    this.remoteId = undefined;
    this.failedClose = true;
    const result = await speechRequest<{ confirmed: boolean; captions: Caption[] }>(
      'openai-live',
      '/live/end',
      { id },
    );
    if (result.captions.length) this.callbacks.captions(result.captions);
    if (!result.confirmed) throw new Error('live_close_unconfirmed');
    this.failedClose = false;
  }
  private async pause() {
    this.enter('pausing');
    await this.disconnect();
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
  async refreshContext() {
    if (this.state === 'standby') return;
    if (this.state !== 'talking' || this.transition || this.abort.signal.aborted)
      throw new Error('live_not_ready');
    this.enter('waking');
    const restart = async () => {
      await this.pending;
      await this.disconnect();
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
    const raw = await this.capture!.read();
    if (this.abort.signal.aborted) return;
    if (this.muted || this.discardRead) raw.fill(0);
    if (raw.length) this.discardRead = false;
    const { speaking, level, bytes } = this.activity.filter(raw);
    this.meter.getFloatTimeDomainData(this.samples);
    let energy = 0;
    for (const sample of this.samples) energy += sample * sample;
    const output = Math.sqrt(energy / this.samples.length);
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
    let frame = bytes;
    if (this.preRoll.length) {
      this.buffer(bytes, true);
      frame = this.preRoll.subarray(0, 7200);
      this.preRoll = this.preRoll.subarray(frame.length);
    }
    const progress = this.callbacks.progress();
    const { enabled, reviewId } = this.callbacks.voice();
    const playing = this.playAt > 0 && this.playAt + 0.12 > this.playback.currentTime;
    const reply = await speechRequest<Exchange>('openai-live', '/live/exchange', {
      id: this.remoteId!,
      sequence: this.sequence++,
      audio: audioBase64(frame),
      ...(enabled &&
        !this.muted && { voice: { speaking, playing, ...(reviewId && { reviewId }) } }),
      ...(progress && progress !== this.reported && { progress }),
    });
    if (reply.captions.length) {
      this.callbacks.captions(reply.captions);
      this.activity.touch();
    }
    this.reported = progress;
    if (
      (reply.proposal || reply.decision) &&
      !this.abort.signal.aborted &&
      this.state === 'talking'
    ) {
      this.callbacks.proposal(reply.proposal, this.muted ? undefined : reply.decision);
    }
    this.busy = reply.busy;
    if (reply.audio && !this.abort.signal.aborted) this.play(reply.audio);
  }
  private buffer(bytes: Uint8Array, keep: boolean) {
    if (!bytes.length) return;
    const pending = new Uint8Array(this.preRoll.length + bytes.length);
    pending.set(this.preRoll);
    pending.set(bytes, this.preRoll.length);
    if (keep && pending.length > sampleRate * 2 * 16) throw new Error('wake_buffer_full');
    this.preRoll = keep ? pending : pending.slice(-sampleRate);
  }
  private play(audio: string) {
    const data = audioBytes(audio);
    const pcm = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const context = this.playback;
    const buffer = context.createBuffer(1, data.length / 2, sampleRate);
    const output = buffer.getChannelData(0);
    for (let i = 0; i < output.length; i++) output[i] = pcm.getInt16(i * 2, true) / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.meter);
    if (this.playAt > context.currentTime + 2) throw new Error('playback_backlog');
    this.playAt = Math.max(this.playAt, context.currentTime + 0.025);
    source.start(this.playAt);
    this.playAt += buffer.duration;
  }
  end() {
    if (!this.ending) this.ending = this.finish();
    return this.ending;
  }
  private async finish() {
    clearTimeout(this.timer);
    this.abort.abort();
    this.capture?.close();
    this.preRoll = new Uint8Array(0);
    this.callbacks.level(0);
    void this.playback.close();
    await this.pending;
    await this.transition;
    await this.disconnect();
    return !this.failedClose;
  }
}
