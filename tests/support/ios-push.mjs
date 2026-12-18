import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect, createSecureServer } from 'node:http2';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPushServer } from '../../apps/push-service/server.mjs';
import { createLocalCaAndLeafCert } from './local-cert.mjs';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

// Exercise both actual TLS hops. Only the Apple endpoint is replaced.
export async function localPushService(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hh-push-'));
  const { caPem, leafCertPem: cert, leafKeyPem: key } = createLocalCaAndLeafCert();
  const issued = [];
  const traces = [];
  const apns = createSecureServer({ key, cert });
  const servers = [apns];
  t.after(async () => {
    for (const server of servers.reverse()) await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  apns.on('stream', (stream, headers) => {
    let payload = '';
    stream.on('data', (chunk) => (payload += chunk));
    stream.on('end', () => {
      issued.push({
        path: headers[':path'],
        topic: headers['apns-topic'],
        payload: JSON.parse(payload),
      });
      stream.respond({ ':status': 200 });
      stream.end();
    });
  });
  const mockPort = await listen(apns);
  const file = join(dir, 'test.p8');
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  await writeFile(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const token = randomBytes(32).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const sender = createPushServer(
    {
      HH_PUSH_SERVICE_TOKEN: secret,
      HH_PUSH_ALLOWED_SHA256: createHash('sha256').update(token).digest('hex'),
      HH_APNS_KEY_FILE: file,
      HH_APNS_KEY_ID: 'TESTKEY123',
      HH_APNS_TEAM_ID: 'SAMPLETEAM',
    },
    () => connect('https://127.0.0.1:' + mockPort, { ca: caPem }),
  );
  servers.push(sender);
  const port = await listen(sender);
  const proxy = createServer({ key, cert }, (req, res) => {
    traces.push({
      source: req.headers['x-hh-push-source'],
      traceId: req.headers['x-hh-push-trace'],
    });
    const upstream = request(
      { host: '127.0.0.1', port, path: req.url, headers: req.headers, method: req.method },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      },
    );
    upstream.on('error', () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  servers.push(proxy);
  const origin = 'https://127.0.0.1:' + (await listen(proxy));
  return {
    caPem,
    token,
    issued,
    traces,
    env: { HH_PUSH_SERVICE_URL: origin, HH_PUSH_SERVICE_TOKEN: secret },
  };
}
