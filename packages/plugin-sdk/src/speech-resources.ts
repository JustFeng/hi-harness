import type { PluginUiContext } from './browser.js';

type Resource = {
  state:
    | 'missing'
    | 'engine'
    | 'downloading'
    | 'verifying'
    | 'busy'
    | 'ready'
    | 'unavailable'
    | 'failed';

  bytes?: number;
  received?: number;
  error?: string;
};

export function speechResources(ctx: PluginUiContext, refresh: () => void) {
  const en = ctx.locale === 'en';
  const box = document.createElement('div');
  box.className = 'speech-resources';
  const label = document.createElement('span');
  label.setAttribute('role', 'status');
  const progress = document.createElement('progress');
  progress.setAttribute('aria-label', en ? 'Download progress' : '下载进度');
  const download = document.createElement('button');
  const recheck = document.createElement('button');
  download.type = recheck.type = 'button';
  recheck.className = 'account-link';
  recheck.textContent = en ? 'Recheck Runtime files' : '重新检查 Runtime 文件';
  box.append(label, download, progress, recheck);
  let model = '',
    revision = 0,
    ready = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  function reset() {
    revision++;
    clearTimeout(timeout);
    model = '';
    ready = false;
  }

  async function request(action: 'status' | 'install') {
    const current = ++revision;
    clearTimeout(timeout);
    ready = false;
    download.disabled = recheck.disabled = true;
    refresh();
    let result: Resource;
    try {
      result = (await ctx.client.request('POST', '/resources/' + action, {
        model,
      })) as Resource;
    } catch {
      result = { state: 'failed' };
    }
    if (current !== revision || ctx.signal.aborted) return;
    const { state, bytes, received, error } = result;
    const running = state === 'downloading' || state === 'verifying' || state === 'busy';
    ready = state === 'ready';
    const messages = {
      missing: en ? 'Not installed' : '未安装',
      engine: en ? 'Model found. Engine required.' : '已有模型，需安装引擎',
      downloading: en ? 'Downloading' : '正在下载',
      verifying: en ? 'Verifying and installing…' : '正在校验并安装…',
      busy: en ? 'Another model is installing…' : '正在安装其他模型…',
      ready: en ? 'Ready on the Runtime host' : 'Runtime 本地模型已就绪',
      unavailable: en
        ? 'This Runtime does not support local speech.'
        : '此 Runtime 不支持本地语音。',
      failed:
        error === 'verification'
          ? en
            ? 'Verification failed. Retry the download.'
            : '校验失败，请重新下载。'
          : error === 'network'
            ? en
              ? 'Download failed. Check your connection.'
              : '下载失败，请检查网络。'
            : en
              ? 'Installation failed. Check free space and retry.'
              : '安装失败，请检查剩余空间后重试。',
    };
    progress.hidden = state !== 'downloading';
    progress.max = bytes || 1;
    progress.value = received || 0;
    label.textContent =
      messages[state] +
      (state === 'downloading' && bytes
        ? ' ' + Math.floor((100 * (received || 0)) / bytes) + '%'
        : '');
    label.dataset.error = String(state === 'failed');
    recheck.disabled = running;
    download.hidden = running || ready || state === 'unavailable';
    download.disabled = download.hidden;
    download.textContent =
      (state === 'failed'
        ? en
          ? 'Retry'
          : '重试'
        : state === 'engine'
          ? en
            ? 'Install engine'
            : '安装引擎'
          : en
            ? 'Download and install'
            : '下载并安装') + (bytes ? ' · ' + Math.ceil(bytes / 1e6) + ' MB' : '');
    if (running) timeout = setTimeout(() => void request('status'), 650);
    refresh();
  }
  download.onclick = () => void request('install');
  recheck.onclick = () => void request('status');
  return {
    box,
    ready: () => ready,
    show(name: string) {
      box.hidden = !name;
      if (name === model) return;
      reset();
      model = name;
      if (!model) return;
      label.textContent = en ? 'Checking resources…' : '正在检查资源…';
      label.dataset.error = 'false';
      progress.hidden = download.hidden = true;
      void request('status');
    },
    unmount: reset,
  };
}
