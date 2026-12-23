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

function requirements(model: LocalModel, en: boolean) {
  const bin = '/opt/homebrew/bin ' + (en ? 'or' : '或') + ' /usr/local/bin';
  if (model === 'zipformer')
    return en
      ? 'Streaming Chinese + English. Install Node and sherpa-onnx-node globally under /opt/homebrew or /usr/local. Select a folder with encoder, decoder and joiner ONNX files and tokens.txt.'
      : '中英流式识别。在 /opt/homebrew 或 /usr/local 全局安装 Node 和 sherpa-onnx-node。请选择含 encoder、decoder、joiner 三个 ONNX 文件及 tokens.txt 的目录。';
  const cli =
    model === 'vits' || model === 'kokoro' ? 'sherpa-onnx-offline-tts' : 'sherpa-onnx-offline';
  const install = en ? `Requires ${cli} in ${bin}. ` : `需在 ${bin} 安装 ${cli}。`;
  if (model === 'whisper-base' || model === 'whisper-small') {
    const name = model.slice('whisper-'.length);
    return (
      install +
      (en
        ? `Multilingual, on stop. Select a folder with ${name}-encoder[.int8].onnx, ${name}-decoder[.int8].onnx and ${name}-tokens.txt.`
        : `多语言，停止后转写。请选择含 ${name}-encoder[.int8].onnx、${name}-decoder[.int8].onnx 和 ${name}-tokens.txt 的目录。`)
    );
  }
  if (model === 'kokoro')
    return (
      install +
      (en
        ? 'Select the Kokoro v1.1 folder with model.int8.onnx or model.onnx, voices.bin, tokens.txt, lexicon-zh.txt, lexicon-us-en.txt and espeak-ng-data.'
        : '请选择 Kokoro v1.1 目录，含 model.int8.onnx 或 model.onnx，另需 voices.bin、tokens.txt、lexicon-zh.txt、lexicon-us-en.txt 和 espeak-ng-data。')
    );
  return (
    install +
    (en
      ? 'Requires tokens.txt beside the model. Select a file if several ONNX files exist. ' +
        (model === 'sense-voice'
          ? 'Transcribes on stop.'
          : 'Include lexicon.txt. Only sherpa-onnx 1.x with eSpeak support can use espeak-ng-data instead.')
      : '需同目录的 tokens.txt。多个 ONNX 文件时请指定文件。' +
        (model === 'sense-voice'
          ? '停止后转写。'
          : '还需 lexicon.txt。仅支持 eSpeak 的 sherpa-onnx 1.x 可改用 espeak-ng-data。'))
  );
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
  const source = select(
    'speechSource',
    en ? 'Speech provider' : '语音来源',
    [
      ['online', en ? 'Online · API' : '在线 · API'],
      [
        'sherpa',
        en ? 'Offline · sherpa-onnx (cross-platform models)' : '离线 · sherpa-onnx（通用模型）',
      ],
      ['macos', en ? 'Offline · System (Mac only)' : '离线 · 系统语音（仅 Mac）'],
    ],
    saved?.active,
  );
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
  const path = field(
    'modelPath',
    en ? 'Local model path' : '本地模型路径',
    document.createElement('input'),
  );
  path.placeholder = '/…/sherpa-onnx-model/';
  path.value = sherpa?.path ?? '';
  path.spellcheck = false;
  const model = asr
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
  const language = asr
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
  const translate = asr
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
  const voice = !asr
    ? select('macVoice', en ? 'System voice' : '系统音色', [[initial, initial]])
    : undefined;
  const hint = document.createElement('small');
  fields.append(hint);
  box.prepend(fields);
  let requested = false,
    voiceError = false;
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
      .catch(() => {
        voiceError = true;
      })
      .finally(() => {
        if (form.isConnected) refresh();
      });
  }
  source.onchange = path.oninput = refresh;
  let currentModel = engine.value;
  engine.onchange = () => {
    paths.set(currentModel, path.value);
    currentModel = engine.value;
    path.value = paths.get(currentModel) ?? '';
    refresh();
  };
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
    offline: () => source.value !== 'online',
    value(): DeviceSpeech {
      if (source.value === 'sherpa')
        return {
          provider: 'sherpa',
          model: engine.value as LocalModel,
          path: path.value.trim(),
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
      const system = source.value === 'macos',
        common = source.value === 'sherpa';
      if (system) loadVoices();
      for (const control of [source, model, language, translate, voice, engine, path]) {
        if (!control) continue;
        control.disabled = busy;
        const visible =
          control === source || (control === engine || control === path ? common : system);
        control.parentElement!.style.display = visible ? '' : 'none';
      }
      hint.style.display = system || common ? '' : 'none';
      if (!ctx.deviceSpeech)
        hint.textContent = en
          ? 'Offline execution currently requires the Mac desktop app. Windows is not supported yet.'
          : '离线执行目前需要 Mac 桌面应用，Windows 暂未实现。';
      else if (common) hint.textContent = requirements(engine.value as LocalModel, en);
      else if (asr)
        hint.textContent = en
          ? 'macOS 26+ with installed speech resources. Live text stays in the spoken language. Translation requires both offline language packs.'
          : '需 macOS 26 及已安装的识别资源。实时显示原文，结束后翻译需已安装中英离线语言包。';
      else
        hint.textContent = voiceError
          ? en
            ? 'Could not read system voices.'
            : '无法读取系统音色。'
          : en
            ? 'Uses installed voices on this Mac.'
            : '使用此 Mac 上已安装的音色。';
      selects.forEach((select) => select.update());
    },
    unmount() {
      selects.forEach((select) => select.unmount());
    },
  };
}
