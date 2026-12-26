import { GatewayClientError } from '@hi-harness/client-sdk';

export function explain(error: unknown) {
  const status = error instanceof GatewayClientError ? error.status : undefined;
  const code =
    error instanceof GatewayClientError ? error.code : error instanceof Error ? error.message : '';
  if (code === 'view_only') return 'marketBridge.limited';
  if (status === 401 || code === 'identity_changed') return 'marketBridge.auth';
  if (status === 403) return 'marketBridge.denied';
  if (status === 409 || code === 'conflict') return 'marketBridge.stale';
  if (status === 410) return 'marketBridge.removed';
  if (status === 422 || code === 'integrity_mismatch') return 'marketBridge.invalid';
  if (status === 503) return 'marketBridge.offline';
  if (status === 404 && (code === 'not_found' || code === 'unknown_source'))
    return 'marketBridge.notFound';
  if (status === 404 || status === 501) return 'marketBridge.unsupported';
  return 'marketBridge.failed';
}
