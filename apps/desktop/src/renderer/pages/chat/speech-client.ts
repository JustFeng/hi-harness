import { useSyncExternalStore } from 'react';
import { client } from '../../host/chat-client.js';
import { desktopIdentity } from '../../host/account-client.js';
import type { JsonValue } from '@hi-harness/contracts';
import { requestDeviceSpeech } from '../../host/device-speech.js';
import type { DeviceSpeech } from '@hi-harness/plugin-sdk/browser';
const speechRequest = <T>(id: 'openai-asr' | 'openai-tts', path: string, body?: JsonValue) =>
  client.pluginRequest(id, body === undefined ? 'GET' : 'POST', path, body) as Promise<T>;
// Pin the transport for the entire operation, including cancellation and delayed chunks.
export function speechSession(id: 'openai-asr' | 'openai-tts', device?: DeviceSpeech) {
  return <T>(path: string, body: JsonValue): Promise<T> =>
    device
      ? (requestDeviceSpeech(path, body, device) as Promise<T>)
      : speechRequest<T>(id, path, body);
}
type Capabilities = {
  dictation: boolean;
  realtime: boolean;
  tts: boolean;
  inputDevice?: DeviceSpeech;
  outputDevice?: DeviceSpeech;
};
const empty: Capabilities = { dictation: false, realtime: false, tts: false };
let current = empty,
  owner: string | null = null,
  generation = 0,
  loaded = false;
const observers = new Set<() => void>();
function publish(value: Capabilities) {
  current = value;
  for (const observer of observers) observer();
}
async function refresh() {
  const revision = ++generation,
    identity = desktopIdentity();
  if (identity !== owner) {
    owner = identity;
    publish(empty);
  }
  try {
    const { items } = await client.plugins();
    const enabled = (id: string) =>
      items.some((item) => item.manifest.id === id && item.state === 'enabled');
    const [asr, tts] = await Promise.all([
      enabled('openai-asr')
        ? speechRequest<{ dictation: boolean; realtime: boolean; device?: DeviceSpeech }>(
            'openai-asr',
            '/capabilities',
          ).catch(() => empty)
        : empty,
      enabled('openai-tts')
        ? speechRequest<{ available: boolean; device?: DeviceSpeech }>(
            'openai-tts',
            '/capabilities',
          ).catch(() => ({
            available: false,
          }))
        : { available: false },
    ]);
    const inputDevice = 'device' in asr ? asr.device : undefined;
    const outputDevice = 'device' in tts ? tts.device : undefined;
    const providers = (
      inputDevice || outputDevice
        ? await requestDeviceSpeech('/providers', {}).catch(() => null)
        : null
    ) as { sherpa?: boolean; dictation?: boolean; voices?: boolean } | null;
    const canInput =
      !inputDevice ||
      (inputDevice.provider === 'sherpa' ? providers?.sherpa : providers?.dictation);
    const canOutput =
      !outputDevice || (outputDevice.provider === 'sherpa' ? providers?.sherpa : providers?.voices);
    if (revision === generation && identity === desktopIdentity())
      publish({
        dictation: !!canInput && asr.dictation,
        realtime: !!canInput && asr.realtime,
        tts: !!canOutput && tts.available,
        ...(canInput && inputDevice && { inputDevice }),
        ...(canOutput && outputDevice && { outputDevice }),
      });
  } catch {
    if (revision === generation) publish(empty);
  }
}
const snapshot = () => current;
function settingsChanged(event: Event) {
  // Do not start a session with the previous model while the new settings load.
  const kind = (event as CustomEvent).detail;
  if (kind === 'asr') {
    const { inputDevice: _, ...rest } = current;
    publish({ ...rest, dictation: false, realtime: false });
  } else if (kind === 'tts') {
    const { outputDevice: _, ...rest } = current;
    publish({ ...rest, tts: false });
  } else publish(empty);
  void refresh();
}
function subscribe(observer: () => void) {
  observers.add(observer);
  if (observers.size === 1) {
    window.addEventListener('focus', refresh);
    window.addEventListener('hh-speech-settings-changed', settingsChanged);
    window.addEventListener('hh-identity-changed', refresh);
  }
  if (!loaded || owner !== desktopIdentity()) {
    loaded = true;
    void refresh();
  }
  return () => {
    observers.delete(observer);
    if (!observers.size) {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('hh-speech-settings-changed', settingsChanged);
      window.removeEventListener('hh-identity-changed', refresh);
      loaded = false;
      generation++;
      current = empty;
    }
  };
}
export const useSpeechCapabilities = () => useSyncExternalStore(subscribe, snapshot, () => empty);
