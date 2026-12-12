import { createGatewayClient, GatewayClientError, type SyncOptions } from '@hi-harness/client-sdk';
import {
  createHubRelayChannel,
  createSecureTransport,
  generateIdentity,
  parseHubPairingUri,
  pairDevice,
  relayOrigin,
  type Identity,
  type RelayPolicy,
  type RawRequest,
  type RawResponse,
} from '@hi-harness/secure-transport/client';
import type { MobileAuthenticatedTransport } from './direct-tls-core';

export interface HubFileIO {
  readBase64(uri: string): Promise<string>;
  writeBase64(uri: string, data: string): Promise<void>;
}
export interface HubConnection extends RelayPolicy {
  relayUrl: string;
  hostId: string;
  hostSignPublic: string;
  deviceIdentity: Identity;
  agentId?: string;
}
export async function pairHubWithUri(
  uri: string,
  options: RelayPolicy & {
    deviceIdentity?: Identity;
    deviceName?: string;
    signal?: AbortSignal;
  } = {},
) {
  const invite = parseHubPairingUri(uri.trim(), options);
  const deviceIdentity = options.deviceIdentity ?? (await generateIdentity());
  const channel = createHubRelayChannel({
    hostId: invite.hostId,
    relayUrl: invite.relayUrl,
    deviceId: deviceIdentity.id,
    allowInsecureLoopbackHttp: options.allowInsecureLoopbackHttp === true,
  });
  const paired = await pairDevice({
    ...invite,
    deviceIdentity,
    channel,
    ...(options.deviceName ? { deviceName: options.deviceName } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return { ...paired, deviceIdentity, hostName: invite.hostName, relayUrl: invite.relayUrl };
}

function gatewayError(error: unknown): never {
  if (error instanceof GatewayClientError) throw error;
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  // A host restart invalidates the RPC session without revoking the device.
  if (code === 'session_unknown')
    throw new GatewayClientError(503, code, 'Hub session expired. Retry the request.', '');
  if (code === 'untrusted_device' || (status === 401 && !code))
    throw new GatewayClientError(401, 'device_revoked', 'device_revoked', '');
  if (status)
    throw new GatewayClientError(
      status,
      code ?? 'http_error',
      error instanceof Error ? error.message : 'Hub request failed',
      '',
    );
  throw error;
}

export async function createHubAuthenticatedTransport(
  config: HubConnection,
  files: HubFileIO,
): Promise<MobileAuthenticatedTransport> {
  const { hostId, hostSignPublic, deviceIdentity, agentId } = config;
  const baseUrl = relayOrigin(config.relayUrl, config).replace(/^ws/, 'http');
  const channel = createHubRelayChannel({
    relayUrl: baseUrl,
    hostId,
    deviceId: deviceIdentity.id,
    allowInsecureLoopbackHttp: config.allowInsecureLoopbackHttp === true,
  });
  const secure = await createSecureTransport({
    channel,
    hostId,
    hostSignPublic,
    deviceIdentity,
    ...(agentId ? { agentId } : {}),
    syncMode: 'invalidate',
  }).catch(gatewayError);

  async function raw(
    input: RawRequest,
    options?: { signal?: AbortSignal | null; timeoutMs?: number },
  ): Promise<RawResponse> {
    if (!input.path.startsWith('/v1/')) throw new Error('Only /v1/ paths are supported');
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (options?.signal?.aborted) throw new Error('Request aborted');
    options?.signal?.addEventListener('abort', abort);
    const timeout = setTimeout(abort, options?.timeoutMs ?? 60000);
    try {
      const headers = new Headers(input.headers);
      headers.delete('Authorization');
      if (agentId) headers.set('X-Agent-Id', agentId);
      else headers.delete('X-Agent-Id');
      const entries: Record<string, string> = {};
      headers.forEach((value, key) => {
        entries[key] = value;
      });
      const result = await secure.requestRaw({ ...input, headers: entries }, controller.signal);
      if (result.status === 401)
        throw new GatewayClientError(401, 'device_revoked', 'device_revoked', '');
      return result;
    } catch (error) {
      return gatewayError(error);
    } finally {
      clearTimeout(timeout);
      options?.signal?.removeEventListener('abort', abort);
    }
  }

  // The SDK's HTTP adapter never contacts the relay directly. Its bearer placeholder is discarded.
  const encryptedFetch: typeof fetch = async (input, init) => {
    const request = typeof input === 'object' && 'url' in input ? input : undefined;
    const url = request?.url ?? String(input);
    if (!url.startsWith(baseUrl + '/v1/')) throw new Error('Invalid Hub request origin');
    const method = init?.method ?? request?.method ?? 'GET';
    if (method !== 'GET' && method !== 'POST') throw new Error('Unsupported Hub request method');
    const body = init?.body ?? (request && method === 'POST' ? await request.text() : undefined);
    if (body !== undefined && typeof body !== 'string')
      throw new Error('Use uploadFile for binary data');
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? request?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const result = await raw(
      {
        method,
        path: url.slice(baseUrl.length),
        headers,
        ...(body !== undefined ? { bodyText: body } : {}),
        responseType: 'text',
      },
      { signal: init?.signal ?? request?.signal ?? null },
    );
    return new Response(result.bodyText || null, {
      status: result.status,
      headers: result.headers,
    });
  };
  const connect = (options: SyncOptions) => secure.chat.connect!(options);
  const gateway = {
    ...createGatewayClient({
      baseUrl,
      token: '',
      fetch: encryptedFetch,
      ...(agentId ? { agentId } : {}),
    }),
    connect,
  };
  return {
    transportKind: 'hub',
    baseUrl,
    gateway,
    fetch: encryptedFetch,
    connect,
    request: (path, method, body) => secure.chat.request(path, method, body).catch(gatewayError),
    close: secure.close,
    async uploadFile(path, fileUri, options) {
      if (options?.signal?.aborted) throw new Error('Request aborted');
      return raw(
        {
          path,
          method: 'POST',
          bodyBase64: await files.readBase64(fileUri),
          headers: { 'Content-Type': 'application/octet-stream', ...options?.headers },
          responseType: 'text',
        },
        options,
      );
    },
    async downloadFile(path, saveToFileUri, options) {
      const result = await raw({ path, method: 'GET', responseType: 'base64' }, options);
      if (result.status < 200 || result.status >= 300) return result;
      if (result.bodyBase64 === undefined) throw new Error('Missing attachment content');
      if (options?.signal?.aborted) throw new Error('Request aborted');
      await files.writeBase64(saveToFileUri, result.bodyBase64);
      return { status: result.status, headers: result.headers, savedFileUri: saveToFileUri };
    },
    fetchBinaryBase64(path, options) {
      return raw({ path, method: 'GET', responseType: 'base64' }, options);
    },
  };
}
