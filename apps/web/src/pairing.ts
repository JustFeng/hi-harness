import { fromBase64Url, toBase64Url } from './crypto.ts';
export interface HubPairingInvite {
  v: 1;
  hostId: string;
  hostName: string;
  hostSignPublic: string;
  hostDhPublic: string;
  pairCode: string;
  relayUrl?: string;
  directUrl?: string;
  tlsFingerprintSha256?: string;
  expiresAt?: string;
}
export interface RelayPolicy {
  allowInsecureLoopbackHttp?: boolean;
}
export function relayOrigin(value: string, policy: RelayPolicy = {}) {
  if (typeof value !== 'string' || !/^(https?|wss?):\/\/[^\s/@?#\\]+\/?$/.test(value))
    throw new Error('invalid_relay_origin');
  const url = new URL(value);
  if (
    url.protocol !== 'https:' &&
    url.protocol !== 'wss:' &&
    !(
      policy.allowInsecureLoopbackHttp && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
    )
  )
    throw new Error('insecure_relay_origin');
  return url.origin;
}
function validate(input: HubPairingInvite, policy: RelayPolicy) {
  if (
    input?.v !== 1 ||
    typeof input.hostId !== 'string' ||
    !/^[a-f0-9]{24}$/.test(input.hostId) ||
    typeof input.hostName !== 'string' ||
    !input.hostName.trim() ||
    input.hostName.length > 64 ||
    /[\x00-\x1f]/.test(input.hostName)
  )
    throw new Error('invalid_host');
  for (const [key, size] of [
    [input.hostSignPublic, 32],
    [input.hostDhPublic, 32],
    [input.pairCode, 24],
  ] as const) {
    const bytes = fromBase64Url(key);
    if (bytes.length !== size || toBase64Url(bytes) !== key)
      throw new Error('invalid_pairing_material');
  }
  if (
    input.expiresAt !== undefined &&
    (typeof input.expiresAt !== 'string' ||
      !Number.isFinite(Date.parse(input.expiresAt)) ||
      new Date(input.expiresAt).toISOString() !== input.expiresAt ||
      Date.parse(input.expiresAt) <= Date.now())
  )
    throw new Error('invalid_or_expired_invite');
  if (input.directUrl !== undefined) {
    if (!relayOrigin(input.directUrl).startsWith('https://'))
      throw new Error('invalid_direct_origin');
  }
  // App pins the key. Browsers always require a trusted certificate chain.
  if (
    input.tlsFingerprintSha256 !== undefined &&
    (!input.directUrl ||
      typeof input.tlsFingerprintSha256 !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(input.tlsFingerprintSha256))
  )
    throw new Error('invalid_tls_fingerprint');
  if (input.relayUrl !== undefined || !input.directUrl) relayOrigin(input.relayUrl ?? '', policy);
  const { v, hostId, hostName, hostSignPublic, hostDhPublic, pairCode, relayUrl, expiresAt } =
    input;
  const invite = {
    v,
    hostId,
    hostName,
    hostSignPublic,
    hostDhPublic,
    pairCode,
    ...(relayUrl ? { relayUrl } : {}),
    ...(input.directUrl ? { directUrl: input.directUrl } : {}),
    ...(input.tlsFingerprintSha256 ? { tlsFingerprintSha256: input.tlsFingerprintSha256 } : {}),
    ...(expiresAt ? { expiresAt } : {}),
  };
  if (Object.keys(input).length !== Object.keys(invite).length)
    throw new Error('unexpected_invite_field');
  return invite;
}
export function parseHubPairingUri(value: string): HubPairingInvite {
  const uri = value.trim();
  const hash = /^https?:\/\//i.test(uri) ? new URL(uri).hash : uri;
  const data =
    /^(?:(?:hhhub|hhdirect):\/\/v1\?d=|#\/pair\?d=|#pair=|#d=)([a-zA-Z0-9_-]{1,8192})$/.exec(
      hash,
    )?.[1];
  if (!data) throw new Error('invalid_pairing_uri');
  const bytes = fromBase64Url(data);
  if (toBase64Url(bytes) !== data) throw new Error('invalid_pairing_uri');
  try {
    return validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), {
      allowInsecureLoopbackHttp: true,
    });
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('invalid_pairing_uri');
    throw error;
  }
}
