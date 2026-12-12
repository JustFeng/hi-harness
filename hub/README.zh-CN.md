# 通过 Hub 或局域网直连访问 Runtime

[English](README.md) · **简体中文**

跨网络连接时，使用 **Hub**。主机会主动向你部署的中继服务建立 WebSocket 连接，无需对公网开放 Runtime 端口。在同一个可信局域网内，可以用浏览器通过**局域网直连**访问主机。两种方式都在客户端与主机之间对业务数据进行端到端加密。

| 连接方式 | 主机端 | 客户端配对方式 |
| --- | --- | --- |
| Hub 中继，HTTPS/WSS | [公网 Hub 接入插件](plugin/README.md) | iOS 或 [Web](../apps/web/README.md) 使用 `hhhub://` 邀请 |
| 局域网直连，HTTPS/WSS | [局域网直连插件](direct-plugin/README.md) | Web 核对并信任本地 CA 后使用 `hhdirect://` 邀请 |
| 原有移动端 Direct TLS | 内置的多设备访问 | [移动端](../apps/mobile/README.md) 使用 `hhpair://` 邀请 |

两个插件可以同时运行，分别管理主机身份和受信任设备。撤销设备授权时，请打开最初发出邀请的插件。

## 1. 启动 Hub 中继服务

只用局域网直连时可跳过此步。使用 Node.js 22 或更高版本。通过服务环境变量配置两个不同的随机密钥，重启后沿用相同的值。

| 环境变量 | 使用位置 |
| --- | --- |
| `HUB_HOST_TOKEN` | 桌面端插件向中继注册主机时使用 |
| `HUB_ADMIN_TOKEN` | 运维人员打开中继的 `/admin` 管理页时使用 |

在运行 HTTPS 反向代理的机器上启动[独立中继服务](service/README.md)。数据目录仅供服务账号读写。

```sh
npx -y @justfeng/hi-harness-hub-service@0.1.0 \
  --host 127.0.0.1 --port 8787 --data-dir ./hub-data --log-retention 1d
```

在另一个终端执行 `curl -fsS http://127.0.0.1:8787/healthz`，预期返回 HTTP 200。将公网 HTTPS 请求转发到该监听地址，启用 WebSocket 升级，并允许 40 MiB 的请求体和帧。避免记录凭据、查询参数和请求体。也可以通过 `--cert` 和 `--key` 让服务直接提供 TLS。

中继可见路由 ID、时间、流量及未经验证的 User-Agent 提示。请求内容、消息、文件和设备昵称均通过加密通道传输。保留期限只适用于近期事件，小时级统计单独保留。请勿将上述两个密钥写进客户端配置或配对链接。

## 2. 在桌面端连接主机

在 Runtime 插件管理器中安装并启用对应的包。

- **公网 Hub** — 安装 `@justfeng/hi-harness-hub-plugin@0.1.0`。打开「公网 Hub 接入」，填写中继的公网 HTTPS 地址和主机令牌，点击「连接 Hub」，等待状态变为「已连接」。注册返回 HTTP 401 时，核对主机令牌是否与中继的环境变量一致。
- **局域网直连** — 安装 `@justfeng/hi-harness-direct-plugin@0.1.1`。打开「局域网直连」，选择客户端可访问的局域网 IPv4 地址和端口（默认 `7444`），点击「启动直连」。在客户端通过页面显示的 `/ca.crt` 链接下载 CA 证书，与桌面端显示的 SHA-256 指纹核对一致后再信任。指纹不一致时停止操作。

需要扫码打开浏览器时，请在连接前填写可选的网页客户端地址。填写完整、可信的 HTTPS 部署地址，目录路径以斜杠结尾。网页客户端和中继服务分别使用各自的地址。

## 3. 配对与验证

1. 点击「显示配对二维码」。每份邀请仅可使用一次，三分钟内有效。更换二维码后，旧邀请立即失效。请妥善保管链接和截图。
2. iOS 连接 Hub 时，可以扫码、从相册选择二维码图片或打开原生链接。使用 Web 时，打开网页二维码对应的链接，或在连接页粘贴相应的邀请。
3. 确认主机的设备列表出现新设备，打开会话并检查新消息能否在两端同步。在主机上撤销设备授权即可终止访问。删除浏览器中的连接配置只会清除本地记录。

## 部署静态 Web 客户端

使用 Node.js 22.19 或更高版本及 pnpm 10，在仓库根目录执行以下命令。

```sh
cd apps/web
pnpm install --frozen-lockfile
pnpm build
```

将 `dist/` **目录内的全部内容**部署到独立、可信的 HTTPS 站点，保留 `assets/` 目录结构。浏览器需支持 WebCrypto、Ed25519、X25519 和 IndexedDB。存储与配对细节见 [Web 指南](../apps/web/README.md)。

## 开发组件

- [安全传输包](../packages/secure-transport/src/index.ts)负责配对、会话认证、请求加密和同步。[Hub 中继包](../packages/hub-relay/src/index.ts)导出工作区中的中继实现。独立服务还提供管理页面和用量统计。
- [Runtime Hub 接入模块](../apps/runtime-service/src/bootstrap/hub-access.ts)按需启用，面向单一本地账号，使用仅监听回环地址且限制路由的 Gateway。嵌入 Runtime 时可配置 `HH_HUB_RELAY_URL` 和 `HH_HUB_RELAY_TOKEN`。上文的桌面端插件独立配置连接。
- `hub/` 内的服务、两个插件以及 `apps/web/` 各有独立锁文件。分别在服务和插件目录执行 `npm ci && npm test`。在 `apps/web/` 安装依赖后执行 `pnpm typecheck && pnpm test`。在仓库根目录执行 `pnpm check` 和 `pnpm mobile:check`。
