export function mount(container, context) {
  const isZh = String(context?.locale ?? 'zh-CN')
    .toLowerCase()
    .startsWith('zh');
  const t = (zh, en) => (isZh ? zh : en);

  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./style.css', import.meta.url).href;
  container.appendChild(link);

  const root = document.createElement('div');
  root.className = 'dl-root';
  container.appendChild(root);

  let disposed = false;
  let initializedForm = false;
  let state = {
    connected: false,
    settings: {},
    devices: [],
    blocked: [],
  };
  let bindHost = '',
    port = 7444;
  let clientAppUrl = '';
  let hostName = '';
  let editing = null;
  let pair = null;
  let qrVisible = false;
  let errorMsg = '';
  let noticeMsg = '';
  let copiedHint = '';
  let pollTimer = null;

  const req = (m, p, b) => context.client.request(m, p, b);

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function linkField(kind, label, value) {
    return `<label for="dl-link-${kind}">${label}</label>
      <div class="dl-link">
        <input id="dl-link-${kind}" readonly value="${esc(value)}" />
        <button id="dl-copy-${kind}" class="dl-btn">${copiedHint === kind ? t('已复制', 'Copied') : t('复制', 'Copy')}</button>
      </div>`;
  }

  function syncPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (!disposed && state.connected) {
      pollTimer = setTimeout(() => {
        if (!disposed) void refresh({ quiet: true });
      }, 2000);
    }
  }

  async function refresh({ quiet = false } = {}) {
    try {
      const res = await req('GET', '/status');
      if (!disposed && res?.ok) {
        if (
          quiet &&
          (JSON.stringify(state) === JSON.stringify(res.status) ||
            root.querySelector('[data-edit]'))
        )
          return syncPolling();
        state = res.status;
        if (!initializedForm && state.settings) {
          bindHost = state.settings.bindHost;
          port = state.settings.port;
          clientAppUrl = state.settings.clientAppUrl || '';
          hostName = state.settings.hostName || '';
          initializedForm = true;
        }
        if (!quiet) errorMsg = '';
      }
    } catch (err) {
      if (!quiet) errorMsg = err?.message ?? t('无法读取 LAN 状态', 'Failed to load LAN status');
    }
    syncPolling();
    if (!disposed) render();
  }

  function render() {
    if (disposed) return;
    root.innerHTML = `
      <div class="dl-hdr">
        <div>
          <h2>${t('局域网直连', 'Direct LAN Access')}</h2>
          <p class="dl-sub">HTTPS · WSS · E2EE · Host: <code>${esc(state.hostId ?? '—')}</code></p>
        </div>
        <span class="dl-pill ${state.connected ? 'on' : ''}">${state.connected ? t('运行中', 'Running') : t('已停止', 'Stopped')}</span>
      </div>
      ${errorMsg ? `<div class="dl-card dl-err">${esc(errorMsg)}</div>` : ''}
      ${noticeMsg ? `<div class="dl-card" style="background:#f0fdf4;color:#166534;border-color:#bbf7d0;">${esc(noticeMsg)}</div>` : ''}

      ${
        !state.connected
          ? `<div class="dl-card">
      <div class="dl-field"><label for="dl-host-name">${t('本机名称', 'Host Name')}</label><input id="dl-host-name" maxlength="64" value="${esc(hostName)}" /></div>
      <div class="dl-field"><label for="dl-bind">${t('监听地址', 'Bind IPv4')}</label><input id="dl-bind" value="${esc(bindHost)}" /></div>
      <div class="dl-field"><label for="dl-port">${t('端口', 'Port')}</label><input type="number" id="dl-port" value="${esc(port)}" min="1" max="65535" /></div>
      <div class="dl-field"><label for="dl-cli">${t('网页客户端地址（可选）', 'Client Web URL (optional)')}</label>
                <input id="dl-cli" type="text" autocomplete="off" placeholder="https://m.example.com:8792" value="${esc(clientAppUrl)}" />
                <div class="dl-hint">${t('点击「显示配对二维码」时，本机 Runtime Service 会自动生成 3 分钟一次性配对凭证并写入二维码，手机扫这一个码即可完成端到端加密配对。', 'When generating a QR code, your local Runtime Service automatically mints a 3-minute one-time pairing token inside the QR.')}</div>
              </div>
            </div>`
          : `<div class="dl-card">
              <div class="dl-kv"><span>${t('本机名称', 'Host Name')}</span><strong>${esc(state.hostName || '—')}</strong></div>
              <div class="dl-kv"><span>HTTPS</span><code>${esc(state.directUrl)}</code></div>
              ${linkField('ca', t('下载 CA 证书，核对下方指纹后再信任', 'Download CA and verify its fingerprint before trusting'), state.directUrl + '/ca.crt')}
              <p class="dl-hint" style="overflow-wrap:anywhere">SHA-256 · ${esc(state.caFingerprint)}</p>
              </div>`
      }
      <div class="dl-actions">
        <button id="dl-toggle" class="dl-btn primary">${state.connected ? t('停止直连', 'Stop') : t('启动直连', 'Start')}</button>
        <button id="dl-pair" class="dl-btn" ${state.connected ? '' : 'disabled'}>${pair && qrVisible ? t('收起二维码', 'Hide QR') : t('显示配对二维码', 'Show Pairing QR')}</button>
        <button id="dl-refresh" class="dl-btn">${t('刷新状态', 'Refresh')}</button>
      </div>

      ${
        pair && qrVisible
          ? `<div class="dl-card dl-qr">
              <img src="${pair.qrDataUrl}" width="256" height="256" alt="Direct LAN Pairing QR" />
              <div style="flex:1;min-width:210px;">
                <div class="dl-hint" style="margin-top:0;margin-bottom:8px;">${t('每次更换二维码，旧码立即失效；单码 3 分钟有效且仅限使用一次。', 'Rotating immediately invalidates prior QR; each code is single-use for 3 min.')}</div>
                ${linkField('native', t('应用配对链接', 'App pairing link'), pair.directUri)}
                ${pair.pairUrl ? linkField('web', t('网页配对链接', 'Web pairing link'), pair.pairUrl) : ''}
                <div class="dl-actions" style="margin-top:10px;margin-bottom:0;">
                  <button id="dl-rotate-qr" class="dl-btn">${t('更换二维码', 'Rotate QR')}</button>
                  <button id="dl-hide-qr" class="dl-btn">${t('收起', 'Hide')}</button>
                  <button id="dl-revoke-qr" class="dl-btn danger">${t('作废并收起', 'Invalidate & Hide')}</button>
                </div>
              </div>
            </div>`
          : pair && !qrVisible
            ? `<div class="dl-card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
                <span class="dl-sub" style="margin:0;">${t('配对二维码已隐藏（防旁观）。可随时重新展开、更换或作废。', 'Pairing QR is hidden. Expand, rotate, or invalidate anytime.')}</span>
                <div style="display:flex;gap:6px;">
                  <button id="dl-expand-qr" class="dl-btn">${t('展开二维码', 'Show QR')}</button>
                  <button id="dl-revoke-qr" class="dl-btn danger">${t('作废', 'Invalidate')}</button>
                </div>
              </div>`
            : ''
      }

      <h3>${t('已配对设备', 'Paired Devices')} (${state.devices.length})</h3>
      ${
        state.devices.length === 0
          ? `<p class="dl-sub">${t('暂无已配对设备。', 'No paired devices.')}</p>`
          : state.devices
              .map(
                (d) => `<div class="dl-row">
                  <div class="dl-device"><strong>${esc(d.alias || d.deviceName)}</strong> ${d.deviceModel ? `<span class="dl-pill">${esc(d.deviceModel)}</span>` : ''}<br><span class="dl-sub"><code>${esc(d.deviceId)}</code> · ${d.online ? t('在线', 'Online') : t('离线', 'Offline')}</span></div>
                  ${editing === d.deviceId ? `<form data-edit="${esc(d.deviceId)}"><input maxlength="64" value="${esc(d.alias)}" placeholder="${esc(d.deviceName)}" aria-label="${t('设备别名', 'Device alias')}" /><button class="dl-btn">${t('保存', 'Save')}</button><button type="button" data-cancel class="dl-btn">${t('取消', 'Cancel')}</button></form>` : `<button class="dl-btn" data-rename="${esc(d.deviceId)}">${t('改名', 'Rename')}</button>`}
                  <button class="dl-btn danger" data-revoke="${esc(d.deviceId)}">${t('撤销', 'Revoke')}</button>
                </div>`,
              )
              .join('')
      }

      ${
        (state.blocked?.length ?? 0) > 0
          ? `<h3 style="margin-top:16px;">${t('异常拦截 IP', 'Blocked IPs')} (${state.blocked.length})</h3>
             ${state.blocked
               .map(
                 (b) => `<div class="dl-row">
                   <div><code>${esc(b.ip)}</code> <span class="dl-sub">${t('失败', 'Failures')}: ${b.failures} · ${t('解封时间', 'Until')}: ${esc(b.blockedUntil)}</span></div>
                   <button class="dl-btn" data-unblock="${esc(b.ip)}">${t('移出黑名单', 'Unblock')}</button>
                 </div>`,
               )
               .join('')}`
          : ''
      }
    `;

    root
      .querySelector('#dl-host-name')
      ?.addEventListener('input', (e) => (hostName = e.target.value));
    root.querySelector('#dl-bind')?.addEventListener('input', (e) => (bindHost = e.target.value));
    root
      .querySelector('#dl-port')
      ?.addEventListener('input', (e) => (port = Number(e.target.value)));
    root
      .querySelector('#dl-cli')
      ?.addEventListener('input', (e) => (clientAppUrl = e.target.value));
    root.querySelector('#dl-refresh')?.addEventListener('click', () => void refresh());
    for (const kind of ['native', 'web', 'ca']) {
      root.querySelector('#dl-copy-' + kind)?.addEventListener('click', async () => {
        const input = root.querySelector('#dl-link-' + kind);
        try {
          await navigator.clipboard.writeText(input.value);
          copiedHint = kind;
          render();
          setTimeout(() => {
            copiedHint = '';
            if (!disposed) render();
          }, 1800);
        } catch {
          input.focus();
          input.select();
        }
      });
    }
    root.querySelector('#dl-toggle')?.addEventListener('click', async () => {
      try {
        errorMsg = '';
        editing = null;
        const res = state.connected
          ? await req('POST', '/disconnect', {})
          : await req('POST', '/connect', { bindHost, port, clientAppUrl, hostName });
        if (res?.ok) state = res.status;
        else if (res?.message) errorMsg = res.message;

        if (!state.connected) {
          pair = null;
          qrVisible = false;
        }
      } catch (err) {
        errorMsg = err?.message ?? t('操作失败', 'Action failed');
      }
      syncPolling();
      render();
    });
    async function issueFreshQr() {
      try {
        errorMsg = '';
        noticeMsg = '';
        const res = await req('POST', '/pair-invite', {});
        if (res?.ok) {
          pair = res;
          qrVisible = true;
          state = res.status;
          noticeMsg = t(
            '已生成新二维码（上一张二维码已立即失效）',
            'New QR generated (previous QR invalidated immediately)',
          );
        } else if (res?.message) {
          errorMsg = res.message;
        }
      } catch (err) {
        errorMsg = err?.message ?? t('生成配对码失败', 'Failed to generate pairing invite');
      }
      render();
    }

    root.querySelector('#dl-pair')?.addEventListener('click', () => {
      if (pair && qrVisible) {
        qrVisible = false;
        render();
        return;
      }
      if (pair && !qrVisible) {
        qrVisible = true;
        render();
        return;
      }
      void issueFreshQr();
    });

    root.querySelector('#dl-expand-qr')?.addEventListener('click', () => {
      qrVisible = true;
      render();
    });

    root.querySelector('#dl-hide-qr')?.addEventListener('click', () => {
      qrVisible = false;
      render();
    });

    root.querySelector('#dl-rotate-qr')?.addEventListener('click', () => void issueFreshQr());

    root.querySelector('#dl-revoke-qr')?.addEventListener('click', async () => {
      try {
        errorMsg = '';
        const res = await req('POST', '/pair-clear', {});
        if (res?.ok) state = res.status;
        pair = null;
        qrVisible = false;
        noticeMsg = t('当前二维码已立即作废并隐藏', 'Current pairing QR invalidated and hidden');
      } catch (err) {
        errorMsg = err?.message ?? t('作废失败', 'Failed to invalidate QR');
      }
      render();
    });
    root.querySelectorAll('[data-rename]').forEach((b) =>
      b.addEventListener('click', () => {
        editing = b.dataset.rename;
        render();
        root.querySelector('[data-edit] input')?.focus();
      }),
    );
    root.querySelector('[data-cancel]')?.addEventListener('click', () => {
      editing = null;
      render();
    });
    root.querySelector('[data-edit]')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      try {
        const res = await req('POST', '/rename-device', {
          deviceId: form.dataset.edit,
          alias: form.querySelector('input').value,
        });
        if (!res?.ok) throw new Error(res?.message || 'Rename failed');
        state = res.status;
        errorMsg = '';
      } catch (error) {
        errorMsg = error.message;
      }
      editing = null;
      render();
    });
    root.querySelectorAll('[data-revoke]').forEach((b) =>
      b.addEventListener('click', async () => {
        const res = await req('POST', '/revoke', { deviceId: b.getAttribute('data-revoke') });
        if (res?.ok) state = res.status;
        render();
      }),
    );
    root.querySelectorAll('[data-unblock]').forEach((b) =>
      b.addEventListener('click', async () => {
        const res = await req('POST', '/unblock', { ip: b.getAttribute('data-unblock') });
        if (res?.ok) state = res.status;
        render();
      }),
    );
  }

  render();
  void refresh();

  return {
    unmount() {
      disposed = true;
      if (pollTimer) clearTimeout(pollTimer);
      root.remove();
      link.remove();
    },
  };
}
