import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { petFixture } from './pet-fixture.mjs';
import {
  inspectPetArchive,
  inspectThemeArchive,
  themeManifestArchive,
} from '../../packages/plugin-sdk/dist/index.js';

const { zipSync } = createRequire(resolve('packages/plugin-sdk/package.json'))('fflate');
const json = (value) => Buffer.from(JSON.stringify(value));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const kinds = ['idea', 'pet', 'theme', 'plugin'];
export const reference = (kind) => ({
  v: 1,
  registry: 'demo',
  kind,
  source: kind + 's',
  slug: 'sample',
  version: '1.0.0',
});

export async function marketRegistry(directory) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const files = new Map();
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    const bytes = files.get(request.url);
    response.writeHead(bytes ? 200 : 404);
    response.end(bytes);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const registryRoot = 'http://127.0.0.1:' + server.address().port + '/';
  const trust = {
    registryRoot,
    keyId: 'demo-key',
    registryId: 'demo',
    npmRegistry: registryRoot,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  };
  const now = Date.now();
  const base = {
    schemaVersion: 1,
    author: 'Community',
    tags: [],
    updatedAt: new Date(now).toISOString(),
  };
  const items = {};
  for (const kind of kinds) {
    const { source, slug, version } = reference(kind);
    items[kind] = {
      ...base,
      kind,
      slug,
      version,
      id: [kind, source, slug].join('/'),
      source: { sourceId: source, commit: '1'.repeat(40), path: 'items/sample/market.json' },
      copy: {
        en: { title: 'Review ' + kind, summary: 'Preview before making changes' },
        'zh-CN': { title: '预览条目', summary: '确认后应用更改' },
      },
    };
  }
  items.idea.data = { mode: 'draft', text: { en: 'Plan my week', 'zh-CN': '安排本周计划' } };
  function object(bytes, suffix, mediaType) {
    const sha256 = hash(bytes);
    const path = 'objects/' + sha256 + '.' + suffix;
    files.set('/' + path, bytes);
    return { path, bytes: bytes.length, sha256, mediaType };
  }
  const fixture = await petFixture();
  const pet = { ...fixture.entry.manifest, id: 'market-cat', version: '1.0.0' };
  const zip = zipSync({ 'pet.json': json(pet), [pet.pet.atlas]: fixture.bytes }, { level: 0 });
  items.pet.data = {
    manifestId: pet.id,
    schemaVersion: 1,
    contentDigest: inspectPetArchive(zip).contentDigest,
    archive: object(zip, 'zip', 'application/zip'),
    poster: object(fixture.bytes, 'png', 'image/png'),
  };
  const theme = {
    id: 'market-ocean',
    name: 'Ocean',
    version: '1.0.0',
    kind: 'theme',
    contractVersion: 1,
    light: { colors: { userBubble: '#eefaff' } },
  };
  const data = json(theme);
  items.theme.data = {
    manifestId: theme.id,
    variants: ['light'],
    contentDigest: inspectThemeArchive(themeManifestArchive(data)).contentDigest,
    archive: object(data, 'json', 'application/json'),
  };

  const name = '@example/market-clock';
  const pluginId = 'market-clock';
  const marker = join(directory, 'loaded');
  const permissions = ['http:register'];
  async function pack(version = '1.0.0', extra = {}, fail = false) {
    const dir = join(directory, 'package');
    await mkdir(dir, { recursive: true });
    const metadata = {
      name,
      version,
      type: 'module',
      files: ['index.js'],
      scripts: { postinstall: 'exit 1' },
      hhPlugin: { entry: 'index.js', kind: 'extension', runtimeApi: '^1.1.0', permissions },
      ...extra,
    };
    await writeFile(join(dir, 'package.json'), json(metadata));
    await writeFile(
      join(dir, 'index.js'),
      [
        "import {writeFileSync} from 'node:fs';",
        'writeFileSync(' + JSON.stringify(marker) + ',' + JSON.stringify(version) + ');',
        'export default {manifest:' +
          JSON.stringify({
            id: pluginId,
            kind: 'extension',
            contractVersion: 1,
            version,
            implementation: 'implemented',
            capabilities: permissions,
          }) +
          ',',
        fail
          ? 'create(){throw new Error("activation failed")}}'
          : 'create(context){context.http.register({method:"GET",path:"/status",async handle(){return {body:{ready:true}}}})}}',
      ].join('\n'),
    );
    const archive = execFileSync(
      process.platform === 'win32' ? 'npm.cmd' : 'npm',
      ['pack', '--offline', '--ignore-scripts', '--silent'],
      { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32' },
    ).trim();
    const bytes = await readFile(join(dir, archive));
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
    const path = '@example/market-clock/-/market-clock-' + version + '.tgz';
    files.set('/' + path, bytes);
    files.set(
      '/@example%2fmarket-clock/' + version,
      json({ name, version, dist: { tarball: registryRoot + path, integrity } }),
    );
    items.plugin.version = version;
    items.plugin.data = {
      name,
      pluginId,
      pluginKind: 'extension',
      integrity,
      distTag: 'latest',
      runtimeApi: '^1.1.0',
      permissions,
      capabilities: permissions,
      evidence: 'reviewed-build',
      codeCommit: '2'.repeat(40),
    };
    return '/' + path;
  }
  let counter = 0;
  function publish({
    sequence = ++counter,
    withdrawn = [],
    hidden = [],
    viewOnly = [],
    expires = now + 3600000,
    signer = privateKey,
    mutateIndex,
  } = {}) {
    const cards = Object.values(items)
      .filter((item) => !withdrawn.includes(item.id))
      .map((item) => ({
        availability: viewOnly.includes(item.id) ? 'view-only' : 'ready',
        detailSha256: hash(json(item)),
        id: item.id,
        visibility: hidden.includes(item.id) ? 'hidden' : 'normal',
      }))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    const snapshot = {
      schemaVersion: 1,
      revision: hash(
        json({ items: cards, registryId: trust.registryId, schemaVersion: 1, withdrawn }),
      ),
    };
    const root = '/snapshots/' + snapshot.revision + '/';
    const write = (path, value) => {
      const bytes = json(value);
      files.set(root + path, bytes);
      return { path, sha256: hash(bytes) };
    };
    const unlisted = {};
    const indexes = kinds.map((kind) => {
      const item = items[kind];
      const { id, version } = item;
      const { path, sha256 } = write('items/' + id + '.json', item);
      const ref = {
        detailPath: path,
        detailSha256: sha256,
        availability: viewOnly.includes(id) ? 'view-only' : 'ready',
      };
      if (hidden.includes(id)) unlisted[id] = ref;
      const { copy, tags, author, updatedAt } = item;
      const card = { id, version, copy, tags, author, updatedAt, ...ref };
      const entries = hidden.includes(id) || withdrawn.includes(id) ? [] : [card];
      mutateIndex?.(kind, entries, card);
      return {
        ...write(kind + '/index.json', { ...snapshot, kind, items: entries }),
        kind,
        count: entries.length,
      };
    });
    const registryId = trust.registryId;
    const manifest = write('manifest.json', {
      ...snapshot,
      registryId,
      indexes,
      unlisted: write('unlisted.json', { ...snapshot, items: unlisted }),
      withdrawn: write('withdrawn.json', { ...snapshot, items: withdrawn }),
    });
    const pointer = {
      ...snapshot,
      registryId,
      sequence,
      manifestSha256: manifest.sha256,
      issuedAt: new Date(now - 60000).toISOString(),
      expiresAt: new Date(expires).toISOString(),
      keyId: trust.keyId,
    };
    const signature = sign(
      null,
      Buffer.from(JSON.stringify(pointer, Object.keys(pointer).sort())),
      signer,
    ).toString('base64');
    files.set('/current.json', json({ ...pointer, signature }));
    return root;
  }
  const tarball = await pack();
  const snapshot = publish();
  return {
    files,
    requests,
    trust,
    pack,
    publish,
    snapshot,
    tarball,
    marker,
    items,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
