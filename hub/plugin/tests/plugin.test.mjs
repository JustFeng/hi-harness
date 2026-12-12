import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { hubConnectorExtension, startHubConnector } from '../extension.mjs';
import { createLoopbackRuntimeClient, isAllowedRoute } from '../routes.mjs';
import { parseHubPairingUri } from '../vendor/secure-transport/index.js';

test('standalone manifest exports the extension and pins both desktop resources', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const { ui } = manifest.hhPlugin;
  assert.equal(hubConnectorExtension.manifest.version, manifest.version);
  assert.equal(manifest.hhPlugin.export, 'hubConnectorExtension');
  assert.deepEqual(
    ui.files.map((file) => file.path),
    ['index.js', 'style.css'],
  );
  for (const { path, sha256 } of ui.files) {
    const bytes = await readFile(new URL('../ui/' + path, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
  }
});

test('remote route policy covers chat, attachments, tasks and presence without host administration', () => {
  for (const [method, paths] of Object.entries({
    GET: [
      '/status',
      '/auth/session',
      '/me',
      '/agents',
      '/runtime-profiles/test/models',
      '/chat/references',
      '/chat/attachments/a/content',
      '/chat/history-sources',
      '/chat/conversations/main/artifacts/a/preview',
      '/activity',
      '/notifications?limit=1',
      '/outputs/channels',
      '/events/a',
      '/memory-store/list',
      '/conversations',
    ],
    POST: [
      '/chat/attachments',
      '/outputs/presence',
      '/chat/conversations/a/steer',
      '/chat/conversations/a/user-input',
      '/chat/conversations/a/approvals/1',
      '/goals/a/state',
      '/tasks/a/confirm',
      '/notifications/read',
      '/chat/references/list',
    ],
    PATCH: ['/chat/sidechats/a', '/goals/a'],
    PUT: ['/chat/conversations/a', '/tasks/a'],
    DELETE: ['/outputs/a'],
  }))
    for (const path of paths) assert.ok(isAllowedRoute(method, '/v1' + path), method + ' ' + path);
  for (const path of [
    '/v1/plugins',
    '/v1/accounts/direct-access',
    '/v1/auth/login',
    '/v1/chat/attachments',
    '/v1/goals/../plugins',
    '/v1/goals/%2e%2E/plugins',
    '/v1/goals/%252e%252E/plugins',
    '/v1/tasks/%2faccounts',
    '/v1/tasks/%',
    '//other.example/v1/status',
  ])
    assert.equal(isAllowedRoute('GET', path), false, path);
  assert.equal(isAllowedRoute('DELETE', '/v1/status'), false);
});

test('native and Web invitations share a single ticket and a persistent private host key', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hub-plugin-'));
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(relay, 'listening');
  const hostToken = randomBytes(24).toString('hex');
  const relayUrl = 'http://127.0.0.1:' + relay.address().port;
  const options = { stateDir, relayUrl, hostToken, hostName: 'Demo' };
  let connector;
  t.after(async () => {
    connector?.close();
    for (const socket of relay.clients) socket.terminate();
    relay.close();
    await rm(stateDir, { recursive: true, force: true });
  });
  const opened = once(relay, 'connection');
  connector = await startHubConnector({ ...options, clientAppUrl: 'https://app.example/demo/' });
  const [, req] = await opened;
  assert.equal(req.headers.authorization, 'Bearer ' + hostToken);
  assert.ok(!req.url.includes(hostToken));
  const first = await connector.createHubPairInvite();
  assert.match(first.hhhubUri, /^hhhub:\/\/v1\?d=/);
  assert.ok(first.pairUrl.startsWith('https://app.example/demo/#/pair?d='));
  for (const url of [first.pairUrl, first.hhhubUri])
    assert.deepEqual(parseHubPairingUri(url, { allowInsecureLoopbackHttp: true }), first.invite);
  assert.ok(!JSON.stringify(first).includes(hostToken));
  assert.match(first.qrDataUrl, /^data:image\/png;base64,/);
  assert.equal((await stat(join(stateDir, 'host-identity.json'))).mode & 0o777, 0o600);
  connector.close();
  connector = await startHubConnector(options);
  const second = await connector.createHubPairInvite();
  assert.equal(second.invite.hostId, first.invite.hostId);
  assert.equal(second.pairUrl, null);
  assert.notEqual(second.invite.pairCode, first.invite.pairCode);
  assert.match(second.qrDataUrl, /^data:image\/png;base64,/);
});

test('loopback JSON, binary and sync use the selected agent and local credential', async (t) => {
  const token = randomBytes(24).toString('hex');
  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push(req.headers);
    res.setHeader('set-cookie', 'local=private');
    res.setHeader('content-type', req.headers['content-type'] ?? 'application/json');
    res.end(Buffer.concat(chunks));
  });
  const wss = new WebSocketServer({ server, path: '/v1/sync' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const runtime = createLoopbackRuntimeClient({ url, token });
  await assert.rejects(runtime.request('GET', '/v1/plugins'), { status: 403 });
  const headers = { 'X-Agent-Id': 'second', authorization: 'Bearer bad', host: 'external.example' };
  assert.deepEqual(await runtime.request('POST', '/v1/tasks', { a: 1 }, { headers }), { a: 1 });
  const bytes = randomBytes(2048).toString('base64');
  const response = await runtime.request('POST', '/v1/chat/attachments', undefined, {
    bodyBase64: bytes,
    responseType: 'base64',
    headers: {
      ...headers,
      'content-type': 'application/octet-stream',
      'x-attachment-name': 'sample.bin',
    },
  });
  assert.equal(response.bodyBase64, bytes);
  assert.equal(response.headers['set-cookie'], undefined);
  assert.equal(seen[1]['x-attachment-name'], 'sample.bin');
  for (const received of seen) {
    assert.equal(received.authorization, 'Bearer ' + token);
    assert.equal(received['x-agent-id'], 'second');
    assert.equal(received.host, new URL(url).host);
  }
  const connected = once(wss, 'connection');
  const event = Promise.withResolvers();
  const sync = runtime.openSync({ agentId: 'other', cursor: 'c', onEvent: event.resolve });
  const [ws, req] = await connected;
  assert.equal(req.headers['x-agent-id'], 'other');
  const [data] = await once(ws, 'message');
  assert.deepEqual(JSON.parse(data), {
    type: 'auth',
    token,
    agentId: 'other',
    mode: 'invalidate',
    cursor: 'c',
  });
  ws.send(JSON.stringify({ type: 'ready' }));
  assert.deepEqual(await event.promise, { type: 'ready' });
  sync.close();
});

test('private registration credential survives restart and 401 has a useful diagnostic', async (t) => {
  const { writeFile } = await import('node:fs/promises');
  const { setTimeout: delay } = await import('node:timers/promises');
  const root = await mkdtemp(join(tmpdir(), 'hub-credential-'));
  const descriptor = join(root, 'descriptor.json');
  await writeFile(descriptor, '{}');
  const env = {
    HH_DEV_DATA_ROOT: process.env.HH_DEV_DATA_ROOT,
    HH_DEV_CONNECTION_FILE: process.env.HH_DEV_CONNECTION_FILE,
  };
  process.env.HH_DEV_DATA_ROOT = root;
  process.env.HH_DEV_CONNECTION_FILE = descriptor;
  const server = createServer((req, res) => res.writeHead(401).end());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const routes = new Map();
  const api = { http: { register: ({ path, handle }) => routes.set(path, handle) } };
  let instance;
  t.after(async () => {
    await instance?.stop();
    server.close();
    server.closeAllConnections();
    for (const [key, value] of Object.entries(env))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(root, { recursive: true, force: true });
  });
  instance = await hubConnectorExtension.create(api);
  const hostToken = randomBytes(24).toString('hex');
  const relayUrl = 'http://127.0.0.1:' + server.address().port;
  const connect = await routes.get('/connect')({ body: { relayUrl, hostToken } });
  assert.equal(connect.body.ok, true);
  const tokenFile = join(root, 'secure-transport', 'host-token.json');
  assert.equal((await stat(tokenFile)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(tokenFile)).hostToken, hostToken);
  let status;
  for (let i = 0; i < 100; i++) {
    status = (await routes.get('/status')()).body.status;
    if (status.lastError) break;
    await delay(10);
  }
  assert.match(status.lastError, /HTTP 401/);
  assert.ok(!JSON.stringify(status).includes(hostToken));
  await instance.stop();
  instance = await hubConnectorExtension.create(api);
  assert.equal((await routes.get('/status')()).body.status.hasHostToken, true);
});
