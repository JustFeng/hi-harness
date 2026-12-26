import { useEffect, useMemo, useState } from 'react';
import {
  marketCardRef,
  type MarketCatalog,
  type MarketDiscoveryKind,
  type MarketRef,
} from '@hi-harness/contracts';
import { desktopIdentity } from '../../host/account-client.js';
import { client } from '../../host/chat-client.js';
import { t, useDesktopLanguage } from '../../i18n/locale.js';
import { Drawer, Icon, IconButton } from '../../ui/components.js';
import { UiSearchField } from '../../ui/ui-search-field.js';
import { LoadingLabel } from '../../ui/loading.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { searchCards } from './search.js';
import { explain } from './errors.js';
import type { Match } from './match.js';

declare global {
  interface Window {
    readonly __hhMarketRegistry?: string;
  }
}

const titles = {
  idea: 'marketBridge.ideas',
  theme: 'marketBridge.themes',
  plugin: 'marketBridge.plugins',
} as const;

export function MarketEntry({
  kind,
  disabled = false,
}: {
  kind: MarketDiscoveryKind;
  disabled?: boolean;
}) {
  if (typeof window === 'undefined' || !window.__hhMarketRegistry) return null;
  return (
    <button
      type="button"
      className="pill market-entry"
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={() => window.dispatchEvent(new CustomEvent('hh-market-discover', { detail: kind }))}
    >
      <Icon name="search" />
      <span>{t(titles[kind])}</span>
    </button>
  );
}

const pageSize = 20;
function matchLabel(result: Match) {
  if (result.relation === 'conflict') return t('marketBridge.conflict');
  if (result.relation === 'different') return t('marketBridge.different');
  if (result.origin === 'registered') return t('marketBridge.registered');
  if (result.origin === 'npm' && result.active === false) return t('marketBridge.disabled');
  if (result.origin === 'npm' && result.relation === 'same')
    return t(result.verifiedInstall ? 'marketBridge.verified' : 'marketBridge.unverified');
  if (result.origin === 'builtin' && !result.active) return t('marketBridge.builtin');
  if (result.relation === 'same')
    return result.active ? t('marketBridge.active') : t('marketBridge.imported');
  return '';
}

export function MarketDiscovery({
  kind,
  registry,
  matches,
  select,
  reset,
  close,
}: {
  kind: MarketDiscoveryKind;
  registry: string;
  matches: ReadonlyMap<string, Match>;
  select(ref: MarketRef): void;
  reset(): void;
  close(): void;
}) {
  const locale = useDesktopLanguage();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [attempt, setAttempt] = useState(0);
  const [catalog, setCatalog] = useState<MarketCatalog>();
  const [error, setError] = useState<ReturnType<typeof explain>>();
  useEffect(() => {
    let current = true;
    const identity = desktopIdentity();
    setCatalog(undefined);
    setError(undefined);
    setLimit(pageSize);
    if (!identity) return;
    void client.getMarketCatalog({ registry, kind }).then(
      (value) => {
        if (!current || desktopIdentity() !== identity) return;
        if (
          value.current.registryId !== registry ||
          value.indexes.length !== 1 ||
          value.indexes[0]?.kind !== kind ||
          value.indexes[0].revision !== value.current.revision
        ) {
          setError('marketBridge.invalid');
          return;
        }
        setCatalog(value);
      },
      (failure) => {
        if (current && desktopIdentity() === identity) setError(explain(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [registry, kind, attempt]);
  const items = useMemo(
    () => searchCards(catalog?.indexes[0]?.items ?? [], query, locale),
    [catalog, query, locale],
  );
  const loading = !catalog && !error;
  return (
    <Drawer title={t(titles[kind])} placement="center" className="market-discovery" onClose={close}>
      <div className="market-discovery-search">
        <UiSearchField
          ariaLabel={t('marketBridge.search')}
          placeholder={t('marketBridge.search')}
          maxLength={256}
          value={query}
          onChange={(value) => {
            setQuery(value);
            setLimit(pageSize);
          }}
        />
        <IconButton
          icon="refresh"
          label={t('marketBridge.refresh')}
          disabled={loading}
          onClick={() => {
            reset();
            setAttempt((a) => a + 1);
          }}
        />
      </div>
      {loading && <LoadingLabel>{t('marketBridge.browsing')}</LoadingLabel>}
      {error && <p role="alert">{t(error)}</p>}
      {error === 'marketBridge.denied' && (
        <FeedbackToast tone="danger" blocking>
          {t(error)}
        </FeedbackToast>
      )}
      {catalog && !items.length && (
        <p role="status">{t(query.trim() ? 'marketBridge.noResults' : 'marketBridge.empty')}</p>
      )}
      {items.length > 0 && (
        <ul className="market-results">
          {items.slice(0, limit).map((card) => {
            const ref = marketCardRef(registry, kind, card);
            if (!ref) return null;
            const copy = card.copy[locale];
            const match = matches.get(card.detailSha256);
            const available = card.availability === 'ready';
            return (
              <li key={card.id}>
                <button
                  type="button"
                  disabled={!available}
                  aria-haspopup="dialog"
                  onClick={() => select(ref)}
                >
                  <span className="market-card-copy">
                    <strong>{copy.title}</strong>
                    <span>{copy.summary}</span>
                    <small>
                      {[card.author, card.version, match && matchLabel(match)]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </span>
                  <span className="market-view">
                    {t(available ? 'marketBridge.preview' : 'marketBridge.viewOnly')}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {items.length > limit && (
        <button type="button" className="pill" onClick={() => setLimit((n) => n + pageSize)}>
          {t('marketBridge.more')}
        </button>
      )}
    </Drawer>
  );
}
