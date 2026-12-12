import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import test from 'node:test';
import WebSocket from 'ws';
import { directLanExtension, startDirectLanServer } from '../extension.mjs';
import {
  createSecureTransport,
  generateIdentity,
  pairDevice,
} from '../vendor/secure-transport/index.js';

test('Direct LAN manifest, desktop integrity and installable package', async () => {
  const root = new URL('../', import.meta.url);
  const pkg = JSON.parse(await readFile(new URL('package.json', root)));
  assert.equal(pkg.name, '@justfeng/hi-harness-direct-plugin');
  assert.equal(pkg.hhPlugin.export, 'directLanExtension');
  assert.equal(pkg.version, directLanExtension.manifest.version);
  assert.equal(directLanExtension.manifest.id, 'direct-lan-connector');
  for (const { path, sha256 } of pkg.hhPlugin.ui.files) {
    const bytes = await readFile(new URL('ui/' + path, root));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
  }
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: root }));
  for (const name of [
    'extension.mjs',
    'tls.mjs',
    'x509.mjs',
    'vendor/secure-transport/index.js',
    'ui/index.js',
    'ui/style.css',
  ])
    assert.ok(pack.files.some((f) => f.path === name));
});

test('Direct LAN waits for enablement before loading and updating saved settings', async (t) => {
  const root = await mkdtemp(tmpdir() + '/hh-direct-');
  const env = {
    HH_DEV_DATA_ROOT: process.env.HH_DEV_DATA_ROOT,
    HH_DEV_CONNECTION_FILE: process.env.HH_DEV_CONNECTION_FILE,
  };
  let instance;
  t.after(async () => {
    for (const [key, value] of Object.entries(env))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await instance?.stop();
    await rm(root, { recursive: true, force: true });
  });
  process.env.HH_DEV_DATA_ROOT = root;
  process.env.HH_DEV_CONNECTION_FILE = root + '/descriptor.json';
  await writeFile(process.env.HH_DEV_CONNECTION_FILE, '{}');

  const routes = new Map();
  const saved = { bindHost: '127.0.0.1', port: 0, hostName: 'Studio', clientAppUrl: '' };
  let enabled = false;
  const reads = [];
  const writes = [];
  instance = await directLanExtension.create({
    http: { register: ({ method, path, handle }) => routes.set(method + ' ' + path, handle) },
    storage: {
      get(id) {
        reads.push(id);
        if (!enabled) throw new Error('Plugin is not enabled');
        return Promise.resolve({ revision: 7, value: saved });
      },
      put(input) {
        writes.push(input);
        if (!enabled) throw new Error('Plugin is not enabled');
        return Promise.resolve({ revision: 8, value: input.value });
      },
    },
  });
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
  enabled = true;

  const status = routes.get('GET /status');
  const results = await Promise.all([status(), status()]);
  for (const result of results) assert.deepEqual(result.body.status.settings, saved);
  const next = { ...saved, hostName: 'Office' };
  const connected = await routes.get('POST /connect')({ body: next });
  assert.equal(connected.body.ok, true, connected.body.message);
  assert.deepEqual(writes, [{ id: 'direct-lan-settings', expectedRevision: 7, value: next }]);
  assert.deepEqual((await status()).body.status.settings, next);
  assert.deepEqual(reads, ['direct-lan-settings']);
});

test(
  'trusted HTTPS/WSS direct pairing, profile, alias, JSON, binary, sync and revoke',
  { timeout: 10000 },
  async (t) => {
    const stateDir = await mkdtemp(tmpdir() + '/hh-direct-');
    const connector = await startDirectLanServer({
      stateDir,
      bindHost: '127.0.0.1',
      port: 0,
      hostName: 'Studio',
      clientAppUrl: 'https://app.example/',
      async readRuntimeClient() {
        return {
          request(method, path, body, input) {
            if (path === '/v1/chat/attachments')
              return { status: 200, headers: {}, bodyBase64: input.bodyBase64 };
            assert.equal(path, '/v1/tasks');
            return { body, agent: input.headers['X-Agent-Id'] };
          },
          openSync({ agentId, onEvent }) {
            onEvent({ type: 'ready', agentId });
            return { close() {} };
          },
        };
      },
    });
    t.after(async () => {
      await connector.close();
      await rm(stateDir, { recursive: true, force: true });
    });
    const { invite, directUri, pairUrl, qrDataUrl } = await connector.createDirectPairInvite();
    assert.equal(invite.relayUrl, undefined);
    assert.match(qrDataUrl, /^data:image\/png/);
    assert.equal(pairUrl, 'https://app.example/#/pair?d=' + directUri.split('=')[1]);
    assert.deepEqual(JSON.parse(Buffer.from(directUri.split('=')[1], 'base64url')), invite);
    const ca = await readFile(stateDir + '/tls/ca.crt');
    function send(path, body) {
      return new Promise((resolve, reject) => {
        const req = request(
          invite.directUrl + path,
          { ca, method: body ? 'POST' : 'GET' },
          async (res) => {
            assert.equal(res.headers['access-control-allow-origin'], '*');
            let data = '';
            for await (const chunk of res) data += chunk;
            if (res.statusCode !== 200)
              return reject(
                Object.assign(new Error(JSON.parse(data).error), { status: res.statusCode }),
              );
            resolve(path === '/ca.crt' ? data : JSON.parse(data));
          },
        );
        req.on('error', reject);
        req.end(body ? JSON.stringify(body) : undefined);
      });
    }
    assert.equal(await send('/ca.crt'), String(ca));
    assert.equal((await send('/healthz')).hostId, invite.hostId);
    const channel = {
      exchange: (frame) => send('/v1/e2ee/rpc', frame),
      openStream(handlers) {
        const ws = new WebSocket(invite.directUrl.replace('https', 'wss') + '/v1/e2ee/stream', {
          ca,
        });
        ws.on('open', handlers.onOpen);
        ws.on('error', handlers.onError);
        ws.on('close', handlers.onClose);
        ws.on('message', (raw) => handlers.onFrame(JSON.parse(raw)));
        return { send: (frame) => ws.send(JSON.stringify(frame)), close: () => ws.close() };
      },
    };
    const options = {
      ...invite,
      channel,
      deviceIdentity: await generateIdentity(),
      agentId: 'second',
    };
    await pairDevice({ ...options, deviceName: 'Phone', deviceModel: 'Pixel 8' });
    const client = await createSecureTransport(options);
    t.after(() => client.close());
    const device = await connector.host.renameDevice(client.deviceId, 'Guest');
    assert.equal(device.deviceName, 'Phone');
    assert.equal(device.deviceModel, 'Pixel 8');
    await client.chat.request('/v1/client/device-profile', 'POST', { deviceName: 'New' });
    const [saved] = JSON.parse(await readFile(stateDir + '/trusted-devices.json'));
    assert.equal(saved.deviceName, 'New');
    assert.equal(saved.alias, 'Guest');
    assert.deepEqual(await client.chat.request('/v1/tasks', 'POST', { a: 1 }), {
      body: { a: 1 },
      agent: 'second',
    });
    assert.equal(
      (
        await client.requestRaw({
          method: 'POST',
          path: '/v1/chat/attachments',
          bodyBase64: 'AP8=',
          responseType: 'base64',
        })
      ).bodyBase64,
      'AP8=',
    );
    const ready = Promise.withResolvers(),
      closed = Promise.withResolvers();
    client.sync('cursor', { message: ready.resolve, error: ready.reject, close: closed.resolve });
    assert.deepEqual(await ready.promise, { type: 'ready', agentId: 'second' });
    await connector.host.revokeDevice(client.deviceId);
    await closed.promise;
    await assert.rejects(client.chat.request('/v1/tasks'), /untrusted_device/);
  },
);
