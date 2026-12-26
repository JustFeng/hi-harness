import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  ApplicationError,
  pluginPackageSpec,
  type MarketPlugin,
  PluginPermissionError,
} from '@hi-harness/contracts';
import {
  createPrivateTempDirectory,
  readNpmArchive,
  removeDirectory,
  readPackageAsset,
} from '@hi-harness/fs';
import semver from 'semver';
import { safePath, writePackageFile } from './local-trial.js';
import { validatePluginFiles } from './validate.js';

const invalid = () => new ApplicationError('incompatible', 'Unverified or incompatible plugin');
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((p) => b.includes(p)) && new Set(a).size === a.length;
function supported(list: string[] | undefined, current: string) {
  return (
    !list ||
    (!list.includes('!' + current) &&
      (list.includes(current) || list.every((value) => value.startsWith('!'))))
  );
}

/** Only materialize validated modules and declared UI from the signed, self-contained tarball. */
export async function stageMarketPackage(
  target: string,
  item: MarketPlugin,
  bytes: Uint8Array,
  allow: readonly string[],
) {
  const { data, version } = item;
  const { name, integrity, permissions, capabilities } = data;
  if (
    pluginPackageSpec(name + '@' + version)?.name !== name ||
    data.evidence !== 'reviewed-build' ||
    !data.codeCommit ||
    bytes.length > 8 * 1024 * 1024 ||
    'sha512-' + createHash('sha512').update(bytes).digest('base64') !== integrity
  )
    throw invalid();
  const root = await createPrivateTempDirectory('hh-market-');
  try {
    const archive = join(root, 'plugin.tgz');
    await writePackageFile(archive, bytes);
    const files = await readNpmArchive(archive, { maxFiles: 512, maxBytes: 8 * 1024 * 1024 });
    const checked = new Map<string, Uint8Array>();
    const seen = new Set<string>();
    for (const [path, file] of files) {
      if (
        !safePath(path) ||
        seen.has(path.toLowerCase()) ||
        !/\.(?:[cm]?js|json|css|html|md|txt|map|svg|png|jpg|webp|gif)$|^(?:LICENSE|NOTICE)$/i.test(
          path,
        ) ||
        path.includes('node_modules/') ||
        (file.slice(0, 512).includes(0) && !/\.(?:png|jpg|webp|gif)$/i.test(path))
      )
        throw invalid();
      seen.add(path.toLowerCase());
    }
    const result = await validatePluginFiles(
      async (path) => {
        const contents = files.get(path);
        if (contents) checked.set(path, contents);
        return contents;
      },
      { directory: false, trial: true },
    );
    const raw = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(checked.get('package.json')),
    );
    const declared =
      raw.hhPlugin.permissions ?? (data.pluginKind === 'channel' ? ['channel:register'] : []);
    if (
      result.warnings.length ||
      result.pluginId !== data.pluginId ||
      result.name !== name ||
      result.version !== version ||
      result.kind !== data.pluginKind ||
      result.runtimeApi !== data.runtimeApi ||
      !same(declared, permissions) ||
      !same(result.capabilities, capabilities) ||
      [
        'dependencies',
        'optionalDependencies',
        'peerDependencies',
        'bundledDependencies',
        'bundleDependencies',
        'bin',
      ].some((key) => raw[key] && Object.keys(raw[key]).length) ||
      JSON.stringify(raw.os) !== JSON.stringify(data.os) ||
      JSON.stringify(raw.cpu) !== JSON.stringify(data.cpu) ||
      raw.engines?.node !== data.node ||
      !supported(data.os, process.platform) ||
      !supported(data.cpu, process.arch) ||
      (data.node && !semver.satisfies(process.versions.node, data.node))
    )
      throw invalid();
    const grants = result.permissions;
    if (allow.some((permission) => !grants.includes(permission))) throw invalid();
    if (grants.some((permission) => !allow.includes(permission)))
      throw new PluginPermissionError(grants, version);
    const directory = join(target, 'node_modules', name);
    for (const [path, file] of checked) await writePackageFile(join(directory, path), file);
    for (const [path, file] of checked)
      if (!Buffer.from(await readPackageAsset(directory, path)).equals(file)) throw invalid();
  } catch (error) {
    if (error instanceof PluginPermissionError) throw error;
    throw invalid();
  } finally {
    await removeDirectory(root);
  }
}
