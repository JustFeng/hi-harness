import { sign } from 'node:crypto';
import { connect, constants, sensitiveHeaders } from 'node:http2';

import { alert as testAlert } from './alert.mjs';

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

// Apple accepts ES256 provider tokens for one hour and limits how often they change.
function providerToken({ key, keyId, teamId }) {
  const header = encode({ alg: 'ES256', kid: keyId });
  let issuedAt;
  let token;
  return () => {
    const now = Math.floor(Date.now() / 1000);
    if (!token || now < issuedAt || now - issuedAt >= 45 * 60) {
      const data = header + '.' + encode({ iss: teamId, iat: now });
      const signature = sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' });
      token = data + '.' + signature.toString('base64url');
      issuedAt = now;
    }
    return token;
  };
}

async function postAlert(client, jwt, topic, { token, binding, alert = testAlert }) {
  const stream = client.request({
    ':method': 'POST',
    ':path': '/3/device/' + token,
    [sensitiveHeaders]: ['authorization', ':path'],
    authorization: 'bearer ' + jwt,
    'apns-topic': topic,
    'apns-push-type': 'alert',
    'apns-expiration': '0',
    'apns-priority': '10',
    'content-type': 'application/json',
  });
  const timer = setTimeout(() => {
    stream.close(constants.NGHTTP2_CANCEL);
    if (client.connecting) client.destroy();
  }, 5000);
  try {
    let status;
    stream.once('response', (headers) => {
      status = headers[':status'];
    });
    stream.end(
      JSON.stringify({
        aps: {
          alert,
          sound: 'default',
        },
        hhBinding: binding,
      }),
    );
    let body = '';
    for await (const chunk of stream) {
      body += chunk;
      if (body.length > 4096) return 502;
    }
    if (stream.rstCode) return 502;
    if (status === 200 || status === 410 || status === 429) return status;
    if (status === 400) {
      const { reason } = JSON.parse(body);
      if (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic') return 410;
    }
    return 502;
  } finally {
    clearTimeout(timer);
  }
}

export function createApnsProvider(credentials, production, open = connect) {
  const jwt = providerToken(credentials);
  const endpoint = production ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com';
  let client;
  return {
    send(target) {
      if (!client || client.closed || client.destroyed) {
        const session = open(endpoint, { rejectUnauthorized: true });
        session.on('error', () => session.destroy());
        session.on('goaway', () => session.close());
        session.setTimeout(120_000, () => session.close());
        client = session;
      }
      return postAlert(client, jwt(), credentials.topic, target);
    },
    close() {
      client?.destroy();
    },
  };
}
