import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { accountPipe } from '../../apps/desktop/native-windows/account-pipe.mjs';
import { createGatewayClient } from '@hi-harness/client-sdk';
import test from 'node:test';
import { createMarketResolver } from '../../apps/runtime-service/dist/index.js';
import { marketRegistry, reference } from '../support/market-registry.mjs';
import { runtime, token } from '../support/npm-runtime.mjs';
import { testDirectory } from '../support/test-directory.mjs';

test('signed catalog checks expiry, signer, rollback, every snapshot digest, status and identity', async (t) => {
  const registry = await marketRegistry(await testDirectory('market-'));
  t.after(registry.close);
  const { trust, files, publish, items, snapshot } = registry;
  const resolver = createMarketResolver(trust);
  const ref = reference('idea');
  assert.equal((await resolver.resolve(ref)).item.id, items.idea.id);
  await assert.rejects(resolver.resolve({ ...ref, registry: 'another' }), {
    code: 'untrusted_registry',
  });
  await assert.rejects(resolver.resolve({ ...ref, version: '1.0.1' }), {
    code: 'version_mismatch',
  });
  for (const path of [
    'manifest.json',
    'unlisted.json',
    'withdrawn.json',
    'idea/index.json',
    'items/' + items.idea.id + '.json',
  ]) {
    const original = files.get(snapshot + path);
    files.set(snapshot + path, Buffer.from('{}'));
    await assert.rejects(resolver.resolve(ref), { code: 'integrity_mismatch' });
    files.set(snapshot + path, original);
  }
  for (const [kind, change] of [
    ['idea', { source: { ...items.idea.source, path: 'items/other/market.json' } }],
    ['idea', { copy: { ...items.idea.copy, en: { title: 'Title', summary: '<script>' } } }],
    ['theme', { data: { ...items.theme.data, variants: ['dark', 'dark'] } }],
    [
      'theme',
      {
        data: {
          ...items.theme.data,
          archive: { ...items.theme.data.archive, mediaType: 'application/zip' },
        },
      },
    ],
    [
      'pet',
      { data: { ...items.pet.data, poster: { ...items.pet.data.poster, mediaType: 'image/gif' } } },
    ],
    ['plugin', { data: { ...items.plugin.data, permissions: ['http:register', 'http:register'] } }],
    ['plugin', { data: { ...items.plugin.data, permissions: ['unknown:authority'] } }],
  ]) {
    const original = items[kind];
    items[kind] = { ...original, ...change };
    publish({ hidden: [original.id] });
    await assert.rejects(resolver.resolve(reference(kind)), { code: 'invalid_catalog' });
    items[kind] = original;
  }
  publish({ expires: Date.now() - 10 });
  await assert.rejects(resolver.resolve(ref), { code: 'expired' });
  publish({ signer: generateKeyPairSync('ed25519').privateKey });
  await assert.rejects(resolver.resolve(ref), { code: 'invalid_signature' });
  publish({ hidden: [items.idea.id] });
  assert.equal((await resolver.resolve(ref)).item.id, items.idea.id);
  publish({ withdrawn: [items.idea.id] });
  await assert.rejects(resolver.resolve(ref), { code: 'withdrawn' });
  publish({ sequence: 1 });
  await assert.rejects(resolver.resolve(ref), { code: 'rollback' });
  publish({ viewOnly: [items.idea.id] });
  await assert.rejects(resolver.resolve(ref), { code: 'view_only' });
  files.delete('/current.json');
  await assert.rejects(resolver.resolve(ref), { code: 'unavailable' });
});
test('a missing market source and an unregistered route have different 404 results', async (t) => {
  const market = await marketRegistry(await testDirectory('market-lookup-'));
  t.after(market.close);
  const service = await runtime(t, undefined, undefined, {
    marketResolver: createMarketResolver(market.trust),
  });
  const ref = { ...reference('idea'), source: 'bogus', slug: 'weekly-report' };
  for (const client of [service.gateway(), service.chat()]) {
    await assert.rejects(client.resolveMarketItem(ref), { status: 404, code: 'not_found' });
    assert.equal((await client.resolveMarketItem(reference('idea'))).item.id, market.items.idea.id);
  }
  const legacy = createGatewayClient({
    baseUrl: service.url,
    token,
    fetch: (_url, init) => fetch(service.url + '/v1/market/missing-route', init),
  });
  await assert.rejects(legacy.resolveMarketItem(ref), { status: 404, code: 'not_implemented' });
});

test('market dependency is optional and endpoints always require authentication', async (t) => {
  const service = await runtime(t);
  const input = reference('idea');
  await assert.rejects(service.chat().resolveMarketItem(input), {
    status: 501,
    code: 'not_implemented',
  });
  await assert.rejects(service.chat().getMarketCatalog({ registry: 'demo' }), {
    status: 501,
    code: 'not_implemented',
  });
  for (const action of ['resolve', 'archive', 'plugin-install']) {
    const response = await fetch(service.url + '/v1/market/' + action, { method: 'POST' });
    assert.equal(response.status, 401);
  }
});

test('authenticated discovery reads only selected indexes, never pet cards or item bodies', async (t) => {
  const market = await marketRegistry(await testDirectory('market-catalog-'));
  t.after(market.close);
  const { trust, items, files, snapshot, requests, publish } = market;
  const service = await runtime(t, undefined, undefined, {
    marketResolver: createMarketResolver(trust),
  });
  const gateway = service.gateway();
  const path = '/v1/market/catalog';
  const query = { registry: 'demo' };
  assert.equal((await fetch(service.url + path + '?registry=demo')).status, 401);
  for (const params of [
    '',
    'kind=idea',
    'registry=',
    'registry=demo&kind=pet',
    'registry=demo&kind=idea&kind=plugin',
    'registry=demo&%72egistry=demo',
    'registry=demo&kind=other',
    'registry=demo&kind=',
    'registry=demo&target=theme',
    'registry=demo&',
    'registry=demo%FF',
  ]) {
    await assert.rejects(gateway.request('GET', path + '?' + params), {
      status: 400,
      code: 'invalid_request',
    });
  }
  await assert.rejects(gateway.getMarketCatalog({ registry: 'other' }), {
    status: 403,
    code: 'untrusted_registry',
  });
  assert.equal(requests.length, 0);
  const response = await fetch(service.url + path + '?registry=demo', {
    headers: { Authorization: 'Bearer ' + token },
  });
  assert.equal(response.headers.get('cache-control'), 'no-cache');
  const catalog = await response.json();
  assert.deepEqual(catalog.current, JSON.parse(files.get('/current.json')));
  assert.deepEqual(
    catalog.indexes,
    ['idea', 'theme', 'plugin'].map((kind) =>
      JSON.parse(files.get(snapshot + kind + '/index.json')),
    ),
  );
  assert.deepEqual(
    requests.sort(),
    [
      '/current.json',
      ...[
        'manifest.json',
        'unlisted.json',
        'withdrawn.json',
        'idea/index.json',
        'theme/index.json',
        'plugin/index.json',
      ].map((file) => snapshot + file),
    ].sort(),
  );
  for (const kind of ['idea', 'theme', 'plugin']) {
    requests.length = 0;
    const selected = await service.chat().getMarketCatalog({ ...query, kind });
    assert.deepEqual(
      selected.indexes,
      catalog.indexes.filter((list) => list.kind === kind),
    );
    assert.deepEqual(
      requests.filter((url) => url.endsWith('/index.json')),
      [snapshot + kind + '/index.json'],
    );
  }
  for (const name of ['manifest.json', 'withdrawn.json', 'unlisted.json', 'theme/index.json']) {
    const original = files.get(snapshot + name);
    files.set(snapshot + name, Buffer.from('{}'));
    await assert.rejects(gateway.getMarketCatalog(query), {
      status: 422,
      code: 'integrity_mismatch',
    });
    files.set(snapshot + name, original);
  }
  publish({
    hidden: [items.idea.id],
    withdrawn: [items.pet.id, items.plugin.id],
    viewOnly: [items.theme.id],
  });
  const governed = await gateway.getMarketCatalog(query);
  assert.deepEqual(
    governed.indexes.map((list) => list.items.length),
    [0, 1, 0],
  );
  assert.equal(governed.indexes[1].items[0].availability, 'view-only');
  await assert.rejects(gateway.resolveMarketItem(reference('pet')), { status: 410 });
  assert.equal((await gateway.resolveMarketItem(reference('idea'))).item.id, items.idea.id);
  for (const status of ['hidden', 'withdrawn']) {
    publish({
      [status]: [items.theme.id],
      mutateIndex(kind, entries, card) {
        if (kind === 'theme') entries.push(card);
      },
    });
    await assert.rejects(gateway.getMarketCatalog({ ...query, kind: 'theme' }), {
      status: 422,
      code: 'invalid_catalog',
    });
  }
  for (const extra of [
    { credential: 'unexpected' },
    { detailPath: '../item.json' },
    { id: items.pet.id },
    { author: 'author@example.org' },
  ]) {
    publish({
      mutateIndex(kind, entries) {
        if (kind === 'theme') Object.assign(entries[0], extra);
      },
    });
    await assert.rejects(gateway.getMarketCatalog(query), { status: 422, code: 'invalid_catalog' });
  }
  publish({ expires: Date.now() - 1 });
  await assert.rejects(gateway.getMarketCatalog(query), { status: 422, code: 'expired' });
  publish({ signer: generateKeyPairSync('ed25519').privateKey });
  await assert.rejects(gateway.getMarketCatalog(query), { status: 422, code: 'invalid_signature' });
  publish({ sequence: 1 });
  await assert.rejects(gateway.getMarketCatalog(query), { status: 422, code: 'rollback' });
  publish();
  const pointer = files.get('/current.json').toString();
  files.set('/current.json', Buffer.from('{"sequence":1,' + pointer.slice(1)));
  await assert.rejects(gateway.getMarketCatalog(query), { status: 422, code: 'invalid_catalog' });
  files.delete('/current.json');
  await assert.rejects(gateway.getMarketCatalog(query), { status: 503, code: 'unavailable' });
});

test('Windows host transport binds market requests to its active account and preserves archive bytes', async (t) => {
  const market = await marketRegistry(await testDirectory('market-transport-'));
  t.after(market.close);
  const service = await runtime(t, undefined, undefined, {
    marketResolver: createMarketResolver(market.trust),
  });
  const key = randomBytes(32).toString('hex');
  const pipe = accountPipe({ url: service.url, token }, service.root, key, {
    requiresLogin: false,
  });
  t.after(() => pipe.close());
  const server = pipe.httpServer.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const identity = createHash('sha256')
    .update(JSON.stringify({ token, agentId: 'default', local: true }))
    .digest('hex');
  async function send(path, body, revision = identity) {
    const req = request({
      method: body ? 'POST' : 'GET',
      host: '127.0.0.1',
      port: server.address().port,
      path,
      headers: {
        host: 'hh-desktop.invalid',
        'x-hh-host': key,
        'x-hh-identity': revision,
        'content-type': 'application/json',
      },
    });
    const receiving = once(req, 'response');
    req.end(body ? JSON.stringify(body) : undefined);
    const [res] = await receiving;
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    return {
      status: res.statusCode,
      type: res.headers['content-type'],
      bytes,
      json: () => JSON.parse(bytes),
    };
  }
  const routes = '/hh-api/v1/market/';
  const archive = '/hh-pet-archive/market';
  const catalog = routes + 'catalog?registry=demo';
  assert.equal((await send(catalog, undefined, 'old')).status, 409);
  assert.equal((await send(catalog + '&kind=pet')).status, 403);
  assert.equal((await send(catalog + '&kind=idea&kind=plugin')).status, 403);
  assert.equal((await send(catalog + '&kind=idea')).json().indexes[0].kind, 'idea');
  const missing = await send(routes + 'resolve', {
    ref: { ...reference('idea'), source: 'bogus' },
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.json().error, 'not_found');
  const select = async (kind) => {
    const ref = reference(kind);
    const resolved = await send(routes + 'resolve', { ref });
    assert.equal(resolved.status, 200);
    const { revision, detailSha256 } = resolved.json();
    return { ref, revision, detailSha256 };
  };
  for (const kind of ['pet', 'theme']) {
    const selection = await select(kind);
    const file = market.items[kind].data.archive;
    assert.equal((await send(archive, selection, 'old')).status, 409);
    const result = await send(archive, selection);
    assert.equal(result.type, file.mediaType);
    assert.deepEqual(result.bytes, Buffer.from(market.files.get('/' + file.path)));
  }
  const command = { ...(await select('plugin')), installationId: null };
  assert.equal((await send(routes + 'plugin-install', command, 'old')).status, 409);
  assert.equal((await send(routes + 'plugin-install', command)).json().state, 'approval_required');
});
