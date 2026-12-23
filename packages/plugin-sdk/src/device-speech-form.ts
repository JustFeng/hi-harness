import type { PluginUiContext } from './browser.js';
import type { DeviceProvider, DeviceSpeech } from './device-speech.js';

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
    asr ? [['sense-voice', 'SenseVoice']] : [['vits', 'VITS']],
    sherpa?.model,
  );
  const path = field(
    'modelPath',
    en ? 'Local model directory or ONNX file' : '本地模型目录或 ONNX 文件',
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
  return {
    offline: () => source.value !== 'online',
    value(): DeviceSpeech {
      if (source.value === 'sherpa')
        return {
          provider: 'sherpa',
          model: engine.value as 'sense-voice' | 'vits',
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
      else if (common) {
        const cli = asr ? 'sherpa-onnx-offline' : 'sherpa-onnx-offline-tts';
        hint.textContent = en
          ? 'Requires ' +
            cli +
            ' in /opt/homebrew/bin or /usr/local/bin and tokens.txt beside the model. Select a file if several ONNX files exist. ' +
            (asr ? 'Transcribes after stopping.' : 'Also requires lexicon.txt or espeak-ng-data.')
          : '需要在 /opt/homebrew/bin 或 /usr/local/bin 安装 ' +
            cli +
            '，模型同目录需有 tokens.txt。多个 ONNX 文件时请指定文件。' +
            (asr ? '停止录音后转写。' : '还需 lexicon.txt 或 espeak-ng-data。');
      } else if (asr)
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
