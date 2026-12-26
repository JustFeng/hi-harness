import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMarketLink } from '@hi-harness/contracts';
import { createGatewayClient, createChatClient } from '../../packages/client-sdk/dist/index.js';
import { reference } from '../support/market-registry.mjs';

const prefix = 'hiharness://market/open?';
const url = prefix + 'v=1&registry=demo&kind=idea&source=ideas&slug=sample&version=1.0.0';
test('Market references have one exact origin, path and six fields decoded once', () => {
  for (const kind of ['idea', 'pet', 'plugin', 'theme']) {
    const ref = reference(kind);
    assert.deepEqual(parseMarketLink(prefix + new URLSearchParams(ref)), ref);
  }
  assert.deepEqual(
    parseMarketLink(url.replace('slug=sample', '%73lug=s%61mple')),
    reference('idea'),
  );
  const publicLink = url.replace('hiharness:', 'hiharness-public:');
  assert.equal(parseMarketLink(publicLink), undefined);
  assert.deepEqual(parseMarketLink(publicLink, 'windows'), reference('idea'));
  assert.deepEqual(parseMarketLink(url, 'windows'), reference('idea'));
  for (const input of [
    '&token=one',
    '&path=file',
    '&next=https://example.org',
    '&source=ideas',
    '&%73ource=ideas',
    '#x',
    '&',
    '&script=run',
    '%',
    '%C0%80',
    '%00',
    'a'.repeat(2048),
  ])
    assert.equal(parseMarketLink(url + input), undefined);
  for (const slug of [
    '../path',
    '%252F',
    '%2F',
    'http%3A%2F%2Fexample.org',
    '%3Cscript%3E',
    '%0d',
    '+sample',
    'a.b',
    '@example/plugin',
  ])
    assert.equal(parseMarketLink(url.replace('sample', slug)), undefined);
  for (const address of [
    'market:443/open',
    'user@market/open',
    'market/a/../open',
    'market/open/',
    'market/%6fpen',
    'MARKET/open',
  ])
    assert.equal(parseMarketLink(url.replace('market/open', address)), undefined);
});
test('old services gracefully report a missing market even with non JSON errors', async () => {
  const client = createGatewayClient({
    baseUrl: 'http://127.0.0.1',
    token: 'example',
    fetch: async () => new Response('missing', { status: 404 }),
  });
  await assert.rejects(client.getMarketCatalog({ registry: 'demo' }), {
    code: 'not_implemented',
    status: 404,
  });
  await assert.rejects(client.resolveMarketItem(reference('idea')), {
    code: 'not_implemented',
    status: 404,
  });
});

test('Gateway and desktop SDK transports preserve actionable market status codes without server details', async () => {
  for (const [status, code] of [
    [401, 'unauthenticated'],
    [403, 'untrusted_registry'],
    [409, 'stale_preview'],
    [410, 'withdrawn'],
    [422, 'invalid_catalog'],
    [503, 'unavailable'],
  ]) {
    const gateway = createGatewayClient({
      baseUrl: 'http://127.0.0.1',
      token: 'example',
      fetch: async () =>
        Response.json(
          { error: { code, message: 'server detail', requestId: 'test-request' } },
          { status },
        ),
    });
    const chat = createChatClient({
      request: async () => {
        throw new Error(code);
      },
    });
    for (const client of [gateway, chat]) {
      await assert.rejects(client.getMarketCatalog({ registry: 'demo' }), {
        code,
        status,
        message: 'Market request failed',
      });
      await assert.rejects(client.resolveMarketItem(reference('theme')), {
        code,
        status,
        message: 'Market request failed',
      });
    }
  }
});
