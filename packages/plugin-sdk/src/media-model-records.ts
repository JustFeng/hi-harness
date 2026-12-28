import { ApplicationError } from '@hi-harness/contracts';
import { z } from 'zod';
import type { PluginHostContext } from './api.js';
import { deviceModelKind, deviceSpeech } from './device-speech.js';
import type { MediaKind } from './media-providers.js';
import { speechRecords } from './speech-settings-storage.js';

export const settings = z.strictObject({
  enabled: z.boolean(),
  language: z.enum(['default', 'auto', 'zh', 'en', 'zh+en', 'ja', 'ko']).default('default'),
  realtimeModel: z.string().trim().max(256).default(''),
  voice: z.string().trim().max(256).default(''),
  model: z.string().trim().min(1).max(256),
  baseUrl: z.url().refine((value) => {
    const url = URL.parse(value);
    return (
      url !== null &&
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  }),
});
const stored = settings.extend({
  models: z.array(z.string()).optional(),
  secretRef: z.uuid().optional(),
  verified: z.boolean().optional(),
});
const speechRecord = z.strictObject({
  enabled: z.boolean(),
  active: z.enum(['online', 'sherpa', 'macos']),
  online: z.array(stored).max(32),
  devices: z.array(deviceSpeech),
});
export type Profile = z.infer<typeof stored>;
type RecordValue = z.infer<typeof speechRecord>;
export const endpoint = (url: string) => url.replace(/\/+$/, '');

export type Row = RecordValue & {
  revision: number;
  configurationError?: 'invalid_speech_settings' | 'unreadable_speech_settings';
};
const extension = z.strictObject({
  onlineRevision: z.number().int().positive().nullable(),
  settings: speechRecord,
});
const developmentRecord = speechRecord.extend({
  online: z.array(z.unknown()).max(32),
});

function single(profile: Profile, revision: number): Row {
  return { enabled: profile.enabled, active: 'online', online: [profile], devices: [], revision };
}
function disabled(revision: number, primary?: Profile): Row {
  return {
    enabled: false,
    active: 'online',
    devices: [],
    online: primary ? [primary] : [],
    revision,
    configurationError: revision === 0 ? 'unreadable_speech_settings' : 'invalid_speech_settings',
  };
}

// The development build stored the provider category in active. Within online it
// put the last selection first, but disabled profiles and missing keys can precede
// the only usable selection. Break ties in the original order.
async function restoreSelection(api: PluginHostContext, value: RecordValue) {
  let best = -1;
  let selected: Profile | undefined;
  for (const profile of value.online) {
    const usable = profile.secretRef && (await api.secrets.read(profile.secretRef));
    const score = (usable ? 4 : 0) + (profile.enabled ? 2 : 0) + (profile.verified ? 1 : 0);
    if (score > best) {
      selected = profile;
      best = score;
    }
    if (best === 7) break;
  }
  if (!selected) return value;
  const others = value.online.filter((profile) => profile !== selected);
  const primary = value.active === 'online' ? { ...selected, enabled: value.enabled } : selected;
  return { ...value, online: [primary, ...others] };
}

export function mediaModelRecords(api: PluginHostContext, kind: MediaKind, speech: boolean) {
  const records = speech ? speechRecords(api.storage) : undefined;
  function valid(value: RecordValue) {
    return (
      value.devices.every((device) => deviceModelKind(device) === kind) &&
      (value.active === 'online'
        ? value.online.length > 0
        : value.devices.some((device) => device.provider === value.active))
    );
  }
  async function put(value: RecordValue, expectedRevision: number | null): Promise<Row> {
    if (records) {
      const [primary, ...online] = value.online;
      const revision = await records.save(
        expectedRevision,
        z.json().parse(primary ?? null),
        z
          .json()
          .parse({ active: value.active, enabled: value.enabled, devices: value.devices, online }),
      );
      return { ...value, revision };
    }
    // Other extensions and in-memory trials have no public speech record to migrate.
    const row = await api.storage.put({
      id: api.request.principalId,
      expectedRevision,
      value: z.json().parse(speech ? value : value.online[0]!),
    });
    return { ...value, revision: row.revision };
  }
  async function read(retryMigration = true): Promise<Row | null> {
    if (!records) {
      const row = await api.storage.get(api.request.principalId);
      if (!row) return null;
      if (speech && typeof row.value === 'object' && row.value && 'active' in row.value)
        return { ...speechRecord.parse(row.value), revision: row.revision };
      return single(stored.parse(row.value), row.revision);
    }
    const snapshot = await records.read();
    if (!snapshot) return disabled(0);
    const { original, extension: extra, revision } = snapshot;
    if (revision === null) return null;
    const profile = original ? stored.safeParse(original.value).data : undefined;
    if (original && !profile) {
      const legacy = developmentRecord.safeParse(original.value);
      if (!legacy.success) return disabled(revision);
      const online = legacy.data.online.flatMap((item) => {
        const parsed = stored.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      });
      const value = { ...legacy.data, online };
      if (!valid(value) || (legacy.data.online.length && !online.length)) return disabled(revision);
      const restored = await restoreSelection(api, value);
      try {
        return await put(restored, revision);
      } catch (error) {
        // Tool discovery and the settings view can race the same first read.
        if (retryMigration && error instanceof ApplicationError && error.code === 'conflict')
          return read(false);
        throw error;
      }
    }
    if (!extra) return profile ? single(profile, revision) : null;
    const parsed = extension.safeParse(extra.value);
    if (!parsed.success) return disabled(revision, profile);
    const { onlineRevision, settings: saved } = parsed.data;
    if (!profile && onlineRevision !== null) return disabled(revision);
    const online = profile
      ? [
          profile,
          ...saved.online.filter((other) => endpoint(other.baseUrl) !== endpoint(profile.baseUrl)),
        ]
      : saved.online;
    // A newer edit from 1.3.0 supersedes the selection, including a key removal.
    const merged =
      profile && original?.revision !== onlineRevision
        ? { ...saved, active: 'online' as const, enabled: profile.enabled, online }
        : { ...saved, online };
    return valid(merged) ? { ...merged, revision } : disabled(revision, profile);
  }
  return { read, put };
}
