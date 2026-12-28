import { pcmWave } from '@hi-harness/plugin-sdk';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { withPrivateTempDirectory, createPrivateFile, readPrivateBytesFile } from '@hi-harness/fs';
import { join } from 'node:path';
import {
  adapter,
  executable,
  modelArguments,
  models,
  streamFolder,
  type Model,
} from './catalog.js';
import type { SpeechBackend, SpeechStream } from './server.js';

const sandbox = '/usr/bin/sandbox-exec';
const policy = ['-p', '(version 1)(allow default)(deny network*)'];
const env = { PATH: '/usr/bin:/bin', TMPDIR: tmpdir() };
const exec = promisify(execFile);
async function run(file: string, args: string[], signal: AbortSignal) {
  const { stdout } = await exec(sandbox, [...policy, file, ...args], {
    env,
    signal,
    timeout: 150000,
    maxBuffer: 4 * 1024 * 1024,
    killSignal: 'SIGKILL',
  });
  return stdout;
}
async function writeFile(path: string, data: Buffer) {
  const file = await createPrivateFile(path);
  try {
    await file.writeFile(data);
  } finally {
    await file.close();
  }
}
async function readWave(path: string, limit: number) {
  const file = await readPrivateBytesFile(path, limit);
  if (!file) throw Error('Missing audio');
  return Buffer.from(file.bytes);
}

function waveData(wav: Buffer) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return;
  let format = false;
  for (let pos = 12; pos + 8 <= wav.length; ) {
    const size = wav.readUInt32LE(pos + 4),
      data = pos + 8;
    if (data + size > wav.length) return;
    const type = wav.toString('ascii', pos, pos + 4);
    if (type === 'fmt ' && size >= 16)
      format =
        wav.readUInt16LE(data) === 1 &&
        wav.readUInt16LE(data + 2) === 1 &&
        wav.readUInt32LE(data + 4) === 16000 &&
        wav.readUInt16LE(data + 14) === 16;
    if (type === 'data' && format && size && size % 2 === 0) return wav.subarray(data, data + size);
    pos = data + size + (size % 2);
  }
}

async function samples(input: Buffer, dir: string, signal: AbortSignal) {
  const raw = waveData(input);
  if (raw) return raw;
  const path = join(dir, 'input');
  const output = join(dir, 'converted.wav');
  await writeFile(path, input);
  await run(
    '/usr/bin/afconvert',
    ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', path, output],
    signal,
  );
  const result = waveData(await readWave(output, 10000000));
  if (!result) throw Error('Invalid speech audio');
  return result;
}

// Balance Whisper segments so the 29.5 second window never truncates a recording.
export function segments(pcm: Buffer, whisper: boolean) {
  const n = whisper ? Math.ceil(pcm.length / (29 * 32000)) : 1;
  const offset = (i: number) => Math.floor((i * pcm.length) / 2 / n) * 2;
  return Array.from({ length: n }, (_, i) => pcm.subarray(offset(i), offset(i + 1)));
}

export function macSpeech(root: string): SpeechBackend {
  const args = (model: Model) => modelArguments(model, join(root, models[model].folder));
  async function stream(): Promise<SpeechStream> {
    const files = await args('zipformer');
    const child = spawn(
      sandbox,
      [
        ...policy,
        process.execPath,
        fileURLToPath(new URL('./zipformer.js', import.meta.url)),
        join(root, streamFolder, adapter.folder),
        ...files,
      ],
      { env, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    const reader = createInterface({ input: child.stdout });
    const lines = reader[Symbol.asyncIterator]();
    const close = () => {
      reader.close();
      child.stdin.destroy();
      child.kill('SIGKILL');
    };
    child.on('error', close);
    child.stdin.on('error', close);
    async function send(pcm: Buffer) {
      if (child.stdin.destroyed) throw Error('Speech stream ended');
      child.stdin.write(pcm.toString('base64') + '\n');
      const next = await lines.next();
      if (next.done) throw Error('Speech stream ended');
      const text: unknown = JSON.parse(next.value);
      if (typeof text !== 'string') throw Error('Invalid transcript');
      return text;
    }
    return { push: send, finish: () => send(Buffer.alloc(0)), close };
  }
  return {
    stream,
    async transcribe(model, input, signal) {
      return withPrivateTempDirectory(async (dir) => {
        const pcm = await samples(input, dir, signal);
        if (pcm.length > 300 * 32000) throw Error('Audio exceeds five minutes');
        if (model === 'zipformer') {
          const session = await stream();
          const stop = () => session.close();
          signal.addEventListener('abort', stop, { once: true });
          try {
            signal.throwIfAborted();
            for (let pos = 0; pos < pcm.length; pos += 32000)
              await session.push(pcm.subarray(pos, pos + 32000));
            return await session.finish();
          } finally {
            signal.removeEventListener('abort', stop);
            stop();
          }
        }
        const paths: string[] = [];
        for (const chunk of segments(pcm, model.startsWith('whisper-'))) {
          const path = join(dir, paths.length + '.wav');
          await writeFile(path, pcmWave(chunk, 16000));
          paths.push(path);
        }
        const stdout = await run(
          executable(root, model),
          [...(await args(model)), ...paths],
          signal,
        );
        const lines = stdout.trim().split(/\r?\n/);
        if (lines.length !== paths.length) throw Error('Incomplete speech result');
        return lines
          .map((line) => {
            const result = JSON.parse(line);
            if (typeof result.text !== 'string') throw Error('Invalid speech result');
            return result.text as string;
          })
          .filter(Boolean)
          .join(' ');
      });
    },
    async synthesize(model, text, signal) {
      return withPrivateTempDirectory(async (dir) => {
        const file = join(dir, 'voice.wav');
        const options = await args(model);
        const program = executable(root, model);
        if (options.some((arg) => arg.startsWith('--vits-data-dir='))) {
          const help = await run(program, ['--help'], signal);
          const line = help.split('\n').find((line) => line.trim().startsWith('--vits-data-dir '));
          if (!line || !/espeak-ng/i.test(line) || /deprecated|ignored since/i.test(line))
            throw Error('VITS requires lexicon.txt');
        }
        await run(program, [...options, '--output-filename=' + file, '--', text], signal);
        const bytes = await readWave(file, 16 * 1024 * 1024);
        if (
          bytes.length <= 44 ||
          bytes.toString('ascii', 0, 4) !== 'RIFF' ||
          bytes.toString('ascii', 8, 12) !== 'WAVE'
        )
          throw Error('Invalid WAV');
        return bytes;
      });
    },
  };
}
