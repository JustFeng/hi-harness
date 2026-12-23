// Keep platform RTC types out of declarations used by Node and React Native.
export type HubPeerFactory = (iceServers: { urls: string }[]) => Promise<unknown>;
export interface HubPeerOptions {
  createHubPeer?: HubPeerFactory;
  forceHubRelay?: boolean;
}

export function isHubStunUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 265) return false;
  const match = /^stun:(\[[a-fA-F0-9:]+\]|[a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?$/.exec(value);
  if (!match || (match[2] && (+match[2] < 1 || +match[2] > 65535))) return false;
  const host = match[1]!;
  if (host.startsWith('[')) {
    try {
      return new URL('https://' + host).hostname.startsWith('[');
    } catch {
      return false;
    }
  }
  const labels = host.split('.');
  if (/^[0-9.]+$/.test(host)) {
    return (
      labels.length === 4 && labels.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && +part <= 255)
    );
  }
  return (
    host.length <= 253 &&
    labels.every((label) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label))
  );
}
