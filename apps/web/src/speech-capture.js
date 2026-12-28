// One mono PCM16 packet every 200 ms. Flush the tail before acknowledging stop.
class SpeechCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pcm = new DataView(new ArrayBuffer(Math.round(sampleRate / 5) * 2));
    this.bytes = 0;
    this.closed = false;
    this.port.onmessage = () => {
      this.closed = true;
      this.flush();
      this.port.postMessage(null);
    };
  }
  flush() {
    if (this.bytes) this.port.postMessage(this.pcm.buffer.slice(0, this.bytes));
    this.bytes = 0;
  }
  process(inputs) {
    if (this.closed) return false;
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    for (const sample of samples) {
      this.pcm.setInt16(this.bytes, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
      this.bytes += 2;
      if (this.bytes === this.pcm.byteLength) this.flush();
    }
    return true;
  }
}
registerProcessor('speech-capture', SpeechCapture);
