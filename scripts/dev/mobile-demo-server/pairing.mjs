import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { notices } from './notices.mjs';

const hour = 3_600_000;
const avatar = readFileSync(
  new URL('../../../apps/mobile/src/assets/hai-avatar.png', import.meta.url),
).toString('base64');

const copy = {
  en: {
    lang: 'en',
    title: 'Scan to try the demo',
    subtitle: 'In hi harness, tap “Scan to sign in”.',
    language: 'Language',
    qr: 'Pairing QR code',
    refresh: 'Code refreshes in',
    link: 'Pairing link',
    button: 'Copy pairing link',
    copied: 'Copied',
    manual: 'Copy the link below',
  },
  cn: {
    lang: 'zh-CN',
    title: '扫码体验',
    subtitle: '在 hi harness 手机端选择「扫码登录」。',
    language: '语言',
    qr: '配对二维码',
    refresh: '二维码刷新倒计时',
    link: '配对链接',
    button: '复制配对链接',
    copied: '已复制',
    manual: '请手动复制下方链接',
  },
};

export function createPairing({ origin, runtimeId, language = 'en', now = Date.now }) {
  if (!Object.hasOwn(copy, language)) throw new Error('Unknown pairing language');
  const endpoint = new URL(origin);
  if (endpoint.protocol !== 'https:' || endpoint.origin !== origin || !runtimeId?.trim())
    throw new Error('Pairing requires an HTTPS origin and a runtime ID');

  // Only the public demo invitation is shared. Each exchange creates its own login.
  let ticket;
  function issue(slot) {
    const code = randomBytes(24).toString('base64url');
    const expires = (slot + 1) * hour;
    const payload = {
      v: 1,
      rid: runtimeId,
      name: 'hi harness · ' + language + ' demo',
      code,
      trustMode: 'ca',
      eps: [origin],
      exp: expires / 1000,
    };
    const uri = 'hhpair://v1?d=' + Buffer.from(JSON.stringify(payload)).toString('base64url');
    const image = QRCode.toDataURL(uri, { margin: 4, scale: 10, errorCorrectionLevel: 'M' });
    return { slot, code, expires, uri, image };
  }

  return {
    async page() {
      const slot = Math.floor(now() / hour);
      if (ticket?.slot !== slot) ticket = issue(slot);
      const current = ticket;
      const image = await current.image;
      return renderPage(language, current.uri, image, current.expires - now());
    },
    accepts(pairingCode) {
      return ticket?.slot === Math.floor(now() / hour) && ticket.code === pairingCode;
    },
  };
}

function renderPage(language, uri, image, remaining) {
  const text = copy[language];
  return `<!doctype html>
<html lang="${text.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>hi harness · ${text.title}</title>
<link rel="icon" href="data:,">
<style>
  * { box-sizing: border-box }
  body {
    margin: 0; min-height: 100vh; min-height: 100svh; display: grid; place-items: center;
    color: #1c1917; background: #fdfdfd; text-align: center;
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  main { width: min(100%, 420px); padding: 30px 18px; display: grid; justify-items: center }
  header { display: flex; align-items: center; gap: 8px; width: min(100%, 328px); font-size: 21px; font-weight: 650; letter-spacing: -.7px }
  header img { width: 43px; height: 43px }
  nav { display: flex; margin-left: auto; gap: 2px; padding: 3px; background: #f3f2f0; border-radius: 12px }
  nav a { padding: 6px 12px; border-radius: 9px; color: #68635e; text-decoration: none; letter-spacing: 0; font-size: 13px; font-weight: 500; line-height: 20px }
  nav a[aria-current="page"] { background: white; color: #1c1917; box-shadow: 0 1px 2px #1c19171a }
  nav a:hover { color: #141210 }
  h1 { margin: 24px 0 2px; font-size: 22px; line-height: 1.4; font-weight: 600 }
  p { margin: 0; color: #68635e }
  .code { margin-top: 20px; width: min(100%, 288px); height: auto; border-radius: 17px; border: 1px solid #eae8e5 }
  .expiry { margin-top: 12px; font-size: 13px }
  time { margin-left: 5px; color: #1c1917; font-variant-numeric: tabular-nums }
  button, input { width: min(100%, 288px); padding: 12px; border-radius: 14px; font: inherit }
  button {
    margin-top: 21px; border: 0; background: #1c1917; color: white; font-weight: 550;
    display: flex; justify-content: center; align-items: center; gap: 9px; cursor: pointer;
  }
  button:hover { background: #373431 }
  button:active { background: #4a4642 }
  input { min-width: 0; border: 1px solid #dcd9d4; margin-top: 8px; font-size: 16px }
  footer { margin-top: 26px; font-size: 13px; text-wrap: balance }

  footer p + p { margin-top: 7px }
  @media (max-height: 690px) {
    main { padding-block: 16px }
    h1, .code, button, footer { margin-top: 13px }
    .code { width: min(100%, 246px) }
  }
</style>
</head>
<body>
<main>
  <header>
    <img src="data:image/png;base64,${avatar}" alt="">hi harness
    <nav aria-label="${text.language}">
      <a href="?lang=en" lang="en"${language === 'en' ? ' aria-current="page"' : ''}>EN</a>
      <a href="?lang=cn" lang="zh-CN"${language === 'cn' ? ' aria-current="page"' : ''}>中文</a>
    </nav>
  </header>
  <h1>${text.title}</h1>
  <p>${text.subtitle}</p>
  <img class="code" src="${image}" alt="${text.qr}" width="288" height="288">
  <p class="expiry">${text.refresh} <time></time></p>
  <button type="button">
    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round">
      <rect x="8" y="8" width="13" height="13" rx="3"/><path d="M15 5a3 3 0 0 0-3-2H6a3 3 0 0 0-3 3v6a3 3 0 0 0 2 3"/>
    </svg>
    <span aria-live="polite">${text.button}</span>
  </button>
  <input hidden readonly aria-label="${text.link}" value="${uri}">
  <footer><p>${notices[language][0]}</p><p>${notices[language][1]}</p></footer>
</main>
<script>
  const deadline = Date.now() + ${remaining};
  const timer = document.querySelector('time');
  const field = document.querySelector('input');
  const button = document.querySelector('button');
  const label = button.querySelector('span');
  const initialLabel = label.textContent;
  let reset;
  function refresh() {
    const seconds = Math.ceil((deadline - Date.now()) / 1000);
    if (seconds <= 0) {
      location.reload();
      return false;
    }
    timer.textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
    return true;
  }
  refresh();
  setInterval(refresh, 1000);
  window.addEventListener('pageshow', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() });
  button.addEventListener('click', async () => {
    if (!refresh()) return;
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(field.value);
      field.hidden = true;
      label.textContent = ${JSON.stringify(text.copied)};
      reset = setTimeout(() => { label.textContent = initialLabel }, 2000);
    } catch {
      field.hidden = false;
      field.focus();
      field.select();
      label.textContent = ${JSON.stringify(text.manual)};
    }
  });
</script>
</body>
</html>`;
}
