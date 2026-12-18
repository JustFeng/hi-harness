import { alert as testAlert, apnsTopic } from './alert.mjs';

// GoRush returns HTTP 200 even when APNs rejected the submitted notification.
// Require a single iOS target and a synchronous local queue on the sender.
function outcome(result) {
  if (result?.success !== 'ok' || result.counts !== 1 || !Array.isArray(result.logs)) return 502;
  if (result.logs.length === 0) return 200;
  if (result.logs.length !== 1) return 502;
  switch (result.logs[0]?.error) {
    case 'BadDeviceToken':
    case 'DeviceTokenNotForTopic':
    case 'Unregistered':
      return 410;
    case 'TooManyRequests':
      return 429;
    default:
      return 502;
  }
}

export function createGorushProvider(env, production) {
  const topic = apnsTopic(env);
  const origin = URL.parse(env.HH_GORUSH_URL ?? '');
  if (
    !origin ||
    origin.origin !== env.HH_GORUSH_URL ||
    !(
      origin.protocol === 'https:' ||
      (origin.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(origin.hostname))
    )
  )
    throw new Error('HH_GORUSH_URL must be an HTTPS origin or loopback HTTP origin.');
  const secret = env.HH_GORUSH_TOKEN;
  if (!/^[!-~]{32,512}$/.test(secret ?? '') || secret === env.HH_PUSH_SERVICE_TOKEN)
    throw new Error('Set HH_GORUSH_TOKEN to a separate random service credential.');
  const endpoint = new URL('/api/push', origin);
  return {
    async send({ token, binding, alert = testAlert }) {
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
        headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
        body: JSON.stringify({
          notifications: [
            {
              platform: 1,
              tokens: [token],
              topic,
              title: alert.title,
              message: alert.body,
              sound: 'default',
              production,
              development: !production,
              priority: 'high',
              push_type: 'alert',
              // apns2 v0.25 omits a zero expiration. Bound offline storage explicitly.
              expiration: Math.floor(Date.now() / 1000) + 60,
              data: { hhBinding: binding },
            },
          ],
        }),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return response.status === 429 ? 429 : 502;
      }
      // A failed log entry can include a device token. Never relay it or log it.
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.length;
        if (length > 16384) return 502;
        chunks.push(chunk);
      }
      return outcome(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    },
  };
}
