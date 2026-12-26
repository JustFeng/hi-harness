import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  marketDiscoveryKind,
  type MarketDiscoveryKind,
  marketRefSchema,
  type MarketRef,
  type IdeaView,
} from '@hi-harness/contracts';
import { MarketDiscovery } from './discovery.js';
import type { Match } from './match.js';
import { explain } from './errors.js';
import { client } from '../../host/chat-client.js';
import { desktopIdentity } from '../../host/account-client.js';
import { t, useDesktopLanguage, type DesktopLanguage } from '../../i18n/locale.js';
import { Drawer } from '../../ui/components.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { OverlayPresence } from '../../ui/overlay-presence.js';
import { PetImportPreview } from '../../pages/pets/pet-library-tools.js';
import { resolveTheme } from '../themes/theme.js';
import {
  changeResource,
  confirmTarget,
  localTarget,
  previewMarket,
  requireCurrent,
  type Preview,
} from './preview.js';
import './market.css';

type Actions = {
  runtime: string;
  account: string;
  assistant: string;
  hasDraft(id: string): boolean;
  compose(text: string): void;
  open(idea: IdeaView): void;
};
export function MarketQueue(props: Actions) {
  const [queue, setQueue] = useState<MarketRef[]>([]);
  const [kind, setKind] = useState<MarketDiscoveryKind>();
  const [matches, setMatches] = useState(() => new Map<string, Match>());
  const registry = globalThis.window?.__hhMarketRegistry;
  const remember = useCallback(
    (preview: Preview) => {
      if (kind !== preview.item.kind) return;
      const { match } = preview.target;
      setMatches((previous) => {
        const next = new Map(previous);
        if (kind === 'theme' && match.active)
          for (const [id, old] of next) if (old.active) next.set(id, { ...old, active: false });
        next.set(preview.selection.detailSha256, match);
        return next;
      });
    },
    [kind],
  );
  const enqueue = useCallback((ref: MarketRef) => {
    if (!desktopIdentity()) return;
    setQueue((pending) =>
      pending.length >= 8 || pending.some((p) => JSON.stringify(p) === JSON.stringify(ref))
        ? pending
        : [...pending, ref],
    );
  }, []);
  useLayoutEffect(() => {
    function receive(event: Event) {
      const ref = marketRefSchema.safeParse((event as CustomEvent).detail).data;
      if (ref) enqueue(ref);
    }
    function discover(event: Event) {
      const category = marketDiscoveryKind.safeParse((event as CustomEvent).detail).data;
      if (registry && category && desktopIdentity()) {
        setMatches(new Map());
        setKind(category);
      }
    }
    const clear = () => {
      setQueue([]);
      setKind(undefined);
      setMatches(new Map());
    };
    window.addEventListener('hh-market-open', receive);
    window.addEventListener('hh-market-discover', discover);
    window.addEventListener('hh-identity-changed', clear);
    return () => {
      window.removeEventListener('hh-market-open', receive);
      window.removeEventListener('hh-market-discover', discover);
      window.removeEventListener('hh-identity-changed', clear);
    };
  }, [enqueue, registry]);
  const first = queue[0];
  return (
    <>
      <OverlayPresence>
        {kind && registry && (
          <MarketDiscovery
            kind={kind}
            registry={registry}
            select={enqueue}
            matches={matches}
            reset={() => setMatches(new Map())}
            close={() => setKind(undefined)}
          />
        )}
      </OverlayPresence>
      <OverlayPresence>
        {first && (
          <MarketDialog
            key={JSON.stringify(first)}
            reference={first}
            {...props}
            onMatch={remember}
            dismiss={(leaving = false) => {
              if (leaving) setKind(undefined);
              setQueue((pending) => pending.filter((p) => p !== first));
            }}
          />
        )}
      </OverlayPresence>
    </>
  );
}

function MarketDialog({
  reference,
  dismiss,
  onMatch,
  assistant,
  runtime,
  account,
  open,
  compose,
  hasDraft,
}: Actions & {
  reference: MarketRef;
  dismiss(leaving?: boolean): void;
  onMatch(preview: Preview): void;
}) {
  const language = useDesktopLanguage();
  const [locale, setLocale] = useState<DesktopLanguage>(language);
  const [identity] = useState(desktopIdentity);
  const [preview, setPreview] = useState<Preview>();
  useEffect(() => {
    if (preview) onMatch(preview);
  }, [preview, onMatch]);
  const [error, setError] = useState<ReturnType<typeof explain>>();
  const [notice, setNotice] = useState<'marketBridge.updated' | 'marketBridge.copied'>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [allow, setAllow] = useState<string[]>();
  const [existing, setExisting] = useState(false);
  const locked = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    let valid = true;
    alive.current = true;
    void previewMarket(reference, identity).then(
      (result) => {
        if (valid) setPreview(result);
      },
      (failure) => {
        if (valid) setError(explain(failure));
      },
    );
    return () => {
      valid = false;
      alive.current = false;
    };
  }, [attempt, reference, identity]);
  function close() {
    if (!locked.current) dismiss();
  }
  function retry() {
    setPreview(undefined);
    setError(undefined);
    setNotice(undefined);
    setExisting(false);
    setAllow(undefined);
    setAttempt((value) => value + 1);
  }
  const item = preview?.item;
  const match = preview?.target.match;
  const draft =
    item?.kind === 'idea' && item.data.mode === 'draft' ? item.data.text[locale] : undefined;
  const plugin = item?.kind === 'plugin' ? item.data : undefined;
  const copy = item?.copy[language];
  const same = match?.relation === 'same';
  const conflict = match?.relation === 'conflict';
  const missing = item?.kind === 'idea' && !draft && !preview?.target.idea;
  const disabled = plugin && match?.origin === 'npm' && !match.active;
  const canConfirm =
    preview &&
    !error &&
    !conflict &&
    !missing &&
    !existing &&
    !disabled &&
    !(same && (plugin || (!draft && item?.kind !== 'idea' && match.active))) &&
    (!plugin || plugin.evidence === 'reviewed-build');
  const label = draft
    ? 'marketBridge.draft'
    : item?.kind === 'idea'
      ? 'marketBridge.open'
      : plugin
        ? allow
          ? 'marketBridge.grant'
          : 'marketBridge.install'
        : same
          ? 'marketBridge.apply'
          : match?.relation === 'different'
            ? 'marketBridge.replace'
            : 'marketBridge.import';
  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice('marketBridge.copied');
    } catch {
      setError('marketBridge.failed');
    }
  }
  async function confirm() {
    if (locked.current || !preview || !item || !canConfirm) return;
    locked.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      const target = await confirmTarget(preview, identity);
      if (!alive.current) return;
      if (item.kind === 'idea') {
        if (draft) {
          const main = await client.mainConversation();
          requireCurrent(identity);
          if (!alive.current) return;
          if (hasDraft(main.conversationId)) {
            setExisting(true);
            return;
          }
          compose(draft);
        } else if (target.idea) open(target.idea);
        dismiss(true);
        return;
      }
      let failure: unknown;
      try {
        if (item.kind === 'plugin') {
          const result = await client.installMarketPlugin({
            ...preview.selection,
            installationId: target.installationId ?? null,
            ...(allow && { allow }),
          });
          requireCurrent(identity);
          if (result.state === 'approval_required') {
            if (result.version !== item.version) throw new Error('conflict');
            setAllow(result.requiredPermissions);
            return;
          }
          if (result.state === 'failed') throw new Error(result.error);
        } else await changeResource(preview, identity);
      } catch (reason) {
        failure = reason;
      }
      // A lost response may follow a successful commit. Query once, never replay a mutation.
      requireCurrent(identity);
      const next = await localTarget(item, reference.registry);
      requireCurrent(identity);
      if (!alive.current) return;
      setAllow(undefined);
      setPreview({ ...preview, target: next });
      if (
        next.match.relation !== 'same' ||
        (plugin && !next.match.verifiedInstall) ||
        (same && !next.match.active)
      )
        throw failure ?? new Error('unconfirmed');
      if (plugin) window.dispatchEvent(new CustomEvent('hh-plugins-changed', { detail: 'market' }));
      setNotice('marketBridge.updated');
    } catch (reason) {
      setError(explain(reason));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <Drawer
      title={copy?.title ?? t('marketBridge.title')}
      placement="center"
      className="market-preview"
      onClose={close}
    >
      <div className="market-details">
        <small>
          {reference.registry} / {reference.source} / {reference.slug} · {reference.version}
        </small>
        {copy && <p>{copy.summary}</p>}
        {copy?.description && <p>{copy.description}</p>}
        {!preview && !error && <p role="status">{t('marketBridge.checking')}</p>}
        {match && !draft && (
          <p>
            {[
              match.origin === 'none'
                ? t('marketBridge.absent')
                : t(
                    ('marketBridge.' +
                      match.origin) as `marketBridge.${Exclude<typeof match.origin, 'none'>}`,
                  ),
              match.relation === 'different'
                ? t('marketBridge.different')
                : same && item?.kind !== 'idea' && !plugin
                  ? t('marketBridge.same')
                  : '',
              match.active === undefined
                ? ''
                : t(match.active ? 'marketBridge.active' : 'marketBridge.inactive'),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
        {conflict && <p>{t('marketBridge.conflict')}</p>}
        {missing && <p>{t('marketBridge.missing')}</p>}
        {draft && (
          <>
            <div className="market-actions">
              {(['zh-CN', 'en'] as const).map((lang) => (
                <button
                  key={lang}
                  className="pill"
                  disabled={busy}
                  aria-pressed={locale === lang}
                  onClick={() => setLocale(lang)}
                >
                  {lang === 'en' ? 'English' : '简体中文'}
                </button>
              ))}
            </div>
            <pre>{draft}</pre>
            <p>{t(existing ? 'marketBridge.existing' : 'marketBridge.draftHelp')}</p>
          </>
        )}
        {preview?.pet && (
          <PetImportPreview
            preview={preview.pet}
            onError={() => setError('marketBridge.invalid')}
          />
        )}
        {preview?.theme && (
          <div className="market-actions">
            {(['light', 'dark'] as const).map((mode) => {
              const theme = resolveTheme(preview.theme!.theme, mode);
              return (
                <span
                  className="market-sample"
                  key={mode}
                  style={{
                    background: mode === 'dark' ? theme.colors['app-dark'] : theme.colors.app,
                    color: mode === 'dark' ? theme.colors['ink-dark'] : theme.colors.ink,
                  }}
                >
                  {preview.theme!.theme.name}
                </span>
              );
            })}
          </div>
        )}
        {(item?.kind === 'theme' || item?.kind === 'pet') && (
          <small>
            {item.data.manifestId} · SHA-256 {item.data.archive.sha256}
          </small>
        )}
        {plugin && (
          <>
            <strong>
              {plugin.name}@{reference.version} · {plugin.pluginId}
            </strong>
            <dl>
              <dt>Runtime</dt>
              <dd>{runtime}</dd>
              <dt>{t('marketBridge.account')}</dt>
              <dd>{account}</dd>
              <dt>{t('marketBridge.agent')}</dt>
              <dd>{assistant}</dd>
              <dt>{t('marketBridge.source')}</dt>
              <dd>
                {t(`marketBridge.${plugin.evidence}`)} {plugin.codeCommit}
              </dd>
              <dt>{t('marketBridge.platform')}</dt>
              <dd>
                {[
                  plugin.os?.join(', '),
                  plugin.cpu?.join(', '),
                  plugin.node && 'Node ' + plugin.node,
                  plugin.runtimeApi && 'API ' + plugin.runtimeApi,
                ]
                  .filter(Boolean)
                  .join(' · ') || t('marketBridge.any')}
              </dd>
              <dt>{t('marketBridge.permission')}</dt>
              <dd>
                {(allow ?? [...new Set([...plugin.permissions, ...plugin.capabilities])]).join(
                  ', ',
                ) || t('marketBridge.none')}
              </dd>
            </dl>
            <small>{plugin.integrity}</small>
            {same && (
              <p>
                {t(match?.verifiedInstall ? 'marketBridge.verified' : 'marketBridge.unverified')}
              </p>
            )}
            {disabled && <p>{t('marketBridge.disabled')}</p>}
            {plugin.evidence !== 'reviewed-build' && <p>{t('marketBridge.limited')}</p>}
            <strong>{t('marketBridge.risk')}</strong>
          </>
        )}
        {error && <p role="alert">{t(error)}</p>}
        {error === 'marketBridge.denied' && (
          <FeedbackToast tone="danger" blocking>
            {t(error)}
          </FeedbackToast>
        )}
        {notice && <p role="status">{t(notice)}</p>}
      </div>
      <div className="market-actions">
        {canConfirm && (
          <button className="pill primary" disabled={busy} onClick={() => void confirm()}>
            {t(busy ? 'marketBridge.loading' : label)}
          </button>
        )}
        {draft && (
          <button className="pill" disabled={busy} onClick={() => void copyText(draft)}>
            {t('marketBridge.copy')}
          </button>
        )}
        {error && (
          <button className="pill" disabled={busy} onClick={retry}>
            {t('marketBridge.retry')}
          </button>
        )}
        <button className="pill" disabled={busy} onClick={close}>
          {t(existing ? 'marketBridge.keep' : 'marketBridge.close')}
        </button>
      </div>
    </Drawer>
  );
}
