import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { isIP, isIPv6 } from 'node:net';
import { hostname } from 'node:os';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import {
  cleanLabel,
  createSecureHost,
  formatDirectPairingUri,
  formatHubPairingUri,
} from './vendor/secure-transport/index.js';
import {
  detectLanHost,
  detectLanOrigins,
  ensureLocalTls,
  loadTlsFromPaths,
  readSavedTls,
  saveImportedTls,
} from './tls.mjs';
import { hostStorage, resolveRuntimeOptions } from './configuration.mjs';
import { createLoopbackRuntimeClient } from './routes.mjs';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', '::1', 'localhost']);

function ok(data) {
  return { status: 200, body: { ok: true, ...data } };
}

function fail(code, message) {
  return { status: 200, body: { ok: false, code, message } };
}

function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host ?? '').toLowerCase());
}

function clientIpFrom(req) {
  return req.socket?.remoteAddress?.replace(/^::ffff:/, '') ?? '';
}

// A Hub client wraps each encrypted frame. This listener owns exactly one host.
function localEnvelope(packet, hostId, streamDeviceId) {
  const frame = packet?.envelope;
  if (
    packet?.targetHostId !== hostId ||
    frame?.hostId !== hostId ||
    typeof packet.deviceId !== 'string' ||
    !/^[a-f0-9]{24}$/.test(packet.deviceId) ||
    (streamDeviceId !== undefined && packet.deviceId !== streamDeviceId) ||
    (frame.type !== 'pair_req' && frame.deviceId !== packet.deviceId)
  )
    return null;
  return frame;
}

function queryOf(req) {
  const index = req.url.indexOf('?');
  return new URLSearchParams(index < 0 ? '' : req.url.slice(index + 1));
}

function normalizeClientAppUrl(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/#.*$/, '') : '';
  if (!raw) return '';
  const parsed = new URL(raw);
  if (
    parsed.username ||
    parsed.password ||
    (parsed.protocol !== 'https:' &&
      !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)))
  )
    throw new Error('Expected an HTTPS web client URL');
  return parsed.href;
}

export function normalizePublicOrigin(value, fallbackScheme = 'https') {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `${fallbackScheme}://${raw}`;
  if (!/^https?:\/\/[^\s/@?#\\]+\/?$/i.test(withScheme)) {
    throw new Error('Enter a domain or HTTPS origin without credentials, path, query or fragment');
  }
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('External URL must be a valid https:// domain or URL');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.port === '0' ||
    ['0.0.0.0', '[::]'].includes(parsed.hostname)
  ) {
    throw new Error('Enter the HTTPS origin that clients use to reach the server');
  }
  return parsed.origin;
}

function normalizeBindHost(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '0.0.0.0';
  const clean = raw.replace(/^\[|\]$/g, '');
  if (clean.toLowerCase() === 'localhost' || isIP(clean) !== 0) return clean;
  throw new Error('Invalid listen address (use 0.0.0.0, 127.0.0.1, a local IP, or ::)');
}

function defaultHostName() {
  return hostname().replace(/\.local$/i, '') || 'hi-harness-host';
}

function normalizeTlsSource(value) {
  if (value === 'imported' || value === 'paths') return value;
  return 'local';
}

export function normalizeSettings(raw) {
  const mode = raw?.mode === 'http' ? 'http' : 'https';
  const bindHost = normalizeBindHost(raw?.bindHost ?? raw?.host);
  const port = Number(raw?.port ?? 7444);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Invalid port (expected integer 0-65535)');
  }
  const origin = normalizePublicOrigin(raw?.origin ?? '', 'https');
  if (mode === 'http' && !origin)
    throw new Error('HTTP reverse proxy mode requires an HTTPS external URL');
  const tlsSource = normalizeTlsSource(raw?.tlsSource);
  const certPath = typeof raw?.certPath === 'string' ? raw.certPath.trim() : '';
  const keyPath = typeof raw?.keyPath === 'string' ? raw.keyPath.trim() : '';
  return {
    mode,
    origin,
    bindHost,
    port,
    clientAppUrl: normalizeClientAppUrl(raw?.clientAppUrl),
    hostName: cleanLabel(raw?.hostName) || defaultHostName(),
    tlsSource,
    certPath,
    keyPath,
  };
}

function resolveExpectedHostname(settings) {
  if (settings.origin) return new URL(settings.origin).hostname.replace(/^\[|\]$/g, '');
  if (settings.bindHost === '0.0.0.0' || settings.bindHost === '::') return detectLanHost();
  return settings.bindHost.replace(/^\[|\]$/g, '');
}

function formatHostForUrl(host) {
  const clean = host.replace(/^\[|\]$/g, '');
  return isIPv6(clean) ? `[${clean}]` : clean;
}

function formatOriginWithPort(scheme, host, port) {
  const defaultPort = scheme === 'https' ? 443 : 80;
  const hostPart = formatHostForUrl(host);
  return port === defaultPort ? `${scheme}://${hostPart}` : `${scheme}://${hostPart}:${port}`;
}

async function resolveTlsMaterial(tlsDir, settings, expectedHostname, providedTls = null) {
  if (settings.mode !== 'https') return null;
  if (providedTls) return providedTls;
  if (settings.tlsSource === 'paths') {
    if (!settings.certPath || !settings.keyPath) {
      throw new Error('Provide both certificate path and private key path for PEM path mode');
    }
    return loadTlsFromPaths(settings.certPath, settings.keyPath, expectedHostname);
  }
  if (settings.tlsSource === 'imported') {
    try {
      return await readSavedTls(tlsDir, expectedHostname);
    } catch (error) {
      throw new Error(
        error?.code === 'ENOENT'
          ? 'No imported PEM certificate found. Import a certificate or generate a local one first.'
          : error.message,
      );
    }
  }
  return ensureLocalTls(tlsDir, expectedHostname);
}

export async function startDirectLanServer({
  stateDir,
  readRuntimeClient,
  tlsMaterial: providedTls,
  ...rawSettings
}) {
  const settings = normalizeSettings(rawSettings);
  const { mode, origin, bindHost, port, clientAppUrl, hostName } = settings;
  const expectedHostname = resolveExpectedHostname(settings);

  const tlsDir = stateDir ? join(stateDir, 'tls') : null;
  const tls =
    mode === 'https'
      ? await resolveTlsMaterial(tlsDir, settings, expectedHostname, providedTls)
      : null;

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
  const handler = async (req, res) => {
    const reqPath = req.url?.split('?')[0];
    res.setHeader('cache-control', 'no-store');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type');
    res.setHeader('access-control-allow-private-network', 'true');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method === 'GET' && reqPath === '/ca.crt') {
      if (!tls?.caCertPem) {
        return res
          .writeHead(404, { 'content-type': 'application/json' })
          .end('{"error":"no_local_ca"}');
      }
      return res
        .writeHead(200, {
          'content-type': 'application/x-x509-ca-cert',
          'content-disposition': 'attachment; filename="hi-harness-ca.crt"',
        })
        .end(tls.caCertPem);
    }
    if (req.method === 'GET' && reqPath === '/') {
      if (clientAppUrl) return res.writeHead(302, { location: new URL(clientAppUrl).href }).end();
      const caLink = tls?.caCertPem
        ? '<p><a href="/ca.crt">Download local CA certificate</a></p>'
        : '';
      return res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          `<h1>hi harness Self-Hosted Direct</h1>${caLink}<p>Scan the pairing QR on your desktop with the hi harness App or Web client.</p>`,
        );
    }
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && reqPath === '/healthz')
      return res.end(JSON.stringify({ ok: true, hostId: secureHost.hostId }));
    if (req.method === 'GET' && reqPath === '/v1/relay/host-status') {
      const ids = queryOf(req).getAll('hostId');
      if (ids.length !== 1 || !ids[0]) return res.writeHead(400).end('{"error":"invalid_host"}');
      return res.end(
        JSON.stringify({ ok: true, hostId: ids[0], online: ids[0] === secureHost.hostId }),
      );
    }
    const relay = reqPath === '/v1/relay/rpc';
    if (req.method !== 'POST' || (!relay && reqPath !== '/v1/e2ee/rpc'))
      return res.writeHead(404).end('{}');
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxPayload) return res.writeHead(413).end('{}');
        chunks.push(chunk);
      }
      const packet = JSON.parse(Buffer.concat(chunks).toString());
      if (
        relay &&
        typeof packet?.targetHostId === 'string' &&
        packet.targetHostId !== secureHost.hostId
      )
        return res.writeHead(503).end('{"error":"host_offline"}');
      const frame = relay ? localEnvelope(packet, secureHost.hostId) : packet;
      if (!frame) return res.writeHead(400).end('{"error":"invalid_packet"}');
      const { status, body } = await secureHost.handleRpcEnvelope(frame, clientIpFrom(req));
      res.writeHead(status).end(JSON.stringify(relay ? { envelope: body } : body));
    } catch {
      res.writeHead(400).end('{"error":"invalid_request"}');
    }
  };

  const server = tls
    ? createHttpsServer({ cert: tls.certPem, key: tls.keyPem }, handler)
    : createHttpServer(handler);

  // Attach ws only after binding succeeds. Otherwise ws re-emits listen errors
  // before the caller can report them to the settings page.
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bindHost, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload });
  server.on('upgrade', (req, socket, head) => {
    const path = req.url.split('?')[0];
    const reject = (status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    let deviceId;
    if (path === '/v1/relay/stream') {
      const query = queryOf(req);
      if (query.getAll('hostId').length !== 1 || query.get('hostId') !== secureHost.hostId)
        return reject('503 Service Unavailable');
      deviceId = query.get('deviceId');
      if (
        query.getAll('role').length !== 1 ||
        query.get('role') !== 'client' ||
        query.getAll('deviceId').length !== 1 ||
        !/^[a-f0-9]{24}$/.test(deviceId)
      )
        return reject('400 Bad Request');
    } else if (path !== '/v1/e2ee/stream') {
      return reject('404 Not Found');
    }
    wss.handleUpgrade(req, socket, head, (ws) => attachClient(ws, req, deviceId));
  });

  function attachClient(ws, req, streamDeviceId) {
    const stream = secureHost.attachSyncStream({
      clientIp: clientIpFrom(req),
      send: (frame) => ws.send(JSON.stringify(streamDeviceId ? { envelope: frame } : frame)),
      close: () => ws.close(),
    });
    ws.on('message', (raw) => {
      try {
        const packet = JSON.parse(String(raw));
        const frame = streamDeviceId
          ? localEnvelope(packet, secureHost.hostId, streamDeviceId)
          : packet;
        if (!frame) return stream.close();
        void stream.onFrame(frame).catch(stream.close);
      } catch {
        stream.close();
      }
    });
    ws.on('error', stream.close);
    ws.on('close', stream.close);
  }

  const boundPort = server.address().port;
  const scheme = tls ? 'https' : 'http';
  const listenAddress = `${scheme}://${formatHostForUrl(bindHost)}:${boundPort}`;
  const directUrl = origin || formatOriginWithPort(scheme, expectedHostname, boundPort);
  // Only the optional hhdirect link supports an SPKI pin. Hub clients use system trust.
  const tlsFingerprintSha256 =
    tls && (tls.info.issuedByLocalCa || tls.info.selfSigned)
      ? tls.spkiFingerprintSha256
      : undefined;

  return {
    host: secureHost,
    mode,
    directUrl,
    listenAddress,
    port: boundPort,
    hasLocalCa: Boolean(tls?.caCertPem),
    caFingerprint: tls?.caFingerprint ?? null,
    spkiFingerprintSha256: tls?.spkiFingerprintSha256 ?? null,
    tlsFingerprintSha256: tlsFingerprintSha256 ?? null,
    certInfo: tls?.info ?? null,
    async createDirectPairInvite() {
      // Both encodings share one single-use code. A second createPairInvite would revoke the first.
      const invite = secureHost.createPairInvite({ relayUrl: directUrl, hostName });
      const hhhubUri = formatHubPairingUri(invite);
      const { relayUrl, ...shared } = invite;
      const directUri = formatDirectPairingUri({
        ...shared,
        directUrl: relayUrl,
        ...(tlsFingerprintSha256 ? { tlsFingerprintSha256 } : {}),
      });
      const data = hhhubUri.slice('hhhub://v1?d='.length);
      const pairUrl = clientAppUrl ? clientAppUrl + '#/pair?d=' + data : null;
      const qrOptions = { width: 512, margin: 4 };
      const qrDataUrl = await QRCode.toDataURL(
        pairUrl?.startsWith('https://') ? pairUrl : hhhubUri,
        qrOptions,
      );
      const directQrDataUrl = await QRCode.toDataURL(directUri, qrOptions);
      return { invite, hhhubUri, directUri, pairUrl, qrDataUrl, directQrDataUrl };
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
    name: '自部署直连',
    description:
      '支持独立域名、HTTPS/HTTP 反代与自有 PEM 证书的端到端加密自部署直连，兼容 App 与 Web 扫码配对。',
    localization: {
      defaultLocale: 'zh-CN',
      translations: {
        en: {
          name: 'Self-Hosted Direct',
          description:
            'Self-hosted HTTPS or reverse-proxy HTTP direct E2EE access with custom domains, PEM certificates, and App/Web QR pairing.',
        },
      },
    },
    kind: 'extension',
    version: '0.1.3',
    contractVersion: 1,
    implementation: 'implemented',
    capabilities: ['http:register', 'storage:read', 'storage:write'],
  },

  async create(api) {
    const options = await resolveRuntimeOptions(api.request);
    const tlsDir = join(options.stateDir, 'tls');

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

    async function saveSettings(next) {
      if (api.storage?.put) {
        revision = (
          await api.storage.put({ id: settingsId, expectedRevision: revision, value: next })
        ).revision;
      }
      settings = next;
    }

    async function readRuntimeClient() {
      const raw = JSON.parse(await readFile(options.connectionFile, 'utf8'));
      return createLoopbackRuntimeClient(raw);
    }

    async function inspectCurrentCert() {
      if (active?.certInfo) return active.certInfo;
      if (settings.mode !== 'https') return null;
      const expectedHostname = resolveExpectedHostname(settings);
      try {
        if (settings.tlsSource === 'paths') {
          if (!settings.certPath || !settings.keyPath) return null;
          return (await loadTlsFromPaths(settings.certPath, settings.keyPath, expectedHostname))
            .info;
        }
        return (await readSavedTls(tlsDir, expectedHostname)).info;
      } catch {
        return null;
      }
    }

    async function statusPayload() {
      const certInfo = await inspectCurrentCert();
      return {
        connected: Boolean(active),
        settings,
        mode: active?.mode ?? settings.mode,
        hostName: settings.hostName,
        clientAppUrl: settings.clientAppUrl,
        hostId: active?.host.hostId,
        directUrl: active?.directUrl,
        listenAddress: active?.listenAddress,
        hasLocalCa: Boolean(active?.hasLocalCa),
        caUrl: active?.hasLocalCa ? `${active.directUrl}/ca.crt` : null,
        caFingerprint: active?.caFingerprint ?? null,
        spkiFingerprintSha256:
          active?.spkiFingerprintSha256 ?? certInfo?.spkiFingerprintSha256 ?? null,
        tlsFingerprintSha256: active?.tlsFingerprintSha256 ?? null,
        certInfo,
        lanOrigins: detectLanOrigins(),
        devices: active?.host.listDevices() ?? [],
        blocked: active?.host.blockedList() ?? [],
      };
    }

    async function applySettings(next, connect = Boolean(active)) {
      if (!connect) {
        if (next.mode === 'https' && next.tlsSource !== 'local')
          await resolveTlsMaterial(tlsDir, next, resolveExpectedHostname(next));
        await saveSettings(next);
        return;
      }

      const start = (config, tlsMaterial) =>
        startDirectLanServer({
          ...config,
          stateDir: options.stateDir,
          readRuntimeClient,
          tlsMaterial,
        });
      const material = await resolveTlsMaterial(tlsDir, next, resolveExpectedHostname(next));
      const previous = active;
      const reusePort = previous && next.port === previous.port;
      if (reusePort) {
        await previous.close();
        active = null;
      }

      let replacement;
      try {
        replacement = await start(next, material);
        await saveSettings(next);
      } catch (error) {
        await replacement?.close();
        if (reusePort) active = await start(settings);
        throw error;
      }
      active = replacement;
      if (!reusePort) await previous?.close();
    }

    api.http.register({
      method: 'GET',
      path: '/status',
      async handle() {
        await ensureLoaded();
        return ok({ status: await statusPayload() });
      },
    });

    let starting = false;

    api.http.register({
      method: 'POST',
      path: '/configure',
      async handle(req) {
        await ensureLoaded();
        if (starting) return fail('busy', 'Service is starting.');
        starting = true;
        try {
          const next = normalizeSettings({ ...settings, ...(req.body ?? {}) });
          await applySettings(next);
          return ok({ status: await statusPayload() });
        } catch (error) {
          return fail(error?.code ?? 'configure_failed', error.message);
        } finally {
          starting = false;
        }
      },
    });

    api.http.register({
      method: 'POST',
      path: '/tls-generate',
      async handle(req) {
        await ensureLoaded();
        if (starting) return fail('busy', 'Service is starting.');
        starting = true;
        try {
          const next = normalizeSettings({
            ...settings,
            ...req.body,
            mode: 'https',
            tlsSource: 'local',
          });
          const targetHost = resolveExpectedHostname(next);
          const generated = await ensureLocalTls(tlsDir, targetHost, { forceRegenerate: true });
          await applySettings(next);
          return ok({ certInfo: generated.info, status: await statusPayload() });
        } catch (error) {
          return fail(error?.code ?? 'tls_generate_failed', error.message);
        } finally {
          starting = false;
        }
      },
    });

    api.http.register({
      method: 'POST',
      path: '/tls',
      async handle(req) {
        await ensureLoaded();
        if (starting) return fail('busy', 'Service is starting.');
        starting = true;
        try {
          const certPem = typeof req.body?.certPem === 'string' ? req.body.certPem.trim() : '';
          const keyPem = typeof req.body?.keyPem === 'string' ? req.body.keyPem.trim() : '';
          if (!certPem || !keyPem) {
            return fail('invalid_tls', 'Provide both certificate PEM and private key PEM.');
          }
          const next = normalizeSettings({
            ...settings,
            ...req.body,
            mode: 'https',
            tlsSource: 'imported',
          });
          const expectedHost = resolveExpectedHostname(next);
          const info = await saveImportedTls(tlsDir, certPem, keyPem, expectedHost);
          await applySettings(next);
          return ok({ certInfo: info, status: await statusPayload() });
        } catch (error) {
          return fail(error?.code ?? 'invalid_tls', error.message);
        } finally {
          starting = false;
        }
      },
    });

    api.http.register({
      method: 'POST',
      path: '/connect',
      async handle(req) {
        await ensureLoaded();
        if (active || starting) return fail('already_running', 'Already running.');
        starting = true;
        try {
          const next = normalizeSettings({ ...settings, ...(req.body ?? {}) });
          await applySettings(next, true);
          return ok({ status: await statusPayload() });
        } catch (error) {
          return fail(error?.code ?? 'start_failed', error.message);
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
        if (starting) return fail('busy', 'Service is starting.');
        const previous = active;
        active = null;
        await previous?.close();
        return ok({ status: await statusPayload() });
      },
    });

    api.http.register({
      method: 'POST',
      path: '/pair-invite',
      async handle() {
        await ensureLoaded();
        if (!active) return fail('not_connected', 'Start Self-Hosted Direct first.');
        const result = await active.createDirectPairInvite();
        return ok({ ...result, status: await statusPayload() });
      },
    });

    api.http.register({
      method: 'POST',
      path: '/pair-clear',
      async handle() {
        await ensureLoaded();
        if (!active) return ok({ cleared: 0, status: await statusPayload() });
        const cleared = active.host.clearPairInvites();
        return ok({ cleared, status: await statusPayload() });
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
          ? ok({ device, status: await statusPayload() })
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
        return ok({
          revoked: await active.host.revokeDevice(deviceId),
          status: await statusPayload(),
        });
      },
    });

    api.http.register({
      method: 'POST',
      path: '/unblock',
      async handle(req) {
        await ensureLoaded();
        if (!active) return fail('not_connected', 'Not connected.');
        const ip = typeof req.body?.ip === 'string' ? req.body.ip : '';
        return ok({ unblocked: active.host.unblockIp(ip), status: await statusPayload() });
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
