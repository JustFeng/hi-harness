import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createSecureServer } from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createPushServer } from '../server.mjs';

const dir = mkdtempSync(join(tmpdir(), 'hh-apns-'));
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const tokens = Array.from({ length: 31 }, () => randomBytes(32).toString('hex'));
const env = {
  HH_PUSH_SERVICE_TOKEN: randomBytes(32).toString('hex'),
  HH_PUSH_ALLOWED_SHA256: tokens.map((t) => createHash('sha256').update(t).digest('hex')).join(','),
  HH_APNS_KEY_ID: 'TESTKEY123',
  HH_APNS_TEAM_ID: 'SAMPLETEAM',
  HH_APNS_KEY_FILE: join(dir, 'mock.p8'),
};
const binding = randomBytes(32).toString('hex');
const target = { token: tokens[0], binding };

before(() => {
  writeFileSync(env.HH_APNS_KEY_FILE, privateKey.export({ format: 'pem', type: 'pkcs8' }));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-out',
      'cert.pem',
      '-keyout',
      'key.pem',
    ],
    { cwd: dir, stdio: 'ignore' },
  );
});
after(() => rmSync(dir, { recursive: true, force: true }));

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return '127.0.0.1:' + server.address().port;
}

function accepted(stream) {
  stream.respond({ ':status': 200 });
  stream.end();
}

async function fixture(t, respond = accepted, trustLocalCertificate = true, settings = env) {
  const cert = readFileSync(join(dir, 'cert.pem'));
  const apns = createSecureServer({ key: readFileSync(join(dir, 'key.pem')), cert });
  const requests = [];
  const connections = [];
  apns.on('stream', (stream, headers) => {
    let body = '';
    stream.on('data', (chunk) => (body += chunk));
    stream.on('end', () => {
      requests.push({ headers, body: JSON.parse(body) });
      respond(stream, requests.length);
    });
  });
  const address = await listen(apns);
  const server = createPushServer(settings, (origin, options) => {
    connections.push(origin);
    return connect('https://' + address, {
      ...options,
      ca: trustLocalCertificate ? cert : [],
      servername: 'localhost',
    });
  });
  const url = 'http://' + (await listen(server)) + '/v1/push/test';
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => apns.close(resolve));
  });
  async function send(body, status, overrides, path = '/v1/push/test') {
    const response = await fetch(new URL(path, url), {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.HH_PUSH_SERVICE_TOKEN,
        'content-type': 'application/json',
        ...overrides,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { accepted: status === 200 });
  }
  return { requests, connections, send };
}

test('requires sender credentials and an explicit allowlist before serving', () => {
  for (const [name, value] of [
    ['HH_PUSH_SERVICE_TOKEN', 'weak'],
    ['HH_PUSH_ALLOWED_SHA256', ''],
    ['HH_PUSH_ALLOWED_SHA256', env.HH_PUSH_ALLOWED_SHA256 + ',*'],
    ['HH_APNS_TEAM_ID', ''],
    ['HH_APNS_KEY_ID', ''],
    ['HH_APNS_KEY_FILE', join(dir, 'missing')],
    ['HH_APNS_KEY_FILE', join(dir, 'key.pem')],
  ]) {
    assert.throws(() => createPushServer({ ...env, [name]: value }), new RegExp(name));
  }
});

test('rejects unauthenticated, unapproved or malformed requests before opening APNs', async (t) => {
  const { send, connections } = await fixture(t);
  await send(target, 401, { authorization: 'Bearer ' + randomBytes(32).toString('hex') });
  await send(target, 401, { authorization: '' });
  await send({ token: 'ab', binding }, 403);
  await send(target, 400, { 'content-type': 'text/plain' });
  for (const invalid of [
    'broken',
    'null',
    ' '.repeat(1025),
    {},
    [target],
    { token: tokens[0] },
    { ...target, binding: 'x' },
    { ...target, token: 'a' },
    { ...target, token: 'AB' },
    { ...target, token: 'ab'.repeat(257) },
    { ...target, topic: 'other' },
    { ...target, alert: 'untrusted content' },
  ]) {
    await send(invalid, 400);
  }
  assert.deepEqual(connections, []);
});

test('defaults to APNs Sandbox and rejects unknown environments', async (t) => {
  assert.throws(
    () => createPushServer({ ...env, HH_APNS_ENVIRONMENT: 'prod' }),
    /HH_APNS_ENVIRONMENT/,
  );
  const { send, connections } = await fixture(t);
  await send(target, 200);
  assert.deepEqual(connections, ['https://api.sandbox.push.apple.com']);
});

test('submits fixed Production HTTP/2 alerts with verifiable ES256 and limits each target', async (t) => {
  const { send, connections, requests } = await fixture(t, accepted, true, {
    ...env,
    HH_APNS_ENVIRONMENT: 'production',
  });
  await send(target, 200);
  await send({ ...target, binding: 'a'.repeat(64) }, 429);
  await send({ token: tokens[1], binding }, 200);
  assert.deepEqual(connections, ['https://api.push.apple.com']);
  assert.equal(requests.length, 2);
  const { headers, body } = requests[0];
  assert.equal(headers[':method'], 'POST');
  assert.equal(headers[':path'], '/3/device/' + target.token);
  assert.equal(headers['apns-topic'], 'com.hiharness.mobile');
  assert.equal(headers['apns-push-type'], 'alert');
  assert.equal(headers['apns-priority'], '10');
  assert.equal(headers['apns-expiration'], '0');
  assert.deepEqual(body, {
    aps: { alert: { title: 'hi harness', body: 'This is a test notification.' }, sound: 'default' },
    hhBinding: binding,
  });
  assert.equal(requests[1].headers.authorization, headers.authorization);
  assert.match(headers.authorization, /^bearer /);
  const [header, payload, signature] = headers.authorization.slice(7).split('.');
  const decode = (text) => JSON.parse(Buffer.from(text, 'base64url'));
  assert.deepEqual(decode(header), { alg: 'ES256', kid: env.HH_APNS_KEY_ID });
  const { iss, iat } = decode(payload);
  assert.equal(iss, env.HH_APNS_TEAM_ID);
  assert.ok(Math.abs(iat - Date.now() / 1000) < 10);
  assert.ok(
    verify(
      'sha256',
      Buffer.from(header + '.' + payload),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    ),
  );
});

test('limits total attempts even across distinct allowed devices', async (t) => {
  const { send, requests } = await fixture(t);
  for (const [index, token] of tokens.entries()) {
    await send({ token, binding }, index === 30 ? 429 : 200);
  }
  assert.equal(requests.length, 30);
});

test('rejects an untrusted APNs certificate before submitting a device token', async (t) => {
  const { send, connections, requests } = await fixture(t, accepted, false);
  await send(target, 502);
  assert.equal(connections.length, 1);
  assert.equal(requests.length, 0);
});

test('maps inactive tokens and throttling, hides other upstream errors and never retries', async (t) => {
  const cases = [
    [410, 'Unregistered', 410],
    [400, 'BadDeviceToken', 410],
    [400, 'DeviceTokenNotForTopic', 410],
    [429, 'TooManyRequests', 429],
    [403, 'InvalidProviderToken', 502],
    [503, 'ServiceUnavailable', 502],
  ];
  const { send, requests } = await fixture(t, (stream, count) => {
    const [status, reason] = cases[count - 1];
    stream.respond({ ':status': status });
    stream.end(JSON.stringify({ reason, detail: 'sensitive error data' }));
  });
  for (const [index, [, , expected]] of cases.entries()) {
    await send({ token: tokens[index], binding }, expected);
  }
  assert.equal(requests.length, cases.length);
});

test(
  'fails closed on APNs timeout and handles the next request',
  { timeout: 10_000 },
  async (t) => {
    const { send } = await fixture(t, (stream, count) => {
      if (count > 1) accepted(stream);
    });
    await send(target, 502);
    await send({ token: tokens[1], binding }, 200);
  },
);

test('automatic notices use only the fixed alert and the configured topic', async (t) => {
  const { requests, send } = await fixture(t);
  const notice = { ...target, id: 'a'.repeat(64), kind: 'speak', appId: 'com.hiharness.mobile' };
  const submit = (body, status) => send(body, status, {}, '/v1/push/notice');
  await submit({ ...notice, body: 'spoof' }, 400);
  await submit({ ...notice, kind: 'chat' }, 400);
  await submit({ ...notice, appId: 'other.app' }, 400);
  await submit(notice, 200);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.aps.alert.body, '你有一条新提醒，打开应用查看。');
  assert.ok(!JSON.stringify(requests[0].body).includes(notice.id));
});
