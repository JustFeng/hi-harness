import { z } from 'zod';

export const sherpa = z.strictObject({
  provider: z.literal('sherpa'),
  model: z.enum(['sense-voice', 'zipformer', 'whisper-base', 'whisper-small', 'vits', 'kokoro']),
  path: z
    .string()
    .trim()
    .max(4096)
    .regex(/^(?:\/|[a-z]:[\\/])[^\0\r\n]+$/i),
});
const system = z.strictObject({
  provider: z.literal('macos'),
  model: z.enum(['dictation', 'transcription']),
  language: z.enum(['zh-CN', 'en-US']),
  translate: z.boolean(),
});
const voice = z.strictObject({
  provider: z.literal('macos'),
  model: z.literal('say'),
  voice: z.string().trim().min(1).max(128),
});

export const deviceSpeech = z.union([sherpa, sherpa.omit({ path: true }), system, voice]);
export type DeviceSpeech = z.infer<typeof deviceSpeech>;
export type DeviceProvider = DeviceSpeech['provider'];
export function deviceModelKind(config: DeviceSpeech) {
  return config.model === 'say' || config.model === 'vits' || config.model === 'kokoro'
    ? 'tts'
    : 'asr';
}
