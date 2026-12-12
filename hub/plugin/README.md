# @justfeng/hi-harness-hub-plugin

A standalone Node.js 22+ hi harness Runtime extension with a Desktop pairing page. The package includes the secure transport and uses only qrcode and ws as npm dependencies.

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

## 连接与扫码

在「公网 Hub 接入」填写可信中继的 HTTPS 地址和主机令牌。主机令牌只用于出站注册。可选填可信的 HTTPS 网页客户端地址。连接成功后选择「显示配对二维码」。二维码仅可使用一次，三分钟后过期。更换二维码会使同账号上一张作废。

## Connect and pair

1. Install this package through the hi harness plugin manager and open **Hub Relay Connector**.
2. Enter a trusted HTTPS relay origin and its host token. An optional HTTPS web client URL can include a deployment subdirectory. Use a URL ending in a slash for directory deployments. HTTP is supported only on loopback for local testing.
3. Connect, then choose **Show Pairing QR**. Without a web client the QR encodes the native `hhhub://v1?d=…` link. With a web client it encodes the `#/pair?d=…` link, which also works in the iOS app. The page can copy either link.
4. Treat each invitation as a secret. It expires after three minutes, is single-use and is invalidated on rotation. Revoke a device to terminate its streams and remove its access.

The connector uses the host token only to register its outbound WebSocket. It is saved in a private 0600 host-token.json file. Leave the field blank to reuse it. Use Rename to set a host-only alias or clear it to show the client nickname. Device names and models stay encrypted in transit. Non-secret preferences use Runtime storage. Runtime owns host keys and authorizes encrypted requests and sync through its device Gateway. The relay registration token never authorizes application requests.

## Development

In a source checkout, run `pnpm typecheck` at the root before running `npm ci` and `npm test` here. For local plugin development, set `HH_DEV_DATA_ROOT` to a private state directory. Run `npm run sync-vendor` to refresh the URI helpers and outbound connector. After editing the UI, update both SHA-256 entries in package.json and rerun the tests.
