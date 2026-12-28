import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import {
  runtimeSpeechAudio,
  speechOutput,
  speechSegments,
  type SpeechClient,
} from '@hi-harness/client-sdk';
import { readPreference, writePreference } from '../../storage/profiles';
import { Speech } from './speech-context';
import { useLocale } from '../../i18n/locale';

interface Playback {
  speechId(): string;
  speak(id: string, text: string, locale: string): Promise<boolean>;
  play(id: string, audio: string): Promise<boolean>;
  stopPlayback(id: string): Promise<void>;
}
const playback = requireOptionalNativeModule<Playback>('HhDictation');
export function SpeechProvider({
  client,
  profileId,
  scope,
  children,
}: {
  client: SpeechClient | null;
  profileId: string | undefined;
  scope: string | undefined;
  children: ReactNode;
}) {
  const { t, language } = useLocale();
  const key = 'speech.source.' + (profileId ?? 'offline');
  const [enabled, setEnabled] = useState(() => readPreference(key) === 'runtime');
  const runtime = enabled ? client : undefined;
  function selectRuntime(value: boolean) {
    writePreference(key, value ? 'runtime' : 'device');
    setEnabled(readPreference(key) === 'runtime');
  }
  const active = useRef<{ controller: AbortController; id: string } | null>(null);
  const [playing, setPlaying] = useState<string>();
  const stop = useCallback(() => {
    const session = active.current;
    if (!session) return;
    active.current = null;
    setPlaying(undefined);
    session.controller.abort();
    void playback?.stopPlayback(session.id).catch(() => console.warn('Unable to stop playback'));
  }, []);
  useLayoutEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state !== 'active') stop();
    });
    return () => {
      listener.remove();
      stop();
    };
  }, [scope, runtime, stop]);

  async function toggle(key: string, text: string) {
    stop();
    if (playing === key || !playback) return;
    const session = { controller: new AbortController(), id: playback.speechId() };
    active.current = session;
    setPlaying(key);
    try {
      if (runtime === null) throw new Error('Disconnected');
      if (runtime) await speechOutput(runtime);
      for (const part of speechSegments(text)) {
        if (active.current !== session) return;
        session.id = playback.speechId();
        const audio = runtime
          ? await runtimeSpeechAudio(runtime, session.id, part, session.controller.signal)
          : null;
        if (active.current !== session) return;
        const ok =
          audio === null
            ? await playback.speak(session.id, part, language === 'zh-CN' ? 'zh-CN' : 'en-US')
            : await playback.play(session.id, audio);
        if (!ok) throw new Error('Playback failed');
      }
    } catch {
      if (active.current === session)
        Alert.alert(
          t('chat.speak'),
          t(runtime === undefined ? 'chat.speech.deviceError' : 'chat.speech.runtimeError'),
        );
    } finally {
      if (active.current === session) {
        active.current = null;
        setPlaying(undefined);
      }
    }
  }
  return (
    <Speech.Provider value={playback ? { runtime, selectRuntime, playing, toggle, stop } : null}>
      {children}
    </Speech.Provider>
  );
}
