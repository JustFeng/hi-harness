# iOS test push service

This standalone Node.js 22 service sends a fixed visible test alert to approved installations of `com.hiharness.mobile`. It supports GoRush and the original direct APNs sender. Both default to APNs Sandbox. It never receives chat content. The APNs payload contains the title `hi harness`, the body `This is a test notification.`, the default sound and an opaque `hhBinding` for local cleanup.

## Automatic reminders

For a controlled host, also forward `POST /v1/push/notice` over HTTPS and explicitly enable `HH_PUSH_AUTO_DELIVERY=1` on the Runtime. Keep this off for local testing with real credentials. Phone consent, selected grants and category preferences are separate requirements.

The notice endpoint accepts the same authenticated `token` and `binding` as the test endpoint, plus a SHA-256 notice ID (`id`), a `kind` of `speak`, `progress` or `todo`, and the registered `appId` for v2. Only the configured topic is accepted. The server supplies the generic alert and omits the kind and ID from the payload. The Runtime claims each notice before sending. The sender shares its rate limit across both routes and does not retry a failed attempt. Use a single trusted Runtime per service secret.

## Diagnostic routing

Click the **Receiving devices** heading 20 times to reveal the temporary Mac action for this visit. Only pressing **Send test notification** calls the host-only `POST /v1/devices/push/settings/test` endpoint with a single device ID. The phone can still test only its own registration. Both use the existing sender test endpoint and share the automatic rate limiter. Every v2 attempt checks the registered app ID against the configured topic.

For troubleshooting, correlate `mobile_push.dispatch` and `mobile_push.result` in the Runtime with `push.sender` by `traceId`. Sources are `mac_test`, `ios_test`, `speak`, `progress` and `todo`. Keep request bodies and authorization headers out of the logs. The sender emits a status only for authenticated, tagged requests. A success does not prove display on a phone.

## Select the APNs environment

For a separately signed development app, set `HH_APNS_TOPIC` to its exact Bundle ID on the sender. The default is `com.hiharness.mobile`. The Apple key must cover the selected topic. Use a separate token allowlist for each installation.

Start with `HH_APNS_ENVIRONMENT=sandbox` on the sender, `ios.production: false` on GoRush and a Sandbox-only signing key. Use a development-signed iOS build with the `development` entitlement. The fixed request to GoRush specifies the environment explicitly. Invalid environment names fail at startup. There is no retry against another environment.

TestFlight uses production APNs. Keep its signing key, device tokens and allowlist separate. Only a deliberate production deployment should use `HH_APNS_ENVIRONMENT=production` and a matching production GoRush configuration. Check the [signed entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/aps-environment) of the installed build.

## Configure one controlled Runtime

1. Generate a separate random service secret, for example with `openssl rand -hex 32`. Provision it as `HH_PUSH_SERVICE_TOKEN` on the sender and one trusted Runtime. Anyone with this secret and an approved device token can send the fixed test alert. Never bundle the secret with distributed clients or reuse a Hub or account credential.
2. On the Runtime, set `HH_PUSH_SERVICE_URL` to the public HTTPS origin of the sender, for example `https://push.example.org`. Sign in on the iPhone and enable notifications. In a development build, copy the fingerprint from **UI Workbench → Push diagnostics** and verify it with the device owner before authorizing that phone. The release app hides diagnostics.
3. On the sender, select one provider below, configure the shared variables and start `node apps/push-service/server.mjs`. The process only listens on HTTP at `127.0.0.1`. Terminate HTTPS on the same host and forward only `POST /v1/push/test` to the loopback port. Preserve the Authorization header. Disable request body and credential logging.
4. Request a test below the target phone in the Mac settings or from the development build’s UI Workbench. Verify the visible alert separately from the server response. To revoke approval or replace a rotated token, update the allowlist and restart the sender. For a key rotation, switch the signing key and key ID together, restart and verify before retiring the old key.

## Send through GoRush

Use [GoRush with HTTP Bearer authentication](https://github.com/appleboy/gorush/tree/76d64c40954d24e6a43c1c3689f976ffcb74022f). The integration was verified against commit `76d64c4`. The v1.23.0 release lacks this authentication middleware. Build from the pinned checkout with `go build -mod=readonly -o gorush .`. Give GoRush its own independent high-entropy secret. Keep its API private.

On the hi harness push server, set `HH_GORUSH_URL` to an origin such as `https://127.0.0.1:8088` or `https://push-gateway.example.org` and `HH_GORUSH_TOKEN` to the GoRush Bearer secret (32–512 printable non-space ASCII characters). The sender appends `/api/push`. Setting only one variable fails closed. On a network use HTTPS with certificate verification. For private CAs, start the sender with `NODE_EXTRA_CA_CERTS` pointing to the CA PEM. Only literal loopback addresses also allow HTTP. Moving GoRush requires updating the sender's origin, trust and credential, then restarting it. The phone and Runtime keep their existing URLs.

On the GoRush machine, use a private configuration file with the following settings. Replace the placeholders and mount the Apple key only on this machine. The TLS server key is separate from the Apple key.

```yaml
core:
  address: 127.0.0.1
  port: '8088'
  mode: release
  sync: true
  ssl: true
  cert_path: /run/secrets/tls.crt
  key_path: /run/secrets/tls.key
  max_notification: 1
queue:
  engine: local
api:
  auth:
    tokens: ['<separate GoRush secret>']
ios:
  enabled: true
  production: false
  key_path: /run/secrets/apns.p8
  key_type: p8
  key_id: '<Apple key ID>'
  team_id: '<Apple team ID>'
  max_retry: 0
android:
  enabled: false
huawei:
  enabled: false
grpc:
  enabled: false
log:
  hide_token: true
  hide_messages: true
  access_level: error
  error_level: fatal
```

Run `./gorush -c /path/to/private.yml`. Verify `GET /healthz` returns 200 and unauthenticated `POST /api/push` returns 401 before enabling traffic. Keep the sync setting and local queue. With an asynchronous queue, a successful HTTP response can mean only that the request was queued. The adapter checks the single target count and failure logs even on HTTP 200. It sets an absolute expiry 60 seconds ahead because the [apns2 client](https://github.com/sideshow/apns2/blob/v0.25.0/client.go#L230) omits a zero expiry. The sender waits up to six seconds and never falls back to direct APNs on failure.

## Shared settings and direct mode

Keep the service secret and allowlist in both modes. For the original direct provider leave both GoRush variables unset and set the three `HH_APNS_*` variables here instead. Never distribute signing keys with the app.

| Sender variable          | Value                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HH_PUSH_ALLOWED_SHA256` | Comma-separated lowercase SHA-256 fingerprints of approved APNs tokens. Hash the UTF-8 bytes of the lowercase hexadecimal token string. Empty or malformed lists prevent startup. |
| `HH_APNS_TEAM_ID`        | Apple Developer Team ID.                                                                                                                                                          |
| `HH_APNS_KEY_ID`         | Identifier of the APNs signing key for the configured environment.                                                                                                                |
| `HH_APNS_KEY_FILE`       | Path to the APNs P-256 `.p8` file. Mount it read-only for the sender account only. Keep it outside the repository, Runtime and Hub.                                               |
| `HH_PUSH_PORT`           | Optional local port, default `8790`.                                                                                                                                              |

## Request and outcome

The Runtime verifies the current device grant and sends a Bearer-authenticated JSON object with exactly two keys. `token` is the current APNs device token in lowercase hex. `binding` is the lowercase SHA-256 digest of the UTF-8 grant device ID. The sender treats this digest as a cleanup label. The Runtime owns session authorization. The sender enforces the independent phone allowlist.

HTTP 200 with `{"accepted":true}` indicates provider acceptance. Device delivery and display remain unconfirmed. The direct sender asks APNs for a single attempt with `apns-expiration: 0`, waits up to five seconds and never retries automatically. A timeout can leave delivery unknown.

- `400` indicates invalid input. `401` indicates an invalid Runtime secret. `403` means the phone fingerprint is missing from the allowlist.
- `410` means the device token is invalid for the configured app or environment. Refresh registration and verify the app environment.
- `429` means APNs or the sender throttled the request. The sender allows one attempt per token every 30 seconds and 30 attempts per minute across all targets. Limits reset on process restart.
- `502` means the sender could not confirm APNs acceptance. Check connectivity and provider credentials.

Run `node --test apps/push-service/tests/*.test.mjs` with OpenSSL available. Tests generate ephemeral keys and use a local TLS/HTTP2 fixture. No Apple account or live notifications are involved.

See Apple's [provider authentication](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns), [request headers](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns) and [response handling](https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns).
