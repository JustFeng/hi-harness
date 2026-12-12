import { createServer } from 'node:https';
import { isIPv4 } from 'node:net';
import { hostname } from 'node:os';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import { createSecureHost, cleanLabel } from './vendor/secure-transport/index.js';
import { detectLanHost, ensureLocalTls } from './tls.mjs';
import { hostStorage, resolveRuntimeOptions } from './configuration.mjs';
import { createLoopbackRuntimeClient } from './routes.mjs';

function ok(data) {
  return { status: 200, body: { ok: true, ...data } };
}

function fail(code, message) {
  return { status: 200, body: { ok: false, code, message } };
}

function normalizeClientAppUrl(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/#.*$/, '') : '';
  if (!raw) return '';
  const parsed = new URL(raw);
  if (
    parsed.username ||
    parsed.password ||
    (parsed.protocol !== 'https:' &&
      !(
        parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
      ))
  )
    throw new Error('Expected an HTTPS web client URL');
  return raw;
}

function defaultHostName() {
  return hostname().replace(/\.local$/i, '') || 'hi-harness-host';
}

function normalizeSettings(raw) {
  const bindHost = raw?.bindHost?.trim() || detectLanHost();
  const port = Number(raw?.port ?? 7444);
  if (!isIPv4(bindHost) || !Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Invalid IPv4 address or port');
  return {
    bindHost,
    port,
    clientAppUrl: normalizeClientAppUrl(raw?.clientAppUrl),
    hostName: cleanLabel(raw?.hostName) || defaultHostName(),
  };
}

export async function startDirectLanServer({ stateDir, readRuntimeClient, ...settings }) {
  const { bindHost, port, clientAppUrl, hostName } = normalizeSettings(settings);
  const address = bindHost === '0.0.0.0' ? detectLanHost() : bindHost;
  const tls = await ensureLocalTls(join(stateDir, 'tls'), address);
  const secureHost = await createSecureHost({
    storage: stateDir ? hostStorage(stateDir) : undefined,
    async dispatchRpc(input) {
      const runtime = await readRuntimeClient();
      return runtime.request(input.method, input.path, input.body, input);
    },
    openUpstreamSync({ cursor, agentId, onEvent, onClose }) {
      let inner = null;
      let stopped = false;
      void readRuntimeClient()
        .then((runtime) => {
          if (stopped) return;
          inner = runtime.openSync({ cursor, agentId, onEvent, onClose });
        })
        .catch(() => onClose?.());
      return {
        close() {
          stopped = true;
          inner?.close();
        },
      };
    },
  });

  const maxPayload = 40 * 1024 * 1024;
  const server = createServer({ cert: tls.certPem, key: tls.keyPem }, async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type');
    res.setHeader('access-control-allow-private-network', 'true');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method === 'GET' && req.url === '/ca.crt')
      return res
        .writeHead(200, {
          'content-type': 'application/x-x509-ca-cert',
          'content-disposition': 'attachment; filename="hi-harness-ca.crt"',
        })
        .end(tls.caCertPem);
    if (req.method === 'GET' && req.url === '/') {
      if (clientAppUrl) return res.writeHead(302, { location: new URL(clientAppUrl).href }).end();
      return res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          '<h1>Direct LAN Access</h1><a href="/ca.crt">Download CA certificate</a><p>Scan the pairing QR on your desktop.</p>',
        );
    }
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && req.url === '/healthz')
      return res.end(JSON.stringify({ ok: true, hostId: secureHost.hostId }));
    if (req.method !== 'POST' || req.url !== '/v1/e2ee/rpc') return res.writeHead(404).end('{}');
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxPayload) return res.writeHead(413).end('{}');
        chunks.push(chunk);
      }
      const { status, body } = await secureHost.handleRpcEnvelope(
        JSON.parse(Buffer.concat(chunks).toString()),
        req.socket.remoteAddress,
      );
      res.writeHead(status).end(JSON.stringify(body));
    } catch {
      res.writeHead(400).end('{"error":"invalid_request"}');
    }
  });
  const wss = new WebSocketServer({ server, path: '/v1/e2ee/stream', maxPayload });
  wss.on('connection', (ws, req) => {
    const stream = secureHost.attachSyncStream({
      clientIp: req.socket.remoteAddress,
      send: (frame) => ws.send(JSON.stringify(frame)),
      close: () => ws.close(),
    });
    ws.on('message', (raw) => {
      try {
        void stream.onFrame(JSON.parse(String(raw))).catch(stream.close);
      } catch {
        stream.close();
      }
    });
    ws.on('error', stream.close);
    ws.on('close', stream.close);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bindHost, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const directUrl = 'https://' + address + ':' + server.address().port;
  return {
    host: secureHost,
    directUrl,
    caFingerprint: new X509Certificate(tls.caCertPem).fingerprint256,
    async createDirectPairInvite() {
      const { relayUrl, ...ticket } = secureHost.createPairInvite({ relayUrl: '', hostName });
      const invite = { ...ticket, directUrl };
      const data = Buffer.from(JSON.stringify(invite)).toString('base64url');
      const directUri = 'hhdirect://v1?d=' + data;
      const pairUrl = clientAppUrl ? clientAppUrl + '#/pair?d=' + data : null;
      const qrDataUrl = await QRCode.toDataURL(pairUrl ?? directUri, { width: 512, margin: 4 });
      return { invite, directUri, pairUrl, qrDataUrl };
    },
    async close() {
      secureHost.closeAll();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

export const directLanExtension = {
  manifest: {
    id: 'direct-lan-connector',
    name: '局域网直连',
    description: '通过 HTTPS 和 WSS 端到端加密直连本机。',
    localization: {
      defaultLocale: 'zh-CN',
      translations: {
        en: {
          name: 'Direct LAN Access',
          description: 'Connect directly over the LAN with end-to-end encryption.',
        },
      },
    },
    kind: 'extension',
    version: '0.1.1',
    contractVersion: 1,
    implementation: 'implemented',
    capabilities: ['http:register', 'storage:read', 'storage:write'],
  },

  async create(api) {
    const options = await resolveRuntimeOptions(api.request);

    const settingsId = 'direct-lan-settings';
    let active = null;
    let revision = null;
    let settings = normalizeSettings(undefined);
    let loaded = false;
    let loadPromise = null;

    async function loadSettings() {
      const saved = await api.storage?.get(settingsId);
      settings = normalizeSettings(saved?.value);
      revision = saved?.revision ?? null;
      loaded = true;
    }

    async function ensureLoaded() {
      if (loaded) return;
      loadPromise ??= loadSettings().finally(() => {
        loadPromise = null;
      });
      await loadPromise;
    }

    async function readRuntimeClient() {
      const raw = JSON.parse(await readFile(options.connectionFile, 'utf8'));
      return createLoopbackRuntimeClient(raw);
    }

    function statusPayload() {
      return {
        connected: Boolean(active),
        settings,
        hostName: settings.hostName,
        clientAppUrl: settings.clientAppUrl,
        hostId: active?.host.hostId,
        directUrl: active?.directUrl,
        caFingerprint: active?.caFingerprint,
        devices: active?.host.listDevices() ?? [],
        blocked: active?.host.blockedList() ?? [],
      };
    }
    api.http.register({
      method: 'GET',
      path: '/status',
      async handle() {
        await ensureLoaded();
        return ok({ status: statusPayload() });
      },
    });
    let starting = false;
    api.http.register({
      method: 'POST',
      path: '/connect',
      async handle(req) {
        await ensureLoaded();
        if (active || starting) return fail('already_running', 'Already running.');
        starting = true;
        try {
          const next = normalizeSettings(req.body);
          if (api.storage?.put)
            revision = (
              await api.storage.put({ id: settingsId, expectedRevision: revision, value: next })
            ).revision;
          settings = next;
          active = await startDirectLanServer({
            ...next,
            stateDir: options.stateDir,
            readRuntimeClient,
          });
          return ok({ status: statusPayload() });
        } catch (error) {
          return fail('start_failed', error.message);
        } finally {
          starting = false;
        }
      },
    });
    api.http.register({
      method: 'POST',
      path: '/disconnect',
      async handle() {
        await ensureLoaded();
        await active?.close();
        active = null;
        return ok({ status: statusPayload() });
      },
    });

    api.http.register({
      method: 'POST',
      path: '/pair-invite',
      async handle() {
        await ensureLoaded();
        if (!active) return fail('not_connected', 'Start Direct LAN first.');
        const result = await active.createDirectPairInvite();
        return ok({ ...result, status: statusPayload() });
      },
    });

    api.http.register({
      method: 'POST',
      path: '/pair-clear',
      async handle() {
        await ensureLoaded();
        if (!active) return ok({ cleared: 0, status: statusPayload() });
        const cleared = active.host.clearPairInvites();
        return ok({ cleared, status: statusPayload() });
      },
    });

    api.http.register({
      method: 'POST',
      path: '/rename-device',
      async handle({ body }) {
        await ensureLoaded();
        if (!active) return fail('not_connected', 'Not connected.');
        if (typeof body?.alias !== 'string') return fail('invalid_alias', 'Invalid alias.');
        const device = await active.host.renameDevice(body.deviceId, body.alias);
        return device
          ? ok({ device, status: statusPayload() })
          : fail('not_found', 'Device not found.');
      },
    });

    api.http.register({
      method: 'POST',
      path: '/revoke',
      async handle(req) {
        await ensureLoaded();
        if (!active) return fail('not_connected', 'Not connected.');
        const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId : '';
        return ok({ revoked: await active.host.revokeDevice(deviceId), status: statusPayload() });
      },
    });

    api.http.register({
      method: 'POST',
      path: '/unblock',
      async handle(req) {
        await ensureLoaded();
        if (!active) return fail('not_connected', 'Not connected.');
        const ip = typeof req.body?.ip === 'string' ? req.body.ip : '';
        return ok({ unblocked: active.host.unblockIp(ip), status: statusPayload() });
      },
    });

    return {
      async stop() {
        await active?.close();
        active = null;
      },
    };
  },
};
