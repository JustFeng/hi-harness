import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ApplicationError } from '@hi-harness/contracts';
import { StorageManager, TopologyCoordinator } from '@hi-harness/storage';
import { createSqliteV2Backend } from '../../../plugins/storage/sqlite/dist/index.js';
import { createAccountAuthentication } from '../dist/index.js';

async function openTestAccounts() {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'hh-identity-device-'));
  const backend = await createSqliteV2Backend({ id: 'identity-device-test', rootDir });
  const topology = new TopologyCoordinator({
    configRevision: 1,
    primaryStorageId: backend.id,
    instances: [
      {
        id: backend.id,
        format: 'sqlite',
        formatVersion: 2,
        state: 'active',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  });
  topology.registerBackend(backend);
  const manager = new StorageManager({ topology });
  const auth = createAccountAuthentication(manager.accounts);
  return {
    auth,
    manager,
    async close() {
      await manager.close();
      await rm(rootDir, { recursive: true, force: true });
    },
  };
}

test('device pairing, single-active rotation, clear, revocation, logout, and changePassword lifecycle', async () => {
  const env = await openTestAccounts();
  try {
    // 1. Unregistered local guest cannot create pairing code.
    const guestContext = {
      scope: { tenantId: 'local', accountId: 'local-user' },
      principalId: 'local-user',
      requestId: 'r1',
      traceId: 't1',
    };
    await assert.rejects(
      () => env.auth.createPairing(guestContext),
      (err) => err instanceof ApplicationError && err.code === 'forbidden',
    );

    // 2. Register formal account and verify single-active pairing rotation & clear.
    const registered = await env.auth.register({
      username: 'alice@example.com',
      password: 'correct-horse-battery',
    });
    const owner = await env.auth.authenticate(registered.token);

    const firstCode = await env.auth.createPairing(owner);
    const secondCode = await env.auth.createPairing(owner);
    assert.notEqual(firstCode.pairingCode, secondCode.pairingCode);

    // First code was immediately invalidated by rotation.
    await assert.rejects(
      () =>
        env.auth.exchangePairing({
          pairingCode: firstCode.pairingCode,
          device: { platform: 'ios', deviceName: 'Alice iPhone' },
        }),
      (err) => err instanceof ApplicationError && err.code === 'pairing_invalid',
    );

    // Clear destroys the active code too.
    await env.auth.clearPairing(owner);
    await assert.rejects(
      () =>
        env.auth.exchangePairing({
          pairingCode: secondCode.pairingCode,
          device: { platform: 'ios', deviceName: 'Alice iPhone' },
        }),
      (err) => err instanceof ApplicationError && err.code === 'pairing_invalid',
    );

    // 3. Exchange valid code once -> succeeds; replaying fails with pairing_invalid.
    const thirdCode = await env.auth.createPairing(owner);
    const paired = await env.auth.exchangePairing({
      pairingCode: thirdCode.pairingCode,
      device: { platform: 'ios', deviceName: 'Alice iPhone' },
    });
    assert.equal(paired.device.platform, 'ios');
    assert.equal(paired.device.grantSource, 'pairing');
    assert.equal(paired.device.current, true);

    await assert.rejects(
      () =>
        env.auth.exchangePairing({
          pairingCode: thirdCode.pairingCode,
          device: { platform: 'ios', deviceName: 'Replay Phone' },
        }),
      (err) => err instanceof ApplicationError && err.code === 'pairing_invalid',
    );

    // authenticateSession returns device grant for device session, null for regular session.
    const pairedLookup = await env.auth.authenticateSession(paired.token);
    assert.equal(pairedLookup.device?.deviceId, paired.device.deviceId);
    const regularLookup = await env.auth.authenticateSession(registered.token);
    assert.equal(regularLookup.device, null);

    // 4. Device password login creates a second device; re-login with same deviceId reuses it.
    const loggedIn = await env.auth.loginDevice({
      credentials: { username: 'alice@example.com', password: 'correct-horse-battery' },
      device: { platform: 'android', deviceName: 'Alice Pixel' },
    });
    const reloggedIn = await env.auth.loginDevice({
      credentials: { username: 'alice@example.com', password: 'correct-horse-battery' },
      device: {
        deviceId: loggedIn.device.deviceId,
        platform: 'android',
        deviceName: 'Alice Pixel 9',
      },
    });
    assert.equal(reloggedIn.device.deviceId, loggedIn.device.deviceId);
    assert.equal((await env.auth.listDevices(owner)).length, 2);

    // 5. Logout revokes only the current session, keeping DeviceGrant and sibling sessions alive.
    await env.auth.logout(loggedIn.token);
    await assert.rejects(
      () => env.auth.authenticateSession(loggedIn.token),
      (err) => err instanceof ApplicationError && err.code === 'unauthenticated',
    );
    assert.equal(
      (await env.auth.authenticateSession(reloggedIn.token)).device?.deviceId,
      loggedIn.device.deviceId,
    );
    assert.equal((await env.auth.listDevices(owner)).length, 2);

    // 6. Revoke device revokes grant and all sessions for that device; other device stays valid.
    assert.equal(await env.auth.revokeDevice(owner, loggedIn.device.deviceId), true);
    assert.equal(await env.auth.revokeDevice(owner, loggedIn.device.deviceId), false);
    await assert.rejects(
      () => env.auth.authenticateSession(reloggedIn.token),
      (err) => err instanceof ApplicationError && err.code === 'unauthenticated',
    );
    assert.equal((await env.auth.listDevices(owner)).length, 1);
    assert.equal(
      (await env.auth.authenticateSession(paired.token)).device?.deviceId,
      paired.device.deviceId,
    );

    // 7. changePassword from a paired device preserves its deviceId while invalidating regular session.
    const changed = await env.auth.changePassword(
      pairedLookup.context,
      {
        currentPassword: 'correct-horse-battery',
        newPassword: 'new-correct-horse-battery',
      },
      paired.device.deviceId,
    );
    await assert.rejects(
      () => env.auth.authenticateSession(registered.token),
      (err) => err instanceof ApplicationError && err.code === 'unauthenticated',
    );
    assert.equal(
      (await env.auth.authenticateSession(changed.token)).device?.deviceId,
      paired.device.deviceId,
    );
  } finally {
    await env.close();
  }
});

test('external account supports pairing but rejects password device login; device login rate limiter is isolated from local login', async () => {
  const env = await openTestAccounts();
  try {
    const ext = await env.auth.loginExternal({
      provider: 'sso',
      subject: 'user-42',
      displayName: 'Bob External',
    });
    const extOwner = await env.auth.authenticate(ext.token);
    const code = await env.auth.createPairing(extOwner);
    const paired = await env.auth.exchangePairing({
      pairingCode: code.pairingCode,
      device: { platform: 'web', deviceName: 'Bob Browser' },
    });
    assert.equal(paired.account.kind, 'external');
    assert.equal(paired.device.platform, 'web');

    await assert.rejects(
      () =>
        env.auth.loginDevice({
          credentials: { username: 'sso:user-42', password: 'any-long-password-123' },
          device: { platform: 'ios', deviceName: 'Bob iPhone' },
        }),
      (err) => err instanceof ApplicationError && err.code === 'invalid_request',
    );

    // Register local user, exhaust deviceLoginLimiter on that username, verify local login still succeeds.
    await env.auth.register({
      username: 'carol@example.com',
      password: 'carol-secret-password',
    });
    for (let i = 0; i < 8; i++) {
      await assert.rejects(
        () =>
          env.auth.loginDevice({
            credentials: { username: 'carol@example.com', password: 'wrong-password-123' },
            device: { platform: 'ios', deviceName: 'Attacker' },
          }),
        (err) => err instanceof ApplicationError && err.code === 'unauthenticated',
      );
    }
    await assert.rejects(
      () =>
        env.auth.loginDevice({
          credentials: { username: 'carol@example.com', password: 'carol-secret-password' },
          device: { platform: 'ios', deviceName: 'Attacker' },
        }),
      (err) => err instanceof ApplicationError && err.code === 'rate_limited',
    );

    // Local login limiter is completely unaffected.
    const localLogin = await env.auth.login({
      username: 'carol@example.com',
      password: 'carol-secret-password',
    });
    assert.equal(localLogin.account.username, 'carol@example.com');
  } finally {
    await env.close();
  }
});
