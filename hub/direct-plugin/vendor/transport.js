// crypto.js
var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
function toBase64Url(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof Buffer !== "undefined")
    return Buffer.from(u8).toString("base64url");
  let output = "";
  let buffer = 0, bits = 0;
  for (const byte of u8) {
    buffer = buffer << 8 | byte;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      output += alphabet[buffer >>> bits & 63];
    }
  }
  if (bits)
    output += alphabet[buffer << 6 - bits & 63];
  return output;
}
function fromBase64Url(str) {
  if (typeof str !== "string" || !/^[A-Za-z0-9_-]+$/.test(str) || str.length % 4 === 1)
    throw new Error("Expected base64url string");
  if (typeof Buffer !== "undefined")
    return new Uint8Array(Buffer.from(str, "base64url"));
  const out = new Uint8Array(Math.floor(str.length * 3 / 4));
  let index = 0, buffer = 0, bits = 0;
  for (const char of str) {
    buffer = buffer << 6 | alphabet.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = buffer >>> bits;
    }
  }
  return out;
}
function cleanLabel(value) {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 64).replace(/[\ud800-\udbff]$/, "") : "";
}

// pairing.js
var SPKI_FP_PATTERN = /^[A-Za-z0-9_-]{43}$/;
function relayOrigin(value, policy = {}) {
  if (typeof value !== "string" || !/^(https?|wss?):\/\/[^\s/@?#\\]+\/?$/.test(value))
    throw new Error("invalid_relay_origin");
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "wss:" && !(policy.allowInsecureLoopbackHttp && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)))
    throw new Error("insecure_relay_origin");
  return url.origin;
}
function validate(input, policy) {
  if (input?.v !== 1 || typeof input.hostId !== "string" || !/^[a-f0-9]{24}$/.test(input.hostId) || typeof input.hostName !== "string" || !input.hostName.trim() || input.hostName.length > 64 || /[\x00-\x1f]/.test(input.hostName))
    throw new Error("invalid_host");
  for (const [key, size] of [
    [input.hostSignPublic, 32],
    [input.hostDhPublic, 32],
    [input.pairCode, 24]
  ]) {
    const bytes = fromBase64Url(key);
    if (bytes.length !== size || toBase64Url(bytes) !== key)
      throw new Error("invalid_pairing_material");
  }
  if (input.expiresAt !== void 0 && (typeof input.expiresAt !== "string" || !Number.isFinite(Date.parse(input.expiresAt)) || new Date(input.expiresAt).toISOString() !== input.expiresAt || Date.parse(input.expiresAt) <= Date.now()))
    throw new Error("invalid_or_expired_invite");
  if (input.directUrl !== void 0) {
    const direct = relayOrigin(input.directUrl, policy);
    if (!direct.startsWith("https://") && !(policy.allowInsecureLoopbackHttp && direct.startsWith("http://")))
      throw new Error("invalid_direct_origin");
  }
  if (input.tlsFingerprintSha256 !== void 0) {
    if (!input.directUrl || typeof input.tlsFingerprintSha256 !== "string" || !SPKI_FP_PATTERN.test(input.tlsFingerprintSha256))
      throw new Error("invalid_tls_fingerprint");
  }
  if (input.relayUrl !== void 0 || !input.directUrl)
    relayOrigin(input.relayUrl ?? "", policy);
  const { v, hostId, hostName, hostSignPublic, hostDhPublic, pairCode, relayUrl, directUrl, tlsFingerprintSha256, expiresAt } = input;
  const invite = {
    v,
    hostId,
    hostName,
    hostSignPublic,
    hostDhPublic,
    pairCode,
    ...relayUrl ? { relayUrl } : {},
    ...directUrl ? { directUrl } : {},
    ...tlsFingerprintSha256 ? { tlsFingerprintSha256 } : {},
    ...expiresAt ? { expiresAt } : {}
  };
  if (Object.keys(input).length !== Object.keys(invite).length)
    throw new Error("unexpected_invite_field");
  return invite;
}
function formatHubPairingUri(input, policy = {}) {
  const validated = validate(input, policy);
  const scheme = validated.relayUrl ? "hhhub" : "hhdirect";
  return `${scheme}://v1?d=${toBase64Url(new TextEncoder().encode(JSON.stringify(validated)))}`;
}
function formatDirectPairingUri(input, policy = {}) {
  const validated = validate(input, policy);
  if (!validated.directUrl)
    throw new Error("invalid_direct_origin");
  return "hhdirect://v1?d=" + toBase64Url(new TextEncoder().encode(JSON.stringify(validated)));
}
export {
  cleanLabel,
  formatDirectPairingUri,
  formatHubPairingUri
};
