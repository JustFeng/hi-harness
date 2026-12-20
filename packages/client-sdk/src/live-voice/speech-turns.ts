import type { Caption } from './speech-discussion.js';

// Only the caller can interrupt the short queue. Capture and the provider's
// media clock continue to run while we wait to play an early answer.
const pauseMs = 1000;
const transcriptLagMs = 4000;
export class SpeechTurns {
  private lastVoice = -Infinity;
  private queued: { audio: string[]; captions: Caption[] } = { audio: [], captions: [] };

  reset() {
    this.lastVoice = -Infinity;
    this.queued = { audio: [], captions: [] };
  }

  callerSpeaking(now = performance.now()) {
    this.lastVoice = now;
    this.queued = { audio: [], captions: [] };
  }

  get heardCaller() {
    return Number.isFinite(this.lastVoice);
  }
  get hasQueuedAudio() {
    return this.queued.audio.length > 0;
  }

  receive(captions: Caption[], audio: string, now = performance.now()) {
    const quiet = now - this.lastVoice;
    const incoming: Caption[] = [];
    for (const caption of captions) {
      if (caption.role === 'user') {
        // Breaths and hallucinations also produce transcript events. The
        // local detector must have seen speech, allowing for network delay.
        if (quiet <= transcriptLagMs) incoming.push(caption);
      } else if (this.heardCaller) this.queued.captions.push(caption);
    }
    if (this.heardCaller && audio) this.queued.audio.push(audio);
    if (quiet < pauseMs) return { captions: incoming, audio: [] };
    const ready = this.queued;
    this.queued = { audio: [], captions: [] };
    return { captions: [...incoming, ...ready.captions], audio: ready.audio };
  }
}
