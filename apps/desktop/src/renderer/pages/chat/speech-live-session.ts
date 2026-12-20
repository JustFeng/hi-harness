import { desktopLanguage } from '../../i18n/locale.js';
import {
  audioBase64,
  audioBytes,
  startSpeechCapture,
  type SpeechCapture,
} from './speech-capture.js';
import { speechRequest } from './speech-client.js';
import {
  LiveSpeechSession as SharedSession,
  sampleRate,
  type LiveAudio,
  type LiveCallbacks,
} from '@hi-harness/client-sdk/live-voice';
export type { CallFailure, CallPhase } from '@hi-harness/client-sdk/live-voice';

class DesktopAudio implements LiveAudio {
  private readonly playback = new AudioContext();
  private readonly meter = this.playback.createAnalyser();
  private readonly samples = new Float32Array(1024);
  private readonly sources = new Set<AudioBufferSourceNode>();
  private playAt = 0;
  private capture?: SpeechCapture;
  constructor() {
    this.meter.fftSize = this.samples.length;
    this.meter.connect(this.playback.destination);
  }
  async open(signal: AbortSignal) {
    await this.playback.resume();
    if (signal.aborted) return;
    this.capture = await startSpeechCapture(sampleRate, signal, true);
  }
  async read() {
    const bytes = await this.capture!.read();
    const playing = this.playAt > 0 && this.playAt + 0.12 > this.playback.currentTime;
    this.meter.getFloatTimeDomainData(this.samples);
    let energy = 0;
    for (const sample of this.samples) energy += sample * sample;
    const output = Math.sqrt(energy / this.samples.length);
    return { bytes, playing, output };
  }
  encode = audioBase64;
  interrupt() {
    for (const source of this.sources) source.stop();
    this.sources.clear();
    this.playAt = 0;
  }
  play(audio: string) {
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
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
    this.playAt += buffer.duration;
  }
  close() {
    this.capture?.close();
    if (this.playback.state !== 'closed') void this.playback.close();
  }
}

export class LiveSpeechSession extends SharedSession {
  constructor(callbacks: LiveCallbacks) {
    super(callbacks, new DesktopAudio(), {
      newId: () => crypto.randomUUID(),
      locale: desktopLanguage,
      request: (path, body) => speechRequest('openai-live', path, body),
    });
  }
}
