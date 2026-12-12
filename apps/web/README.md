# hi harness Web

Use Node 22.19+ and pnpm 10 in this directory. The client bundles its own UI and design tokens.

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm dev
```

For deployment run `pnpm build` and upload **the contents of apps/web/dist/**, preserving the assets directory. Serve index.html at the root or a directory URL ending in a slash. No SSR, app server, rewrite rule or runtime environment file is required.

Use a dedicated trusted HTTPS origin and a browser with Ed25519, X25519, WebCrypto and IndexedDB support. The Relay must accept browser POST /v1/relay/rpc and WebSocket /v1/relay/stream connections. Use HTTPS/WSS for the Relay in production. Local development can use localhost or 127.0.0.1.

Paste a fresh `hhhub://v1?d=…` link from your Runtime, or open the deployed URL with `#/pair?d=…`, `#pair=…` or `#d=…` appended. The fragment is removed before pairing. Only open links from a trusted host. Offline Demo Mode uses in-memory examples.

Each saved host has its own non-exportable signing key in IndexedDB. Disconnect keeps saved hosts. Unpair removes the selected local profile and key. Sign out removes all local profiles and keys for this origin. To revoke a device on the host, use Runtime device management.

Run `pnpm test` for the local HTTP/WebSocket peer tests and runtime request tests. They require no existing host, credentials or external network.

For Self-Hosted Direct, use the plugin’s `hhdirect://` link or Web QR. The browser still requires a trusted certificate chain even when the invitation includes an App public-key pin. For a generated certificate, verify the local CA fingerprint in the plugin before trusting it. The browser connects to HTTPS /v1/e2ee/rpc and WSS /v1/e2ee/stream. Direct URLs take priority when both transports are present. Online indicators use /healthz for direct hosts and /v1/relay/host-status for relay hosts.

Edit This Device Name before pairing or use Save & Sync in Settings. The local nickname is saved under hh_web_device_name. Device names and detected models are sent over the encrypted channel. A Desktop alias takes precedence on that host. Chat images, file downloads and uploads use the same channel. Allow blob: in img-src when supplying additional content security headers.
