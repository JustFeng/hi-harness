import { fromBase64Url, toBase64Url } from './crypto.js';
export interface HubPairingInvite {
  v: 1;
  hostId: string;
  hostName: string;
  hostSignPublic: string;
  hostDhPublic: string;
  pairCode: string;
  relayUrl: string;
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
  relayOrigin(input.relayUrl, policy);
  const { v, hostId, hostName, hostSignPublic, hostDhPublic, pairCode, relayUrl, expiresAt } =
    input;
  const invite = {
    v,
    hostId,
    hostName,
    hostSignPublic,
    hostDhPublic,
    pairCode,
    relayUrl,
    ...(expiresAt ? { expiresAt } : {}),
  };
  if (Object.keys(input).length !== Object.keys(invite).length)
    throw new Error('unexpected_invite_field');
  return invite;
}
export function formatHubPairingUri(input: HubPairingInvite, policy: RelayPolicy = {}) {
  return (
    'hhhub://v1?d=' + toBase64Url(new TextEncoder().encode(JSON.stringify(validate(input, policy))))
  );
}
// Web tickets stay in the fragment so the static server never receives the pairing secret.
const webTicket =
  /^(https:\/\/[^\s/@?#\\]+)(?:\/[^\s#\\]*)?#(?:\/pair\?)?d=([a-zA-Z0-9_-]{1,8192})$/;

export function isHubPairingUri(uri: string) {
  return uri.startsWith('hhhub://') || webTicket.test(uri);
}

export function parseHubPairingUri(uri: string, policy: RelayPolicy = {}): HubPairingInvite {
  const match = webTicket.exec(uri);
  if (match?.[1]) relayOrigin(match[1]);
  const data = match?.[2] ?? /^hhhub:\/\/v1\?d=([a-zA-Z0-9_-]{1,8192})$/.exec(uri)?.[1];
  if (!data) throw new Error('invalid_pairing_uri');
  const bytes = fromBase64Url(data);
  if (toBase64Url(bytes) !== data) throw new Error('invalid_pairing_uri');
  return validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), policy);
}
