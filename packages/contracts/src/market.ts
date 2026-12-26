import { z } from 'zod';
import { petZipMaxBytes } from './pet.js';
import { themeZipMaxBytes } from './theme.js';
import { pluginGrantsSchema, pluginPackageSpec, pluginPermissionSchema } from './plugin.js';
import type { PluginInstallation, PluginInstallApproval, PluginInstallFailure } from './plugin.js';

const identifier = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const version = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
export const marketKind = z.enum(['idea', 'pet', 'theme', 'plugin']);
export const marketHash = z.string().regex(/^[0-9a-f]{64}$/);
export const marketRefSchema = z
  .strictObject({
    v: z.literal(1),
    registry: identifier,
    kind: marketKind,
    source: identifier,
    slug: identifier,
    version,
  })
  .refine(
    (ref) =>
      ref.kind === 'pet' ||
      (ref.kind === 'plugin'
        ? pluginPackageSpec('p@' + ref.version)?.version === ref.version
        : /^\d+\.\d+\.\d+$/.test(ref.version)),
  );
export type MarketRef = z.infer<typeof marketRefSchema>;

/** The generic Gateway route 404 also uses not_found, but includes retryable. */
export function marketNotFoundCode(error: unknown) {
  const detail = typeof error === 'object' && error !== null ? error : undefined;
  const code = detail && 'code' in detail ? detail.code : error;
  if (code === 'unknown_source') return code;
  if (code === 'not_found' && !(detail && 'retryable' in detail)) return code;
  return 'not_implemented';
}

export function parseMarketLink(link: string, platform?: 'windows'): MarketRef | undefined {
  const prefix =
    platform === 'windows' && link.startsWith('hiharness-public:')
      ? 'hiharness-public://market/open?'
      : 'hiharness://market/open?';
  if (link.length > 2048 || !link.startsWith(prefix) || /[^\x21-\x7e]/.test(link)) return;
  const fields = link.slice(prefix.length).split('&');
  if (fields.length !== 6) return;
  const values = new Map<string, string>();
  try {
    for (const field of fields) {
      const parts = field.split('=');
      if (parts.length !== 2) return;
      const key = decodeURIComponent(parts[0]!);
      if (values.has(key)) return;
      values.set(key, decodeURIComponent(parts[1]!));
    }
  } catch {
    return;
  }
  if (values.get('v') !== '1') return;
  return marketRefSchema.safeParse({ ...Object.fromEntries(values), v: 1 }).data;
}

export const marketResolveSchema = z.strictObject({ ref: marketRefSchema });
export const marketSelectionSchema = marketResolveSchema.extend({
  revision: marketHash,
  detailSha256: marketHash,
});
export const marketInstallSchema = marketSelectionSchema.extend({
  installationId: z.uuid().nullable(),
  allow: pluginGrantsSchema.optional(),
});
export type MarketSelection = z.infer<typeof marketSelectionSchema>;
export type MarketInstall = z.infer<typeof marketInstallSchema>;
export type MarketInstallResult = PluginInstallation | PluginInstallApproval | PluginInstallFailure;

const commit = z.string().regex(/^[0-9a-f]{40}$/);
const text = z
  .string()
  .min(1)
  .max(64000)
  .regex(/^(?=[\s\S]*\S)[^\x00]+$/);
const singleLine = z.string().regex(/^(?=.*\S)[^<>\x00-\x1f\x7f]+$/);
const caption = z.strictObject({ title: singleLine, summary: singleLine });
const author = singleLine.regex(/^[^@]+$/);
const instant = z.iso.datetime().regex(/T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/);
const unique = (values: readonly string[]) => new Set(values).size === values.length;
const tags = z.array(identifier).refine(unique);
const copy = caption.extend({ description: singleLine.optional() });
const pair = z.strictObject({ en: text, 'zh-CN': text });
const file = z
  .strictObject({
    path: z.string(),
    sha256: marketHash,
    bytes: z.number().int().positive(),
    mediaType: z.string(),
  })
  .refine(
    (f) =>
      /^objects\/[a-f0-9]{64}\.[a-z0-9]+$/.test(f.path) &&
      f.path.startsWith('objects/' + f.sha256 + '.'),
  );

export const marketDiscoveryKind = z.enum(['idea', 'theme', 'plugin']);
export const marketCatalogQuerySchema = z.strictObject({
  registry: identifier,
  kind: marketDiscoveryKind.optional(),
});
export type MarketCatalogQuery = z.infer<typeof marketCatalogQuerySchema>;
export type MarketDiscoveryKind = z.infer<typeof marketDiscoveryKind>;

export const marketCurrentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  registryId: identifier,
  revision: marketHash,
  sequence: z.number().int().positive(),
  manifestSha256: marketHash,
  issuedAt: instant,
  expiresAt: instant,
  keyId: identifier,
  signature: z.string().regex(/^[A-Za-z0-9+/]{85}[AQgw]==$/),
});

const image = file.refine((value) => {
  const ext = value.path.split('.').at(-1);
  return (
    value.bytes <= 20 * 1024 * 1024 &&
    !!ext &&
    ['png', 'webp', 'jpg', 'jpeg', 'gif'].includes(ext) &&
    value.mediaType === 'image/' + (ext === 'jpg' ? 'jpeg' : ext)
  );
});
export const marketItemId = z
  .string()
  .regex(/^(idea|pet|theme|plugin)\/[a-z][a-z0-9-]{0,63}\/[a-z][a-z0-9-]{0,63}$/);
export const marketCardSchema = z.strictObject({
  id: marketItemId,
  version,
  copy: z.strictObject({ en: caption, 'zh-CN': caption }),
  tags,
  author,
  updatedAt: instant,
  pin: z.number().int().positive().optional(),
  thumbnail: image.optional(),
  detailPath: z.string(),
  detailSha256: marketHash,
  availability: z.enum(['ready', 'view-only']),
});
export type MarketCard = z.infer<typeof marketCardSchema>;
export const marketIndexSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: marketHash,
  kind: marketKind,
  items: z.array(marketCardSchema),
});
export type MarketCatalog = {
  current: z.infer<typeof marketCurrentSchema>;
  indexes: (Omit<z.infer<typeof marketIndexSchema>, 'kind'> & { kind: MarketDiscoveryKind })[];
};

/** A card is only a lookup hint. A linked detail must be resolved again before acting. */
export function marketCardRef(
  registry: string,
  kind: MarketDiscoveryKind,
  card: Pick<MarketCard, 'id' | 'version'>,
): MarketRef | undefined {
  const [category, source, slug] = card.id.split('/');
  if (
    category !== kind ||
    !marketDiscoveryKind.safeParse(kind).success ||
    !marketItemId.safeParse(card.id).success
  )
    return;
  return marketRefSchema.safeParse({ v: 1, registry, kind, source, slug, version: card.version })
    .data;
}

const base = z.strictObject({
  schemaVersion: z.literal(1),
  id: marketItemId,
  slug: identifier,
  version,
  author,
  copy: z.strictObject({ en: copy, 'zh-CN': copy }),
  tags,
  license: singleLine.optional(),
  source: z.strictObject({
    sourceId: identifier,
    commit,
    path: z
      .string()
      .regex(/^(?:[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/),
    publicUrl: z
      .string()
      .regex(/^https:\/\/[a-zA-Z0-9.-]+\/[A-Za-z0-9._~/-]+$/)
      .optional(),
  }),
  updatedAt: instant,
  preview: z
    .strictObject({ image, alt: z.strictObject({ en: singleLine, 'zh-CN': singleLine }) })
    .optional(),
  pin: z.number().int().positive().optional(),
});
const resource = z.strictObject({
  manifestId: identifier,
  contentDigest: marketHash,
});
const archive = (ext: 'zip' | 'json', max: number) =>
  file.refine(
    (value) =>
      value.path.endsWith('.' + ext) &&
      value.mediaType === 'application/' + ext &&
      value.bytes <= max,
  );
const attributes = z.array(singleLine).refine(unique);
const plugin = z
  .strictObject({
    name: singleLine.refine((name) => pluginPackageSpec(name)?.name === name),
    pluginId: identifier,
    pluginKind: z.enum(['extension', 'channel']),
    distTag: z.enum(['latest', 'next']),
    integrity: z.string().regex(/^sha512-[a-zA-Z0-9+/]{85}[AQgw]==$/),
    runtimeApi: singleLine.optional(),
    permissions: z.array(pluginPermissionSchema).max(32).refine(unique),
    capabilities: attributes,
    os: attributes.optional(),
    cpu: attributes.optional(),
    node: singleLine.optional(),
    evidence: z.enum(['reviewed-build', 'provenance', 'digest-only']),
    codeCommit: commit.optional(),
  })
  .refine((data) => data.evidence !== 'digest-only' || !data.codeCommit);
export const marketItemSchema = z.discriminatedUnion('kind', [
  base.extend({
    kind: z.literal('idea'),
    data: z.discriminatedUnion('mode', [
      z.strictObject({ mode: z.literal('draft'), text: pair }),
      z.strictObject({ mode: z.literal('registered'), pluginId: identifier, ideaId: identifier }),
    ]),
  }),
  base.extend({
    kind: z.literal('pet'),
    data: resource.extend({
      schemaVersion: z.union([z.literal(1), z.literal(2)]),
      poster: image,
      archive: archive('zip', petZipMaxBytes),
    }),
  }),
  base.extend({
    kind: z.literal('theme'),
    data: resource.extend({
      variants: z.array(z.enum(['light', 'dark'])).refine(unique),
      archive: z.union([archive('zip', themeZipMaxBytes), archive('json', 65536)]),
    }),
  }),
  base.extend({ kind: z.literal('plugin'), data: plugin }),
]);
export type MarketItem = z.infer<typeof marketItemSchema>;
export type MarketPlugin = Extract<MarketItem, { kind: 'plugin' }>;
export type MarketReceipt = { registryId: string; id: string; version: string; integrity: string };
export type MarketResolution = Omit<MarketSelection, 'ref'> & { item: MarketItem };
export type MarketArchive = { mediaType: string; bytes: Uint8Array };
