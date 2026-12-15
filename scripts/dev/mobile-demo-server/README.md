# hi harness mobile demo server

Run an isolated demo with the existing iOS or Android Direct client. It serves a bilingual pairing page, a sample Main chat with a tappable logo, and fixed text acknowledgments over the normal Direct API. There is no AI, tool execution, Hub, or connection to a real workspace. For real AI, [deploy hi harness Runtime and configure your own AI service](https://github.com/hi-harness/hi-harness).

## Start from the repository root

Use Node.js 22.19+ and pnpm 10. Set DEMO_EN_PASSWORD and DEMO_CN_PASSWORD in the process environment to two demo-only values. Do not put credentials in Git, URLs, or logs.

```sh
pnpm install --frozen-lockfile
pnpm demo:mobile --domain demo.example.com/review --port 17643 \
  --en-username "en demo" --cn-username "cn demo"
```

The username flags above show the defaults. The server listens on loopback. The public base URL accepts an optional HTTPS scheme, port, and page path. Replace the example domain with a host you control. Anyone who can open the page can sign in to the demo using its code.

Use a trusted HTTPS reverse proxy with WebSocket support. The mobile client requires the API at the origin root even if the demo page is under a path. Use a separate host if another service owns /v1/. Example Caddy configuration for the command above:

```caddyfile
demo.example.com {
    @demo path /review /review/ /v1/*
    reverse_proxy @demo 127.0.0.1:17643
}
```

Preserve paths and query strings. Disable request/response body logging, analytics, and caching at the proxy. Run one instance because sign-ins are in memory. For local TLS, pass both --cert and --key with certificate and private key file paths. The test device must trust the certificate and reach the named host. A physical phone cannot use the computer's loopback address.

## Try it

1. Open the page at https://demo.example.com/review and choose EN or 中文. In the app choose **Scan to sign in**. On one phone use **Copy pairing link** on the page and **Paste link** in the app.
2. Alternatively, choose **Direct with address and password**, enter https://demo.example.com without the page path, and use the configured credentials.
3. In Main chat, tap the logo to enlarge it. Send a short test message. The English account replies “OK.” and the Chinese account replies “收到。” The account controls the sample conversation. The app interface follows its own language setting.

Each language has a separate QR code. Codes rotate at the top of the hour and can be used by multiple devices during that hour. The app may reject a repeated scan in the same process. Use the saved connection or manual sign-in in that case. Rotation does not end an active sign-in. Each login lasts up to 24 hours. Signing out or restarting the server discards the session. Passwords remain valid until changed.

The server processes a send only to acknowledge it. It does not collect, store, forward, or log chat content. The response contains a generic sent marker and a fixed reply. Refreshing the conversation restores the welcome example. The app's normal local draft and cache behavior still applies. Use sample text only.

## Verify

```sh
pnpm --filter @hi-harness/client-sdk build
node --test scripts/dev/mobile-demo-server.integration.test.mjs
```

## 中文说明

这是独立演示服务，只支持直连登录、主聊示例、图片预览和固定回复。要使用真实 AI，请自行部署 hi harness Runtime 并配置 AI 服务。

在仓库根目录设置环境变量 DEMO_EN_PASSWORD 和 DEMO_CN_PASSWORD，按上方命令启动。默认账号为 en demo 和 cn demo，可用 --en-username 和 --cn-username 分别指定。对外域名可以包含演示页路径，代理还需在同一域名根目录转发 /v1/ 接口及 /v1/sync WebSocket。代理层也应关闭请求体和响应体日志，避免收集聊天内容。

打开演示页切换中英文，在手机端选择「扫码登录」，也可以复制配对链接并在手机端粘贴。手动直连时只填 HTTPS 域名和可选端口，不带演示页路径。账号决定示例语言，界面语言由 App 设置决定。

二维码每个整点更新，旧码失效，已登录的会话不受影响。登录最长有效 24 小时，退出或重启服务会提前结束会话。演示密码在修改前有效。演示服务不收集、保存、转发或记录聊天内容。发送后只显示「消息已发送」与固定回复，刷新后恢复欢迎示例。客户端原有的草稿与本地缓存机制仍然适用，请只发送测试文字。
