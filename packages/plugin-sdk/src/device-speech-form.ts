import { speechResources } from './speech-resources.js';
import type { PluginUiContext } from './browser.js';
import type { DeviceProvider, DeviceSpeech } from './device-speech.js';

type LocalModel = Extract<DeviceSpeech, { provider: 'sherpa' }>['model'];
type Transcriber = Extract<DeviceSpeech, { language: string }>;
const modelNames: Record<LocalModel, string> = {
  'sense-voice': 'SenseVoiceSmall',
  zipformer: 'Zipformer Small',
  'whisper-base': 'Whisper base',
  'whisper-small': 'Whisper small',
  vits: 'VITS',
  kokoro: 'Kokoro 82M v1.1',
};

export function deviceLabel(device: DeviceSpeech) {
  if (device.provider === 'sherpa') return modelNames[device.model];
  return device.model === 'say' ? device.voice : device.model;
}

export type SpeechProviders = { sherpa?: boolean; dictation?: boolean; voices?: boolean };
export function speechSandboxMessage(en: boolean) {
  return en
    ? 'Offline speech stopped because macOS could not apply the required sandbox.'
    : 'macOS 无法启动离线语音所需的安全沙箱，已停止处理。';
}
export function supportsDevice(providers: SpeechProviders, provider: DeviceProvider, asr: boolean) {
  return provider === 'sherpa' ? providers.sherpa : asr ? providers.dictation : providers.voices;
}

function sourceTabs(en: boolean, select: (offline: boolean) => void, panel: HTMLElement) {
  const group = document.createElement('div');
  group.className = 'speech-source-tabs';
  group.setAttribute('role', 'tablist');
  group.setAttribute('aria-label', en ? 'Speech source' : '语音来源');
  panel.id = 'speech-panel-' + crypto.randomUUID();
  panel.setAttribute('role', 'tabpanel');
  const tabs = [false, true].map((offline) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = offline ? (en ? 'Offline' : '离线') : en ? 'Online' : '在线';
    button.dataset.source = offline ? 'offline' : 'online';
    button.onclick = () => select(offline);
    button.id = panel.id + '-' + button.dataset.source;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', panel.id);
    button.onkeydown = (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : offline ? 0 : 1;
      tabs[next]!.click();
      tabs[next]!.focus();
    };

    group.append(button);
    return button;
  });
  return {
    group,
    update(offline: boolean, disabled: boolean) {
      tabs.forEach((button, index) => {
        const selected = index === Number(offline);
        button.setAttribute('aria-selected', String(selected));
        button.disabled = disabled;
        button.tabIndex = selected ? 0 : -1;
        if (selected) panel.setAttribute('aria-labelledby', button.id);
      });
    },
  };
}

export type SpeechSelection = {
  active?: DeviceProvider | 'online';
  devices?: DeviceSpeech[];
};

export function selectedDevice(saved: SpeechSelection | null) {
  return saved?.devices?.find((item) => item.provider === saved.active);
}

export function deviceSpeechForm(
  ctx: PluginUiContext,
  form: HTMLFormElement,
  asr: boolean,
  saved: SpeechSelection | null,
  refresh: () => void,
  providers: SpeechProviders,
) {
  const en = ctx.locale === 'en';
  const box = form.querySelector<HTMLElement>('.settings-form-body')!;
  const fields = document.createDocumentFragment();
  const selects: ReturnType<NonNullable<PluginUiContext['mountSelect']>>[] = [];
  function field<T extends HTMLSelectElement | HTMLInputElement>(
    name: string,
    label: string,
    control: T,
  ) {
    const row = document.createElement('label');
    row.className = 'settings-form-field';
    row.append(label, control);
    control.name = name;
    fields.append(row);
    return control;
  }
  function select(name: string, label: string, choices: string[][], value?: string) {
    const node = field(name, label, document.createElement('select'));
    for (const [id, text] of choices) node.add(new Option(text, id));
    if (value) node.value = value;
    const mounted = ctx.mountSelect?.(node, label);
    if (mounted) selects.push(mounted);
    return node;
  }
  const mac = saved?.devices?.find((item) => item.provider === 'macos');
  const sherpa = saved?.devices?.find((item) => item.provider === 'sherpa');
  const paths = new Map<string, string>();
  const systemOptions = new Map<string, Pick<Transcriber, 'language' | 'translate'>>();
  for (const item of saved?.devices ?? []) {
    if (item.provider === 'sherpa') paths.set(item.model, item.path);
    else if ('language' in item) systemOptions.set(item.model, item);
  }
  const systemAvailable = supportsDevice(providers, 'macos', asr);
  const choices: string[][] = [];
  if (providers.sherpa) choices.push(['sherpa', 'sherpa-onnx']);
  if (systemAvailable) choices.push(['macos', en ? 'System speech' : '系统语音']);
  if (!choices.length) return;
  const preferred = saved?.devices?.find((item) => supportsDevice(providers, item.provider, asr));
  const source = select(
    'offlineProvider',
    en ? 'Offline provider' : '离线来源',
    choices,
    preferred?.provider,
  );
  let offline = Boolean(
    saved?.active && saved.active !== 'online' && supportsDevice(providers, saved.active, asr),
  );
  const tabs = sourceTabs(
    en,
    (value) => {
      if (offline === value) return;
      offline = value;
      form.dispatchEvent(new Event('change', { bubbles: true }));
      refresh();
    },
    box,
  );
  box.before(tabs.group);
  const engine = select(
    'localModel',
    en ? 'Local model' : '本地模型',
    asr
      ? [
          ['sense-voice', modelNames['sense-voice']],
          ['zipformer', modelNames.zipformer + (en ? ' · Streaming (ZH + EN)' : ' · 中英流式')],
          ['whisper-base', modelNames['whisper-base'] + (en ? ' · Multilingual' : ' · 多语言')],
          ['whisper-small', modelNames['whisper-small'] + (en ? ' · Multilingual' : ' · 多语言')],
        ]
      : [
          ['vits', modelNames.vits],
          ['kokoro', modelNames.kokoro + (en ? ' · ZH + EN' : ' · 中英')],
        ],
    sherpa?.model,
  );
  const resources = speechResources(ctx, paths, refresh);
  fields.append(resources.box);
  const model =
    systemAvailable && asr
      ? select(
          'macModel',
          en ? 'System model' : '系统模型',
          [
            ['dictation', 'DictationTranscriber'],
            ['transcription', 'SpeechTranscriber'],
          ],
          mac?.model,
        )
      : undefined;
  const language =
    systemAvailable && asr
      ? select(
          'macLanguage',
          en ? 'Spoken language' : '听写语言',
          [
            ['zh-CN', '简体中文'],
            ['en-US', 'English (US)'],
          ],
          mac && 'language' in mac ? mac.language : en ? 'en-US' : 'zh-CN',
        )
      : undefined;
  const translate =
    systemAvailable && asr
      ? select(
          'translation',
          en ? 'After dictation' : '听写结束后',
          [
            ['off', en ? 'Keep original text' : '保留原文'],
            ['on', en ? 'Translate Chinese ↔ English' : '中英互译'],
          ],
          mac && 'translate' in mac && mac.translate ? 'on' : 'off',
        )
      : undefined;
  const initial = mac && 'voice' in mac ? mac.voice : en ? 'Samantha' : 'Tingting';
  const voice =
    systemAvailable && !asr
      ? select('macVoice', en ? 'System voice' : '系统音色', [[initial, initial]])
      : undefined;
  const hint = document.createElement('small');
  fields.append(hint);
  box.prepend(fields);
  let requested = false,
    voiceError = '';
  function loadVoices() {
    if (!voice || !ctx.deviceSpeech || requested) return;
    requested = true;
    void ctx
      .deviceSpeech('/voices', {})
      .then((voices) => {
        if (!Array.isArray(voices) || !voices.length) throw new Error('speech_resources_missing');
        const names = voices.filter((name): name is string => typeof name === 'string');
        if (!names.includes(initial)) names.unshift(initial);
        voice.replaceChildren(...names.map((name) => new Option(name, name)));
        voice.value = initial;
      })
      .catch((error) => {
        const code = error instanceof Error ? error.message : error;
        voiceError =
          code === 'speech_sandbox_failed'
            ? speechSandboxMessage(en)
            : en
              ? 'Could not read system voices.'
              : '无法读取系统音色。';
      })
      .finally(() => {
        if (form.isConnected) refresh();
      });
  }
  source.onchange = engine.onchange = refresh;
  if (model && language && translate) {
    let currentSystem = model.value;
    model.onchange = () => {
      systemOptions.set(currentSystem, {
        language: language.value as Transcriber['language'],
        translate: translate.value === 'on',
      });
      currentSystem = model.value;
      const options = systemOptions.get(currentSystem);
      language.value = options?.language ?? (en ? 'en-US' : 'zh-CN');
      translate.value = options?.translate ? 'on' : 'off';
      refresh();
    };
  }
  return {
    offline: () => offline,
    ready: () => !offline || source.value !== 'sherpa' || resources.ready(),
    value(): DeviceSpeech {
      if (source.value === 'sherpa')
        return {
          provider: 'sherpa',
          model: engine.value as LocalModel,
          path: paths.get(engine.value) ?? '',
        };
      if (voice) return { provider: 'macos', model: 'say', voice: voice.value };
      return {
        provider: 'macos',
        model: model!.value as 'dictation' | 'transcription',
        language: language!.value as 'zh-CN' | 'en-US',
        translate: translate!.value === 'on',
      };
    },
    refresh(busy: boolean) {
      const system = offline && source.value === 'macos',
        common = offline && source.value === 'sherpa';
      tabs.update(offline, busy);
      resources.show(common ? engine.value : '');
      if (system) loadVoices();
      for (const control of [source, model, language, translate, voice, engine]) {
        if (!control) continue;
        control.disabled = busy;
        const visible =
          control === source ? offline && choices.length > 1 : control === engine ? common : system;
        control.parentElement!.style.display = visible ? '' : 'none';
      }
      hint.style.display = system || common ? '' : 'none';
      if (common) {
        hint.textContent = asr
          ? engine.value === 'zipformer'
            ? en
              ? 'Chinese and English. Text appears while you speak.'
              : '支持中英文，录音时实时显示文字。'
            : en
              ? 'Transcribes after you stop recording.'
              : '停止录音后显示转写结果。'
          : en
            ? 'Read aloud using the downloaded voice.'
            : '使用下载的音色离线朗读。';
      } else if (asr)
        hint.textContent = en
          ? 'macOS 26+ with installed speech resources. Live text stays in the spoken language. Translation requires both offline language packs.'
          : '需 macOS 26 及已安装的识别资源。实时显示原文，结束后翻译需已安装中英离线语言包。';
      else
        hint.textContent =
          voiceError || (en ? 'Uses installed voices on this Mac.' : '使用此 Mac 上已安装的音色。');
      selects.forEach((select) => select.update());
    },
    unmount() {
      resources.unmount();
      selects.forEach((select) => select.unmount());
    },
  };
}
