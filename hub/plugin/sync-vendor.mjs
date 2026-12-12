import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';

const packages = new URL('../../packages/', import.meta.url);
const target = new URL('./vendor/secure-transport/', import.meta.url);
const source = new URL('secure-transport/dist/', packages);
const files = (await readdir(source)).filter((name) => name.endsWith('.js'));
if (!files.includes('index.js')) throw new Error('Build packages/secure-transport before syncing.');
await mkdir(target, { recursive: true });

// Only the client needs the SDK, and its sync helper has no runtime imports.
for (const name of [...files, 'sync.js']) {
  const file =
    name === 'sync.js' ? new URL('client-sdk/dist/sync.js', packages) : new URL(name, source);
  const code = (await readFile(file, 'utf8'))
    .replaceAll("'@hi-harness/client-sdk'", "'./sync.js'")
    .replace(/^\/\/# sourceMappingURL=.*$/gm, '');
  if (/['"]@hi-harness\//.test(code)) throw new Error('Unexpected workspace dependency in ' + name);
  await writeFile(new URL(name, target), code);
}
