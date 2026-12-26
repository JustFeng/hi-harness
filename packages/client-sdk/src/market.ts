import type {
  MarketRef,
  MarketCatalogQuery,
  MarketCatalog,
  MarketArchive,
  MarketInstall,
  MarketInstallResult,
  MarketResolution,
  MarketSelection,
} from '@hi-harness/contracts';
import { GatewayClientError } from './client.js';

const statusByCode: Record<string, number> = {
  invalid_request: 400,
  invalid_ref: 400,
  unauthenticated: 401,
  forbidden: 403,
  identity_changed: 409,
  installation_changed: 409,
  conflict: 409,
  untrusted_registry: 403,
  version_mismatch: 409,
  stale_preview: 409,
  withdrawn: 410,
  incompatible: 422,
  integrity_mismatch: 422,
  invalid_signature: 422,
  expired: 422,
  rollback: 422,
  view_only: 422,
  invalid_catalog: 422,
  not_found: 404,
  not_implemented: 501,
  unavailable: 503,
};
const codeByStatus: Record<number, string> = {
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_implemented',
  409: 'conflict',
  410: 'withdrawn',
  422: 'invalid_catalog',
  501: 'not_implemented',
  503: 'unavailable',
};

export function marketClient(
  request: <T>(path: string, method: 'GET' | 'POST', body?: unknown) => Promise<T>,
) {
  async function send<T>(action: string, input?: unknown) {
    try {
      return await request<T>('/v1/market/' + action, input === undefined ? 'GET' : 'POST', input);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      const status =
        error instanceof GatewayClientError
          ? error.status
          : Object.hasOwn(statusByCode, code)
            ? statusByCode[code]!
            : Number(/^gateway_http_(\d+)$/.exec(code)?.[1] ?? 503);
      const reason = error instanceof GatewayClientError ? error.code : code;
      throw new GatewayClientError(
        status,
        status !== 404 && Object.hasOwn(statusByCode, reason)
          ? reason
          : (codeByStatus[status] ?? 'invalid_request'),
        'Market request failed',
        error instanceof GatewayClientError ? error.requestId : '',
      );
    }
  }
  return {
    getMarketCatalog: ({ registry, kind }: MarketCatalogQuery) => {
      const query = new URLSearchParams({ registry });
      if (kind !== undefined) query.set('kind', kind);
      return send<MarketCatalog>('catalog?' + query);
    },
    resolveMarketItem: (ref: MarketRef) => send<MarketResolution>('resolve', { ref }),
    readMarketArchive: (input: MarketSelection) => send<MarketArchive>('archive', input),
    installMarketPlugin: (input: MarketInstall) =>
      send<MarketInstallResult>('plugin-install', input),
  };
}
