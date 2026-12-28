import type { JsonValue } from '@hi-harness/contracts';
import type { DeviceSpeech } from '@hi-harness/plugin-sdk/browser';
import { desktopBridge, windowsHost } from './desktop-bridge.js';
import { desktopIdentity } from './account-client.js';
import { t } from '../i18n/locale.js';

export async function requestDeviceSpeech(
  path: string,
  body: JsonValue,
  device?: DeviceSpeech,
): Promise<JsonValue> {
  // Windows can implement this same local protocol without changing plugin settings.
  const bridge = desktopBridge();
  if (windowsHost() || !bridge) throw new Error('speech_device_unsupported');
  const identity = desktopIdentity();
  const reply = await bridge.postMessage({
    method: 'deviceSpeech',
    path,
    body,
    ...(device && path.endsWith('/start') && { device }),
    identity,
  });
  if (identity !== desktopIdentity()) throw new Error('identity_changed');
  return reply as JsonValue;
}

export function deviceSpeechError(error: unknown, device?: DeviceSpeech) {
  const code = error instanceof Error ? error.message : error;
  switch (code) {
    case 'speech_device_unsupported':
      return t('desktop.speech.deviceUnsupported');
    case 'speech_requires_macos26':
      return t('desktop.speech.macVersion');
    case 'speech_translation_missing':
      return t('desktop.speech.translationMissing');
    case 'speech_sandbox_failed':
      return t('desktop.speech.sandboxFailed');
    case 'speech_resources_missing':
      if (device?.provider === 'macos' && 'language' in device)
        return t('desktop.speech.macLanguageUnavailable', {
          model: device.model === 'dictation' ? 'DictationTranscriber' : 'SpeechTranscriber',
          language: device.language,
        });
      return t('desktop.speech.deviceFailed');
    case 'speech_engine_missing':
      return t('desktop.speech.engineMissing');
    case 'speech_model_invalid':
      return t('desktop.speech.modelInvalid');
    case 'speech_vits_lexicon_required':
      return t('desktop.speech.vitsLexicon');
    case 'microphone_permission_denied':
    case 'microphone_unavailable':
      return t('desktop.speech.permissionFailed');
    default:
      return t('desktop.speech.deviceFailed');
  }
}
