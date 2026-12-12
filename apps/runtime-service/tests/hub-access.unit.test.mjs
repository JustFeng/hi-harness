import '../../../scripts/dev/distribution.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, stat, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig, startRuntimeService } from '../dist/index.js';
import { startHubRelayServer } from '../../../packages/hub-relay/dist/index.js';
import { createDebugExecution, debugContext } from '../../../packages/conversations/dist/debug.js';
import {
  createSecureTransport,
  generateIdentity,
  createHubRelayChannel,
  pairDevice,
} from '@hi-harness/secure-transport';

test('Hub config requires a secure relay by default and honors explicit disable', () => {
  assert.throws(() => readConfig({ HH_HUB_RELAY_URL: 'http://127.0.0.1:1234' }));
  assert.throws(() => readConfig({ HH_HUB_ACCESS_ENABLED: 'true' }));
  assert.equal(
    readConfig(
      { HH_HUB_ACCESS_ENABLED: '0' },
      { version: 1, gateway: { hubAccess: { relayUrl: 'https://relay.example' } } },
    ).gateway.hubAccess.enabled,
    false,
  );
});
test(
  'Runtime restricted Gateway, device persistence, attachment bytes, sync and revocation',
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hh-hub-'));
    const token = randomBytes(32).toString('hex');
    const frames = [];
    const relay = await startHubRelayServer({
      host: '127.0.0.1',
      port: 0,
      onWireFrame: (_, text) => frames.push(text),
    });
    let service, client;
    t.after(async () => {
      client?.close();
      await service?.stop();
      await relay.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    });
    const config = readConfig(
      {
        HH_HUB_RELAY_URL: relay.url,
        HH_HUB_RELAY_TOKEN: relay.hostToken,
        HH_HUB_ACCESS_ENABLED: 'true',
      },
      {
        version: 1,
        logLevel: 'silent',
        gateway: { port: 0, hubAccess: { allowInsecureLoopbackHttp: true } },
        storage: { dataRoot: dir },
        accounts: [{ tenantId: 'local', accountId: 'local-user', token }],
        agent: { config: { workspaceRoot: join(dir, 'agents') } },
      },
    );
    async function start() {
      service = await startRuntimeService(config, {
        context: debugContext,
        createExecution: ({ storage }) => createDebugExecution(storage, 0),
      });
      const hub = service.hubAccess;
      for (let i = 0; i < 200 && !hub.getStatus().connected; i++) await delay(10);
      assert.equal(hub.getStatus().connected, true);
      return hub;
    }
    const hub = await start();
    const invite = hub.createPairingInvite();
    const deviceIdentity = await generateIdentity();
    const channel = createHubRelayChannel({
      ...invite,
      allowInsecureLoopbackHttp: true,
      deviceId: deviceIdentity.id,
    });
    const options = { ...invite, deviceIdentity, channel };
    await pairDevice(options);
    const [scope] = await readdir(join(dir, 'hub-access'));
    for (const file of ['host-identity.json', 'trusted-devices.json'])
      assert.equal((await stat(join(dir, 'hub-access', scope, file))).mode & 0o777, 0o600);
    await service.stop();
    const restored = await start();
    assert.equal(restored.getStatus().hostId, invite.hostId);
    assert.equal(restored.listDevices()[0].deviceId, deviceIdentity.id);
    client = await createSecureTransport(options);
    const status = await client.chat.request('/v1/status');
    assert.equal(status.protocolVersion, 1);
    for (const path of ['/v1/direct-access/status', '/v1/debug/traces', '/v1/plugins'])
      await assert.rejects(client.chat.request(path), { status: 404 });
    await assert.rejects(client.chat.request('/v1/devices/login', 'POST', {}), { status: 404 });
    const bytes = randomBytes(512).toString('base64');
    const upload = await client.requestRaw({
      method: 'POST',
      path: '/v1/chat/attachments',
      bodyBase64: bytes,
      headers: { 'X-Attachment-Name': 'sample.bin', authorization: 'Bearer ignored' },
    });
    assert.equal(upload.status, 201, upload.bodyText);
    const { attachmentId, name } = JSON.parse(upload.bodyText);
    assert.equal(name, 'sample.bin');
    const download = await client.requestRaw({
      method: 'GET',
      path: '/v1/chat/attachments/' + attachmentId + '/content',
      responseType: 'base64',
    });
    assert.equal(download.status, 200);
    assert.equal(download.bodyBase64, bytes);
    const ready = Promise.withResolvers(),
      closed = Promise.withResolvers();
    client.sync(undefined, { message: ready.resolve, error: ready.reject, close: closed.resolve });
    assert.equal((await ready.promise).type, 'ready');
    assert.equal(await restored.revokeDevice(deviceIdentity.id), true);
    await closed.promise;
    await assert.rejects(client.chat.request('/v1/status'), /untrusted_device/);
    for (const frame of frames)
      for (const privateValue of [token, invite.pairCode, bytes, 'sample.bin', 'Bearer '])
        assert.ok(!frame.includes(privateValue));
  },
);
