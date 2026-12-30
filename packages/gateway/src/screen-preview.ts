import { ScreenPreviewSchema, type JsonValue, type ScreenPreview } from '@hi-harness/contracts';

type ImageFrame = Extract<ScreenPreview, { unchanged: false }>;

// One image per negotiated executor connection. A heartbeat extends only a live baseline.
export class ScreenPreviewReceiver {
  private highest = 0;
  private latest?: ScreenPreview;
  private image?: ImageFrame;
  private expiry?: ReturnType<typeof setTimeout>;

  clear() {
    clearTimeout(this.expiry);
    delete this.latest;
    delete this.image;
  }

  accept(value: unknown) {
    const parsed = ScreenPreviewSchema.safeParse(value);
    if (!parsed.success) return false;
    const frame = parsed.data;
    const now = Date.now();
    const remaining = frame.capturedAt + frame.ttlMs - now;
    if (frame.frameSeq <= this.highest || remaining <= 0 || frame.capturedAt > now + 1000)
      return false;
    if (frame.unchanged) {
      if (!this.image || !this.latest || this.latest.capturedAt + this.latest.ttlMs <= now)
        return false;
    } else {
      this.image = frame;
    }
    this.highest = frame.frameSeq;
    this.latest = frame;
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.clear(), remaining);
    return true;
  }

  read(afterSeq: JsonValue = 0): Record<string, JsonValue> {
    if (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0)
      return { ok: false, error: 'invalid_action' };
    const { latest, image } = this;
    if (!latest || !image || latest.capturedAt + latest.ttlMs <= Date.now())
      return { ok: false, error: 'preview_unavailable' };
    if (afterSeq >= latest.frameSeq) return { ok: false, error: 'no_new_frame' };
    // A new viewer needs the JPEG even if the latest update was a heartbeat.
    return afterSeq < image.frameSeq
      ? { ok: true, ...latest, unchanged: false, image: { ...image.image } }
      : { ok: true, ...latest };
  }
}
