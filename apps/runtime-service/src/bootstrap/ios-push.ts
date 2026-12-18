import type { RuntimeServiceConfig } from '../api.js';
import type { PushProvider } from './push-registry.js';

// Only the trusted sender selects APNs environment, signing topic and visible copy.
export function createIosPush(config: NonNullable<RuntimeServiceConfig['iosPush']>): PushProvider {
  const test = new URL('/v1/push/test', config.origin);
  if (test.protocol !== 'https:' || test.origin !== config.origin)
    throw new Error('Expected an HTTPS push service origin');
  const automatic = new URL('/v1/push/notice', test);
  return async ({ target, binding, source, traceId }) => {
    const manual = source === 'mac_test' || source === 'ios_test';
    if (!manual && !config.automatic) return 403;
    const response = await fetch(manual ? test : automatic, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        authorization: 'Bearer ' + config.token,
        'content-type': 'application/json',
        'x-hh-push-trace': traceId,
        'x-hh-push-source': source,
        ...('v' in target ? { 'x-hh-push-app': target.appId } : {}),
      },
      body: JSON.stringify({
        token: target.token,
        binding,
        ...(!manual
          ? { kind: source, id: traceId, ...('v' in target ? { appId: target.appId } : {}) }
          : {}),
      }),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return response.status;
    }
    const result = (await response.json()) as { accepted?: boolean };
    return result?.accepted === true ? 200 : 502;
  };
}
