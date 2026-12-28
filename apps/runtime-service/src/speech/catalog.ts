import {
  isLocalExecutableFile,
  isLocalRegularFile,
  getLocalFileSizeBytes,
  listRegularFiles,
} from '@hi-harness/fs';
import { join } from 'node:path';

export type Archive = { folder: string; size: number; digest: string; url: string };
function release(folder: string, size: number, digest: string, tag: string): Archive {
  return {
    folder,
    size,
    digest,
    url:
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/' + tag + '/' + folder + '.tar.bz2',
  };
}
function npm(folder: string, size: number, digest: string): Archive {
  return {
    folder,
    size,
    digest,
    url: 'https://registry.npmjs.org/' + folder + '/-/' + folder + '-2.0.4.tgz',
  };
}

export const models = {
  zipformer: release(
    'sherpa-onnx-streaming-zipformer-small-bilingual-zh-en-2023-02-16',
    458187351,
    '2b7c63322b32e5e0f2526043a1103366119ca58dd615cd7105a37c01db9553d7',
    'asr-models',
  ),
  'sense-voice': release(
    'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17',
    163002883,
    '7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e',
    'asr-models',
  ),
  'whisper-base': release(
    'sherpa-onnx-whisper-base',
    207557382,
    '911b2083efd7c0dca2ac3b358b75222660dc09fb716d64fbfc417ba6c99ff3de',
    'asr-models',
  ),
  'whisper-small': release(
    'sherpa-onnx-whisper-small',
    639387718,
    '486a46afbb7ba798507190ffe02fea2dd726049af212e774537efac6afb210a6',
    'asr-models',
  ),
  vits: release(
    'vits-zh-aishell3',
    146922607,
    'c476bd76d7a25171014bdc1e3a38422f5af2045f43852d90dc4df67660482e20',
    'tts-models',
  ),
  kokoro: release(
    'kokoro-multi-lang-v1_1',
    364855331,
    'b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed',
    'tts-models',
  ),
};
export type Model = keyof typeof models;
export function isModel(name: unknown): name is Model {
  return typeof name === 'string' && Object.hasOwn(models, name);
}
export const outputModel = (model: Model) => model === 'vits' || model === 'kokoro';

export const cli = release(
  'sherpa-onnx-v1.12.40-osx-arm64-shared',
  25848598,
  'd01596a71a3bfd1722a7730e0512146686aaf5ecca8b85cc343f4342d0c9ab6c',
  'v1.12.40',
);
export const adapter = npm(
  'sherpa-onnx-node',
  15399,
  '0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a',
);
export const addon = npm(
  'sherpa-onnx-darwin-arm64',
  10822267,
  'a282cf279c5e437dc66646508952131da7f98c791bdd7c73f7031dcc406c1be0',
);
export const streamFolder = 'streaming-2.0.4';

export function executable(root: string, model: Model) {
  return join(
    root,
    cli.folder,
    'bin',
    outputModel(model) ? 'sherpa-onnx-offline-tts' : 'sherpa-onnx-offline',
  );
}
export async function engineReady(root: string, model: Model) {
  return engineInstalled(join(root, model === 'zipformer' ? streamFolder : cli.folder), model);
}
export async function engineInstalled(dir: string, model: Model) {
  if (model === 'zipformer')
    return (
      (await isLocalRegularFile(join(dir, adapter.folder, 'package.json'))) &&
      isLocalRegularFile(join(dir, addon.folder, 'sherpa-onnx.node'))
    );
  return isLocalExecutableFile(
    join(dir, 'bin', outputModel(model) ? 'sherpa-onnx-offline-tts' : 'sherpa-onnx-offline'),
  );
}

// Only the Runtime catalog selects paths. A remote client cannot point inference at a host file.
export async function modelArguments(model: Model, dir: string) {
  const files = new Set(await listRegularFiles(dir));
  const requireFile = async (file: string) => {
    const path = join(dir, file);
    if (!(await getLocalFileSizeBytes(path))) throw Error('Invalid speech file');
    return path;
  };
  if (model === 'zipformer') {
    const stem =
      files.has('encoder-epoch-99-avg-1.int8.onnx') || files.has('encoder-epoch-99-avg-1.onnx')
        ? '-epoch-99-avg-1'
        : '';
    const component = (name: string) => {
      const base = name + stem;
      // Quantized decoders in the bilingual release can lose words in long partials.
      return requireFile(
        (name !== 'decoder' || !files.has(base + '.onnx')) && files.has(base + '.int8.onnx')
          ? base + '.int8.onnx'
          : base + '.onnx',
      );
    };
    return Promise.all([
      component('encoder'),
      component('decoder'),
      component('joiner'),
      requireFile('tokens.txt'),
    ]);
  }
  if (model === 'whisper-base' || model === 'whisper-small') {
    const size = model.slice('whisper-'.length);
    const suffix =
      files.has(size + '-encoder.int8.onnx') && files.has(size + '-decoder.int8.onnx')
        ? '.int8.onnx'
        : '.onnx';
    return [
      '--whisper-encoder=' + (await requireFile(size + '-encoder' + suffix)),
      '--whisper-decoder=' + (await requireFile(size + '-decoder' + suffix)),
      '--tokens=' + (await requireFile(size + '-tokens.txt')),
      '--whisper-task=transcribe',
    ];
  }
  const tokens = await requireFile('tokens.txt');
  const dataDir = async () => {
    for (const file of ['phontab', 'phonindex', 'phondata', 'intonations'])
      await requireFile('espeak-ng-data/' + file);
    return join(dir, 'espeak-ng-data');
  };
  if (model === 'kokoro') {
    const rules = await Promise.all(
      ['phone-zh.fst', 'date-zh.fst', 'number-zh.fst'].filter((f) => files.has(f)).map(requireFile),
    );
    return [
      '--kokoro-model=' +
        (await requireFile(files.has('model.int8.onnx') ? 'model.int8.onnx' : 'model.onnx')),
      '--kokoro-voices=' + (await requireFile('voices.bin')),
      '--kokoro-tokens=' + tokens,
      '--kokoro-lexicon=' +
        (await requireFile('lexicon-us-en.txt')) +
        ',' +
        (await requireFile('lexicon-zh.txt')),
      '--kokoro-data-dir=' + (await dataDir()),
      '--sid=3',
      ...(rules.length ? ['--tts-rule-fsts=' + rules.join(',')] : []),
    ];
  }
  const candidates = [...files].filter((f) => f.endsWith('.onnx') && !f.startsWith('.'));
  // The pinned AISHELL-3 archive contains both FP32 and INT8 in the same directory.
  const name =
    model === 'vits' && files.has('vits-aishell3.onnx')
      ? 'vits-aishell3.onnx'
      : candidates.length === 1
        ? candidates[0]
        : undefined;
  if (!name || files.has('voices.bin')) throw Error('Ambiguous speech model');
  const file = await requireFile(name);
  if (model === 'sense-voice') return ['--tokens=' + tokens, '--sense-voice-model=' + file];
  return [
    '--vits-model=' + file,
    '--vits-tokens=' + tokens,
    files.has('lexicon.txt')
      ? '--vits-lexicon=' + (await requireFile('lexicon.txt'))
      : '--vits-data-dir=' + (await dataDir()),
  ];
}
