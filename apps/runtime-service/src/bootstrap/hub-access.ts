import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { ApplicationError, type RequestContext } from '@hi-harness/contracts';
import { readOptionalTextFile, writePrivateTextFile } from '@hi-harness/fs';
import {
  startHubLoopbackGateway,
  redactDevicePayload,
  type GatewayDependencies,
  type GatewayHandle,
} from '@hi-harness/gateway';
import {
  createSecureHost,
  connectHostToHub,
  relayOrigin,
  type HubState,
  type SecureHost,
  type HostOptions,
} from '@hi-harness/secure-transport';
import type { HubAccessFileConfig } from '../api.js';

interface HubAccessOptions {
  ownerKey: string;
  dataRoot: string;
  initialConfig: HubAccessFileConfig;
  createDirectGatewayDependencies(): GatewayDependencies;
  resolveContext(agentId?: string): Promise<RequestContext>;
}

function bridge(
  origin: string,
  token: string,
): Pick<HostOptions, 'dispatchRpc' | 'openUpstreamSync'> {
  return {
    async dispatchRpc(input) {
      // Only the fixed listener receives the local credential. Never inherit caller auth, Host or redirects.
      if (
        typeof input.path !== 'string' ||
        !input.path.startsWith('/v1/') ||
        !['GET', 'POST'].includes(input.method)
      )
        throw Object.assign(new Error('invalid_request'), { status: 400 });
      const url = new URL(input.path, origin);
      if (url.origin !== origin) throw new Error('invalid_origin');
      const headers = new Headers({ authorization: 'Bearer ' + token });
      for (const [name, value] of Object.entries(input.headers ?? {})) {
        if (['content-type', 'x-agent-id', 'x-attachment-name'].includes(name.toLowerCase()))
          headers.set(name, value);
      }
      const body =
        input.bodyBase64 !== undefined
          ? Buffer.from(input.bodyBase64, 'base64')
          : (input.bodyText ?? JSON.stringify(input.body));
      if (input.body !== undefined) headers.set('content-type', 'application/json');
      const response = await fetch(url, {
        method: input.method,
        headers,
        redirect: 'error',
        ...(body !== undefined ? { body } : {}),
      });
      const status = response.status;
      if (
        input.raw ||
        input.responseType ||
        input.bodyBase64 !== undefined ||
        input.bodyText !== undefined
      ) {
        const headers: Record<string, string> = {};
        for (const name of ['content-type', 'content-disposition', 'content-length']) {
          const value = response.headers.get(name);
          if (value) headers[name] = value;
        }
        return {
          status,
          headers,
          ...(input.responseType === 'base64'
            ? { bodyBase64: Buffer.from(await response.arrayBuffer()).toString('base64') }
            : { bodyText: await response.text() }),
        };
      }
      const text = await response.text();
      if (!response.ok) throw Object.assign(new Error('gateway_http_' + status), { status });
      return text ? JSON.parse(text) : null;
    },
    openUpstreamSync({ cursor, agentId, mode, onEvent, onClose }) {
      const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/v1/sync');
      socket.onopen = () =>
        socket.send(JSON.stringify({ type: 'auth', token, cursor, agentId, mode }));
      socket.onmessage = (event) => {
        try {
          onEvent(redactDevicePayload(JSON.parse(String(event.data))));
        } catch {
          socket.close();
        }
      };
      socket.onclose = onClose;
      socket.onerror = onClose;
      return { close: () => socket.close() };
    },
  };
}

export type HubAccessManager = ReturnType<typeof createHubAccessManager>;
export function createHubAccessManager(options: HubAccessOptions) {
  const config = options.initialConfig;
  const enabled = config.enabled ?? !!config.relayUrl;
  let host: SecureHost | undefined;
  let gateway: GatewayHandle | undefined;
  let agent: ReturnType<typeof connectHostToHub> | undefined;
  let state: HubState = 'disconnected';
  let starting: Promise<void> | undefined;
  async function start() {
    if (!config.relayUrl) throw new Error('Missing Hub relay URL');
    const relayUrl = relayOrigin(config.relayUrl, config);
    const token = randomBytes(32).toString('base64url');
    const dir = join(options.dataRoot, 'hub-access', options.ownerKey);
    gateway = await startHubLoopbackGateway(
      {
        ...options.createDirectGatewayDependencies(),
        debug: false,
        async authenticate(value, agentId) {
          if (value !== token)
            throw new ApplicationError('unauthenticated', 'Bridge credential required');
          return options.resolveContext(agentId);
        },
      },
      token,
    );
    try {
      host = await createSecureHost({
        ...bridge(gateway.url, token),
        storage: {
          read: (name) => readOptionalTextFile(join(dir, name)),
          writePrivate: (name, text) => writePrivateTextFile(join(dir, name), text),
        },
      });
      agent = connectHostToHub({
        relayUrl,
        secureHost: host,
        ...(config.relayToken ? { relayAuthToken: config.relayToken } : {}),
        allowInsecureLoopbackHttp: config.allowInsecureLoopbackHttp === true,
        onState: (value) => {
          state = value;
        },
      });
    } catch (error) {
      await gateway.close();
      gateway = undefined;
      host = undefined;
      throw error;
    }
  }
  return {
    async startIfEnabled() {
      if (enabled && !agent)
        await (starting ??= start().finally(() => {
          starting = undefined;
        }));
    },
    getStatus() {
      return { enabled, state, connected: state === 'connected', hostId: host?.hostId };
    },
    createPairingInvite() {
      if (!host || !config.relayUrl) throw new Error('Hub access inactive');
      return host.createPairInvite({ relayUrl: config.relayUrl, hostName: hostname() });
    },
    listDevices() {
      return host?.listDevices() ?? [];
    },
    async revokeDevice(deviceId: string) {
      return host?.revokeDevice(deviceId) ?? false;
    },
    async close() {
      if (starting) await starting;
      agent?.close();
      agent = undefined;
      host?.closeAll();
      host = undefined;
      await gateway?.close();
      gateway = undefined;
    },
  };
}
