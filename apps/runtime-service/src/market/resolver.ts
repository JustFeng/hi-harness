import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  inspectPetArchive,
  inspectThemeArchive,
  themeManifestArchive,
} from '@hi-harness/plugin-sdk';
import { z } from 'zod';
import {
  ApplicationError,
  marketHash,
  marketKind,
  marketItemId,
  marketCardSchema,
  marketCurrentSchema,
  marketIndexSchema,
  marketDiscoveryKind,
  marketCatalogQuerySchema,
  type MarketDiscoveryKind,
  marketItemSchema,
  marketRefSchema,
  petZipMaxBytes,
  themeZipMaxBytes,
  pluginPackageSpec,
  type MarketRef,
  type MarketSelection,
  type MarketPlugin,
} from '@hi-harness/contracts';
import type { MarketResolver } from '@hi-harness/gateway';

export interface MarketTrust {
  registryId: string;
  registryRoot: string;
  keyId: string;
  publicKey: string;
  npmRegistry: string;
  minimumSequence?: number;
}

const invalid = (
  code:
    | 'integrity_mismatch'
    | 'invalid_signature'
    | 'expired'
    | 'rollback'
    | 'view_only'
    | 'invalid_catalog' = 'invalid_catalog',
) => new ApplicationError(code, 'Market verification failed');
const changed = () => new ApplicationError('stale_preview', 'Open a new market preview');
const unavailable = () => new ApplicationError('unavailable', 'Market unavailable');
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const snapshot = z.strictObject({ schemaVersion: z.literal(1), revision: marketHash });
const blob = z.strictObject({ path: z.string(), sha256: marketHash });
const manifest = snapshot.extend({
  registryId: z.string(),
  indexes: z
    .array(blob.extend({ kind: marketKind, count: z.number().int().nonnegative() }))
    .length(4),
  unlisted: blob,
  withdrawn: blob,
});
const entry = marketCardSchema.pick({ detailPath: true, detailSha256: true, availability: true });
const unlisted = snapshot.extend({
  items: z.record(marketItemId, entry),
});
const withdrawn = snapshot.extend({ items: z.array(marketItemId) });

function verifyIndexes(
  registryId: string,
  revision: string,
  indexes: z.infer<typeof marketIndexSchema>[],
  hidden: z.infer<typeof unlisted>,
  removed: z.infer<typeof withdrawn>,
) {
  const seen = new Set(removed.items);
  if (removed.items.some((id, i) => i > 0 && id <= removed.items[i - 1]!)) throw invalid();
  const entries: { availability: string; detailSha256: string; id: string; visibility: string }[] =
    [];
  function add(
    id: string,
    record: Pick<z.infer<typeof entry>, 'availability' | 'detailSha256' | 'detailPath'>,
    visibility: 'normal' | 'hidden',
  ) {
    if (seen.has(id) || record.detailPath !== 'items/' + id + '.json') throw invalid();
    seen.add(id);
    const { availability, detailSha256 } = record;
    entries.push({ availability, detailSha256, id, visibility });
  }
  for (const list of indexes)
    for (const record of list.items) {
      const [kind, source, slug] = record.id.split('/');
      if (
        kind !== list.kind ||
        !marketRefSchema.safeParse({
          v: 1,
          registry: registryId,
          kind,
          source,
          slug,
          version: record.version,
        }).success
      )
        throw invalid();
      add(record.id, record, 'normal');
    }
  for (const [id, record] of Object.entries(hidden.items)) add(id, record, 'hidden');
  // Only a complete snapshot can be checked against the content-derived revision.
  // Discovery verifies the exact selected file bytes against the signed manifest.
  if (indexes.length !== 4) return;
  const items = entries.sort((a, b) => (a.id < b.id ? -1 : 1));
  // Closed v1 records are constructed in canonical key order, with ASCII IDs.
  const canonical = JSON.stringify({
    items,
    registryId,
    schemaVersion: 1,
    withdrawn: removed.items,
  });
  if (sha256(Buffer.from(canonical)) !== revision) throw invalid('integrity_mismatch');
}

function localRoot(value: string) {
  const url = new URL(value);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Expected a loopback market registry');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

async function read(url: URL, limit: number, digest?: string) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw unavailable();
    }
    const reader = response.body.getReader();
    let length = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > limit) throw invalid();
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    const bytes = Buffer.concat(chunks, length);
    if (digest && sha256(bytes) !== digest) throw invalid('integrity_mismatch');
    return bytes;
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw unavailable();
  }
}

async function json<T>(url: URL, schema: z.ZodType<T>, digest?: string, limit = 2 * 1024 * 1024) {
  const bytes = await read(url, limit, digest);
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    // JSON.parse accepts duplicate names. Inspect the already syntax-checked tokens
    // before trusting the object, including aliases written with Unicode escapes.
    const objects: Set<string>[] = [];
    for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
      if (match[0] === '{') objects.push(new Set());
      else if (match[0] === '}') objects.pop();
      else if (match[1]) {
        const name = JSON.parse(match[0].slice(0, -match[1].length)) as string;
        const keys = objects.at(-1)!;
        if (keys.has(name)) throw invalid();
        keys.add(name);
      }
    }
    return schema.parse(value);
  } catch {
    throw invalid();
  }
}

async function readPlugin(root: URL, item: MarketPlugin) {
  const { name, integrity, codeCommit, evidence } = item.data;
  if (
    evidence !== 'reviewed-build' ||
    !codeCommit ||
    pluginPackageSpec(name + '@' + item.version)?.name !== name
  )
    throw invalid();
  const path = name.replace('/', '%2f');
  const metadata = await json(
    new URL(path + '/' + item.version, root),
    z.object({
      name: z.literal(name),
      version: z.literal(item.version),
      dist: z.object({ integrity: z.literal(integrity), tarball: z.string() }),
    }),
  );
  const filename = name.split('/').at(-1) + '-' + item.version + '.tgz';
  const tarball = [name, path]
    .map((base) => new URL(base + '/-/' + filename, root))
    .find((url) => url.href === metadata.dist.tarball);
  if (!tarball) throw invalid();
  const bytes = await read(tarball, 8 * 1024 * 1024);
  if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== integrity)
    throw invalid('integrity_mismatch');
  return bytes;
}

/** The installation host pins the roots and key. Links never supply a URL or trust material. */
export function createMarketResolver(
  trust: MarketTrust,
): MarketResolver & { readonly sequence: number } {
  const root = localRoot(trust.registryRoot);
  const npm = localRoot(trust.npmRegistry);
  const key = createPublicKey(trust.publicKey);
  if (key.asymmetricKeyType !== 'ed25519') throw invalid();
  const { registryId, keyId } = trust;
  let highest = trust.minimumSequence ?? 0;
  if (!Number.isSafeInteger(highest) || highest < 0) throw invalid();
  let lastSigned: string | undefined;

  async function current() {
    const { signature, ...data } = await json(
      new URL('current.json', root),
      marketCurrentSchema,
      undefined,
      8192,
    );
    // This closed v1 schema has only primitive fields and safe integers.
    const signed = JSON.stringify(data, Object.keys(data).sort());
    const now = Date.now();
    const sig = Buffer.from(signature, 'base64');
    if (
      data.registryId !== registryId ||
      data.keyId !== keyId ||
      sig.toString('base64') !== signature ||
      !verify(null, Buffer.from(signed), key, sig)
    )
      throw invalid('invalid_signature');
    if (Date.parse(data.issuedAt) > now || Date.parse(data.expiresAt) <= now)
      throw invalid('expired');
    if (
      data.sequence < highest ||
      (data.sequence === highest && lastSigned !== undefined && lastSigned !== signed)
    )
      throw invalid('rollback');
    highest = data.sequence;
    lastSigned = signed;
    return { ...data, signature };
  }
  async function verifiedSnapshot(registry: string, kinds?: readonly MarketDiscoveryKind[]) {
    if (registry !== registryId) throw new ApplicationError('untrusted_registry', 'Unknown market');
    const signed = await current();
    const { revision, manifestSha256 } = signed;
    const base = new URL('snapshots/' + revision + '/', root);
    const catalog = await json(new URL('manifest.json', base), manifest, manifestSha256);
    if (
      catalog.registryId !== registryId ||
      catalog.revision !== revision ||
      new Set(catalog.indexes.map((i) => i.kind)).size !== 4 ||
      catalog.indexes.some((i) => i.path !== i.kind + '/index.json') ||
      catalog.unlisted.path !== 'unlisted.json' ||
      catalog.withdrawn.path !== 'withdrawn.json'
    )
      throw invalid();
    const [indexes, hidden, removed] = await Promise.all([
      Promise.all(
        catalog.indexes
          .filter((list) => !kinds || kinds.some((kind) => kind === list.kind))
          .map(async (list) => {
            const data = await json(new URL(list.path, base), marketIndexSchema, list.sha256);
            if (
              data.revision !== revision ||
              data.kind !== list.kind ||
              data.items.length !== list.count
            )
              throw invalid();
            return data;
          }),
      ),
      json(new URL('unlisted.json', base), unlisted, catalog.unlisted.sha256),
      json(new URL('withdrawn.json', base), withdrawn, catalog.withdrawn.sha256),
    ]);
    if (hidden.revision !== revision || removed.revision !== revision) throw invalid();
    verifyIndexes(registryId, revision, indexes, hidden, removed);
    if (signed.sequence !== highest || Date.parse(signed.expiresAt) <= Date.now()) throw changed();
    return { signed, indexes, base, hidden, removed };
  }
  async function resolve(ref: MarketRef, selection?: MarketSelection) {
    if (!marketRefSchema.safeParse(ref).success) throw invalid();
    const id = [ref.kind, ref.source, ref.slug].join('/');
    const {
      signed: { revision, sequence, expiresAt },
      indexes,
      base,
      hidden,
      removed,
    } = await verifiedSnapshot(ref.registry);
    const visible = indexes.find((list) => list.kind === ref.kind)!;
    if (removed.items.includes(id))
      throw new ApplicationError('withdrawn', 'Market item withdrawn');
    const listed = visible.items.find((i) => i.id === id);
    const record = listed ?? hidden.items[id];
    if (!record) throw new ApplicationError('not_found', 'Unknown market item');
    if (record.availability !== 'ready') throw invalid('view_only');
    const { detailSha256 } = record;
    if (listed && ref.version !== listed.version)
      throw new ApplicationError('version_mismatch', 'Version changed');
    if (selection && (selection.revision !== revision || selection.detailSha256 !== detailSha256))
      throw changed();
    const item = await json(new URL(record.detailPath, base), marketItemSchema, detailSha256);
    if (!listed && item.version !== ref.version)
      throw new ApplicationError('version_mismatch', 'Version changed');
    if (
      item.id !== id ||
      item.source.sourceId !== ref.source ||
      item.source.path.split('/').slice(-2).join('/') !== ref.slug + '/market.json' ||
      item.kind !== ref.kind ||
      item.slug !== ref.slug ||
      item.version !== ref.version ||
      (item.kind === 'plugin' &&
        pluginPackageSpec(item.data.name + '@' + item.version)?.name !== item.data.name)
    )
      throw invalid();
    if (sequence !== highest || Date.parse(expiresAt) <= Date.now()) throw changed();
    return { revision, detailSha256, item };
  }
  async function recheck(revision: string) {
    if ((await current()).revision !== revision) throw changed();
  }
  return {
    get sequence() {
      return highest;
    },
    async catalog(query) {
      const input = marketCatalogQuerySchema.safeParse(query).data;
      if (!input) throw new ApplicationError('invalid_request', 'Invalid catalog query');
      const kinds = input.kind ? [input.kind] : marketDiscoveryKind.options;
      const { signed, indexes } = await verifiedSnapshot(input.registry, kinds);
      return {
        current: signed,
        indexes: kinds.map((kind) => {
          const data = indexes.find((index) => index.kind === kind);
          if (!data) throw invalid();
          return { ...data, kind };
        }),
      };
    },
    resolve: (ref) => resolve(ref),
    async archive(selection) {
      const { item, revision } = await resolve(selection.ref, selection);
      if (item.kind !== 'pet' && item.kind !== 'theme') throw invalid();
      const file = item.data.archive;
      const jsonTheme = item.kind === 'theme' && file.mediaType === 'application/json';
      const limit = jsonTheme ? 65536 : item.kind === 'theme' ? themeZipMaxBytes : petZipMaxBytes;
      if (
        file.bytes > limit ||
        file.path !== 'objects/' + file.sha256 + (jsonTheme ? '.json' : '.zip') ||
        (!jsonTheme && file.mediaType !== 'application/zip')
      )
        throw invalid();
      const bytes = await read(new URL(file.path, root), file.bytes, file.sha256);
      if (
        bytes.length !== file.bytes ||
        (!jsonTheme && bytes.subarray(0, 4).toString('hex') !== '504b0304')
      )
        throw invalid();
      try {
        if (item.kind === 'pet') {
          const pet = inspectPetArchive(bytes);
          if (
            pet.id !== item.data.manifestId ||
            pet.version !== item.version ||
            pet.contentDigest !== item.data.contentDigest ||
            pet.definition?.schemaVersion !== item.data.schemaVersion
          )
            throw invalid();
        } else {
          const theme = inspectThemeArchive(jsonTheme ? themeManifestArchive(bytes) : bytes);
          if (
            theme.manifest.id !== item.data.manifestId ||
            theme.manifest.version !== item.version ||
            theme.contentDigest !== item.data.contentDigest
          )
            throw invalid();
        }
      } catch {
        throw invalid();
      }
      await recheck(revision);
      return { bytes, mediaType: file.mediaType };
    },
    async plugin(selection) {
      const { item, revision } = await resolve(selection.ref, selection);
      if (item.kind !== 'plugin') throw invalid();
      const bytes = await readPlugin(npm, item);
      await recheck(revision);
      return { item, bytes };
    },
  };
}
