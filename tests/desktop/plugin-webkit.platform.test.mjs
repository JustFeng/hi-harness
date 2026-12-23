import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function runWebKit(t, folder, upstream) {
  await writeFile(
    join(folder, 'index.html'),
    '<html><head><script type="module" src="hh://app/check.js"></script></head><body><main></main></body></html>',
  );
  const binary = join(folder, 'webkit-check');
  await exec(
    'xcrun',
    [
      'swiftc',
      'apps/desktop/native/DesktopLocation.swift',
      'tests/desktop/native-plugin-ui.swift',
      '-o',
      binary,
    ],
    { signal: t.signal },
  );
  const { stdout } = await exec(binary, [folder, upstream, 'fixture-token'], { signal: t.signal });
  assert.match(stdout, /Plugin ready/);
}

test(
  'WebKit renders a plugin through the bundled hh scheme and resolves its relative module',
  { skip: process.platform !== 'darwin', timeout: 60_000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), 'hh-plugin-webkit-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const activation = '00000000-0000-4000-8000-000000000001';
    const assetPath = '/v1/plugins/fixture-plugin/assets/1.0.0/' + activation + '/';
    const modules = new Map([
      [assetPath + 'index.js', "export { render } from './views/page.js';"],
      [
        assetPath + 'views/page.js',
        "export function render(el) { el.textContent = 'Plugin ready'; }",
      ],
    ]);
    const upstream = createServer((req, res) => {
      const code = modules.get(req.url);
      if (code === undefined || req.headers.authorization !== 'Bearer fixture-token') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(code);
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    t.after(() => {
      upstream.closeAllConnections();
      return new Promise((resolve) => upstream.close(resolve));
    });
    const entry = 'hh://app/hh-plugins/fixture/fixture-plugin/1.0.0/' + activation + '/index.js';
    await writeFile(
      join(folder, 'check.js'),
      `const report = value => window.webkit.messageHandlers.result.postMessage(value);
try {
  const page = document.querySelector('main');
  const plugin = await import(${JSON.stringify(entry)});
  plugin.render(page);
  report(page.textContent);
} catch (error) { report(String(error)); }`,
    );
    await runWebKit(t, folder, 'http://127.0.0.1:' + upstream.address().port);
  },
);

test(
  'WebKit speech forms restore custom provider details and reject invalid offline paths locally',
  { skip: process.platform !== 'darwin', timeout: 60_000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), 'hh-speech-webkit-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    for (const kind of ['asr', 'tts'])
      await copyFile(
        'plugins/models/openai-' + kind + '/dist/ui/index.js',
        join(folder, kind + '.js'),
      );
    await writeFile(
      join(folder, 'check.js'),
      `const report = value => window.webkit.messageHandlers.result.postMessage(value);
try {
  const page = document.querySelector('main');
  for (const kind of ['asr', 'tts']) {
    const field = kind === 'asr' ? 'realtimeModel' : 'voice';
    const profile = { baseUrl: 'https://example.org/v1', model: 'alias', [field]: 'custom',
      enabled: true, hasApiKey: true, verified: true };
    const plugin = await import('./' + kind + '.js');
    const requests = [];
    const instance = plugin.mount(page, {
      locale: 'en', signal: new AbortController().signal,
      client: { async request(method, path) {
        requests.push(method + path);
        return { ...profile, active: 'online', profiles: [profile], revision: 1 };
      } },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    page.querySelector('[data-edit]').click();
    const dialog = document.querySelector('dialog');
    const control = name => dialog.querySelector('[name=' + name + ']');
    const change = (name, value, event = 'change') => {
      control(name).value = value;
      control(name).dispatchEvent(new Event(event, { bubbles: true }));
    };
    if (!control(field).getClientRects().length) throw Error('Hidden ' + field);
    change('provider', 'custom');
    change('endpoint', profile.baseUrl, 'input');
    if (control(field).value !== profile[field] || !control('key').placeholder.includes('saved'))
      throw Error('Lost custom ' + field);
    change('speechSource', 'sherpa');
    change('modelPath', '/' + 'a'.repeat(4096), 'input');
    dialog.querySelector('[type=submit]').click();
    if (!dialog.innerText.includes('4096') || requests.join() !== 'GET/settings')
      throw Error('Invalid path was not rejected locally');
    change('speechSource', 'macos');
    if (dialog.innerText.includes('4096')) throw Error('Stale path error');
    instance.unmount();
  }
  report('Plugin ready');
} catch (error) { report(String(error)); }`,
    );
    await runWebKit(t, folder, 'http://127.0.0.1');
  },
);
