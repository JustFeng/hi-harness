import type { ScreenPreview } from '@hi-harness/contracts';

type Message = Record<string, unknown>;

export interface PreviewChannel {
  send(frame: ScreenPreview): Promise<boolean>;
  end(): void;
}

export interface ExecutorOptions {
  adapter: string;
  platform: string;
  name: string;
  onRequest(action: Message, signal: AbortSignal): Promise<Message>;
  onReady?(): void;
  onPreviewReady?(channel: PreviewChannel): void;
  onClose(): void;
}

export function createExecutorReceiver(
  options: Pick<ExecutorOptions, 'onRequest' | 'onReady' | 'onClose' | 'onPreviewReady'>,
  send: (frame: Message) => void,
) {
  let current: { id: string; controller: AbortController } | undefined;
  let ready = false;
  let closed = false;
  let preview:
    | { seq: number; resolve(accepted: boolean): void; timeout: ReturnType<typeof setTimeout> }
    | undefined;
  function finishPreview(accepted: boolean) {
    if (!preview) return;
    clearTimeout(preview.timeout);
    preview.resolve(accepted);
    preview = undefined;
  }
  function close() {
    if (closed) return;
    closed = true;
    current?.controller.abort();
    finishPreview(false);
    options.onClose();
  }
  return {
    close,
    message(frame: unknown) {
      if (closed) return;
      if (!frame || typeof frame !== 'object') return close();
      const { version, id, type, action, cancel } = frame as Message;
      if (version !== 1) return close();
      if (!ready) {
        if (type !== 'ready') return close();
        ready = true;
        if ((frame as Message).preview === true) {
          // Express capture time in the receiver's clock. Handshake transit time
          // shortens freshness conservatively. Never restart the TTL on arrival.
          const clock = (frame as Message).previewClock;
          const offset =
            typeof clock === 'number' && Number.isSafeInteger(clock) ? clock - Date.now() : 0;
          options.onPreviewReady?.({
            send(update) {
              if (closed || preview) return Promise.resolve(false);
              return new Promise<boolean>((resolve) => {
                const timeout = setTimeout(() => finishPreview(false), update.ttlMs);
                preview = { seq: update.frameSeq, resolve, timeout };
                send({
                  version,
                  type: 'preview',
                  update: offset ? { ...update, capturedAt: update.capturedAt + offset } : update,
                });
              });
            },
            end() {
              finishPreview(false);
              if (!closed) send({ version, type: 'previewEnd' });
            },
          });
        }
        return options.onReady?.();
      }
      if (type === 'previewAck' && options.onPreviewReady) {
        const { frameSeq, accepted } = frame as Message;
        if (preview && preview.seq === frameSeq) finishPreview(accepted === true);
        return;
      }
      if (typeof cancel === 'string') {
        if (current?.id === cancel) {
          current.controller.abort();
          current = undefined;
        }
        return;
      }
      if (
        current ||
        typeof id !== 'string' ||
        !action ||
        typeof action !== 'object' ||
        Array.isArray(action)
      )
        return close();
      const controller = new AbortController();
      current = { id, controller };
      void options
        .onRequest(action as Message, controller.signal)
        .catch(() => ({ ok: false, error: 'device_action_failed' }))
        .then((result) => {
          if (controller.signal.aborted) return;
          current = undefined;
          send({ version, id, result });
        })
        .catch(close);
    },
  };
}
