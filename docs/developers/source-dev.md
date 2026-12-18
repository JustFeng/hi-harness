# Run from source

Start the desktop development stack on macOS or run the service on its own.

## Install dependencies

Use Node.js 22.19 or later and pnpm 10.32.1. On macOS, install the Xcode Command Line Tools. Run the following command from the repository root.

```sh
pnpm install --frozen-lockfile
```

## Start a development process

On macOS, start the runtime and desktop app together:

```sh
pnpm dev
```

On macOS, the desktop reloads the main or setup page if its WebKit process stops. If the reload fails or the process stops again within 30 seconds, choose **Reload Page**. The Runtime keeps running. If you open a result from the desktop pet during recovery, the app keeps the latest request even if the page stops again while opening a side chat or goal. Retrying opens the conversation without sending the message again.

To work on the service alone, use:

```sh
pnpm runtime:dev
```

**Settings → Memory** shows which settings the connected Runtime provides. The generated development configuration leaves graph extraction and embedding model settings unavailable. If a supported settings read fails, use **Retry loading settings** in that section.

## Pair a device with Direct or Hub

For setup in the desktop app, including [requesting access to the official Relay Hub](../guides/multi-device.md#relay-hub), see [Connect devices](../guides/multi-device.md).

The mobile app follows the device language by default. It displays Simplified Chinese for Chinese language settings and English otherwise. Under **Settings → General → Language**, select **Simplified Chinese**, **English**, or **Follow System**. Manual choices persist across restarts and updates.

In the mobile app, open **Privacy Policy** on the sign-in screen to read it offline. After connecting, **Settings → General → About** shows the same policy and the installed app version and build number.

On the desktop that manages the Runtime, sign in to a registered or external account and open **Settings → Multi-device**. Save a service name such as `Home Mac`, or leave it blank to use the computer name. Direct and Hub can run together. Both use this Runtime and the signed-in account.

- **Self-hosted Direct**. Turn on Direct and select a local or public HTTPS address your device can reach. Pair using the QR code for that address. A public endpoint also works over mobile data. The default listener uses port 7443 and a certificate issued by this Runtime’s local root. Mobile verifies the public-key fingerprint in the invitation. For public access, expand the Direct settings and add an HTTPS origin such as `https://runtime.example.com`. Select **Custom certificate** to import a PEM chain and matching unencrypted PEM key. Existing deployment certificates remain available. Browsers require a trusted chain. For a reverse proxy, use TLS passthrough or serve the same trusted certificate and forward HTTPS and WSS to the Direct listener. Never forward the management port.
- **Hub relay**. Enter the separate relay origin, such as `https://hub.example.com`, and its Host Token. Save, enable Hub, and wait for **Connected** before scanning. A new URL requires its own token. If a Hub URL was previously saved under Direct, remove that line manually and save Direct settings. The desktop excludes the conflicting address from encrypted Direct pairing.

Finish pairing before generating another pairing code. Each new pairing code replaces the outstanding invitation for this account. Pairing twice with separate device identities creates separate grants. A single authorized device can also switch between available encrypted routes. Revoke individual grants under **Authorized devices**.

On iOS, the app reports the hardware model (for example, `iPhone 16 Pro`) when available. Existing encrypted logins with the generic `iPhone` label update on reconnect. A desktop alias stays visible alongside the model.

The desktop uses the Client SDK device client's `directAccessStatus()`, `updateDirectAccess()`, `updateHubAccess()` and `createPairing()`. The Runtime stores host settings privately. Status and invitations omit the Host Token and private key. The original TLS pairing option remains available for older clients.

With **Automatic self-signed** enabled, select a reachable Direct address and expand **Install self-signed root certificate**. Choose **iOS** or **Android** for instructions. Both tabs share one certificate QR code. It downloads the public root without consuming a pairing code or granting access to your account. Use the **pairing code** inside the hi harness app.

Each Runtime has its own root. Adding a domain, changing a LAN address, or renewing the server certificate requires no new installation while the root stays the same. Hub does not use this root. If a custom certificate matches the hostname and the client trusts its chain, go straight to pairing. For another private CA, contact its administrator.

### Trust an automatic Direct certificate on iPhone

If your iPhone needs to trust the Runtime’s root, complete both installation and full trust.

1. Use the iPhone **Camera** to scan the certificate QR code and open the download in Safari. Safari may show a warning on first use. Continue only if you can verify this is your own Runtime.
2. Open **Settings → General → VPN & Device Management** and select the profile you just downloaded. You can also tap **Profile Downloaded** on the main Settings screen. Before installing, open the certificate details and compare the full **SHA-256 fingerprint** of the root with the desktop display. Stop if they differ or you cannot verify the fingerprint. Trusting a root affects the entire device.
3. Tap **Install**. In **Settings → General → About → Certificate Trust Settings**, enable full trust for the root named on the desktop.
4. Return to the hi harness app and scan the Direct **pairing code**.

When you no longer use the Runtime, remove its profile under **Settings → General → VPN & Device Management**.

### Use Direct on Android

**In the hi harness app**, scan the Direct **pairing code**. The app checks the server’s public key against the fingerprint in the invitation. You normally do not need to install a root certificate.

**Only if your browser needs the root** and supports user-installed CAs, follow these steps.

1. Use your phone’s camera to scan the certificate QR code and download the `.cer` file from your own Runtime.
2. Before installing, compare the root certificate’s full **SHA-256 fingerprint** with the desktop display. Stop if they differ or you cannot verify it.
3. In Settings, search for **Install a certificate**, choose **CA certificate**, and select the downloaded file. Menu names vary by device. Reopen the Direct address in your browser. Other apps may use different trust settings.

### Test an iPhone notification

Use a development-signed build of `com.hiharness.mobile` on an iPhone with Push Notifications enabled and `aps-environment` set to `development`. Regenerate the native project and rebuild after adding the module. Both senders default to APNs Sandbox. Set `HH_APNS_ENVIRONMENT=sandbox` on the sender and `ios.production: false` on GoRush. Use a Sandbox-only key on the machine that contacts Apple. TestFlight uses production APNs and a separate device token.

1. Give the Runtime process `HH_PUSH_SERVICE_URL` (an HTTPS origin such as `https://push.example.org`) and `HH_PUSH_SERVICE_TOKEN` (a separate random secret shared only with the sender). Leave both unset to disable push.
2. Sign in via Direct or Hub. In **Settings → Notifications**, turn on **Enable notifications** and allow system notifications if prompted. In a development build, open the UI Workbench (`hiharness://dev?screen=workbench`) after signing in. Under **Push diagnostics**, tap **Copy push fingerprint**. The controls are unavailable in release builds. A new token requires a new fingerprint approval.
3. Set the same service secret and the approved fingerprint in `HH_PUSH_ALLOWED_SHA256` on the sender. Run `node apps/push-service/server.mjs` behind a local TLS proxy forwarding only `POST /v1/push/test` to `127.0.0.1:8790`. Choose a provider before starting the sender.
   - For GoRush, set `HH_GORUSH_URL` (such as `https://127.0.0.1:8088`) and a separate `HH_GORUSH_TOKEN` on the sender. Configure the Apple key, Bearer authentication, sync mode and local queue on GoRush as described in `apps/push-service/README.md`. Moving GoRush to another HTTPS origin requires only a sender configuration change.
   - For direct APNs, leave both GoRush variables unset and configure `HH_APNS_TEAM_ID`, `HH_APNS_KEY_ID` and `HH_APNS_KEY_FILE` (path to the private `.p8`) on the sender.
4. On the Mac, click **Receiving devices** 20 times to reveal **Send test notification** below each iPhone. The countdown begins at click 10. Select the button to send a test. Leaving the settings page hides the button again. Developers can also send a test from the UI Workbench. Verify the service response and the fixed alert on the phone separately. Allow 30 seconds between attempts. Turning notifications off removes this sign-in’s registration and alerts. Retry if removal fails. An expired, signed-out or revoked session cannot start another test. An alert already in transit may still appear.

### Configure mobile reminders on Mac

Upgrade the Runtime first. The pairing code stays unchanged. An authorized iPhone registers over the existing encrypted channel at `POST /v1/devices/push`. Version 2 carries `v`, `provider`, `appId`, `installationId`, `token` and an optional list of `kinds`. Older clients may still send only `token`. The session determines the device grant. The installation ID helps deduplicate alerts. Encrypted Direct and Hub share the same grant. The Runtime restores registrations from encrypted device bindings at startup and checks authorization again before delivery. Standalone TLS logins without a pairing record retain session-only registrations. With notifications enabled, iOS registers at session start, on foreground entry, on token changes and every 15 minutes while active.

Paired iPhones default to enabling the sign-in and all three categories under **Settings → Notifications**. Tap **Allow** if you have not yet granted system permission. Explicit opt-outs survive reconnection. Muting a category only affects that phone and leaves items in their original lists. The Mac displays the last reported choices. Automatic delivery requires both host and phone settings to allow the category. iOS determines presentation. Older clients without a selection follow the host policy.

In **Settings → Multi-device → Mobile reminders**, select iPhones and set proactive reminders, new progress and new to-dos independently. All three start off on the Mac. Enable a category before choosing delayed or immediate delivery. Normal reminders wait 15 seconds by default, with 5, 15, 30 and 60 seconds available. Urgent reminders skip the delay. Delivery time is never guaranteed. Ordinary chat does not trigger phone alerts. After a list entry is saved, the Runtime rechecks read status and authorization before dispatch. Each selected installation gets at most one attempt. Timeouts are not retried. Submitted alerts may still appear after the item is read.

**Send test notification** below each iPhone is a temporary diagnostic. Enable notifications for the current sign-in on the phone first. The Mac sends only a grant ID. The host looks up the registered address. Manual tests leave automatic delivery disabled. Allow 30 seconds between attempts to the same token and at most 30 attempts per minute per sender. Match the trace prefix in the success notice to `traceId` in Runtime and sender logs. Sources distinguish `mac_test`, `ios_test` and each automatic category. Check the phone separately for actual display.

Automatic delivery is off by default. For a controlled deployment, also forward `POST /v1/push/notice` through the sender’s HTTPS proxy and explicitly set `HH_PUSH_AUTO_DELIVERY=1` on the Runtime. The same fingerprint allowlist and rate limits apply. Run `node --test tests/accounts/remote-access.e2e.test.mjs` to exercise read cancellation and single dispatch over Direct and Hub using ephemeral keys and a local APNs fixture.

## Verify a change

Run `pnpm check` and the tests that cover your change. `pnpm check:full` builds the workspace and runs its broader checks. Native coverage depends on the host platform.

## Pick a verification path

| Change        | First check                                          | Observable result                                                          |
| ------------- | ---------------------------------------------------- | -------------------------------------------------------------------------- |
| Public docs   | `pnpm docs:build`                                    | Serve `dist/docs/` with a static file server and open the changed article. |
| Goal behavior | Run the relevant goal test, then the package checks. | The goal, task and progress records agree with the user-visible result.    |
| Local plugin  | Enable the example plugin and read its status.       | The host returns the expected JSON from the registered handler.            |

The desktop development script checks whether its local runtime is already available. If the port is occupied, identify the existing instance before starting another one.

To check desktop appearance, confirm that Blue is selected on a fresh install. In **Settings → General**, change the accent, switch between light and dark mode, and reopen the app. Check the selected swatch, active sidebar icon, and the chat send and stop buttons. During first-run setup, switch between English and Chinese before submitting a name and again on the Agent screen. Check that the brand stays in place and that the content fades during the switch. On the Goals page, check the space above the heading and below the last starter card in English and Chinese. In a short window, scroll to the last card. Open the assistant panel and check the icon tabs and the text-width underline in both activity and schedule filters. For a pet with gaze frames, move out and back within 250 ms to check that the current pose holds. Check transitions between gaze and idle for stray pixels from adjacent frames. In **Output rules**, change the start and end times and restore the default hours. In **Models**, check the conversation, event handling, and image generation groups, including their pickers and configuration dialogs. Open **Create goal** and verify that focus starts on the heading and that Tab reaches the close button and the form.

In **Tasks**, use an agent named Nova and check that the filter, task cards, and task details show **Nova负责** in Chinese and **Assigned to Nova** in English. Select the filter and verify that it shows only agent tasks. Expand a status group and check that goal headings and task cards indent one level at a time. Collapse adjacent status groups and check the spacing around their dividers. In both languages, focus **Search chats** and check for one outer focus ring with a visible text caret. Open a goal’s **More → View rules, tasks, and schedules** dialog and dismiss it with the mouse: focus should return to More without a ring. Tab navigation must still show the button’s focus indicator.

## Desktop analytics

Public production builds initialize Mixpanel on launch and send events to the EU endpoint. The desktop uses a random device ID stored locally. A second account on the same device shares that ID. The app never associates it with a signed-in account. It disables automatic page views, autocapture, session replay and IP-based geolocation.

- `app_opened` counts one launch. Reloading the same window keeps the launch ID.
- `screen_viewed` records the visible page when it changes. Chat, goal chat and sidechat have separate page names. Settings categories use their navigation IDs.
- `query_sent` counts a validated manual send, including a follow-up or a request from Activity. It records the sending page and query type. Message text, account IDs, conversation IDs and URLs are excluded. The chat API returns a conversation snapshot, so the event omits `result_count`.

The renderer publishes `onAppOpened`, `onScreenViewed` and `onQuerySent` through the `DesktopAnalytics` contract in `@hi-harness/contracts`. To select another provider, set `hhDesktopAnalytics.entry` in the distribution package to a TypeScript module exporting `createDesktopAnalytics`. hi harness selects `@hi-harness/observability-mixpanel`. The optional `endpoint` grants the native client access to a specific HTTPS path. Omit it for a local adapter.

Vite development runs and distributions without `hhDesktopAnalytics` skip analytics. After building the desktop app, run `node --test tests/desktop/desktop-analytics.platform.test.mjs` with Chrome installed. The test captures SDK requests locally and blocks network delivery.

## Build the standalone desktop client

Run `pnpm build:desktop` on the target platform. On macOS, the result is `.runtime/products/hi harness Desktop.app`. The standalone client runs without a system Node.js installation. On Windows x64, install the .NET 10 SDK for the WPF build. The command writes a portable desktop client to `.runtime/products/windows-desktop/`, including Node.js for the WebView transport and desktop companion. Launch `HH.Desktop.Windows.exe` and select a connection file, or pass `--connection <file>`. See [Configuration and data](../reference/config.md) for the connection fields.

The Windows installer starts its own Runtime Service. On first launch, enter a display name to continue with a local account. A desktop account sign-in is optional.

## Build and start the Runtime Service

Run `pnpm build:runtime` and copy the entire `.runtime/products/runtime/` directory, preserving symbolic links, to a machine with the same operating system and architecture. It contains Node.js, the selected Harness plugins, and the distribution's resources.

Configure account credentials and Harness profiles on the service host. From the product directory on macOS, run `HH_CONFIG=/absolute/path/hh.json ./hh-runtime`. On Windows, set `HH_CONFIG` to the absolute configuration path and start `hh-runtime.cmd`. For direct HTTPS, see [Configuration and data](../reference/config.md).

On macOS, the Runtime Service appends absolute tool directories from its user’s interactive login zsh to the `PATH` of local Codex, Pi, OpenCode, and OpenClaw processes. This lets tasks find tools configured in `~/.zshrc`, such as `pnpm`, when the service starts from the desktop. Existing search paths take precedence. The service reads only `PATH` and caches a successful lookup until it restarts. If the shell fails or times out, the harness starts with its existing environment.

## Use the command-line client

With the Runtime Service running, set `HH_URL` to its HTTP(S) URL and `HH_API_TOKEN` to an account token. Set `HH_AGENT_ID` to select an Agent. Run `./hh` from the Runtime product directory on macOS or `hh.cmd` on Windows. From the repository root, run `pnpm exec tsc --build packages/client-sdk` once and use `pnpm hh` in place of `./hh`.

```sh
./hh memory generate --profile codex --text "Project Cedarviolet uses checklist R17 for each release."
./hh memory recall --query "Cedarviolet checklist" --mode keyword
./hh chat send --profile codex --text "Which checklist does Project Cedarviolet use?"
```

Generation opens a sidechat and waits for background extraction to produce a record citing the submitted message. The service can decide that a source does not warrant a memory. Configure a working generation model and enable the Memory Store. With the Memory Store enabled, main chats, sidechats, and Goal chats automatically retrieve the same relevant account-scoped local memories during conversation; memory is not isolated by Goal.

Commands print JSON. Recall includes the server's partial-result status. Generation waits up to 20 minutes by default and Chat waits up to 2 minutes. Use `--wait-seconds 0` to return after submission, or pass `--request-id` to reuse the same submission identity on a retry. Timing out leaves the server-side work running.

## Package a macOS disk image

On Apple silicon, use the official standalone Node.js 22.x distribution (22.22.3 or later), Xcode Command Line Tools, and Swift 6.2 or later on your path. Run `pnpm package:mac:unsigned` for a local build. The DMG and SHA-256 checksum are written to `.runtime/macos-dist/unsigned/`. This package includes the desktop client, Runtime Service, local launcher, and Node.js. Local and Developer ID builds both bundle JavaScript dependencies and plugins before signing to reduce the DMG size.

To distribute a signed package, configure a Developer ID signing identity, run `pnpm package:mac:signed`, and notarize the result. hi harness uses manual updates by default. Release settings live in `distributions/public/config/desktop-release.json`.
