import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  createDeviceExecutors,
  startGateway,
  startHubLoopbackGateway,
} from '../../../packages/gateway/dist/index.js';
import {
  connectHostToHub,
  formatHubPairingUri,
} from '../../../packages/secure-transport/dist/index.js';
import { startHubRelayServer } from '../../hub/dist/index.js';
import { bridge } from '../../runtime-service/dist/bootstrap/remote-bridge.js';
import { createTestHost } from '../../../tests/support/transport-fixture.mjs';
import {
  pairEncryptedMobileDevice,
  createMobileEncryptedTransport,
} from '../dist/transport/encrypted-core.js';
import { attachIosExecutor } from '../dist/session/ios-executor.js';
import { localTls } from './connection-fixtures.mjs';

export async function iosLoopback(
  t,
  mode,
  native,
  { peer, intercept, onWireFrame, dispatchRpc } = {},
) {
  const tls = localTls(t);
  const owner = {
    principalId: 'owner',
    scope: { tenantId: 'test', accountId: 'owner', agentId: 'main' },
  };
  const devices = createDeviceExecutors();
  const lifetime = new AbortController();
  const client = devices.client(owner, 'hi-cua', lifetime.signal);
  const gateway = await startHubLoopbackGateway({
    status: { execution: 'external' },
    authenticate: assert.fail,
    deviceExecutors: devices,
    async authenticateExecutor(id, agentId) {
      const paired = host.registered(id);
      assert.equal(agentId, 'main');
      assert.equal(paired.platform, 'ios');
      return { context: owner, device: { ...paired, grantSource: 'pairing' } };
    },
  });
  const host = await createTestHost({
    ...bridge(gateway.url, (id) => id),
    ...(dispatchRpc && { dispatchRpc }),
  });
  if (intercept) {
    const attach = host.attachSyncStream;
    host.attachSyncStream = (options) => intercept(options, attach);
  }
  let endpoint, relay, agent, direct, transport, detach;
  const wire = [];
  const dir = await mkdtemp(join(tmpdir(), 'ios-executor-'));
  t.after(async () => {
    detach?.();
    transport?.close();
    agent?.close();
    host.closeAll();
    await relay?.close();
    await direct?.close();
    await gateway.close();
    await rm(dir, { force: true, recursive: true });
  });
  if (mode === 'hub') {
    relay = await startHubRelayServer({
      host: '127.0.0.1',
      port: 0,
      tls,
      onWireFrame: (kind, data) => {
        wire.push(data);
        onWireFrame?.(kind, data);
      },
    });
    const ready = Promise.withResolvers();
    agent = connectHostToHub({
      ...peer,
      secureHost: host,
      relayUrl: relay.url,
      relayAuthToken: relay.hostToken,
      onState: (state) => {
        if (state === 'connected') ready.resolve();
      },
      onError: (error) => {
        if (error) ready.reject(error);
      },
    });
    await ready.promise;
    endpoint = { relayUrl: relay.url };
  } else {
    const files = { certFile: join(dir, 'cert.pem'), keyFile: join(dir, 'key.pem') };
    await writeFile(files.certFile, tls.cert);
    await writeFile(files.keyFile, tls.key, { mode: 0o600 });
    direct = await startGateway(
      {
        host: '127.0.0.1',
        port: 0,
        allowedHosts: ['127.0.0.1'],
        surface: 'direct_access',
        tls: files,
      },
      {
        status: { execution: 'external' },
        authenticate: assert.fail,
        encryptedDirect: {
          rpc: (...args) => host.handleRpcEnvelope(...args),
          stream: (options) => host.attachSyncStream(options),
        },
      },
    );
    endpoint = { directUrl: direct.url };
  }
  const invite = host.createPairInvite(endpoint);
  const paired = await pairEncryptedMobileDevice(formatHubPairingUri(invite), {
    deviceName: 'Phone',
    platform: 'ios',
  });
  transport = await createMobileEncryptedTransport({ ...paired, ...peer, agentId: 'main' }, {});
  assert.equal(transport.transportKind, mode);

  detach = attachIosExecutor(transport, 'pairing', 'Phone', native);
  assert.deepEqual(await client.list(), []);
  native.setBeta(true);
  let device;
  for (let i = 0; i < 250 && !device; i++) {
    [device] = await client.list();
    if (!device) await sleep(10);
  }
  assert.equal(device?.platform, 'ios');
  const send = (type, fields = {}, signal) => client.invoke(device.id, { type, ...fields }, signal);

  return { send, wire, request: transport.request };
}
