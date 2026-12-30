import {
  ScreenPreviewSchema,
  ScreenVideoPreviewSchema,
  type ScreenVideoCodec,
  type ScreenVideoPreview,
  type JsonValue,
  type ScreenPreview,
} from '@hi-harness/contracts';

type ImageFrame = Extract<ScreenPreview, { unchanged: false }>;

// One image per negotiated executor connection. A heartbeat extends only a live baseline.
export class ScreenPreviewReceiver {
  private highest = 0;
  private latest?: ScreenPreview | ScreenVideoPreview;
  private image?: ImageFrame | ScreenVideoPreview;
  private requested: ScreenVideoCodec | undefined;
  private previous = 0;
  private expiry?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly select?: (codec: ScreenVideoCodec | undefined, forceKeyFrame: boolean) => void,
  ) {}

  clear() {
    clearTimeout(this.expiry);
    delete this.latest;
    delete this.image;
  }

  accept(value: unknown) {
    const parsed =
      value && typeof value === 'object' && 'video' in value
        ? ScreenVideoPreviewSchema.safeParse(value)
        : ScreenPreviewSchema.safeParse(value);
    if (!parsed.success) return false;
    const frame = parsed.data;
    const now = Date.now();
    const remaining = frame.capturedAt + frame.ttlMs - now;
    if (frame.frameSeq <= this.highest || remaining <= 0 || frame.capturedAt > now + 1000)
      return false;
    if (frame.unchanged) {
      if (!this.image || !this.latest || this.latest.capturedAt + this.latest.ttlMs <= now)
        return false;
      // NV12 may have trimmed an odd edge. A heartbeat describes the last encoded surface.
      if ('video' in this.image) {
        frame.width = this.image.width;
        frame.height = this.image.height;
      }
    } else {
      if ('video' in frame) {
        if (!this.select || frame.video.codec !== this.requested) return false;
        if (
          !frame.video.keyFrame &&
          (!this.image ||
            !('video' in this.image) ||
            this.image.video.codec !== frame.video.codec ||
            !this.latest ||
            this.latest.capturedAt + this.latest.ttlMs <= now)
        )
          return false;
      }
      this.previous = this.image?.frameSeq ?? 0;
      this.image = frame;
    }
    this.highest = frame.frameSeq;
    this.latest = frame;
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.clear(), remaining);
    return true;
  }

  read(afterSeq: JsonValue = 0, codec?: JsonValue): Record<string, JsonValue> {
    if (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0)
      return { ok: false, error: 'invalid_action' };
    const requested =
      codec === 'hevc' || codec === 'h265' ? 'hevc' : codec === 'h264' ? 'h264' : undefined;
    if (this.select && requested !== this.requested) {
      this.requested = requested;
      this.select(requested, true);
    }
    const { latest, image } = this;
    if (!latest || !image || latest.capturedAt + latest.ttlMs <= Date.now())
      return { ok: false, error: 'preview_unavailable' };
    if (afterSeq >= latest.frameSeq) return { ok: false, error: 'no_new_frame' };
    if ('video' in image) {
      if (image.video.codec !== requested) return { ok: false, error: 'preview_unavailable' };
      if (afterSeq < image.frameSeq && !image.video.keyFrame && afterSeq < this.previous) {
        // A polling reader that missed a reference must resume with parameter sets.
        this.select?.(requested, true);
        return { ok: false, error: 'preview_unavailable' };
      }
      return afterSeq < image.frameSeq
        ? { ok: true, ...latest, unchanged: false, video: { ...image.video } }
        : { ok: true, ...latest };
    }
    // A new viewer needs the JPEG even if the latest update was a heartbeat.
    return afterSeq < image.frameSeq
      ? { ok: true, ...latest, unchanged: false, image: { ...image.image } }
      : { ok: true, ...latest };
  }
}
