# @justfeng/hi-harness-hub-plugin

A standalone Node.js 22+ hi harness Runtime extension with a Desktop pairing page. The package includes the secure transport and uses only qrcode and ws as npm dependencies.

## Connect and pair

1. Install this package through the hi harness plugin manager and open **Hub Relay Connector**.
2. Enter a trusted HTTPS relay origin and its host token. An optional HTTPS web client URL can include a deployment subdirectory. Use a URL ending in a slash for directory deployments. HTTP is supported only on loopback for local testing.
3. Connect, then choose **Show Pairing QR**. Without a web client the QR encodes the native `hhhub://v1?d=…` link. With a web client it encodes the `#/pair?d=…` link, which also works in the iOS app. The page can copy either link.
4. Treat each invitation as a secret. It expires after three minutes, is single-use and is invalidated on rotation. Revoke a device to terminate its streams and remove its access.

The connector uses the host token only to register its outbound WebSocket. It is saved in a private 0600 host-token.json file. Leave the field blank to reuse it. Use Rename to set a host-only alias or clear it to show the client nickname. Device names and models stay encrypted in transit. Non-secret preferences use Runtime storage. Host keys and trusted devices are stored in private files scoped by Runtime identity. The Runtime bearer token is read from its local desktop connection descriptor and sent only to the loopback Gateway. Remote requests pass through the method and path policy in routes.mjs. The connector ignores client authorization headers, disallows redirects and forwards the selected agent for RPC and sync.

## Development

Run `npm ci` and `npm test` here. For a local plugin, set HH_DEV_CONNECTION_FILE to the Runtime desktop connection descriptor and HH_DEV_DATA_ROOT to a private state directory. Use the matching @justfeng/hi-harness-hub-service relay.

To refresh the vendored JavaScript, build `packages/secure-transport` with its project references in the source checkout, then run `node sync-vendor.mjs` here. The script copies the compiled transport and redirects its sole SDK import to the included sync helper. After editing the UI, update both SHA-256 entries in package.json and rerun the tests.
