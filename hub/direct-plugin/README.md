# @justfeng/hi-harness-direct-plugin

Install through the Runtime plugin manager and open **Self-Hosted Direct**. The plugin keeps its existing ID `direct-lan-connector` and listener settings. It can run alongside Hub.

## Upgrade and pair again

Version 0.2.0 requires **Desktop with host-authorized connector management** and **Runtime with the request-scoped `remoteTransport` API**, account-bound device sessions and the restricted device Gateway. Node.js 22 alone is insufficient.

1. Disconnect and disable both legacy connectors on every host before upgrading. The 0.1.x plugins could read local Desktop credentials. Stop any old Runtime processes that still serve them.
2. Update Desktop and Runtime together. Upgrade each installed connector to 0.2.0 before enabling it. An upgrade on just one side is insufficient. The updated Runtime blocks legacy connector activation.
3. Sign in to a registered or external account on the Desktop that owns the host. Guests cannot issue invitations. Check the saved settings, reconnect and generate a new QR for **each** device. Legacy transport trust does not create a device grant.
4. Verify the account and main conversation. Revoke access from the connector or Desktop multi-device settings. Revocation closes live sync and blocks reconnection. After logout or session expiry, scan a fresh invitation.

## 升级与重新配对

0.2.0 要求桌面端支持**使用主机凭证管理连接器**，Runtime 支持**按请求提供 `remoteTransport` 接口**、账号绑定的设备会话和受限设备网关。仅满足 Node.js 22 版本要求还不够。

1. 先在每台主机上断开并禁用两个旧版连接器，停止仍在运行旧插件的 Runtime。0.1.x 插件可读取本机桌面凭证。
2. 同步升级桌面端和 Runtime，把已安装的连接器都升级到 0.2.0 后再启用。仅升级一端不足以完成迁移。新版 Runtime 会阻止旧连接器启用。
3. 在拥有主机管理权限的桌面端登录注册账号或外部账号。访客无法签发邀请。核对保留的配置，重新连接，给每台设备分别生成新二维码。旧版传输信任记录不会自动获得授权。
4. 在客户端核对账号和主会话。可从连接器或桌面端的多设备设置撤销授权，在线同步会断开，设备无法凭旧记录重连。退出登录或会话过期后请重新扫码。

## 自部署和扫码

1. **对外地址**填写客户端实际访问的域名或 HTTPS 地址，例如 `https://direct.example:8443`。不带端口时默认使用 443。监听地址和端口独立设置，默认端口为 7444。对外地址不带路径、查询参数或片段。
2. **HTTPS 直出**可按域名或 IP 生成本机 CA 签发的证书，也可粘贴 PEM 证书链和匹配的未加密私钥，或填写 Runtime 所在机器的文件路径。每个文件最多 64 KiB。更换路径指向的证书后重新应用配置。请保护 Runtime 状态目录和私钥。
3. **HTTP 反代**需指定对外 HTTPS 地址。同机反代可监听 `127.0.0.1:7444`，由代理终止 TLS 并原样转发下表路径。限制后端仅允许代理访问。
4. **默认配对**使用 `hhhub://v1?d=…`。邀请里的 `relayUrl` 是本插件的对外 HTTPS 地址。旧版 App 和 Web V4 即使显示「Hub E2EE」，也直接连接本机插件，无需公共中继或 Hub 令牌。配置可信的 HTTPS 静态 Web 地址（例如 `https://app.example/v4/`）后，二维码采用 `#/pair?d=…` 网页链接，可在浏览器打开或由 App 扫描。
5. **证书信任**由旧版 App 所在系统和浏览器校验。兼容邀请不带 `directUrl` 或公钥指纹。建议使用系统信任且匹配对外域名的证书。使用本机 CA 时，先核对桌面显示的 SHA-256 指纹，再在客户端安装并信任根证书。仅扫码无法信任自签证书。
6. **原有直连**仍可用。支持 `hhdirect://` 的客户端可选「显示 hhdirect 码」，本机 CA 或自签证书的直连码仍带公钥指纹。两种格式共用一次配对机会，三分钟过期。每台设备使用一个新码，换码后旧码立即失效。

反代请保留所有查询参数，尤其是 `hostId`、`role` 和 `deviceId`，并为两条同步路径启用 WebSocket 升级。插件只接受发往自身 Host 的请求，不提供其他主机的注册或转发。

## Configure and pair

Set the public domain or HTTPS origin that clients reach, for example `https://direct.example:8443`. An omitted public port means 443. The local bind address and port (default 7444) are independent. Use an origin without a path, query or fragment.

- **HTTPS** serves TLS directly. Generate a local CA and leaf for the domain or IP, paste the PEM chain and matching unencrypted private key, or supply file paths on the Runtime host. The limit is 64 KiB per file. Reapply settings after rotating files. Protect the Runtime state directory and keys.
- **HTTP behind a proxy** requires an external HTTPS origin. For a proxy on the same machine, bind to `127.0.0.1:7444`. Terminate TLS at the proxy and restrict backend access to the proxy. Keep all query parameters, including `hostId`, `role` and `deviceId`. Forward these paths unchanged.

| Path | Forwarding / 转发 |
| --- | --- |
| `/v1/relay/host-status` | GET with `hostId` |
| `/v1/relay/rpc` | POST, OPTIONS |
| `/v1/relay/stream` | WebSocket Upgrade with `role=client`, `hostId`, `deviceId` |
| `/healthz` | GET |
| `/v1/e2ee/rpc` | POST, OPTIONS |
| `/v1/e2ee/stream` | WebSocket Upgrade |
| `/ca.crt` | GET, local CA only / 仅本机 CA |

Start the service and show the QR. The default `hhhub://v1?d=…` invitation uses the plugin’s public HTTPS origin as `relayUrl`. The legacy App and Web V4 may display “Hub E2EE”. They connect directly to this plugin without a public relay or Hub token. The plugin handles only its own host and supports no host registration. An optional trusted HTTPS Web client URL such as `https://app.example/v4/` produces a `#/pair?d=…` QR for both clients.

**Legacy clients require a certificate chain trusted by the OS or browser and a matching hostname.** The compatible invitation omits `directUrl` and the TLS pin. For a local CA, verify the SHA-256 fingerprint on Desktop before installing and trusting that CA on the client. Scanning alone cannot establish trust in a self-signed certificate.

Choose **Show hhdirect code** for clients that support the original Direct protocol. That code still pins the public key for locally generated or self-signed certificates. Both formats share one secret, single-use invitation. Generate a fresh invitation for each device. Rotation or three minutes of elapsed time invalidates the old code.

Rename sets a host-only alias. Clear it to restore the original name. Revoke disconnects the device. Unblock clears the selected IP from the failed-attempt list.

In a source checkout, build the workspace with `pnpm typecheck` first. Run `npm ci` and `npm test` here. Use `npm run sync-vendor` to refresh the bundled URI helpers.
