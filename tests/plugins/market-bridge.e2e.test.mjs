import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { createMarketResolver } from '../../apps/runtime-service/dist/index.js';
import { marketRegistry, reference } from '../support/market-registry.mjs';
import { runtime, other } from '../support/npm-runtime.mjs';
import { testDirectory } from '../support/test-directory.mjs';
import { parseMarketLink } from '@hi-harness/contracts';

test('references through authenticated Gateway, signed catalog, archive reads and approved installation', async (t) => {
  const market = await marketRegistry(await testDirectory('market-flow-'));
  t.after(market.close);
  const { items, trust, files, tarball, marker, publish } = market;
  const lookups = [];
  const service = await runtime(
    t,
    async () => assert.fail('must not reinstall by name'),
    async (name) => {
      lookups.push(name);
      return '2.0.0';
    },
    { marketResolver: createMarketResolver(trust) },
  );
  const chat = service.chat();
  async function selection(kind, version = '1.0.0') {
    const ref = parseMarketLink(
      'hiharness://market/open?' + new URLSearchParams({ ...reference(kind), version }),
    );
    const { revision, detailSha256, item } = await chat.resolveMarketItem(ref);
    assert.deepEqual(item, items[kind]);
    return { ref, revision, detailSha256 };
  }
  await selection('idea');
  const before = await chat.pets();
  for (const kind of ['pet', 'theme']) {
    const input = await selection(kind);
    const { archive } = items[kind].data;
    const { bytes, mediaType } = await chat.readMarketArchive(input);
    assert.equal(mediaType, archive.mediaType);
    assert.equal(bytes.byteLength, archive.bytes);
    assert.deepEqual(Buffer.from(bytes), Buffer.from(files.get('/' + archive.path)));
    await assert.rejects(chat.readMarketArchive({ ...input, detailSha256: '0'.repeat(64) }), {
      status: 409,
    });
    await assert.rejects(chat.readMarketArchive({ ...input, url: 'https://example.org' }), {
      status: 400,
    });
  }
  assert.deepEqual(await chat.pets(), before);
  const originalId = items.plugin.data.pluginId;
  items.plugin.data.pluginId = 'a-different-id';
  publish();
  await assert.rejects(
    chat.installMarketPlugin({ ...(await selection('plugin')), installationId: null }),
    { status: 422 },
  );
  assert.equal(existsSync(marker), false);
  items.plugin.data.pluginId = originalId;
  publish();
  const command = { ...(await selection('plugin')), installationId: null };
  await assert.rejects(service.chat(other).installMarketPlugin(command), { status: 403 });
  await assert.rejects(chat.installMarketPlugin({ ...command, spec: 'other' }), { status: 400 });
  await assert.rejects(chat.installMarketPlugin({ ...command, allow: ['http:register'] }), {
    status: 409,
  });
  const review = await chat.installMarketPlugin(command);
  assert.equal(review.state, 'approval_required');
  assert.deepEqual(review.requiredPermissions, ['http:register']);
  const approved = { ...command, allow: review.requiredPermissions };
  assert.equal(existsSync(marker), false);
  await assert.rejects(chat.installMarketPlugin({ ...approved, allow: ['storage:read'] }), {
    status: 409,
  });
  const original = files.get(tarball);
  files.set(tarball, Buffer.from('modified'));
  await assert.rejects(chat.installMarketPlugin(approved), { status: 422 });
  assert.equal(existsSync(marker), false);
  files.set(tarball, original);
  assert.equal((await chat.installMarketPlugin(command)).state, 'approval_required');
  publish({ withdrawn: [items.plugin.id] });
  await assert.rejects(chat.installMarketPlugin(approved), { status: 410 });
  publish();
  assert.equal((await chat.installMarketPlugin(command)).state, 'approval_required');
  const installed = await chat.installMarketPlugin(approved);
  assert.equal(installed.state, 'enabled');
  assert.equal(await readFile(marker, 'utf8'), '1.0.0');
  assert.deepEqual(await chat.pluginRequest(installed.pluginId, 'GET', '/status'), { ready: true });
  const lookup = async (client = chat) =>
    (await client.plugins()).items.find((p) => p.manifest.id === installed.pluginId);
  const receipt = {
    registryId: 'demo',
    id: items.plugin.id,
    version: '1.0.0',
    integrity: items.plugin.data.integrity,
  };
  assert.deepEqual((await lookup()).marketReceipt, receipt);
  assert.equal(await lookup(service.chat(other)), undefined);
  await assert.rejects(chat.installMarketPlugin(approved), { status: 409 });
  await service.restart();
  const fresh = service.chat();
  assert.deepEqual((await lookup(fresh)).marketReceipt, receipt);
  const old = await lookup(fresh);
  assert.deepEqual(await fresh.updatePlugins({ checkOnly: true }), []);
  assert.deepEqual(await fresh.updatePlugins(), []);
  assert.deepEqual(lookups, []);
  await market.pack('1.1.0', { dependencies: { extra: '1.0.0' } });
  publish();
  const upgrade = async (installationId = old.installationId) => {
    const ref = { ...reference('plugin'), version: items.plugin.version };
    const { revision, detailSha256 } = await fresh.resolveMarketItem(ref);
    const update = { ref, revision, detailSha256, installationId };
    const approval = await fresh.installMarketPlugin(update);
    assert.equal(approval.state, 'approval_required');
    return fresh.installMarketPlugin({ ...update, allow: approval.requiredPermissions });
  };
  await assert.rejects(upgrade(), { status: 422 });
  // For a package that already has an instance, a different ID conflicts with that target.
  await market.pack('1.1.1');
  items.plugin.data.pluginId = 'a-different-id';
  publish();
  await assert.rejects(upgrade(), { status: 409 });
  assert.equal(await readFile(marker, 'utf8'), '1.0.0');
  for (const change of [
    { permissions: [] },
    { capabilities: [] },
    { evidence: 'digest-only' },
    { os: ['unsupported'] },
  ]) {
    await market.pack('1.1.1');
    Object.assign(items.plugin.data, change);
    publish();
    await assert.rejects(upgrade(), { status: 422 });
    assert.equal(await readFile(marker, 'utf8'), '1.0.0');
  }
  await market.pack('1.1.2', {
    hhPlugin: {
      entry: 'index.js',
      kind: 'extension',
      permissions: ['http:register'],
      runtimeApi: '^1.1.0',
      ui: {
        contractVersion: 1,
        entries: { desktop: 'index.js' },
        files: [{ path: 'index.js', sha256: '0'.repeat(64) }],
        contributions: [
          { kind: 'page', target: 'app.navigation', mode: 'append', id: 'clock', label: 'Clock' },
        ],
      },
    },
  });
  publish();
  await assert.rejects(upgrade(), { status: 422 });
  assert.equal(await readFile(marker, 'utf8'), '1.0.0');
  await market.pack('1.2.0', {}, true);
  publish();
  assert.equal((await upgrade()).state, 'failed');
  assert.deepEqual((await lookup(fresh)).marketReceipt, receipt);
  assert.deepEqual(await fresh.pluginRequest(installed.pluginId, 'GET', '/status'), {
    ready: true,
  });
  await market.pack('1.3.0');
  publish();
  assert.equal((await upgrade()).version, '1.3.0');
  const upgraded = await lookup(fresh);
  assert.equal(upgraded.marketReceipt.version, '1.3.0');
  assert.notEqual(upgraded.installationId, old.installationId);
  // A signed rollback is a fresh publication and needs a new review for the current instance.
  await market.pack('1.0.0');
  assert.equal(items.plugin.data.integrity, receipt.integrity);
  publish();
  await assert.rejects(upgrade(), { status: 409 });
  assert.equal((await upgrade(upgraded.installationId)).version, '1.0.0');
  assert.deepEqual((await lookup(fresh)).marketReceipt, receipt);
  assert.equal(await readFile(marker, 'utf8'), '1.0.0');
  await fresh.uninstallPlugin(installed.pluginId, {
    installationId: (await lookup(fresh)).installationId,
  });
  assert.equal(await lookup(fresh), undefined);
});
