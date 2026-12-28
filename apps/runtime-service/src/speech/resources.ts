import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { installPrivateDirectory, createPrivateFile, createPrivateDirectory } from '@hi-harness/fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  adapter,
  addon,
  cli,
  engineReady,
  engineInstalled,
  modelArguments,
  models,
  streamFolder,
  type Archive,
  type Model,
} from './catalog.js';

const exec = promisify(execFile);
type Progress = { state: 'downloading' | 'verifying'; bytes: number; received: number };
type Failure = 'network' | 'verification' | 'install';

async function extract(
  archive: Archive,
  target: string,
  scratch: string,
  progress: Progress,
  signal: AbortSignal,
) {
  const file = join(scratch, archive.folder + '.archive');
  progress.state = 'downloading';
  const response = await fetch(archive.url, { signal, redirect: 'follow' }).catch(() => {
    throw Error('network');
  });
  if (!response.ok || !response.body || !response.url.startsWith('https://')) {
    await response.body?.cancel();
    throw Error('network');
  }
  const out = await createPrivateFile(file);
  let size = 0;
  const hash = createHash('sha256');
  try {
    for await (const part of response.body) {
      size += part.byteLength;
      if (size > archive.size) throw Error('verification');
      hash.update(part);
      await out.writeFile(part);
      progress.received += part.byteLength;
    }
  } finally {
    await out.close();
  }
  progress.state = 'verifying';
  if (size !== archive.size || hash.digest('hex') !== archive.digest) throw Error('verification');
  // bsdtar counts the leading "./" in the pinned AISHELL-3 release as a component.
  const strip = archive === models.vits ? '2' : '1';
  await exec(
    '/usr/bin/tar',
    ['-xf', file, '-C', target, '--strip-components', strip, '--no-same-owner'],
    { signal, timeout: 300000 },
  );
}

export class SpeechResources {
  private active?: { model: Model; progress: Progress; done: Promise<void> };
  private failures = new Map<Model, Failure>();
  private abort = new AbortController();
  constructor(private root: string) {}
  async close() {
    this.abort.abort();
    await this.active?.done;
  }
  async request(model: Model, install = false) {
    const archive = models[model];
    const engine = await engineReady(this.root, model);
    const valid = await modelArguments(model, join(this.root, archive.folder)).then(
      () => true,
      () => false,
    );
    const engines = model === 'zipformer' ? [adapter, addon] : [cli];
    const bytes =
      (valid ? 0 : archive.size) + (engine ? 0 : engines.reduce((n, item) => n + item.size, 0));
    if (engine && valid) return { state: 'ready' };
    if (this.active)
      return this.active.model === model ? { ...this.active.progress } : { state: 'busy' };
    if (!install) {
      const error = this.failures.get(model);
      if (error) return { state: 'failed', error, bytes };
      return { state: valid ? 'engine' : 'missing', bytes };
    }
    this.abort.signal.throwIfAborted();
    this.failures.delete(model);
    const progress: Progress = { state: 'downloading', received: 0, bytes };
    const done = this.install(model, engine ? [] : engines, !valid, progress)
      .catch((error) => {
        const reason = error instanceof Error ? error.message : 'install';
        this.failures.set(
          model,
          reason === 'network' || reason === 'verification' ? reason : 'install',
        );
      })
      .finally(() => {
        delete this.active;
      });
    this.active = { model, progress, done };
    return { ...progress };
  }
  private async install(model: Model, engines: Archive[], needsModel: boolean, progress: Progress) {
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(1800000)]);
    if (engines.length) {
      const name = model === 'zipformer' ? streamFolder : cli.folder;
      await installPrivateDirectory(join(this.root, name), async (payload, scratch) => {
        for (const archive of engines) {
          const dir = model === 'zipformer' ? join(payload, archive.folder) : payload;
          if (dir !== payload) await createPrivateDirectory(dir);
          await extract(archive, dir, scratch, progress, signal);
        }
        if (!(await engineInstalled(payload, model))) throw Error('verification');
        signal.throwIfAborted();
      });
    }
    if (needsModel) {
      const archive = models[model];
      await installPrivateDirectory(join(this.root, archive.folder), async (payload, scratch) => {
        await extract(archive, payload, scratch, progress, signal);
        await modelArguments(model, payload);
        signal.throwIfAborted();
      });
    }
  }
}
