import { createHash, createPrivateKey, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { apnsTopic } from './alert.mjs';
import { createGorushProvider } from './gorush.mjs';
import { createApnsProvider } from './apns.mjs';

const digest = (text) => createHash('sha256').update(text).digest();
const fingerprint = /^[0-9a-f]{64}$/;

function readCredentials(env) {
  const keyId = env.HH_APNS_KEY_ID;
  const teamId = env.HH_APNS_TEAM_ID;
  if (![keyId, teamId].every((id) => /^[A-Z0-9]{10}$/.test(id ?? '')))
    throw new Error('Set HH_APNS_KEY_ID and HH_APNS_TEAM_ID.');
  let key;
  try {
    key = createPrivateKey(readFileSync(env.HH_APNS_KEY_FILE));
  } catch {
    throw new Error('Cannot load HH_APNS_KEY_FILE.');
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw new Error('HH_APNS_KEY_FILE must contain a P-256 private key.');
  return { key, keyId, teamId, topic: apnsTopic(env) };
}

function createLimiter() {
  const recent = [];
  const lastSent = new Map();
  return (target) => {
    const now = performance.now();
    while (recent.length && recent[0] <= now - 60_000) recent.shift();
    const previous = lastSent.get(target);
    if (recent.length >= 30 || (previous !== undefined && now - previous < 30_000)) return false;
    recent.push(now);
    lastSent.set(target, now);
    return true;
  };
}

async function readTarget(req, notice, topic) {
  const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return;
  let body = '';
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 1024) return;
    body += chunk;
  }
  let target;
  try {
    target = JSON.parse(body);
  } catch {
    return;
  }
  if (
    !target ||
    typeof target.token !== 'string' ||
    !/^(?:[0-9a-f]{2}){1,256}$/.test(target.token) ||
    typeof target.binding !== 'string' ||
    !fingerprint.test(target.binding) ||
    (!notice && Object.keys(target).length !== 2)
  )
    return;
  if (notice) {
    if (
      !['speak', 'progress', 'todo'].includes(target.kind) ||
      typeof target.id !== 'string' ||
      !fingerprint.test(target.id) ||
      ('appId' in target && target.appId !== topic) ||
      Object.keys(target).some((key) => !['token', 'binding', 'id', 'kind', 'appId'].includes(key))
    )
      return;
    return {
      token: target.token,
      binding: target.binding,
      alert: { title: 'hi harness', body: '你有一条新提醒，打开应用查看。' },
    };
  }
  return target;
}

export function createPushServer(env, connect) {
  const secret = env.HH_PUSH_SERVICE_TOKEN;
  if (!/^[!-~]{32,4096}$/.test(secret ?? ''))
    throw new Error(
      'Set HH_PUSH_SERVICE_TOKEN to a random secret of at least 32 ASCII characters.',
    );
  const expected = digest('Bearer ' + secret);
  const hashes = (env.HH_PUSH_ALLOWED_SHA256 ?? '').split(',').map((s) => s.trim());
  if (hashes.some((hash) => !fingerprint.test(hash)))
    throw new Error('Set HH_PUSH_ALLOWED_SHA256 to approved SHA-256 fingerprints.');
  const allowed = new Set(hashes);
  const canSend = createLimiter();
  const environment = env.HH_APNS_ENVIRONMENT ?? 'sandbox';
  if (environment !== 'sandbox' && environment !== 'production')
    throw new Error('HH_APNS_ENVIRONMENT must be sandbox or production.');
  const production = environment === 'production';
  const provider =
    env.HH_GORUSH_URL !== undefined || env.HH_GORUSH_TOKEN !== undefined
      ? createGorushProvider(env, production)
      : createApnsProvider(readCredentials(env), production, connect);

  async function handle(req) {
    const notice = req.url === '/v1/push/notice';
    if (req.method !== 'POST' || (!notice && req.url !== '/v1/push/test')) return 404;
    const auth = req.headersDistinct.authorization;
    if (auth?.length !== 1 || !timingSafeEqual(expected, digest(auth[0]))) return 401;
    const app = req.headers['x-hh-push-app'];
    if (app !== undefined && app !== apnsTopic(env)) return 400;
    const target = await readTarget(req, notice, apnsTopic(env));
    if (!target) return 400;
    const hash = digest(target.token).toString('hex');
    if (!allowed.has(hash)) return 403;
    if (!canSend(hash)) return 429;
    return provider.send(target);
  }

  const server = createServer(
    { headersTimeout: 5000, requestTimeout: 10_000, connectionsCheckingInterval: 1000 },
    async (req, res) => {
      const status = await handle(req).catch(() => 502);
      const traceId = req.headers['x-hh-push-trace'];
      const source = req.headers['x-hh-push-source'];
      if (
        status !== 401 &&
        status !== 404 &&
        typeof traceId === 'string' &&
        /^(?:[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(
          traceId,
        ) &&
        ['mac_test', 'ios_test', 'speak', 'progress', 'todo'].includes(source)
      ) {
        console.info(
          JSON.stringify({
            event: 'push.sender',
            traceId,
            source,
            environment,
            provider: env.HH_GORUSH_URL ? 'gorush' : 'apns',
            status,
          }),
        );
      }
      if (!req.complete) res.setHeader('connection', 'close');
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ accepted: status === 200 }));
    },
  );
  server.maxConnections = 64;
  server.on('close', () => provider.close?.());
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.HH_PUSH_PORT ?? 8790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid HH_PUSH_PORT.');
  const server = createPushServer(process.env);
  server.listen(port, '127.0.0.1', () => console.info('Push service on 127.0.0.1:' + port));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close());
  }
}
