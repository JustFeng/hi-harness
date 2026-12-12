# @justfeng/hi-harness-hub-service

A standalone Node.js 22+ HTTP and WebSocket relay for hi harness. Hosts dial out to the relay. Paired clients exchange encrypted requests and sync frames with those hosts. The relay retains routing and usage metadata in memory. It cannot decrypt client content or issue pairing invitations.

## Run

Set HUB_HOST_TOKEN and HUB_ADMIN_TOKEN to two different, independently generated secrets. Supply them through the process environment. The CLI accepts --host-token and --admin-token for compatibility, but command-line arguments may appear in process listings. It never prints the secrets.

```sh
hi-harness-hub-service --host 127.0.0.1 --port 8787
```

Use a trusted HTTPS reverse proxy with WebSocket upgrades, or pass --cert and --key for built-in TLS. Equivalent environment variables are HUB_HOST, HUB_PORT, HUB_TLS_CERT and HUB_TLS_KEY. The default listener is 0.0.0.0 on port 8787. Set proxy body and frame limits to at least 40 MiB. Avoid logging URL queries, Authorization headers and request bodies.

- Configure the host token only in the Runtime Hub connector. Host registration uses /v1/relay/host.
- Open /admin and enter the admin token to view /api/stats or disconnect a host through POST /api/hosts/:id/disconnect. The dashboard keeps this credential in memory until reload.
- GET /healthz reports health. Static web clients use POST /v1/relay/rpc with CORS preflight and WebSocket /v1/relay/stream. No host or admin token belongs in a client.

## Library

```js
import { startHubRelayServer } from '@justfeng/hi-harness-hub-service';

const relay = await startHubRelayServer({
  host: '127.0.0.1',
  port: 8787,
  hostToken: process.env.HUB_HOST_TOKEN,
  adminToken: process.env.HUB_ADMIN_TOKEN,
});
// Later, await relay.close().
```

The library generates independent ephemeral secrets for omitted credentials and returns them on the relay handle. The CLI requires explicit credentials so operators can configure both roles without reading logs.

Run `npm ci` and `npm test` from this directory in a source checkout.

Run with `npx -y @justfeng/hi-harness-hub-service --port 8787`. The public CORS probe at GET /v1/relay/host-status?hostId=... returns only host availability and the queried ID. Client User-Agent hints are unverified categories. Host and device names are never shared.

Use the admin bearer token for GET /api/analytics/hourly?hours=24 or GET /api/analytics/recent?hours=24&limit=200. Both accept an optional deviceId. Recent events retain at most 5000 entries for --log-retention (HUB_LOG_RETENTION, default 1d, e.g. 6h or 7d), with numeric --log-hours / HUB_LOG_HOURS as a fallback. RPC events count incoming bytes. Hourly UTC totals include both directions of RPC and streams and are retained indefinitely. Set --stats-file (HUB_STATS_FILE) to a private file to persist hourly counts and device activity across restarts. Recent events remain in memory.

Use --data-dir (HUB_DATA_DIR) for a dedicated private directory containing hourly-analytics.json and recent-events.json. An explicit stats file overrides the hourly path. No raw IP or User-Agent is written. GET /api/analytics/summary?days=7 accepts an optional deviceId and reports a UTC heatmap, current day and trailing seven calendar day activity, and fractions of eligible first-seen devices active on day 1 or 7. The current UTC day counts once it starts. Empty cohorts return null.
