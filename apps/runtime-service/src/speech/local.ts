import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationError } from '@hi-harness/contracts';
import type { LocalSpeech, SpeechConnection } from '@hi-harness/plugin-sdk';
import { isModel } from './catalog.js';
import { SpeechResources } from './resources.js';

const unavailable = () => new ApplicationError('unavailable', 'Runtime speech unavailable');
export async function launchSpeechWorker(root: string) {
  const token = randomBytes(32).toString('base64url');
  const worker = fork(new URL('./worker.js', import.meta.url), [], {
    execArgv: [],
    env: { PATH: '/usr/bin:/bin', TMPDIR: tmpdir() },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const stopped = new AbortController();
  const exited = new Promise<void>((resolve) => {
    const done = () => {
      stopped.abort();
      resolve();
    };
    worker.once('exit', done);
    worker.once('error', done);
  });
  const close = async () => {
    if (worker.connected) worker.disconnect();
    const timer = setTimeout(() => worker.kill('SIGKILL'), 4000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(10000)]);
    const ready = once(worker, 'message', { signal });
    // The secret travels only over the inherited IPC pipe, never argv or the environment.
    worker.send({ token, root });
    const [{ port }] = await ready;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw unavailable();
    const origin = 'http://127.0.0.1:' + port;
    const headers = { authorization: 'Bearer ' + token };
    const response = await fetch(origin + '/healthz', { headers, signal, redirect: 'error' });
    if (!response.ok || ((await response.json()) as { status: string }).status !== 'ok')
      throw unavailable();
    return { origin, headers, pid: worker.pid, exited, close };
  } catch {
    await close();
    throw unavailable();
  }
}

export function localSpeech(dataRoot: string): LocalSpeech & { close(): Promise<void> } {
  const root = join(dataRoot, 'speech-resources');
  const resources = new SpeechResources(root);
  let pending: ReturnType<typeof launchSpeechWorker> | undefined;
  let closed = false;
  function start() {
    if (closed) throw unavailable();
    if (!pending) {
      const launching = launchSpeechWorker(root);
      pending = launching;
      const reset = () => {
        if (pending === launching) pending = undefined;
      };
      void launching.then((worker) => worker.exited.then(reset), reset);
    }
    return pending;
  }
  return {
    supported: process.platform === 'darwin' && process.arch === 'arm64',
    async resources(model, install) {
      if (!this.supported || closed || !isModel(model)) return { state: 'unavailable' };
      return resources.request(model, install);
    },
    async connection(model): Promise<SpeechConnection> {
      if ((await this.resources(model, false)).state !== 'ready') throw unavailable();
      const { origin, headers } = await start();
      if (closed) throw unavailable();
      return {
        model,
        baseUrl: origin + '/v1',
        headers: { ...headers },
        local: true,
        realtimeModel: model === 'zipformer' ? model : '',
        voice: 'default',
      };
    },
    async close() {
      closed = true;
      await Promise.all([
        resources.close(),
        pending?.then(
          (worker) => worker.close(),
          () => {},
        ),
      ]);
    },
  };
}
