import {
  deviceLabel,
  deviceSpeechForm,
  selectedDevice,
  speechSandboxMessage,
  supportsDevice,
  type SpeechProviders,
  type SpeechSelection,
} from './device-speech-form.js';
import { mediaServices, type MediaKind, type MediaService } from './media-providers.js';
import type { PluginUiModule } from './browser.js';
import type { JsonValue } from '@hi-harness/contracts';

// Match the existing 24px outline microphone and playback controls.
const mediaIcons = {
  image:
    '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 16 5-5 4 4 3-3 6 6"/>',
  asr: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/>',
  tts: '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
};
const labels = {
  zh: {
    configure: '配置',
    edit: '编辑',
    unset: '未配置',
    disabled: '已停用',
    base: '服务地址',
    verify: '验证 Key 并获取模型',
    checking: '正在获取模型…',
    pending: '待验证',
    select: '选择模型',
    empty: '该服务没有返回适用于此功能的模型。',
    failed: '无法获取模型，请检查服务地址、API Key 和模型列表权限。',
    savedKey: '已保存，可输入新 Key 替换',
    clear: '清除密钥',
    enabled: '启用模型',
    save: '保存',
    cancel: '取消',
    saveFailed: '保存失败，请重新打开配置后重试。',
    loading: '正在读取配置…',
    loadFailed: '读取失败，点击配置重试。',
  },
  en: {
    configure: 'Configure',
    edit: 'Edit',
    unset: 'Not configured',
    disabled: 'Disabled',
    base: 'Service URL',
    verify: 'Verify key and get models',
    checking: 'Getting models…',
    pending: 'Verification needed',
    select: 'Select a model',
    empty: 'The service returned no models for this feature.',
    failed: 'Could not get models. Check the URL, key and model-list permissions.',
    savedKey: 'Key saved. Enter a new key to replace it',
    clear: 'Remove key',
    enabled: 'Enable model',
    save: 'Save',
    cancel: 'Cancel',
    saveFailed: 'Could not save. Reopen settings and try again.',
    loading: 'Loading settings…',
    loadFailed: 'Could not load. Select Configure to retry.',
  },
};
export type MediaModelFormDefinition = {
  kind: MediaKind;
  zh: [string, string];
  en: [string, string];
  services?: readonly MediaService[];
  deviceSpeech?: boolean;
};
type Saved = SpeechSelection & {
  configurationError?: 'invalid_speech_settings' | 'unreadable_speech_settings';
  profiles?: Saved[];
  enabled: boolean;
  realtimeModel?: string;
  language?: string;
  voice?: string;
  model: string;
  baseUrl: string;
  revision: number;
  hasApiKey: boolean;
  models?: string[];
  verified?: boolean;
};
export function mediaModelForm(definition: MediaModelFormDefinition): PluginUiModule['mount'] {
  return (element, ctx) => {
    const locale = ctx.locale === 'en' ? 'en' : 'zh';
    const t = labels[locale],
      [title, description] = definition[locale];
    const services = mediaServices(definition.kind, definition.services);
    const image = definition.kind === 'image';
    const speech = definition.deviceSpeech && !image;
    const asr = definition.kind === 'asr';
    const en = locale === 'en';
    let providers: SpeechProviders = {};
    const supported = (saved: Saved | null) => {
      const device = selectedDevice(saved);
      return device && supportsDevice(providers, device.provider, asr) ? device : undefined;
    };
    const speechChanged = () =>
      window.dispatchEvent(
        new CustomEvent('hh-speech-settings-changed', { detail: definition.kind }),
      );
    const native = locale === 'en' ? 'Use GPT built-in image generation' : '使用 GPT 内置生图';
    const sourceLabel = locale === 'en' ? 'Image source' : '生图来源';
    const external = locale === 'en' ? 'Use external provider' : '使用外部供应商';
    const signIn =
      locale === 'en'
        ? 'Sign in to Codex with ChatGPT to use this option.'
        : '使用 ChatGPT 账号登录 Codex 后可选。';
    const previewCache = new Map<string, Blob>();
    let credentialGeneration = 0;
    function cachePreview(key: string, audio: Blob) {
      if (audio.size > 4 * 1024 * 1024) return;
      previewCache.delete(key);
      previewCache.set(key, audio);
      while (
        previewCache.size > 8 ||
        [...previewCache.values()].reduce((total, blob) => total + blob.size, 0) > 4 * 1024 * 1024
      )
        previewCache.delete(previewCache.keys().next().value!);
    }
    let nativeAvailable = false;
    const custom = locale === 'en' ? 'Custom compatible service' : '自定义兼容服务';
    const providerLabel = locale === 'en' ? 'Provider' : '供应商';
    const serviceFor = (url: string) =>
      services.find((service) => service.url === url.replace(/\/+$/, ''));
    const section = document.createElement('section');
    if (image) {
      section.className = 'settings-field-group';
      section.innerHTML = `<header class="settings-field-group-heading"><h3></h3></header>
        <div class="settings-group settings-rows-card"><button type="button" class="settings-navigation-row" aria-haspopup="dialog">
          <span class="media-model-title"><span data-model-icon></span><span class="settings-form-copy"><strong class="settings-form-label" data-title></strong><span class="settings-form-description" role="status"></span></span></span>
          <span class="settings-navigation-action" data-action></span>
        </button></div>`;
      section.querySelector('h3')!.textContent = locale === 'en' ? 'Image generation' : '图像生成';
    } else {
      section.innerHTML = `<div class="setup-suite setup-model-card"><strong class="media-model-title"><span data-model-icon></span><span data-title></span></strong><span class="setup-card-actions"><input type="checkbox" data-model-toggle aria-label="${t.enabled}"><button type="button" class="media-model-text-action settings-navigation-action" data-edit data-action aria-haspopup="dialog"></button></span><span class="setup-model-caption" role="status"></span><span class="setup-model-description"></span></div>`;
      section.querySelector('.setup-model-description')!.textContent = description;
    }
    section.classList.add('media-model-settings');
    section.querySelector('[data-title]')!.textContent = title;
    section.querySelector('[data-model-icon]')!.innerHTML =
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${mediaIcons[definition.kind]}</svg>`;
    function notify(target: Element, text: string, tone: 'default' | 'danger', persistent = false) {
      if (ctx.showFeedback && target instanceof HTMLElement) {
        target.textContent = '';
        ctx.showFeedback(target, text, tone, persistent);
      } else target.textContent = text;
    }
    const edit = section.querySelector<HTMLButtonElement>(image ? 'button' : '[data-edit]')!;
    const modelToggle = section.querySelector<HTMLInputElement>('[data-model-toggle]');
    const outsideSwitch = modelToggle ? ctx.mountSwitch?.(modelToggle, t.enabled) : undefined;
    let toggling = false;
    const action = section.querySelector('[data-action]')!;
    const summary = section.querySelector('[role=status]')!;
    element.append(section);
    let current: Saved | null = null,
      loaded = false,
      dialog: HTMLDialogElement | undefined;
    function render(value: JsonValue) {
      current = value as Saved | null;
      const device = supported(current);
      if (speech && current?.configurationError === 'unreadable_speech_settings') {
        summary.textContent = en
          ? 'Disabled because the saved settings cannot be read. Restore from a backup.'
          : '配置无法读取，已停用。请从备份恢复。';
      } else if (speech && current?.configurationError === 'invalid_speech_settings') {
        summary.textContent = en
          ? 'Disabled because the saved settings are invalid. Configure again.'
          : '配置损坏，已停用。请重新配置。';
      } else if (speech && selectedDevice(current) && !device) {
        summary.textContent = en
          ? 'Offline speech is unavailable here. Configure an online provider.'
          : '此设备暂不支持已选的离线语音，请配置在线服务。';
      } else if (device && current) {
        const source =
          device.provider === 'macos' ? (en ? 'System speech' : '系统语音') : 'sherpa-onnx';
        summary.textContent = [
          locale === 'en' ? 'Offline' : '离线',
          source,
          current.enabled ? deviceLabel(device) : t.disabled,
        ].join(' · ');
      } else if (image && !current?.enabled) {
        summary.textContent = nativeAvailable ? native : t.unset;
      } else {
        const source = current ? (serviceFor(current.baseUrl)?.name ?? custom) : t.unset;
        const model = current?.hasApiKey
          ? current.enabled
            ? current.verified
              ? current.model
              : t.pending
            : t.disabled
          : t.unset;
        summary.textContent = source === model ? source : [source, model].join(' · ');
      }
      loaded = true;
      if (modelToggle) {
        modelToggle.checked = Boolean(
          current?.enabled && (!selectedDevice(current) || supported(current)),
        );
        modelToggle.disabled =
          toggling || current?.configurationError === 'unreadable_speech_settings';
        outsideSwitch?.update();
      }
    }
    if (modelToggle) {
      modelToggle.disabled = true;
      outsideSwitch?.update();
      modelToggle.onchange = async () => {
        if (toggling) return;
        const next = modelToggle.checked;
        const device = supported(current);
        if (
          !current ||
          current.configurationError ||
          (selectedDevice(current) && !device) ||
          (!current.hasApiKey && !device)
        ) {
          modelToggle.checked = false;
          outsideSwitch?.update();
          if (loaded && !dialog) open();
          return;
        }
        toggling = true;
        modelToggle.disabled = true;
        outsideSwitch?.update();
        try {
          const value = await ctx.client.request('POST', '/settings', {
            expectedRevision: current.revision,
            enabled: next,
            ...(device
              ? { device }
              : {
                  baseUrl: current.baseUrl,
                  model: current.model,
                  realtimeModel: current.realtimeModel || '',
                  voice: current.voice || '',
                  language: current.language || 'default',
                }),
          });
          render(value);
          speechChanged();
        } catch {
          modelToggle.checked = Boolean(
            current?.enabled && (!selectedDevice(current) || supported(current)),
          );
          notify(summary, t.saveFailed, 'danger', true);
        } finally {
          toggling = false;
          modelToggle.disabled = false;
          outsideSwitch?.update();
        }
      };
    }
    async function load() {
      edit.disabled = true;
      summary.textContent = t.loading;
      try {
        const [value, available, capabilities] = await Promise.all([
          ctx.client.request('GET', '/settings'),
          image ? ctx.canUseNativeGptImages?.().catch(() => false) : false,
          speech ? ctx.deviceSpeech?.('/providers', {}).catch(() => null) : null,
        ]);
        const flags = capabilities as SpeechProviders | null;
        providers = {
          sherpa: flags?.sherpa === true,
          dictation: flags?.dictation === true,
          voices: flags?.voices === true,
        };
        nativeAvailable = available === true;
        render(value);
      } catch {
        loaded = false;
        notify(summary, t.loadFailed, 'danger', true);
      } finally {
        edit.disabled = current?.configurationError === 'unreadable_speech_settings';
      }
    }
    function open() {
      const modelLabel = asr ? (en ? 'Dictation model' : '听写模型') : t.select;
      const liveHint = en
        ? 'Choose Live beside the microphone to see text while recording.'
        : '在麦克风旁选择「实时」，录音时同步显示文字。';
      const modal = document.createElement('dialog');
      dialog = modal;
      modal.className = 'settings-form-dialog media-model-dialog';
      modal.setAttribute('aria-label', title);
      modal.innerHTML = `<form><header class="settings-form-heading"><h2></h2></header>
        <div class="settings-form-body">${image ? `<div class="settings-form-field" role="radiogroup" aria-label="${sourceLabel}"><span>${sourceLabel}</span><label><input type="radio" name="imageSource" value="native"> ${native}</label>${nativeAvailable ? '' : `<small>${signIn}</small>`}<label><input type="radio" name="imageSource" value="external"> ${external}</label></div>` : ''}<label class="settings-form-field">${providerLabel}<select name="provider"></select></label><label class="settings-form-field"><span class="settings-key-heading">API Key <a class="settings-key-link" data-key-link href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">${locale === 'en' ? 'Get API key' : '获取密钥'}</a></span><input type="password" name="key" autocomplete="new-password" spellcheck="false"></label>

        <label class="settings-form-field">${t.base}<input type="url" name="endpoint" required spellcheck="false"></label>
        <div class="settings-form-field" data-choice><span class="settings-key-heading"><label for="media-model-choice">${modelLabel}</label><button type="button" class="account-link" data-reload>${locale === 'en' ? 'Refresh' : '刷新'}</button></span><select id="media-model-choice" name="model"></select>${asr ? '<small data-dictation-hint></small>' : ''}</div>
        ${definition.kind === 'asr' ? `<label class="settings-form-field" data-realtime>${locale === 'en' ? 'Realtime transcription model' : '实时转写模型'}<input name="realtimeModel" spellcheck="false"><small>${en ? 'Optional. Enter the streaming model ID for Live. Leave blank for dictation only.' : '选填服务商的实时模型 ID，录音时同步显示文字。留空仅支持听写。'}</small></label><label class="settings-form-field" data-realtime-choice>${locale === 'en' ? 'Realtime transcription model' : '实时转写模型'}<select name="realtimeModelChoice"></select><small>${liveHint}</small></label>` : ''}
        ${definition.kind === 'tts' ? `<div class="media-model-voice-row"><label class="settings-form-field">${locale === 'en' ? 'Voice ID' : '音色 ID'}<input name="voice" spellcheck="false"></label><label class="settings-form-field" data-voice-choice>${locale === 'en' ? 'Voice' : '音色'}<select name="voiceChoice"></select></label><div class="media-model-preview"><button type="button" class="media-model-text-action" data-preview>${locale === 'en' ? 'Preview voice' : '试听音色'}</button><small class="media-preview-status" data-preview-status role="status" aria-live="polite"></small></div></div>` : ''}
        ${definition.kind === 'asr' ? `<label class="settings-form-field" data-language>${locale === 'en' ? 'Common languages' : '常用语言'}<select name="language"></select></label>` : ''}
        <label data-enabled><input type="checkbox" name="enabled"> ${t.enabled}</label>
        <p role="status" aria-live="polite"></p></div>
        <footer class="settings-form-actions"><button type="button" class="media-model-clear" data-clear>${t.clear}</button><button type="button" data-cancel>${t.cancel}</button><button type="submit"></button></footer></form>`;
      const form = modal.querySelector('form')!;
      if (definition.deviceSpeech && !image) {
        modal.classList.add('speech-model-dialog');
        form.classList.add('settings-form-layout');
      }
      const key = form.elements.namedItem('key') as HTMLInputElement;
      const provider = form.elements.namedItem('provider') as HTMLSelectElement;
      const builtinChoice = form.querySelector<HTMLInputElement>('[value="native"]');
      const externalChoice = form.querySelector<HTMLInputElement>('[value="external"]');
      if (builtinChoice && externalChoice) {
        builtinChoice.checked = nativeAvailable && !current?.enabled;
        externalChoice.checked = !builtinChoice.checked;
        builtinChoice.onchange = externalChoice.onchange = () => {
          invalidate();
        };
      }
      for (const service of services) provider.add(new Option(service.name, service.url));
      for (const profile of current?.profiles ?? []) {
        if (!serviceFor(profile.baseUrl))
          provider.add(new Option(profile.baseUrl, profile.baseUrl));
      }
      provider.add(new Option(custom, 'custom'));
      const url = form.elements.namedItem('endpoint') as HTMLInputElement;
      if (speech) key.parentElement!.before(url.parentElement!);
      const profile = () =>
        current?.profiles
          ? current.profiles.find(
              (item) => item.baseUrl.replace(/\/+$/, '') === url.value.trim().replace(/\/+$/, ''),
            )
          : current?.baseUrl === url.value.trim()
            ? current
            : undefined;
      const enabled = form.elements.namedItem('enabled') as HTMLInputElement;
      const model = form.elements.namedItem('model') as HTMLSelectElement;
      const realtimeModel = form.elements.namedItem('realtimeModel') as HTMLInputElement | null;
      const voice = form.elements.namedItem('voice') as HTMLInputElement | null;
      const realtimeChoice = form.elements.namedItem(
        'realtimeModelChoice',
      ) as HTMLSelectElement | null;
      const voiceChoice = form.elements.namedItem('voiceChoice') as HTMLSelectElement | null;
      const officialOpenAi = () => {
        try {
          return new URL(url.value).hostname === 'api.openai.com';
        } catch {
          return false;
        }
      };
      function fillSpeechChoice(select: HTMLSelectElement | null, ids: string[], selected: string) {
        if (!select) return;
        const options = selected && !ids.includes(selected) ? [selected, ...ids] : ids;
        select.replaceChildren(...options.map((id) => new Option(id, id)));
        select.value = selected || ids[0] || '';
      }
      if (realtimeChoice) realtimeChoice.replaceChildren(new Option(t.select, ''));
      fillSpeechChoice(
        voiceChoice,
        ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'],
        current?.voice || 'marin',
      );
      if (realtimeChoice)
        realtimeChoice.onchange = () => {
          if (realtimeModel) realtimeModel.value = realtimeChoice.value;
        };
      if (voiceChoice)
        voiceChoice.onchange = () => {
          if (voice) voice.value = voiceChoice.value;
        };
      const language = form.elements.namedItem('language') as HTMLSelectElement | null;
      if (language) {
        const defaultName = ctx.locale?.toLowerCase().startsWith('en')
          ? 'English'
          : ctx.locale?.toLowerCase().startsWith('zh')
            ? '中文 + English'
            : locale === 'en'
              ? 'Automatic'
              : '自动识别';
        const choices = [
          [
            'default',
            `${locale === 'en' ? 'Follow UI language' : '跟随界面语言'} (${defaultName})`,
          ],
          ['auto', locale === 'en' ? 'Automatic' : '自动识别'],
          ['zh', '中文'],
          ['en', 'English'],
          ['zh+en', '中文 + English'],
          ['ja', '日本語'],
          ['ko', '한국어'],
        ];
        language.replaceChildren(...choices.map(([id, label]) => new Option(label, id)));
        language.value = current?.language || 'default';
      }
      const speechDefaults = () => {
        const saved = profile();
        if (language) language.value = saved?.language || 'default';
        if (realtimeModel)
          realtimeModel.value = saved
            ? saved.realtimeModel || ''
            : url.value.includes('api.openai.com')
              ? 'gpt-live-transcribe'
              : '';
        if (voice)
          voice.value = saved
            ? saved.voice || ''
            : url.value.includes('voice.cn-beijing')
              ? 'multi_female_tuanzi_v3_uranus_bigtts'
              : url.value.includes('dashscope')
                ? 'Cherry'
                : url.value.includes('api.openai.com')
                  ? 'marin'
                  : '';
      };
      const choice = modal.querySelector<HTMLElement>('[data-choice]')!;
      const enableRow = modal.querySelector<HTMLElement>('[data-enabled]')!;
      const status = form.querySelector('p[role=status]')!;
      const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
      const reload = form.querySelector<HTMLButtonElement>('[data-reload]')!;
      const clear = form.querySelector<HTMLButtonElement>('[data-clear]')!;
      const cancel = form.querySelector<HTMLButtonElement>('[data-cancel]')!;
      const end = () => modal.close();
      let verified = false,
        busy = false;
      const local =
        definition.deviceSpeech && !image
          ? deviceSpeechForm(ctx, form, asr, current, refresh, providers)
          : undefined;
      url.value = current?.baseUrl || 'https://api.openai.com/v1';
      provider.value =
        serviceFor(url.value)?.url ?? (current?.profiles && profile() ? url.value : 'custom');
      key.placeholder = current?.hasApiKey ? t.savedKey : 'API Key';
      enabled.checked =
        current && (current.hasApiKey || selectedDevice(current)) ? current.enabled : true;
      speechDefaults();
      modal.querySelector('h2')!.textContent = title;
      if (image) {
        const help = document.createElement('p');
        help.textContent = description;
        form.querySelector('.settings-form-body')!.prepend(help);
      }
      const reusableKey = () => Boolean(profile()?.hasApiKey && !key.value.trim());
      function fillModels(ids: readonly string[], selected: string, restoreSavedRealtime = false) {
        const splitTranscription = definition.kind === 'asr' && officialOpenAi();
        const mainIds = asr ? ids.filter((id) => !/^gpt-live-transcribe(?:-|$)/.test(id)) : ids;
        model.replaceChildren(new Option(t.select, ''));
        for (const id of mainIds) model.add(new Option(id, id));
        model.value = mainIds.includes(selected) ? selected : mainIds[0] || '';
        if (realtimeChoice && splitTranscription) {
          const realtimeIds = ids.filter((id) => /^gpt-live-transcribe(?:-|$)/.test(id));
          const selectedRealtime = realtimeModel?.value || profile()?.realtimeModel || '';
          // Cached discovery may predate realtime model support. Only fresh discovery
          // should replace an existing selection that is absent from that cache.
          if (restoreSavedRealtime && selectedRealtime && !realtimeIds.includes(selectedRealtime))
            realtimeIds.unshift(selectedRealtime);
          realtimeChoice.replaceChildren(
            new Option(t.select, ''),
            ...realtimeIds.map((id) => new Option(id, id)),
          );
          realtimeChoice.value = realtimeIds.includes(selectedRealtime)
            ? selectedRealtime
            : realtimeIds[0] || '';
          if (realtimeModel) realtimeModel.value = realtimeChoice.value;
        }
      }
      function restoreModels() {
        const saved = profile();
        if (!saved || !reusableKey()) return;
        fillModels(saved.models ?? (saved.verified ? [saved.model] : []), saved.model, true);
        verified = Boolean(saved.verified || saved.models?.length);
      }
      reload.onclick = async () => {
        if (!current || busy || !reusableKey()) return;
        busy = true;
        refresh();
        status.textContent = t.checking;
        const selected = model.value;
        try {
          const result = await ctx.client.request('POST', '/models/refresh', {
            expectedRevision: current.revision,
          });
          if (ctx.signal.aborted) return;
          render(result);
          if (!modal.open) return;
          const ids = current.models ?? [];
          fillModels(ids, selected);
          verified = true;
          if (ids.length) status.textContent = '';
          else notify(status, t.empty, 'danger', true);
        } catch {
          notify(status, t.failed, 'danger', true);
        } finally {
          busy = false;
          refresh();
        }
      };
      const previewButton = form.querySelector<HTMLButtonElement>('[data-preview]');
      const previewStatus = form.querySelector<HTMLElement>('[data-preview-status]');
      type Preview = {
        id: string;
        offline: boolean;
        cancelled: boolean;
        audio?: HTMLAudioElement;
        url?: string;
        release?: () => void;
      };
      let preview: Preview | undefined;
      let previewPhase: 'request' | 'playback' = 'request';
      function stopPreview() {
        const op = preview;
        preview = undefined;
        if (op) {
          op.cancelled = true;
          op.audio?.pause();
          op.release?.();
          if (op.url) URL.revokeObjectURL(op.url);
          if (op.offline) void ctx.deviceSpeech?.('/speech/cancel', { id: op.id }).catch(() => {});
          else void ctx.client.request('POST', '/speech/cancel', { id: op.id }).catch(() => {});
        }
        if (previewButton)
          previewButton.textContent = locale === 'en' ? 'Preview voice' : '试听音色';
        if (previewStatus) previewStatus.textContent = '';
        previewButton?.removeAttribute('aria-busy');
      }
      function fieldChanged() {
        stopPreview();
        if (local) status.textContent = '';
      }
      form.addEventListener('change', fieldChanged);
      form.addEventListener('input', fieldChanged);
      if (previewButton)
        previewButton.onclick = async () => {
          if (preview) {
            stopPreview();
            return;
          }
          previewPhase = 'request';
          const device = local?.offline() ? local.value() : undefined;
          const op: Preview = { id: crypto.randomUUID(), offline: !!device, cancelled: false };
          preview = op;
          previewButton.textContent = locale === 'en' ? 'Stop preview' : '停止试听';
          const sample =
            locale === 'en'
              ? 'Hello, this is a preview of the selected voice.'
              : '你好，这是当前音色的试听。Hello, this is a preview of the selected voice.';
          const cacheKey = JSON.stringify([
            device,
            url.value.trim(),
            model.value,
            voice?.value.trim() || '',
            sample,
            credentialGeneration,
          ]);
          let audio = previewCache.get(cacheKey);
          previewStatus!.textContent = audio
            ? ''
            : locale === 'en'
              ? 'Preparing audio…'
              : '正在生成试听…';
          previewButton.setAttribute('aria-busy', String(!audio));
          try {
            if (device) {
              const result = (await ctx.deviceSpeech?.('/speech/start', {
                id: op.id,
                device,
                text: sample,
              })) as { audio: string } | undefined;
              if (op.cancelled) return;
              if (!result?.audio) throw new Error('speech_resources_missing');
              audio = new Blob(
                [Uint8Array.from(atob(result.audio), (char) => char.charCodeAt(0))],
                { type: 'audio/wav' },
              );
            } else if (!audio) {
              await ctx.client.request('POST', '/speech/start', {
                id: op.id,
                text: sample,
                preview: {
                  baseUrl: url.value.trim(),
                  model: model.value,
                  voice: voice?.value.trim() || '',
                  ...(key.value.trim() ? { apiKey: key.value.trim() } : {}),
                },
              });
              if (op.cancelled) return;
              const chunks: Uint8Array<ArrayBuffer>[] = [];
              let offset = 0;
              for (;;) {
                const part = (await ctx.client.request('POST', '/speech/read', {
                  id: op.id,
                  offset,
                })) as { audio: string; next: number; done: boolean };
                if (op.cancelled) return;
                chunks.push(Uint8Array.from(atob(part.audio), (char) => char.charCodeAt(0)));
                offset = part.next;
                if (part.done) break;
              }
              audio = new Blob(chunks, { type: 'audio/wav' });
              cachePreview(cacheKey, audio);
            } else cachePreview(cacheKey, audio);
            previewButton.removeAttribute('aria-busy');
            op.url = URL.createObjectURL(audio);
            previewPhase = 'playback';
            op.audio = new Audio(op.url);
            previewStatus!.textContent = locale === 'en' ? 'Playing preview' : '正在试听';
            await new Promise<void>((resolve, reject) => {
              op.release = resolve;
              op.audio!.onended = () => resolve();
              op.audio!.onerror = () => reject(new Error('audio_playback_failed'));
              void op.audio!.play().catch(reject);
            });
            if (!op.cancelled) stopPreview();
          } catch (error) {
            if (!op.cancelled) {
              previewCache.delete(cacheKey);
              stopPreview();
              const code = error instanceof Error ? error.message : error;
              if (device && code === 'speech_sandbox_failed') {
                notify(previewStatus!, speechSandboxMessage(en), 'danger', true);
                return;
              }
              if (device && code === 'speech_vits_lexicon_required') {
                notify(
                  previewStatus!,
                  locale === 'en'
                    ? 'VITS needs a matching lexicon.txt with this CLI. sherpa-onnx 2.x ignores espeak-ng-data.'
                    : '当前引擎需要匹配的 VITS 词典 lexicon.txt。sherpa-onnx 2.x 会忽略 espeak-ng-data。',
                  'danger',
                  true,
                );
                return;
              }
              notify(
                previewStatus!,
                device && previewPhase === 'request'
                  ? locale === 'en'
                    ? 'Offline preview unavailable. Check the Mac app, local engine, model files or installed voice.'
                    : '离线试听不可用，请检查 Mac 桌面应用、本地引擎、模型文件或已安装的音色。'
                  : locale === 'en'
                    ? previewPhase === 'playback'
                      ? 'Audio was generated, but playback failed.'
                      : 'Could not generate preview audio.'
                    : previewPhase === 'playback'
                      ? '音频已生成，但播放失败。'
                      : '试听音频生成失败。',
                'danger',
                true,
              );
            }
          }
        };
      const enabledSwitch = !image ? ctx.mountSwitch?.(enabled, t.enabled) : undefined;
      enabled.onchange = () => enabledSwitch?.update();
      const selects = [
        ...(language
          ? [ctx.mountSelect?.(language, locale === 'en' ? 'Common languages' : '常用语言')]
          : []),
        ctx.mountSelect?.(provider, providerLabel),
        ctx.mountSelect?.(model, modelLabel),
        ...(realtimeChoice
          ? [
              ctx.mountSelect?.(
                realtimeChoice,
                locale === 'en' ? 'Realtime transcription model' : '实时转写模型',
              ),
            ]
          : []),
        ...(voiceChoice
          ? [ctx.mountSelect?.(voiceChoice, locale === 'en' ? 'Voice' : '音色')]
          : []),
      ];
      function refresh() {
        // Explicit display keeps the host's grid field style from overriding hidden.
        const builtin = builtinChoice?.checked === true;
        const dictationHint = form.querySelector<HTMLElement>('[data-dictation-hint]');
        if (dictationHint) {
          const shared = [
            'https://openspeech.bytedance.com/api/v3',
            'https://dashscope.aliyuncs.com',
          ].includes(provider.value);
          dictationHint.textContent = shared
            ? en
              ? 'This model supports both Live and Dictation.'
              : '听写和实时转写共用此模型。'
            : en
              ? 'Dictation shows the full text after you stop recording. Also used for audio files.'
              : '选择「听写」后，停止录音时显示全文。音频文件也用此模型转写。';
        }
        if (language) {
          language.parentElement!.style.display = officialOpenAi() ? '' : 'none';
          language.disabled = busy;
        }
        const voiceRow = form.querySelector<HTMLElement>('.media-model-voice-row');
        const voiceReady =
          verified && Boolean(model.value) && Boolean(key.value.trim() || reusableKey());
        if (voiceRow) voiceRow.style.display = voiceReady ? '' : 'none';
        if (previewButton) previewButton.disabled = busy || !voiceReady;
        if (realtimeModel) {
          realtimeModel.parentElement!.style.display =
            !officialOpenAi() &&
            (provider.value === 'custom' ||
              !serviceFor(url.value.trim()) ||
              definition.services?.some(
                (service) => service.url.replace(/\/+$/, '') === url.value.replace(/\/+$/, ''),
              ))
              ? ''
              : 'none';
          realtimeModel.disabled = busy;
        }
        if (realtimeChoice) {
          realtimeChoice.parentElement!.style.display =
            officialOpenAi() && verified && realtimeChoice.options.length > 1 ? '' : 'none';
          realtimeChoice.disabled = busy || !verified;
        }
        if (voice) {
          voice.disabled = busy;
          voice.parentElement!.style.display = officialOpenAi() ? 'none' : '';
        }
        if (voiceChoice) {
          voiceChoice.parentElement!.style.display = officialOpenAi() ? '' : 'none';
          voiceChoice.disabled = busy;
          if (officialOpenAi() && voice) {
            voiceChoice.value = voice.value || 'marin';
            voice.value = voiceChoice.value;
          }
        }
        if (builtinChoice) builtinChoice.disabled = busy || !nativeAvailable;
        if (externalChoice) externalChoice.disabled = busy;
        form.querySelector<HTMLElement>('[data-key-link]')!.style.display =
          !builtin && provider.value === 'https://api.openai.com/v1' ? '' : 'none';
        provider.parentElement!.style.display = builtin ? 'none' : '';
        key.parentElement!.style.display = builtin ? 'none' : '';
        url.parentElement!.style.display = !builtin && provider.value === 'custom' ? '' : 'none';
        reload.hidden =
          !reusableKey() ||
          selectedDevice(current) !== undefined ||
          profile()?.baseUrl !== current?.baseUrl;
        reload.disabled = busy;
        choice.style.display = !builtin && (verified || reusableKey()) ? '' : 'none';
        enableRow.style.display = !image && verified ? '' : 'none';
        clear.hidden = builtin || !profile()?.hasApiKey;
        provider.disabled =
          key.disabled =
          url.disabled =
          model.disabled =
          enabled.disabled =
          clear.disabled =
            busy;
        url.disabled = builtin || busy || provider.value !== 'custom';
        local?.refresh(busy);
        const offline = local?.offline();
        if (offline) {
          for (const control of [
            provider,
            key,
            url,
            language,
            realtimeModel,
            realtimeChoice,
            voice,
            voiceChoice,
          ]) {
            if (control) {
              control.disabled = true;
              control.parentElement!.style.display = 'none';
            }
          }
          choice.style.display = 'none';
          clear.hidden = true;
          enableRow.style.display = '';
          if (voiceRow) voiceRow.style.display = '';
          if (previewButton) previewButton.disabled = busy || !local?.ready();
        }
        enabledSwitch?.update();
        selects.forEach((select) => select?.update());
        submit.textContent =
          builtin || verified || offline
            ? t.save
            : busy
              ? t.checking
              : reusableKey()
                ? locale === 'en'
                  ? 'Reload models'
                  : '刷新模型列表'
                : image
                  ? t.verify
                  : locale === 'en'
                    ? 'Load available models'
                    : '加载可选模型';
        const reuse = profile()?.hasApiKey;
        submit.disabled =
          busy ||
          (offline && !local?.ready()) ||
          (!builtin &&
            !offline &&
            (verified ? !model.value : !url.validity.valid || (!key.value.trim() && !reuse)));
      }
      function invalidate() {
        verified = false;
        model.replaceChildren();
        if (realtimeChoice) realtimeChoice.replaceChildren(new Option(t.select, ''));
        restoreModels();
        status.textContent = '';
        refresh();
      }
      // Keep unsaved fields in this editor only, scoped to the exact provider endpoint.
      type Draft = {
        key: string;
        model: string;
        ids: string[];
        verified: boolean;
        live: string;
        voice: string;
        language: string;
      };
      const drafts = new Map<string, Draft>();
      let previousUrl = url.value,
        customUrl = provider.value === 'custom' ? url.value : '';
      function rememberDraft() {
        if (!speech || (!previousUrl && !key.value)) return;
        drafts.set(previousUrl, {
          key: key.value,
          model: model.value,
          ids: [
            ...Array.from(model.options, (o) => o.value),
            ...Array.from(realtimeChoice?.options ?? [], (o) => o.value),
          ].filter(Boolean),
          verified,
          live: realtimeModel?.value ?? '',
          voice: voice?.value ?? '',
          language: language?.value ?? 'default',
        });
      }
      function restoreDraft() {
        previousUrl = url.value;
        const draft = drafts.get(previousUrl);
        key.value = draft?.key ?? '';
        speechDefaults();
        key.placeholder = profile()?.hasApiKey ? t.savedKey : 'API Key';
        invalidate();
        if (!draft) return;
        if (realtimeModel) realtimeModel.value = draft.live;
        if (voice) voice.value = draft.voice;
        if (language) language.value = draft.language;
        verified = draft.verified;
        fillModels(draft.ids, draft.model, true);
        refresh();
      }
      provider.onchange = () => {
        if (speech) {
          rememberDraft();
          url.required = provider.value === 'custom';
          url.value = url.required ? customUrl : provider.value;
          restoreDraft();
          return;
        }
        key.value = '';
        url.value =
          provider.value === 'custom'
            ? current && !current.profiles && !serviceFor(current.baseUrl)
              ? current.baseUrl
              : ''
            : provider.value;
        speechDefaults();
        url.required = provider.value === 'custom';
        key.placeholder = profile()?.hasApiKey ? t.savedKey : 'API Key';
        invalidate();
      };
      key.addEventListener('input', () => {
        previewCache.clear();
        credentialGeneration++;
      });
      key.oninput = invalidate;
      url.oninput = () => {
        if (speech) {
          rememberDraft();
          customUrl = url.value;
          restoreDraft();
        } else invalidate();
      };
      model.onchange = refresh;
      cancel.onclick = end;
      modal.onkeydown = (e) => {
        if (e.key === 'Escape') e.stopPropagation();
      };
      modal.oncancel = (e) => {
        if (busy) e.preventDefault();
      };
      modal.onclose = () => {
        stopPreview();
        key.value = '';
        drafts.clear();
        local?.unmount();
        enabledSwitch?.unmount();
        selects.forEach((select) => select?.unmount());
        modal.remove();
        if (dialog === modal) dialog = undefined;
        edit.focus();
      };
      async function apply(body: Record<string, JsonValue>) {
        const result = await ctx.client.request('POST', '/settings', body);
        if (!image) speechChanged();
        if (modal.open) {
          render(result);
          end();
        }
      }
      clear.onclick = async () => {
        previewCache.clear();
        credentialGeneration++;
        const saved = profile();
        if (!current || !saved || busy) return;
        busy = true;
        refresh();
        cancel.disabled = true;
        try {
          await apply({
            expectedRevision: current.revision,
            baseUrl: saved.baseUrl,
            model: saved.model,
            ...(saved.realtimeModel ? { realtimeModel: saved.realtimeModel } : {}),
            ...(saved.voice ? { voice: saved.voice } : {}),
            language: saved.language || 'default',
            apiKey: null,
            enabled: false,
          });
        } catch {
          notify(status, t.saveFailed, 'danger');
        } finally {
          busy = false;
          cancel.disabled = false;
          refresh();
        }
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (submit.disabled) return;
        const device = local?.offline() ? local.value() : undefined;
        if (
          device?.provider === 'sherpa' &&
          (device.path.length > 4096 || !/^(?:\/|[a-z]:[\\/])[^\0\r\n]+$/i.test(device.path))
        ) {
          notify(
            status,
            locale === 'en'
              ? 'Download the model or choose valid local files.'
              : '请下载模型或选择有效的本地文件。',
            'danger',
            true,
          );
          return;
        }
        const saving = device || builtinChoice?.checked || verified;
        const credentials = {
          baseUrl: url.value.trim(),
          ...(key.value.trim() ? { apiKey: key.value.trim() } : {}),
        };
        busy = true;
        refresh();
        cancel.disabled = Boolean(saving);
        status.textContent = '';
        try {
          if (device) {
            await apply({
              device,
              enabled: enabled.checked,
              expectedRevision: current?.revision ?? null,
            });
          } else if (builtinChoice?.checked) {
            if (current?.enabled)
              await apply({
                enabled: false,
                model: current.model,
                ...(current.realtimeModel ? { realtimeModel: current.realtimeModel } : {}),
                ...(current.voice ? { voice: current.voice } : {}),
                language: current.language || 'default',
                baseUrl: current.baseUrl,
                expectedRevision: current.revision,
              });
            else end();
          } else if (saving) {
            await apply({
              ...credentials,
              model: model.value,
              ...(realtimeModel ? { realtimeModel: realtimeModel.value.trim() } : {}),
              ...(voice ? { voice: voice.value.trim() } : {}),
              ...(language ? { language: language.value } : {}),
              enabled: image || enabled.checked,
              expectedRevision: current?.revision ?? null,
            });
          } else {
            const ids = await ctx.client.request('POST', '/models', credentials);
            if (!modal.open) return;
            if (!Array.isArray(ids) || !ids.length) {
              notify(status, t.empty, 'danger', true);
              return;
            }
            fillModels(
              ids.filter((id): id is string => typeof id === 'string'),
              profile()?.model || '',
            );
            if (
              current?.verified &&
              current.baseUrl === url.value &&
              Array.from(model.options).some((o) => o.value === current!.model)
            )
              model.value = current.model;
            verified = true;
          }
        } catch {
          notify(status, saving ? t.saveFailed : t.failed, 'danger', !saving);
        } finally {
          busy = false;
          cancel.disabled = false;
          refresh();
          if (verified && !saving) model.focus();
        }
      };
      document.body.append(modal);
      restoreModels();
      refresh();
      modal.showModal();
      (
        form.querySelector<HTMLButtonElement>('[role=tab][aria-selected=true]') ??
        (builtinChoice?.checked ? builtinChoice : (externalChoice ?? provider))
      ).focus();
    }
    action.textContent = t.configure;
    edit.onclick = async () => {
      if (!loaded) await load();
      if (loaded && !dialog && !ctx.signal.aborted) open();
    };
    void load();
    return {
      unmount() {
        dialog?.close();
        dialog?.remove();
        previewCache.clear();
        outsideSwitch?.unmount();
        section.remove();
      },
    };
  };
}
