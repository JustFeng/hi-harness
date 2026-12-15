import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import { WebSocketServer } from 'ws';
import { createChat, profile } from './chat.mjs';
import { sessionHours } from './notices.mjs';
import { createPairing } from './pairing.mjs';

const logo = readFileSync(
  new URL('../../../apps/desktop/branding/hi-harness-logo-source.png', import.meta.url),
);
const sessionLifetime = sessionHours * 60 * 60 * 1000;
const languages = ['en', 'cn'];

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) return;
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    return;
  }
}

function authorizeSocket(socket, sessions) {
  const deadline = setTimeout(() => socket.terminate(), 10000);
  let session;
  socket.on('error', () => socket.terminate());
  socket.on('close', () => {
    clearTimeout(deadline);
    session?.sockets.delete(socket);
  });
  socket.on('message', (data) => {
    let frame;
    try {
      frame = JSON.parse(data.toString());
    } catch {
      return socket.close(1007);
    }
    if (session) {
      if (frame?.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
      return;
    }
    const match = frame?.type === 'auth' && sessions.get(frame.token);
    if (!match || (frame.agentId && frame.agentId !== match.info.agent.agentId))
      return socket.close(1008, 'unauthorized');
    session = match;
    clearTimeout(deadline);
    session.sockets.add(socket);
    const { accountId, agentId } = session.info.agent;
    socket.send(JSON.stringify({ type: 'ready', protocolVersion: 1, accountId, agentId }));
    socket.send(JSON.stringify({ type: 'caught_up', cursor: session.chat.snapshot.cursor }));
  });
}

export function createDemoServer({ origin, tls, accounts, now = Date.now }) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('Use an HTTPS domain with an optional path.');
  const pagePath = url.pathname.replace(/\/+$/, '');
  if (/^\/v1(\/|$)/.test(pagePath)) throw new Error('The /v1 path is reserved for the mobile API.');
  if (
    languages.some((l) => !accounts[l]?.username?.trim() || !accounts[l].password) ||
    accounts.en.username === accounts.cn.username
  )
    throw new Error('Set distinct demo usernames and both demo passwords.');
  const runtimeId = 'demo-' + url.host;
  const pairings = new Map(
    languages.map((language) => [
      language,
      createPairing({ origin: url.origin, runtimeId, language, now }),
    ]),
  );
  const sessions = new Map();
  function revoke(token) {
    const session = sessions.get(token);
    if (!session) return;
    sessions.delete(token);
    clearTimeout(session.expiry);
    for (const socket of session.sockets) socket.close(1000);
  }

  function signIn(language, grantSource, platform) {
    const token = randomUUID();
    const issued = Date.now();
    const createdAt = new Date(issued).toISOString();
    const accountId = 'demo-' + language;
    const account = {
      tenantId: 'demo',
      accountId,
      username: accounts[language].username,
      displayName: language === 'cn' ? '中文演示' : 'English Demo',
      kind: 'registered',
    };
    const agent = {
      accountId,
      agentId: 'demo',
      name: language === 'cn' ? '小嗨' : 'hi bot',
      createdAt,
    };
    const device = {
      deviceId: randomUUID(),
      deviceName: 'Demo',
      platform: platform === 'android' ? 'android' : 'ios',
      grantSource,
      createdAt,
      lastSeenAt: createdAt,
      current: true,
    };
    const info = { runtimeId, account, agent, device };
    const chat = createChat(language, agent);
    const expiry = setTimeout(() => revoke(token), sessionLifetime).unref();
    sessions.set(token, { info, chat, sockets: new Set(), expiry });
    return { ...info, token, expiresAt: new Date(issued + sessionLifetime).toISOString() };
  }

  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (data, type, status = 200) =>
      res.writeHead(status, { 'Content-Type': type }).end(data);
    const json = (value, status) => send(JSON.stringify(value), 'application/json', status);
    const fail = (status, error) => json({ error }, status);
    const { pathname, searchParams } = new URL(req.url, url.origin);
    if (req.method === 'GET' && pathname.replace(/\/+$/, '') === pagePath) {
      const language = searchParams.get('lang') === 'cn' ? 'cn' : 'en';
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Frame-Options', 'DENY');
      return send(await pairings.get(language).page(), 'text/html; charset=utf-8');
    }
    const route = req.method + ' ' + pathname;
    const body = req.method === 'POST' ? await readBody(req) : {};
    if (!body) return fail(400, 'invalid_request');
    if (route === 'POST /v1/devices/login' || route === 'POST /v1/devices/pair') {
      const pairing = pathname.endsWith('/pair');
      const language = languages.find((l) =>
        pairing
          ? pairings.get(l).accepts(body.pairingCode)
          : accounts[l].username === body.username && accounts[l].password === body.password,
      );
      if (!language) return fail(401, 'unauthorized');
      if (sessions.size >= 256) return fail(429, 'demo_busy');
      return json(signIn(language, pairing ? 'pairing' : 'password', body.platform));
    }
    const token = /^Bearer (.+)$/.exec(req.headers.authorization)?.[1];
    const session = sessions.get(token);
    if (!session) return fail(401, 'unauthorized');
    const { info, chat } = session;
    const { account, agent, device } = info;
    const agentId = req.headers['x-agent-id'];
    if (agentId && agentId !== agent.agentId) return fail(403, 'forbidden');
    const path = '/v1/chat/conversations/' + chat.main.conversationId;
    switch (route) {
      case 'GET /v1/auth/session':
        return json(info);
      case 'GET /v1/me':
        return json({
          tenantId: account.tenantId,
          accountId: account.accountId,
          principalId: account.accountId,
        });
      case 'GET /v1/agents':
        return json({ items: [agent] });
      case 'GET /v1/devices':
        return json({ items: [device] });
      case 'POST /v1/auth/logout':
        revoke(token);
        return json({ ok: true });
      case 'GET /v1/runtime-profiles':
        return json([{ ...profile, hostId: runtimeId }]);
      case 'GET /v1/runtime-profiles/demo/models':
        return json([]);
      case 'GET /v1/chat/sidechats':
        return json({ pendingOrigins: 0, folders: [], sources: [], sessions: [] });
      case 'GET /v1/goals':
      case 'GET /v1/notifications':
        return json({ items: [] });
      case 'POST /v1/client/device-profile':
      case 'POST /v1/notifications/read':
        return json({ ok: true });
      case 'GET /v1/conversations/main':
      case 'GET /v1/chat/conversations/main':
        return json(chat.main);
      case 'GET ' + chat.imagePath:
        return send(logo, 'image/png');
      case 'GET ' + path:
        return json(chat.snapshot);
      case 'POST ' + path + '/messages': {
        const { text, clientMessageId } = body;
        if (
          typeof text !== 'string' ||
          !text.trim() ||
          text.length > 4000 ||
          typeof clientMessageId !== 'string' ||
          !clientMessageId ||
          clientMessageId.length > 128 ||
          body.attachmentIds?.length
        )
          return fail(400, 'invalid_message');
        return json(chat.acknowledge(clientMessageId));
      }
      default:
        return fail(404, 'not_found');
    }
  }
  const server = tls ? https(tls) : http();
  server.on('request', (req, res) => {
    handle(req, res).catch(() => res.writeHead(500).end());
  });
  const sync = new WebSocketServer({ server, path: '/v1/sync', maxPayload: 4096 });
  sync.on('connection', (socket) => authorizeSocket(socket, sessions));
  server.on('close', () => {
    for (const token of sessions.keys()) revoke(token);
    sync.close();
  });
  return server;
}
