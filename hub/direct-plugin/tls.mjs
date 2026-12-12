import { createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { generateLeafCertificate, generateLocalCa } from './x509.mjs';

export function detectLanOrigins() {
  const ifaces = networkInterfaces();
  const candidates = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        const score = /^(en0|Wi-Fi|Ethernet|eth0)$/i.test(name) ? 0 : 1;
        candidates.push({ score, origin: `https://${info.address}` });
      }
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return [...new Set(candidates.map((c) => c.origin))];
}

export function detectLanHost() {
  const first = detectLanOrigins()[0];
  return first ? new URL(first).hostname : '127.0.0.1';
}

export function inspectTlsMaterial(certPem, keyPem, expectedHostname) {
  let x509;
  try {
    x509 = new X509Certificate(certPem);
  } catch {
    throw Object.assign(new Error('Invalid PEM certificate'), { code: 'invalid_certificate' });
  }
  let priv;
  try {
    priv = createPrivateKey(keyPem);
  } catch {
    throw Object.assign(new Error('Invalid PEM private key'), { code: 'invalid_private_key' });
  }
  const derivedPub = createPublicKey(priv).export({ type: 'spki', format: 'der' });
  const certPub = x509.publicKey.export({ type: 'spki', format: 'der' });
  if (!derivedPub.equals(certPub)) {
    throw Object.assign(new Error('Private key does not match certificate'), {
      code: 'tls_key_mismatch',
    });
  }
  const now = Date.now();
  if (Date.parse(x509.validFrom) > now || Date.parse(x509.validTo) <= now) {
    throw Object.assign(new Error('TLS certificate is expired or not yet valid'), {
      code: 'tls_expired',
    });
  }
  const hostMatches = expectedHostname
    ? Boolean(
        isIP(expectedHostname) ? x509.checkIP(expectedHostname) : x509.checkHost(expectedHostname),
      )
    : true;
  return {
    subject: x509.subject,
    issuer: x509.issuer,
    san: x509.subjectAltName ?? '',
    validFrom: x509.validFrom,
    validTo: x509.validTo,
    fingerprint256: x509.fingerprint256,
    hostMatches,
  };
}

export async function readBoundedTlsFile(filePath, maxBytes = 64 * 1024) {
  const resolved = resolve(filePath);
  const info = await stat(resolved);
  if (!info.isFile() || info.size > maxBytes) {
    throw Object.assign(new Error('TLS file must be a regular file under 64 KB'), {
      code: 'tls_invalid',
    });
  }
  return readFile(resolved, 'utf8');
}

export async function saveImportedTls(tlsDir, certPem, keyPem, expectedHostname) {
  const info = inspectTlsMaterial(certPem, keyPem, expectedHostname);
  await mkdir(tlsDir, { recursive: true, mode: 0o700 });
  await Promise.all([
    writeFile(join(tlsDir, 'cert.pem'), certPem.trim() + '\n', { mode: 0o600 }),
    writeFile(join(tlsDir, 'key.pem'), keyPem.trim() + '\n', { mode: 0o600 }),
  ]);
  return info;
}

export async function readSavedTls(tlsDir, expectedHostname) {
  const certFile = join(tlsDir, 'cert.pem');
  const keyFile = join(tlsDir, 'key.pem');
  const caFile = join(tlsDir, 'ca.crt');
  const [certPem, keyPem] = await Promise.all([
    readFile(certFile, 'utf8'),
    readFile(keyFile, 'utf8'),
  ]);
  const caCertPem = await readFile(caFile, 'utf8').catch(() => null);
  const info = inspectTlsMaterial(certPem, keyPem, expectedHostname);
  return { certPem, keyPem, caCertPem, certPin: info.fingerprint256, info };
}

/**
 * Generate (or reuse) a local CA and SAN leaf certificate for the given hostname/IP.
 */
export async function ensureLocalTls(
  tlsDir,
  hostname = '127.0.0.1',
  { forceRegenerate = false } = {},
) {
  await mkdir(tlsDir, { recursive: true, mode: 0o700 });
  const caCertFile = join(tlsDir, 'ca.crt');
  const caKeyFile = join(tlsDir, 'ca.key');
  const certFile = join(tlsDir, 'cert.pem');
  const keyFile = join(tlsDir, 'key.pem');
  const cleanHost = hostname.replace(/^\[|\]$/g, '');

  let caCertPem;
  let caKeyPem;
  try {
    [caCertPem, caKeyPem] = await Promise.all([
      readFile(caCertFile, 'utf8'),
      readFile(caKeyFile, 'utf8'),
    ]);
  } catch {
    const ca = generateLocalCa({ commonName: 'hi harness Direct LAN Local CA' });
    caCertPem = ca.certPem;
    caKeyPem = ca.keyPem;
    await Promise.all([
      writeFile(caCertFile, caCertPem, { mode: 0o600 }),
      writeFile(caKeyFile, caKeyPem, { mode: 0o600 }),
    ]);
  }

  if (!forceRegenerate) {
    try {
      const existing = await readSavedTls(tlsDir, cleanHost);
      if (
        existing.info.hostMatches &&
        Date.parse(existing.info.validTo) > Date.now() + 24 * 60 * 60_000
      ) {
        return { ...existing, caCertPem };
      }
    } catch {
      // Regenerate below
    }
  }

  const sanEntries = cleanHost === '127.0.0.1' ? ['127.0.0.1'] : [cleanHost, '127.0.0.1'];
  const leaf = generateLeafCertificate({
    caCertPem,
    caKeyPem,
    commonName: cleanHost,
    sanEntries,
  });
  await Promise.all([
    writeFile(certFile, leaf.certPem, { mode: 0o600 }),
    writeFile(keyFile, leaf.keyPem, { mode: 0o600 }),
  ]);
  const info = inspectTlsMaterial(leaf.certPem, leaf.keyPem, cleanHost);
  return {
    certPem: leaf.certPem,
    keyPem: leaf.keyPem,
    caCertPem,
    certPin: info.fingerprint256,
    info,
  };
}
