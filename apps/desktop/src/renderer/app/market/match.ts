import type {
  IdeaView,
  MarketItem,
  MarketPlugin,
  PluginCatalogEntry,
  PluginView,
  PetCatalogItem,
  ThemeCatalogItem,
} from '@hi-harness/contracts';

export interface Match {
  origin: 'builtin' | 'imported' | 'npm' | 'trial' | 'registered' | 'none' | 'unknown';
  relation: 'same' | 'different' | 'absent' | 'conflict' | 'unknown';
  active?: boolean;
  verifiedInstall?: boolean;
}
export interface LocalTarget {
  match: Match;
  installationId?: string;
  digest?: string;
  selectionRevision?: string;
  idea?: IdeaView;
  theme?: ThemeCatalogItem;
}
const absent = (): LocalTarget => ({ match: { origin: 'none', relation: 'absent' } });

export function matchPlugin(
  item: MarketPlugin,
  registry: string,
  catalog: readonly PluginCatalogEntry[],
  plugins: readonly PluginView[],
): LocalTarget {
  const { name, pluginId, integrity, pluginKind } = item.data;
  const matching = plugins.filter((p) => p.packageName === name || p.manifest.id === pluginId);
  const installed = matching[0];
  const registered = catalog.filter((p) => p.manifest.id === pluginId || p.packageName === name);
  const builtin = registered.some(
    (p) => p.manifest.id === pluginId && p.removable === undefined && p.packageName === undefined,
  );
  if (!installed && !registered.length) return absent();
  if (installed?.developmentTrial) return { match: { origin: 'trial', relation: 'conflict' } };
  if (builtin) return { match: { origin: 'builtin', relation: 'conflict' } };
  if (
    !installed ||
    matching.length !== 1 ||
    registered.length !== 1 ||
    registered[0]?.packageName !== name ||
    registered[0].manifest.id !== pluginId ||
    installed.packageName !== name ||
    installed.manifest.id !== pluginId ||
    installed.manifest.kind !== pluginKind ||
    !installed.installationId
  )
    return { match: { origin: 'unknown', relation: 'conflict' } };
  const same = installed.manifest.version === item.version;
  const receipt = installed.marketReceipt;
  const verified =
    same &&
    receipt?.registryId === registry &&
    receipt.id === item.id &&
    receipt.version === item.version &&
    receipt.integrity === integrity;
  return {
    installationId: installed.installationId,
    match: {
      origin: 'npm',
      relation: same ? 'same' : 'different',
      active: installed.state === 'enabled',
      ...(verified && { verifiedInstall: true }),
    },
  };
}

export function matchPet(
  item: Extract<MarketItem, { kind: 'pet' }>,
  pet: PetCatalogItem | undefined,
  selection: {
    currentPetId: string | null;
    currentContentDigest: string | null;
    selectionRevision: string;
  },
): LocalTarget {
  if (!pet) return absent();
  const builtin = pet.source !== 'imported';
  const same = pet.contentDigest === item.data.contentDigest && pet.version === item.version;
  return {
    digest: pet.contentDigest,
    selectionRevision: selection.selectionRevision,
    match: {
      origin: builtin ? 'builtin' : 'imported',
      relation:
        pet.status !== 'available'
          ? 'conflict'
          : same
            ? 'same'
            : builtin
              ? 'conflict'
              : 'different',
      active:
        selection.currentPetId === pet.id && selection.currentContentDigest === pet.contentDigest,
    },
  };
}
export function matchTheme(
  item: Extract<MarketItem, { kind: 'theme' }>,
  theme: ThemeCatalogItem | undefined,
  currentId: string,
): LocalTarget {
  if (!theme) return absent();
  const same =
    theme.contentDigest === item.data.contentDigest && theme.manifest.version === item.version;
  return {
    theme,
    digest: theme.contentDigest,
    match: {
      origin: theme.builtin ? 'builtin' : 'imported',
      relation: !theme.invalid && same ? 'same' : 'conflict',
      active: currentId === theme.manifest.id,
    },
  };
}
export function matchIdea(
  item: Extract<MarketItem, { kind: 'idea' }>,
  ideas: readonly IdeaView[],
): LocalTarget {
  const data = item.data;
  if (data.mode === 'draft') return { match: { origin: 'none', relation: 'unknown' } };
  const idea = ideas.find((i) => i.pluginId === data.pluginId && i.id === data.ideaId);
  return idea
    ? { idea, match: { origin: 'registered', relation: 'same', active: true } }
    : absent();
}
export function sameTarget(before: LocalTarget, after: LocalTarget) {
  const key = (target: LocalTarget) =>
    JSON.stringify([
      target.match,
      target.installationId,
      target.digest,
      target.selectionRevision,
      target.idea?.activationId,
    ]);
  return key(before) === key(after);
}
