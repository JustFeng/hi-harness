import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n/locale.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { sampleRate } from '@hi-harness/client-sdk/live-voice';
import { microphoneError, startSpeechCapture } from '../chat/speech-capture.js';

type Result = 'testMicLocal' | 'testMicOk' | 'testMicSilent' | 'testMicEmpty';

function MicrophoneTest() {
  const [status, setStatus] = useState<Result>('testMicLocal');
  const [error, setError] = useState<ReturnType<typeof microphoneError>>();
  const [running, setRunning] = useState(false);
  const [level, setLevel] = useState(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function test() {
    if (active.current) {
      active.current.abort();
      active.current = null;
      setRunning(false);
      setStatus('testMicLocal');
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setRunning(true);
    setError(undefined);
    setLevel(0);
    setStatus('testMicLocal');
    try {
      const capture = await startSpeechCapture(sampleRate, signal, true);
      if (signal.aborted) {
        capture.close();
        return;
      }
      signal.addEventListener('abort', () => capture.close(), { once: true });
      const until = performance.now() + 5000;
      let frames = false;
      let sound = false;
      while (!signal.aborted && performance.now() < until) {
        const bytes = await capture.read();
        if (signal.aborted) return;
        if (bytes.length >= 2) {
          frames = true;
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          let peak = 0;
          for (let i = 0; i + 1 < bytes.length; i += 2)
            peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
          sound ||= peak > 0;
          setLevel(Math.sqrt(peak / 32768));
          if (sound) setStatus('testMicOk');
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
      if (!signal.aborted && !sound) setStatus(frames ? 'testMicSilent' : 'testMicEmpty');
    } catch (reason) {
      if (!signal.aborted) setError(microphoneError(reason));
    } finally {
      controller.abort();
      if (active.current === controller) {
        active.current = null;
        setRunning(false);
      }
    }
  }

  return (
    <div className="settings-form-field">
      <span className="settings-key-heading">
        <button
          type="button"
          className="media-model-text-action"
          onClick={(event) => {
            if (event.isTrusted) void test();
          }}
        >
          {t(running ? 'desktop.live.testMicStop' : 'desktop.live.testMic')}
        </button>
        {running && <meter min={0} max={1} value={level} aria-label={t('desktop.live.testMic')} />}
      </span>
      <small role="status">{t(`desktop.live.${status}`)}</small>
      {error && (
        <FeedbackToast blocking tone="danger" onDismiss={() => setError(undefined)}>
          {t(error)}
        </FeedbackToast>
      )}
    </div>
  );
}

export function mountMicrophoneTest(element: HTMLElement) {
  const root = createRoot(element);
  root.render(<MicrophoneTest />);
  return { unmount: () => root.unmount() };
}
