import type { MarketItem, MarketSelection, MarketRef } from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { desktopIdentity } from '../../host/account-client.js';
import { readPetState, petBridge } from '../../pages/pets/pet-client.js';
import {
  inspectPetArchive,
  importPetArchive,
  type PetArchivePreview,
} from '../../pages/pets/pet-archive.js';
import { installSkin, type Skin } from '../themes/catalog.js';
import { changeTheme, selectTheme } from '../themes/desktop-theme.js';
import {
  matchPlugin,
  matchPet,
  matchTheme,
  matchIdea,
  sameTarget,
  type LocalTarget,
} from './match.js';

export interface Preview {
  selection: MarketSelection;
  item: MarketItem;
  target: LocalTarget;
  pet?: PetArchivePreview;
  theme?: Skin;
}

export function requireCurrent(identity: string | null) {
  if (!identity || desktopIdentity() !== identity) throw new Error('identity_changed');
}

export async function localTarget(item: MarketItem, registry: string): Promise<LocalTarget> {
  switch (item.kind) {
    case 'idea':
      return matchIdea(
        item,
        item.data.mode === 'registered' ? ((await client.pluginUi('desktop')).ideas ?? []) : [],
      );
    case 'plugin': {
      const [catalog, plugins] = await Promise.all([client.pluginCatalog(), client.plugins()]);
      return matchPlugin(item, registry, catalog, plugins.items);
    }
    case 'theme': {
      const themes = await client.themes();
      return matchTheme(
        item,
        themes.items.find((t) => t.manifest.id === item.data.manifestId),
        themes.currentId,
      );
    }
    case 'pet': {
      const [catalog, state] = await Promise.all([client.pets(), readPetState()]);
      return matchPet(
        item,
        catalog.items.find((p) => p.id === item.data.manifestId),
        state,
      );
    }
  }
}

async function resource(
  item: Extract<MarketItem, { kind: 'pet' | 'theme' }>,
  selection: MarketSelection,
  identity: string | null,
) {
  const { bytes, mediaType } = await client.readMarketArchive(selection);
  const archive = item.data.archive;
  const buffer = bytes.slice();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  if (
    bytes.length !== archive.bytes ||
    mediaType !== archive.mediaType ||
    Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') !== archive.sha256
  )
    throw new Error('integrity_mismatch');
  requireCurrent(identity);
  if (item.kind === 'pet') {
    const pet = await inspectPetArchive(buffer);
    if (
      pet.item.id !== item.data.manifestId ||
      pet.item.version !== item.version ||
      pet.item.contentDigest !== item.data.contentDigest
    )
      throw new Error('integrity_mismatch');
    return { pet, buffer };
  }
  const file = new File([buffer], mediaType === 'application/json' ? 'theme.json' : 'theme.zip', {
    type: mediaType,
  });
  const { readPackage } = await import('../themes/archive.js');
  const theme = await readPackage(file);
  if (theme.theme.id !== item.data.manifestId || theme.theme.version !== item.version)
    throw new Error('integrity_mismatch');
  return { theme, file };
}

export async function previewMarket(ref: MarketRef, identity: string | null): Promise<Preview> {
  requireCurrent(identity);
  const { revision, detailSha256, item } = await client.resolveMarketItem(ref);
  requireCurrent(identity);
  const selection = { ref, revision, detailSha256 };
  const target = await localTarget(item, ref.registry);
  requireCurrent(identity);
  const preview: Preview = { item, target, selection };
  if ((item.kind === 'pet' || item.kind === 'theme') && target.match.relation !== 'conflict') {
    const asset = await resource(item, selection, identity);
    if (asset.pet) preview.pet = asset.pet;
    if (asset.theme) preview.theme = asset.theme;
  }
  requireCurrent(identity);
  return preview;
}

export async function confirmTarget(preview: Preview, identity: string | null) {
  requireCurrent(identity);
  const {
    selection: { ref, revision, detailSha256 },
    item,
  } = preview;
  const [resolved, target] = await Promise.all([
    client.resolveMarketItem(ref),
    localTarget(item, ref.registry),
  ]);
  requireCurrent(identity);
  if (
    resolved.revision !== revision ||
    resolved.detailSha256 !== detailSha256 ||
    !sameTarget(preview.target, target)
  )
    throw new Error('conflict');
  return target;
}

export async function changeResource(preview: Preview, identity: string | null) {
  const { target, item, selection } = preview;
  if (item.kind !== 'pet' && item.kind !== 'theme') throw new Error('invalid_request');
  const apply = target.match.relation === 'same';
  if (target.match.relation === 'conflict' || (!apply && target.match.origin === 'builtin'))
    throw new Error('conflict');
  if (apply) {
    if (item.kind === 'theme' && target.theme) await selectTheme(target.theme);
    else if (item.kind === 'pet' && petBridge())
      await petBridge()!.postMessage({
        method: 'petSelect',
        identity,
        id: item.data.manifestId,
        version: item.version,
        contentDigest: item.data.contentDigest,
        expectedSelectionRevision: target.selectionRevision,
      });
    else throw new Error('unavailable');
  } else {
    const asset = await resource(item, selection, identity);
    requireCurrent(identity);
    if (asset.pet) await importPetArchive(asset.buffer, target.digest ?? null);
    else await changeTheme(() => installSkin(asset.file, asset.theme, identity));
  }
}
