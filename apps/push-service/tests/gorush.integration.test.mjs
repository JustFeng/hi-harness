import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createPushServer } from '../server.mjs';

const random = () => randomBytes(32).toString('hex');
const token = random();
const binding = random();
const env = {
  HH_PUSH_SERVICE_TOKEN: random(),
  HH_PUSH_ALLOWED_SHA256: createHash('sha256').update(token).digest('hex'),
  HH_GORUSH_TOKEN: random(),
};

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('GoRush mode refuses credentials in URLs, nonlocal HTTP and missing or reused secrets', () => {
  const url = 'https://push.example.org';
  for (const invalid of [
    {},
    { HH_GORUSH_URL: 'http://push.example.org' },
    { HH_GORUSH_URL: 'https://user:password@push.example.org' },
    { HH_GORUSH_URL: url, HH_GORUSH_TOKEN: env.HH_PUSH_SERVICE_TOKEN },
    { HH_GORUSH_URL: url, HH_GORUSH_TOKEN: '' },
  ])
    assert.throws(() => createPushServer({ ...env, ...invalid }), /HH_GORUSH/);
  assert.doesNotThrow(() => createPushServer({ ...env, HH_GORUSH_URL: url }));
  assert.throws(
    () => createPushServer({ ...env, HH_GORUSH_URL: url, HH_APNS_TOPIC: 'com.example.*' }),
    /HH_APNS_TOPIC/,
  );
});

test('GoRush receives only the approved fixed alert and reports per-target failures', async (t) => {
  const calls = [];
  let reply;
  const origin = await listen(
    t,
    createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      calls.push({
        path: req.url,
        method: req.method,
        auth: req.headers.authorization,
        body: JSON.parse(body),
      });
      if (req.url === '/redirected') return res.writeHead(400).end();
      res.writeHead(reply.status, { 'content-type': 'application/json', location: '/redirected' });
      res.end(JSON.stringify(reply.data));
    }),
  );
  const success = { counts: 1, logs: [], success: 'ok' };
  const failure = (error) => ({ ...success, logs: [{ error, token }] });
  for (const [status, data, expected] of [
    [200, success, 200],
    [200, failure('Unregistered'), 410],
    [200, failure('DeviceTokenNotForTopic'), 410],
    [200, failure('TooManyRequests'), 429],
    [200, failure('InvalidProviderToken'), 502],
    [200, { ...success, counts: 0 }, 502],
    [200, { success: 'ok', counts: 1 }, 502],
    [200, null, 502],
    [401, success, 502],
    [307, success, 502],
    [429, {}, 429],
  ]) {
    reply = { status, data };
    const sender = await listen(
      t,
      createPushServer({ ...env, HH_GORUSH_URL: origin, HH_APNS_TOPIC: 'org.example.phone.dev' }),
    );
    const post = (body, secret = env.HH_PUSH_SERVICE_TOKEN) =>
      fetch(sender + '/v1/push/test', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    assert.equal((await post({ token, binding }, random())).status, 401);
    assert.equal((await post({ token: random(), binding })).status, 403);
    assert.equal((await post({ token, binding, message: 'private' })).status, 400);
    assert.equal(calls.length, 0);
    const start = Math.floor(Date.now() / 1000);
    const response = await post({ token, binding });
    assert.equal(response.status, expected);
    assert.deepEqual(await response.json(), { accepted: expected === 200 });
    assert.equal(calls.length, 1);
    const call = calls.shift();
    const expiration = call.body.notifications[0].expiration;
    assert.ok(expiration >= start + 60 && expiration <= Math.floor(Date.now() / 1000) + 60);
    assert.deepEqual(call, {
      path: '/api/push',
      method: 'POST',
      auth: 'Bearer ' + env.HH_GORUSH_TOKEN,
      body: {
        notifications: [
          {
            platform: 1,
            topic: 'org.example.phone.dev',
            tokens: [token],
            title: 'hi harness',
            message: 'This is a test notification.',
            sound: 'default',
            priority: 'high',
            push_type: 'alert',
            expiration,
            production: false,
            development: true,
            data: { hhBinding: binding },
          },
        ],
      },
    });
  }
  reply = { status: 200, data: success };
  const sender = await listen(t, createPushServer({ ...env, HH_GORUSH_URL: origin }));
  const response = await fetch(sender + '/v1/push/notice', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + env.HH_PUSH_SERVICE_TOKEN,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      token,
      binding,
      kind: 'progress',
      id: random(),
      appId: 'com.hiharness.mobile',
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  const [notice] = calls[0].body.notifications;
  assert.equal(notice.message, '你有一条新提醒，打开应用查看。');
  assert.deepEqual(notice.data, { hhBinding: binding });
  assert.deepEqual(notice.tokens, [token]);
});
