import { deviceModelKind, deviceSpeech, sherpa } from './device-speech.js';
import { speechLanguages, speechModels } from './speech-protocol.js';
import { mediaServices, type MediaKind } from './media-providers.js';
import { readMediaResponse } from './media-response.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApplicationError } from '@hi-harness/contracts';
import type { PluginHostContext } from './api.js';

import {
  endpoint,
  mediaModelRecords,
  settings,
  type Profile,
  type Row,
} from './media-model-records.js';

const update = settings.extend({
  expectedRevision: z.number().int().positive().nullable(),
  apiKey: z
    .string()
    .trim()
    .regex(/^[!-~]+$/)
    .max(16384)
    .nullable()
    .optional(),
});
const deviceUpdate = z.strictObject({
  expectedRevision: update.shape.expectedRevision,
  enabled: z.boolean(),
  device: deviceSpeech,
});
// The original development schema kept a local path. Read it for migration, but
// never use a path received from a client to locate weights on the Runtime host.
const speechUpdate = z.union([
  deviceUpdate,
  deviceUpdate
    .omit({ device: true })
    .extend({ runtimeModel: sherpa.shape.model })
    .transform(({ runtimeModel, ...rest }) => ({
      ...rest,
      device: { provider: 'sherpa' as const, model: runtimeModel },
    })),
]);
export interface MediaModelSettingsOptions {
  /** Offer device execution only when the desktop supplies an offline adapter. */
  deviceSpeech?: boolean;
  /** Return undefined to use the standard discovery implementation for this endpoint. */
  discoverModels?(input: {
    baseUrl: string;
    apiKey: string;
    kind: MediaKind;
    signal: AbortSignal;
  }): Promise<readonly string[] | undefined>;
}
export function registerMediaModelSettings(
  api: PluginHostContext,
  mediaModel: RegExp,
  kind: MediaKind,
  options: MediaModelSettingsOptions = {},
) {
  const speech = kind !== 'image' && options.deviceSpeech === true;
  const local = speech && api.localSpeech?.supported ? api.localSpeech : undefined;
  if (speech) {
    api.http.register({
      method: 'GET',
      path: '/resources',
      async handle() {
        return { body: { supported: !!local } };
      },
    });
    for (const action of ['status', 'install'])
      api.http.register({
        method: 'POST',
        path: '/resources/' + action,
        async handle({ body }) {
          const input = sherpa.pick({ model: true }).safeParse(body);
          if (
            !input.success ||
            deviceModelKind({ provider: 'sherpa', model: input.data.model }) !== kind
          )
            throw new ApplicationError('invalid_request', 'Invalid speech resource');
          return {
            body: local
              ? await local.resources(input.data.model, action === 'install')
              : { state: 'unavailable' },
          };
        },
      });
  }
  function selection(saved: Row | null) {
    return speech && saved?.enabled && saved.active !== 'online'
      ? saved.devices.find((item) => item.provider === saved.active)
      : undefined;
  }
  const recordId = () => api.request.principalId;

  let cancelSpeech: ((owner: string) => void) | undefined;
  const { read, put } = mediaModelRecords(api, kind, speech);
  function profileFor(row: Row | null, baseUrl: string) {
    return row?.online.find((item) => endpoint(item.baseUrl) === endpoint(baseUrl));
  }
  async function profileView(row: Profile) {
    const { secretRef, models, ...config } = row;
    const hasApiKey = Boolean(secretRef && (await api.secrets.read(secretRef)));
    return {
      ...config,
      ...(hasApiKey && models && { models }),
      verified: hasApiKey && config.verified === true,
      hasApiKey,
    };
  }
  async function view(row: Row) {
    const profiles = await Promise.all(row.online.map(profileView));
    const online = profiles[0] ?? { baseUrl: '', model: '', hasApiKey: false, verified: false };
    return {
      ...online,
      enabled: row.enabled,
      revision: row.revision,
      ...(row.configurationError && { configurationError: row.configurationError }),
      ...(speech && { profiles, devices: row.devices, active: row.active }),
    };
  }
  const discovery = z.strictObject({
    baseUrl: settings.shape.baseUrl,
    apiKey: update.shape.apiKey.unwrap().unwrap().optional(),
  });
  async function discover(
    baseUrl: string,
    apiKey: string | undefined,
    previous: Profile | undefined,
  ) {
    let key = apiKey;
    if (
      !key &&
      previous?.secretRef &&
      baseUrl.replace(/\/+$/, '') === previous.baseUrl.replace(/\/+$/, '')
    )
      key = (await api.secrets.read(previous.secretRef)) ?? undefined;
    if (!key) throw new ApplicationError('invalid_request', 'Enter an API key');
    if (options.discoverModels) {
      const ids = await options.discoverModels({
        baseUrl,
        apiKey: key,
        kind,
        signal: AbortSignal.any([api.signal, AbortSignal.timeout(12000)]),
      });
      if (ids !== undefined) return [...new Set(z.array(settings.shape.model).parse(ids))].sort();
    }
    if (kind !== 'image') {
      const catalog = speechModels(baseUrl, kind);
      if (catalog) return catalog;
    }
    const base = baseUrl.replace(/\/+$/, '');
    const host = new URL(base).hostname;
    const routerImages = host === 'openrouter.ai' && kind === 'image';
    const signal = AbortSignal.any([api.signal, AbortSignal.timeout(12000)]);
    // OpenRouter's catalog is public. Authenticate before presenting models.
    if (routerImages) {
      const check = await fetch(base + '/key', {
        headers: { authorization: 'Bearer ' + key },
        redirect: 'error',
        signal,
      });
      await check.body?.cancel();
      if (!check.ok) throw new ApplicationError('forbidden', 'OpenRouter key verification failed');
    }
    const response = await fetch(base + (routerImages ? '/images/models' : '/models'), {
      headers: { authorization: 'Bearer ' + key },
      redirect: 'error',
      signal: AbortSignal.any([api.signal, AbortSignal.timeout(12000)]),
    }).catch(() => {
      throw new ApplicationError('unavailable', 'Model service unreachable');
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ApplicationError(
        response.status === 401 || response.status === 403 ? 'forbidden' : 'unavailable',
        'Model discovery failed',
      );
    }
    const bytes = await readMediaResponse(response, 2 * 1024 * 1024);
    let catalog;
    try {
      catalog = z
        .object({ data: z.array(z.object({ id: z.string() })) })
        .parse(JSON.parse(bytes.toString('utf8')));
    } catch {
      throw new ApplicationError('unavailable', 'Invalid model catalog');
    }
    const official = mediaServices(kind).some((service) => new URL(service.url).hostname === host);
    const ids = catalog.data
      .map((item) => item.id)
      .filter((id) => settings.shape.model.safeParse(id).success);
    if (routerImages) return [...new Set(ids)].sort();
    const matching = ids.filter((id) =>
      host === 'api.openai.com' && kind !== 'image'
        ? (kind === 'asr'
            ? /^gpt-(?:transcribe|live-transcribe)(?:-|$)/
            : /^gpt-realtime-(?:2(?:[.-]|$)|[3-9])/
          ).test(id)
        : mediaModel.test(id),
    );
    // Compatible services may publish deployment aliases without modality metadata.
    return [...new Set(!official && !matching.length ? ids : matching)].sort();
  }
  api.http.register({
    method: 'POST',
    path: '/models',
    async handle({ body }) {
      const parsed = discovery.safeParse(body);
      if (!parsed.success)
        throw new ApplicationError('invalid_request', 'Invalid model discovery request');
      return {
        body: await discover(
          parsed.data.baseUrl,
          parsed.data.apiKey,
          profileFor(await read(), parsed.data.baseUrl),
        ),
      };
    },
  });
  api.http.register({
    method: 'POST',
    path: '/models/refresh',
    async handle({ body }) {
      const input = update.pick({ expectedRevision: true }).safeParse(body);
      if (!input.success) throw new ApplicationError('invalid_request', 'Invalid catalog refresh');
      const previous = await read();
      if (
        !previous ||
        previous.configurationError ||
        previous.revision !== input.data.expectedRevision
      )
        throw new ApplicationError('conflict', 'Model settings changed');
      const { revision, ...value } = previous;
      const profile = value.online[0];
      if (!profile || value.active !== 'online')
        throw new ApplicationError('invalid_request', 'Select an online provider first');
      profile.models = await discover(profile.baseUrl, undefined, profile);
      return { body: await view(await put(value, revision)) };
    },
  });
  api.http.register({
    method: 'GET',
    path: '/settings',
    async handle() {
      const row = await read();
      return { body: row ? await view(row) : null };
    },
  });
  api.http.register({
    method: 'POST',
    path: '/settings',
    async handle({ body }) {
      if (
        speech &&
        body &&
        typeof body === 'object' &&
        ('device' in body || 'runtimeModel' in body)
      ) {
        const input = speechUpdate.safeParse(body);
        if (!input.success || deviceModelKind(input.data.device) !== kind)
          throw new ApplicationError('invalid_request', 'Invalid device speech model');
        const { device, enabled, expectedRevision } = input.data;
        const row = await read();
        if ((row?.revision ?? null) !== expectedRevision)
          throw new ApplicationError('conflict', 'Model settings changed');
        // The first device for each provider is its last selection, including legacy records.
        const devices = [
          device,
          ...(row?.devices ?? []).filter(
            (item) => item.provider !== device.provider || item.model !== device.model,
          ),
        ];
        const saved = await put(
          { active: device.provider, enabled, devices, online: row?.online ?? [] },
          expectedRevision,
        );
        cancelSpeech?.(recordId());
        return { body: await view(saved) };
      }
      const parsed = update.safeParse(body);
      if (!parsed.success) throw new ApplicationError('invalid_request', 'Invalid model settings');
      const { apiKey, expectedRevision, ...config } = parsed.data;
      const saved = await read();
      const previous = speech ? profileFor(saved, config.baseUrl) : saved?.online[0];
      if ((saved?.revision ?? null) !== expectedRevision)
        throw new ApplicationError('conflict', 'Model settings changed');
      if (
        previous?.secretRef &&
        apiKey === undefined &&
        config.baseUrl.replace(/\/+$/, '') !== previous.baseUrl.replace(/\/+$/, '')
      )
        throw new ApplicationError('invalid_request', 'Re-enter the API key for the new service');
      const clearing =
        !config.enabled &&
        apiKey === null &&
        previous?.model === config.model &&
        previous.realtimeModel === config.realtimeModel &&
        previous.voice === config.voice &&
        previous.language === config.language &&
        previous.baseUrl === config.baseUrl;
      const onlyToggle =
        previous?.model === config.model &&
        previous.realtimeModel === config.realtimeModel &&
        previous.voice === config.voice &&
        previous.language === config.language &&
        previous.baseUrl === config.baseUrl &&
        apiKey === undefined &&
        (!config.enabled || (previous.secretRef && previous.verified));
      let models = clearing ? undefined : previous?.models;
      if (!clearing && !onlyToggle) {
        if (apiKey === null) throw new ApplicationError('invalid_request', 'Enter an API key');
        models = await discover(config.baseUrl, apiKey, previous);
        if (!models.includes(config.model))
          throw new ApplicationError('invalid_request', 'Select an available model');
      }
      const fresh = apiKey ? randomUUID() : undefined;
      const secretRef = fresh ?? (apiKey === undefined ? previous?.secretRef : undefined);
      const verified = !clearing && (!onlyToggle || previous?.verified === true);
      const value = {
        ...config,
        ...(models && { models }),
        verified,
        ...(secretRef ? { secretRef } : {}),
      };
      if (fresh && apiKey) await api.secrets.write(fresh, apiKey);
      let row;
      try {
        const others = speech ? (saved?.online ?? []).filter((item) => item !== previous) : [];
        if (others.length >= 32)
          throw new ApplicationError('invalid_request', 'Too many speech providers');
        row = await put(
          {
            enabled: config.enabled,
            active: 'online',
            online: [value, ...others],
            devices: saved?.devices ?? [],
          },
          expectedRevision,
        );
      } catch (error) {
        if (fresh) await api.secrets.delete(fresh);
        throw error;
      }
      if (
        previous?.secretRef &&
        previous.secretRef !== secretRef &&
        !row.online.some((profile) => profile.secretRef === previous.secretRef)
      )
        await api.secrets.delete(previous.secretRef);
      if (speech) cancelSpeech?.(recordId());
      return { body: await view(row) };
    },
  });
  return {
    async previewConnection(input: unknown) {
      const preview = sherpa
        .pick({ model: true })
        .extend({ local: z.literal(true) })
        .safeParse(input);
      if (preview.success) {
        if (kind !== 'tts' || !local || !['kokoro', 'vits'].includes(preview.data.model))
          throw new ApplicationError('invalid_request', 'Invalid speech preview');
        return local.connection(preview.data.model);
      }
      const config = settings
        .pick({ baseUrl: true, model: true, voice: true })
        .extend({ apiKey: discovery.shape.apiKey })
        .parse(input);
      const previous = profileFor(await read(), config.baseUrl);
      let key = config.apiKey;
      if (
        !key &&
        previous?.secretRef &&
        config.baseUrl.replace(/\/+$/, '') === previous.baseUrl.replace(/\/+$/, '')
      )
        key = (await api.secrets.read(previous.secretRef)) ?? undefined;
      if (!key) throw new ApplicationError('invalid_request', 'Enter an API key');
      return {
        baseUrl: config.baseUrl.replace(/\/+$/, ''),
        model: config.model,
        voice: config.voice,
        realtimeModel: '',
        headers: { authorization: 'Bearer ' + key },
      };
    },
    onSpeechChanged(cancel: (owner: string) => void) {
      cancelSpeech = cancel;
    },
    async device() {
      const device = selection(await read());
      return device?.provider === 'macos' ? device : undefined;
    },
    async localModel() {
      const device = selection(await read());
      return device?.provider === 'sherpa' ? device.model : undefined;
    },
    available: async () => {
      const saved = await read();
      const selected = selection(saved);
      if (selected?.provider === 'sherpa')
        return (await local?.resources(selected.model, false))?.state === 'ready';
      const row = saved?.online[0];
      return Boolean(
        saved?.enabled &&
          saved.active === 'online' &&
          row?.secretRef &&
          (await api.secrets.read(row.secretRef)),
      );
    },
    async connection(): Promise<import('./speech-protocol.js').SpeechConnection> {
      const saved = await read();
      const selected = selection(saved);
      if (selected?.provider === 'sherpa') {
        if (!local) throw new ApplicationError('unavailable', 'Local speech is unavailable');
        return local.connection(selected.model);
      }
      const row = saved?.online[0];
      if (!saved?.enabled || saved.active !== 'online' || !row)
        throw new ApplicationError('unavailable', 'Online model is not active');
      const key = row.secretRef ? await api.secrets.read(row.secretRef) : null;
      if ((speech || row.secretRef) && !key)
        throw new ApplicationError('unavailable', 'Model key unavailable');
      const headers: Record<string, string> = {};
      if (key) headers.authorization = 'Bearer ' + key;
      return {
        model: row.model,
        language: row.language,
        languages:
          kind === 'asr' && new URL(row.baseUrl).hostname === 'api.openai.com'
            ? speechLanguages(row.language)
            : undefined,
        realtimeModel: row.realtimeModel,
        voice: row.voice,
        baseUrl: row.baseUrl.replace(/\/+$/, ''),
        headers,
      };
    },
  };
}
