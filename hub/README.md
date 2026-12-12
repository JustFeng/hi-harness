# Remote access with Hub or Direct LAN

**English** · [简体中文](README.zh-CN.md)

Use **Hub** to reach a Runtime behind a firewall. The host opens an outbound WebSocket to a relay you operate. Use **Direct LAN** to reach a host from a browser on the same trusted network. Both paths encrypt application data between the client and the host.

| Connection | Install on the host | Pair on the client |
| --- | --- | --- |
| Hub over HTTPS/WSS | [Hub Relay Connector](plugin/README.md) | iOS or [Web](../apps/web/README.md) with a `hhhub://` invitation |
| Direct LAN over HTTPS/WSS | [Direct LAN Access](direct-plugin/README.md) | Web with a `hhdirect://` invitation and a verified local CA |
| Existing mobile Direct TLS | Built-in multi-device access | [Mobile](../apps/mobile/README.md) with a `hhpair://` invitation |

The connectors can run together. They have separate identities and trusted-device lists. Choose the connector that issued the invitation when revoking access.

## 1. Run a Hub relay

Skip this section for Direct LAN. Use Node.js 22 or later. Provision two distinct random secrets through the service environment. Keep them across restarts.

| Environment variable | Where to use it |
| --- | --- |
| `HUB_HOST_TOKEN` | Host registration in the Desktop connector |
| `HUB_ADMIN_TOKEN` | The relay operator's `/admin` page |

Start the [standalone relay](service/README.md) on the machine running your HTTPS reverse proxy. Keep its data directory private and writable by the service account.

```sh
npx -y @justfeng/hi-harness-hub-service@0.1.0 \
  --host 127.0.0.1 --port 8787 --data-dir ./hub-data --log-retention 1d
```

From a second terminal, run `curl -fsS http://127.0.0.1:8787/healthz`. Expect HTTP 200. Forward the public HTTPS origin to that listener, including WebSocket upgrades. Allow 40 MiB request bodies and frames. Avoid logging credentials, query strings and bodies. The service also supports TLS with `--cert` and `--key`.

The relay sees routing IDs, timing, traffic volumes and unverified User-Agent hints. Requests, messages, files and device nicknames travel inside the encrypted channel. The retention setting applies to recent events. Hourly aggregates persist separately. Keep both service tokens out of client configuration and pairing links.

## 2. Connect a Desktop host

In the Runtime plugin manager, install and enable the package for your path.

- **Hub** — Install `@justfeng/hi-harness-hub-plugin@0.1.0`. Open **Hub Relay Connector**, enter the relay's public HTTPS origin and the host token, then choose **Connect to Hub**. Wait for **Connected**. If registration returns HTTP 401, check the host token against the relay's environment.
- **Direct LAN** — Install `@justfeng/hi-harness-direct-plugin@0.1.1`. Open **Direct LAN Access**, select a reachable LAN IPv4 address and port (default `7444`), then choose **Start**. On the client, download the CA from the displayed `/ca.crt` link. Compare its SHA-256 fingerprint with Desktop before trusting it. Stop if the fingerprints differ.

For a QR code that opens a browser, set the optional client Web URL before connecting. Enter the full trusted HTTPS deployment URL, ending directory paths with a slash. The Web client and relay have different URLs.

## 3. Pair and verify

1. Select **Show Pairing QR**. Each invitation is single-use and expires in three minutes. Rotating it invalidates the previous invitation. Keep links and screenshots private.
2. For Hub on iOS, scan the QR code, choose a QR image from Photos or open the native link. For Web, open the Web QR link or paste the matching invitation into the connection page.
3. Confirm that the host lists the device. Open a conversation and check that a new message arrives on both ends. **Revoke** on the host terminates the device's access. Removing a browser profile only clears the local copy.

## Deploy the static Web client

From the repository root, use Node.js 22.19+ and pnpm 10.

```sh
cd apps/web
pnpm install --frozen-lockfile
pnpm build
```

Publish the **contents** of `dist/`, including `assets/`, on a dedicated trusted HTTPS origin. Use a browser with WebCrypto, Ed25519, X25519 and IndexedDB support. See the [Web guide](../apps/web/README.md) for storage and pairing details.

## Components for contributors

- [Secure transport](../packages/secure-transport/src/index.ts) implements pairing, authenticated sessions, encrypted requests and sync. [Hub relay](../packages/hub-relay/src/index.ts) exports the workspace relay implementation. The standalone service adds the operator UI and analytics.
- [Runtime Hub access](../apps/runtime-service/src/bootstrap/hub-access.ts) is an opt-in integration for a single local account. It uses a restricted loopback Gateway. Embedders can supply `HH_HUB_RELAY_URL` and `HH_HUB_RELAY_TOKEN`. The Desktop plugin workflow above configures its own connection.
- The standalone packages under `hub/` and `apps/web/` have independent lockfiles. Run `npm ci && npm test` inside each service or plugin directory. In `apps/web/`, run `pnpm typecheck && pnpm test` after installation. At the repository root, run `pnpm check` and `pnpm mobile:check`.
