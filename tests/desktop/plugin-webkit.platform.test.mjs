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
  'WebKit speech tabs preserve credentials and require ready resources on a capable host',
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
  // Yield to the next task without relying on throttled timers in an offscreen WebView.
  const tick = () => new Promise(resolve => {
    const {port1, port2} = new MessageChannel();
    port1.onmessage = () => { port1.close(); port2.close(); resolve(); };
    port2.postMessage(null);
  });
  for (const kind of ['asr', 'tts']) {
    const field = kind === 'asr' ? 'realtimeModel' : 'voice';
    const profile = { baseUrl: 'https://example.org/v1', model: 'alias', [field]: 'custom',
      enabled: true, hasApiKey: true, verified: true };
    const openai = {baseUrl:'https://api.openai.com/v1', model:'gpt-transcribe',
      models:['gpt-transcribe','gpt-live-transcribe','gpt-live-transcribe-alt'], realtimeModel:'gpt-live-transcribe',language:'zh',
      enabled:true,hasApiKey:true,verified:true};
    const plugin = await import('./' + kind + '.js');
    const requests = [];
    let installs = 0;
    const instance = plugin.mount(page, {
      async deviceSpeech(path,body) {
        if(path==='/providers')return {dictation:true,voices:true};
        if(path==='/voices')return ['Samantha'];
        throw Error('Runtime model requested the Mac bridge');
      },
      locale:'en',signal:new AbortController().signal,
      client:{async request(method,path,body){
        requests.push(method+path);
        if(path==='/resources')return {supported:true};
        if(path==='/resources/install'){
          installs++;
          return {state:'failed',error:'verification'};
        }
        if(path==='/resources/status')return installs ? {state:'ready'} : {state:'missing',bytes:1234567};
        if(path==='/speech/start'){
          if(body.preview.local!==true||body.preview.model!=='vits'||body.preview.apiKey) throw Error('Invalid local preview');
          throw Error('Preview fixture');
        }
        return { ...profile, active: 'online', profiles: kind==='asr' ? [profile,openai] : [profile], revision: 1 };
      } },
    });
    await tick();
    if(page.querySelector('[data-source], [role=tablist]')) throw Error('Speech tabs belong inside configuration only');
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
    change('key','draft-one','input');
    change('provider','https://api.openai.com/v1');
    if(control('key').value)throw Error('Key crossed providers');
    if(kind==='asr'){
      if(control('model').value!==openai.model || control('model').options.length!==2 ||
        control('realtimeModelChoice').value!==openai.realtimeModel || control('realtimeModelChoice').options.length!==3)
        throw Error('File and live model lists must be independent');
      change('realtimeModelChoice','gpt-live-transcribe-alt');
      change('language','en');
      change('provider','custom');
      change('provider',openai.baseUrl);
      if(control('realtimeModelChoice').value!=='gpt-live-transcribe-alt' || control('language').value!=='en')
        throw Error('Lost live model or language draft');
    }
    change('key','draft-two','input');
    change('provider','custom');
    if(control('key').value!=='draft-one')throw Error('Lost custom draft');
    const tab = source => dialog.querySelector('[role=tab][data-source='+source+']').click();
    tab('sherpa');
    await tick();
    if(installs || control('modelPath') || control('speechSource') || !dialog.querySelector('[type=submit]').disabled)
      throw Error('Expected a click-to-install flow');
    const download=dialog.querySelector('.speech-resources button');
    download.click();
    await tick();
    if(installs!==1 || !dialog.innerText.includes('Verification failed'))throw Error('Missing download error');
    dialog.querySelector('.speech-resources .account-link').click();
    await tick();
    if(dialog.querySelector('[type=submit]').disabled||!dialog.innerText.includes('Ready on the Runtime host'))
      throw Error('Missing ready Runtime resource');
    if(kind==='tts'){
      dialog.querySelector('[data-preview]').click();
      await tick();
      if(!requests.includes('POST/speech/start'))throw Error('Local preview bypassed the Runtime');
    }
    tab('macos');
    await tick();
    if(!control(kind==='asr'?'macModel':'macVoice').getClientRects().length || dialog.innerText.includes('Ready on the Runtime host'))
      throw Error('System voice and Runtime controls should be separate');
    tab('online');
    if(control('key').value!=='draft-one')throw Error('Lost key switching sources');
    change('provider',openai.baseUrl);
    if(control('key').value!=='draft-two')throw Error('Lost second provider draft');
    instance.unmount();
    const noDevice=plugin.mount(page,{
      locale:'en',signal:new AbortController().signal,
      client:{async request(){return {...profile,active:'macos',devices:[{provider:'macos',model:kind==='asr'?'dictation':'say',voice:'Samantha'}],profiles:[profile],revision:2}}}
    });
    await tick();
    page.querySelector('[data-edit]').click();
    if(document.querySelector('[data-source=macos],[name=macModel],[name=macVoice],option[value=macos]') || page.innerText.includes('Mac'))
      throw Error('Unsupported host shows device speech');
    noDevice.unmount();
    for (const locale of ['en', 'zh-CN']) {
      if (kind === 'tts') {
        const blocked = plugin.mount(page, {
          locale, signal: new AbortController().signal,
          client: { async request() { return {enabled:true,baseUrl:'',model:'',hasApiKey:false,verified:false,active:'macos',devices:[{provider:'macos',model:'say',voice:'Samantha'}],profiles:[],revision:1}; } },
          async deviceSpeech(path) {
            if (path === '/providers') return { voices: true };
            if (path === '/voices' || path === '/speech/start') throw new Error('speech_sandbox_failed');
            if (path === '/speech/cancel') return null;
            throw new Error('Unexpected device request');
          },
        });
        await tick();
        page.querySelector('[data-edit]').click();
        await tick();
        const form = document.querySelector('dialog');
        const message = locale === 'en' ? 'required sandbox' : '安全沙箱';
        if (!form.innerText.includes(message)) throw Error('Missing sandbox warning for voices');
        form.querySelector('[data-preview]').click();
        await tick();
        if (!form.querySelector('[data-preview-status]').textContent.includes(message))
          throw Error('Misleading sandbox warning for preview');
        blocked.unmount();
      }
      const broken = plugin.mount(page, {
        locale, signal: new AbortController().signal,
        client: { async request() { return { enabled:false, baseUrl:'', model:'', hasApiKey:false,
          revision:3, active:'online', devices:[], profiles:[], configurationError:'invalid_speech_settings' }; } },
      });
      await tick();
      const warning = page.querySelector('[role=status]').textContent;
      if (!warning.includes(locale === 'en' ? 'Disabled because the saved settings are invalid' : '配置损坏，已停用') ||
          page.querySelector('[data-model-toggle]').checked) throw Error('Expected disabled speech warning');
      page.querySelector('[data-edit]').click();
      if (!document.querySelector('dialog[open]')) throw Error('Cannot repair speech settings');
      broken.unmount();
      const unreadable = plugin.mount(page, {
        locale, signal: new AbortController().signal,
        client: { async request() { return { enabled:false, baseUrl:'', model:'', hasApiKey:false,
          revision:0, active:'online', devices:[], profiles:[], configurationError:'unreadable_speech_settings' }; } },
      });
      await tick();
      if (!page.querySelector('[role=status]').textContent.includes(locale === 'en' ? 'Restore from a backup' : '请从备份恢复') ||
          !page.querySelector('[data-model-toggle]').disabled || !page.querySelector('[data-edit]').disabled)
        throw Error('Unreadable speech records must not be overwritten');
      unreadable.unmount();
    }
  }
  report('Plugin ready');
} catch (error) { report(String(error)); }`,
    );
    await runWebKit(t, folder, 'http://127.0.0.1');
  },
);
