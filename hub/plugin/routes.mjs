import WebSocket from 'ws';

// Only expose remote client operations. Device enrollment and host administration stay local.
const changes =
  /^\/v1\/(?:chat\/(?:sidechats|conversations)|goals|tasks|outputs)\/[^/]+(?:\/[^/]+)*$/;
const ALLOWLIST = new Map([
  [
    'GET',
    [
      /^\/v1\/(?:status|auth\/session|agents|me(?:\/reply-style)?|schedules|profiles|models|goal-updates|goals-tasks\/version|sync\/(?:snapshot|changes)|runs\/[^/]+)$/,
      /^\/v1\/runtime-profiles(?:\/[^/]+\/(?:models|sidechat-permission))?$/,
      /^\/v1\/chat\/(?:history-sources|snapshot|attachments\/[^/]+\/content)$/,
      /^\/v1\/(?:chat\/(?:sidechats|references|conversations)|conversations|goals|tasks|notifications|activity|events)(?:\/[^/]+)*$/,
      /^\/v1\/(?:outputs|memory-store)\/[^/]+(?:\/[^/]+)*$/,
    ],
  ],
  [
    'POST',
    [
      /^\/v1\/chat\/(?:attachments|messages|history-sessions\/create|references\/(?:list|projects|prepare))$/,
      /^\/v1\/(?:chat\/sidechats|goals|tasks|notifications)(?:\/[^/]+)*$/,
      /^\/v1\/chat\/conversations(?:\/(?:main|[^/]+\/(?:messages|steer|cancel|interrupt|reconcile|runtime|card-response|approvals(?:\/[^/]+)?|user-input(?:\/[^/]+)?)))?$/,
      /^\/v1\/(?:conversations(?:\/[^/]+\/(?:messages|artifacts|turns\/[^/]+\/(?:cancel|reconcile)))?|runs\/[^/]+\/cancel|me\/reply-style)$/,
      /^\/v1\/(?:outputs\/(?:presence|settings|[^/]+\/(?:claim|receipt))|memory-store\/[^/]+(?:\/[^/]+)*)$/,
    ],
  ],
  ['PATCH', [changes]],
  ['PUT', [changes]],
  ['DELETE', [changes]],
]);

export function isAllowedRoute(method, path) {
  if (typeof path !== 'string' || !path.startsWith('/v1/') || /[\x00-\x20\\#]/.test(path))
    return false;
  const pathname = path.split('?')[0];
  try {
    for (const segment of pathname.split('/')) {
      const value = decodeURIComponent(segment);
      if (value === '.' || value === '..' || /[\/\\%?#\x00-\x1f]/.test(value)) return false;
    }
  } catch {
    return false;
  }
  return ALLOWLIST.get(method)?.some((pattern) => pattern.test(pathname)) ?? false;
}

function agentHeader(value) {
  if (typeof value !== 'string' || !value || value.length > 256 || /[\x00-\x1f\x7f]/.test(value))
    throw Object.assign(new Error('invalid_agent_id'), { status: 400 });
  return value;
}

export function createLoopbackRuntimeClient(config) {
  const url = new URL(config.url);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    typeof config.token !== 'string' ||
    config.token.length < 16
  )
    throw new Error('Expected a loopback Runtime connection descriptor');
  const defaultAgent = config.agentId ?? config.scope?.agentId ?? 'default';
  const wsUrl = new URL('/v1/sync', url).href.replace(/^http:/, 'ws:');

  return {
    async request(method, path, body, options = {}) {
      if (!isAllowedRoute(method, path))
        throw Object.assign(new Error('route_not_allowed'), {
          status: 403,
          code: 'route_not_allowed',
        });
      const headers = new Headers({ authorization: 'Bearer ' + config.token });
      for (const [name, value] of Object.entries(options.headers ?? {})) {
        if (
          ['content-type', 'x-agent-id', 'x-attachment-name', 'accept', 'range'].includes(
            name.toLowerCase(),
          )
        )
          headers.set(name, value);
      }
      headers.set('x-agent-id', agentHeader(headers.get('x-agent-id') ?? defaultAgent));
      const payload =
        options.bodyBase64 !== undefined
          ? Buffer.from(options.bodyBase64, 'base64')
          : (options.bodyText ?? JSON.stringify(body));
      if (body !== undefined) headers.set('content-type', 'application/json');
      const res = await fetch(new URL(path, url), {
        method,
        redirect: 'error',
        headers,
        body: payload,
      });
      if (
        options.raw ||
        options.responseType ||
        options.bodyBase64 !== undefined ||
        options.bodyText !== undefined
      ) {
        const responseHeaders = {};
        for (const name of [
          'content-type',
          'content-length',
          'content-disposition',
          'content-range',
          'accept-ranges',
        ]) {
          const value = res.headers.get(name);
          if (value !== null) responseHeaders[name] = value;
        }
        return {
          status: res.status,
          headers: responseHeaders,
          ...(options.responseType === 'base64'
            ? { bodyBase64: Buffer.from(await res.arrayBuffer()).toString('base64') }
            : { bodyText: await res.text() }),
        };
      }
      const text = await res.text();
      const parsed = text ? JSON.parse(text) : {};
      if (!res.ok) {
        const code =
          typeof parsed.error === 'string'
            ? parsed.error
            : (parsed.error?.code ?? 'gateway_http_' + res.status);
        throw Object.assign(new Error(code), { status: res.status, code });
      }
      return parsed;
    },

    openSync({ cursor, agentId = defaultAgent, onEvent, onClose }) {
      const selected = agentHeader(agentId);
      const upstream = new WebSocket(wsUrl, { headers: { 'x-agent-id': selected } });
      let closed = false;
      upstream.on('open', () => {
        if (closed) return;
        upstream.send(
          JSON.stringify({
            type: 'auth',
            token: config.token,
            agentId: selected,
            mode: 'invalidate',
            ...(cursor ? { cursor } : {}),
          }),
        );
      });
      upstream.on('message', (raw) => {
        if (closed) return;
        try {
          onEvent(JSON.parse(String(raw)));
        } catch {
          upstream.terminate();
        }
      });
      upstream.on('error', () => upstream.terminate());
      upstream.on('close', () => {
        if (closed) return;
        closed = true;
        onClose?.();
      });
      return {
        close() {
          if (closed) return;
          closed = true;
          upstream.close();
        },
      };
    },
  };
}
