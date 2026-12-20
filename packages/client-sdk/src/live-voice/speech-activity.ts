// Mono, signed little-endian PCM16 at 24 kHz. Use short windows so a click or
// the silence at the end of a capture block does not determine the whole block.
export const sampleRate = 24000;
export const idleMs = 30000;
export const standbyMs = 120000;

export class SpeechActivity {
  private noise = 0.002;
  private voicedSamples = 0;
  private lastActivity = performance.now();
  private sleepingSince: number | null = null;

  // Delay the microphone by 80 ms so the first syllable survives the 60 ms
  // decision window. Preserve the media clock by sending silence between turns.
  private readonly lookback = new Uint8Array(sampleRate * 2 * 0.08);
  private tailSamples = 0;
  resetInput() {
    this.lookback.fill(0);
    this.tailSamples = 0;
    this.voicedSamples = 0;
  }
  filter(raw: Uint8Array) {
    if (!raw.length) return { bytes: raw, level: 0, speaking: false };
    const delayed = new Uint8Array(this.lookback.length + raw.length);
    delayed.set(this.lookback);
    delayed.set(raw, this.lookback.length);
    this.lookback.set(delayed.subarray(raw.length));
    const bytes = delayed.subarray(0, raw.length);
    let level = 0,
      speaking = false;
    for (let offset = 0; offset < raw.length; offset += 960) {
      const segment = raw.subarray(offset, offset + 960);
      const detection = this.detect(segment);
      if (detection.speaking) {
        this.tailSamples = sampleRate * 0.32;
        speaking = true;
      }
      if (this.tailSamples <= 0) bytes.fill(0, offset, offset + segment.length);
      else {
        level = Math.max(level, detection.level);
        this.tailSamples -= segment.length / 2;
      }
    }
    return { bytes, level, speaking };
  }

  detect(bytes: Uint8Array) {
    const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let level = 0,
      speaking = false;
    for (let offset = 0; offset + 1 < bytes.length; offset += 960) {
      const end = Math.min(offset + 960, bytes.length);
      let energy = 0,
        changes = 0,
        last = 0;
      for (let i = offset; i + 1 < end; i += 2) {
        const value = pcm.getInt16(i, true) / 32768;
        if (value * last < 0) changes++;
        energy += value * value;
        last = value;
      }
      const count = (end - offset) / 2;
      const rms = Math.sqrt(energy / count);
      const voice =
        rms > Math.max(0.007, this.noise * 3.5) && changes / count < 0.38 && changes > 0;
      if (voice) {
        this.voicedSamples += count;
        level = Math.max(level, Math.min(1, Math.sqrt(rms * 7)));
        if (this.voicedSamples >= sampleRate * 0.06) speaking = true;
      } else {
        this.voicedSamples = 0;
        this.noise += 0.07 * (Math.min(0.02, rms) - this.noise);
      }
    }
    return { level, speaking };
  }
  touch(now = performance.now()) {
    this.lastActivity = now;
  }
  sleep(now = performance.now()) {
    this.sleepingSince = now;
    this.voicedSamples = 0;
  }
  wake(now = performance.now()) {
    this.sleepingSince = null;
    this.touch(now);
  }
  next(speaking: boolean, playing: boolean, busy: boolean, now = performance.now()) {
    if (this.sleepingSince !== null) {
      if (speaking) return 'wake';
      return now - this.sleepingSince >= standbyMs ? 'stop' : 'wait';
    }
    if (speaking || playing || busy) this.touch(now);
    return now - this.lastActivity >= idleMs ? 'sleep' : 'wait';
  }
}
