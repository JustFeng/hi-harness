import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function installedDataRoot() {
  const pkgDir = dirname(fileURLToPath(import.meta.url));
  const maybeScope = dirname(pkgDir);
  const nodeModules = basename(maybeScope).startsWith('@') ? dirname(maybeScope) : maybeScope;
  if (basename(nodeModules) !== 'node_modules') return undefined;
  const installDir = dirname(nodeModules);
  const npmDir = dirname(installDir);
  const pluginsDir = dirname(npmDir);
  if (basename(npmDir) === 'npm' && basename(pluginsDir) === 'plugins') {
    return dirname(pluginsDir);
  }
  return undefined;
}

function nativeIdentity(request) {
  const { scope, principalId } = request ?? {};
  if (!scope || typeof principalId !== 'string' || !principalId) {
    throw new Error('Direct LAN requires a local Runtime identity');
  }
  const scopeKey = JSON.stringify([scope.tenantId, scope.accountId, scope.agentId]);
  return createHash('sha256')
    .update(JSON.stringify([scopeKey, principalId]))
    .digest('hex');
}

// Host keys and trusted devices survive restarts in the Runtime identity's private directory.
export function hostStorage(stateDir) {
  return {
    async read(name) {
      try {
        return await readFile(join(stateDir, name), 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async writePrivate(name, text) {
      await mkdir(stateDir, { recursive: true, mode: 0o700 });
      const temporary = join(stateDir, name + '.' + randomUUID());
      try {
        await writeFile(temporary, text, { mode: 0o600, flag: 'wx' });
        await rename(temporary, join(stateDir, name));
      } finally {
        await rm(temporary, { force: true });
      }
    },
  };
}

export async function resolveRuntimeOptions(request) {
  const installedRoot = installedDataRoot();
  if (installedRoot) {
    const identity = nativeIdentity(request);
    return {
      connectionFile: join(installedRoot, 'native', identity, 'desktop-connection.json'),
      stateDir: join(installedRoot, 'direct-lan-connector', identity),
      owner: request.scope,
    };
  }
  const connectionFile = process.env.HH_DEV_CONNECTION_FILE;
  const dataRoot = process.env.HH_DEV_DATA_ROOT;
  if (!connectionFile || !dataRoot) {
    throw new Error('Requires hi harness Runtime (installed plugin or dev --local-plugin)');
  }
  const resolvedConnection = resolve(connectionFile);
  const connection = JSON.parse(await readFile(resolvedConnection, 'utf8'));
  return {
    connectionFile: resolvedConnection,
    connection,
    stateDir: join(resolve(dataRoot), 'direct-lan-connector'),
    owner: connection.scope ?? request?.scope,
  };
}
