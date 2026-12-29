# Connect devices with Direct or Relay Hub

Choose [Direct](#direct) if your phone or [browser](#web) can reach the computer running hi harness. If your network has no direct route to that computer, choose [Relay Hub](#relay-hub).

![Direct connects to your computer at a local or public address. Relay Hub forwards encrypted messages between devices.](../assets/multi-device/routes-en.svg)

Your computer still runs the assistant. Keep it awake and online with hi harness running.

On your computer, open **Settings → Multi-device**. If you started with just a nickname, click **Sign in or create account**. To keep your chats, select **Move guest data on this device to this email account** if that email has no data on this computer yet.

On macOS, the desktop app asks you to authenticate when adding a device, switching a connection on or off, or opening its settings. Authentication lasts five minutes and ends when the screen locks or sleeps, or when the app quits. You can view, rename and revoke devices without this check.

## Direct

Turn on **Local network (Direct)** and wait for **Listening**. Click **Add new device** at the top and select **Local network (Direct)**. The button stays disabled until Direct or Hub is ready to issue a code.

- **Local network** — Leave the public URL blank. If several addresses are available, choose one your phone can reach under **Pairing address** below the code.
- **Public HTTPS address** — Click **Configure** beside Direct, enter the public URL, check that the certificate matches, and click **Save Direct settings**. Choose the public address in **Add new device**. This lets you connect over mobile data.

Open hi harness on your phone, tap **Scan to sign in**, and scan the code. When the desktop shows **Device connected** and your device name, click **Done**. Changing the address generates a new code.

![Direct is on. Add new device opens the pairing dialog.](../assets/multi-device/direct-en.png)

_On Android, the pairing code is usually all you need. The QR code under Install self-signed root certificate in Direct settings only downloads a certificate._

## Relay Hub

If your home computer only has a local address, the Hub can forward encrypted messages while you’re away. You can leave your router settings as they are.

After pairing, compatible devices automatically try a peer-to-peer (P2P) connection. They exchange network addresses during this check. If the connection fails, drops, or stays slow while Hub is clearly faster, Hub relays subsequent traffic. Messages stay end-to-end encrypted on both paths.

1. [Request official Hub access](https://apply.hi-harness.com/) with your email address. An administrator will send you a **Host Token** if approved. Skip this step if you already have one.
2. Click **Configure** beside **Remote relay (Hub)**. For the official Hub, enter `hub.hi-harness.com` and paste the full token. A bare domain uses HTTPS. For a [self-hosted Hub](https://github.com/hi-harness/hi-harness/blob/main/apps/hub/README.md), use the address and token from its operator.
3. For the first setup, click **Save and enable**. Wait for **Connected**, click **Add new device** and choose **Remote (Hub)**. If you opened settings from the pairing dialog, it reopens automatically.
4. On your phone, tap **Scan to sign in** and scan the Hub code. To check that it works away from home, switch to mobile data and open Main chat.

![Hub settings show the URL, Host Token and Save and enable button.](../assets/multi-device/hub-en.png)

_Enter the Host Token only on your computer. Keep the token, pairing codes, and pairing links private._

## iPhone notifications

After [installing the beta](install.md#ios), pair your iPhone over an encrypted Direct or Relay Hub connection. Allow notifications in iOS. On your iPhone, open **Settings → Notifications** to choose which alerts to receive. On a Mac, check **Settings → Multi-device → Mobile notifications** and the bell next to your iPhone.

You can get alerts for unread messages initiated by hi bot, goal updates, and new to-dos assigned to you. Tap an alert to open the conversation, update, or task. Regular chat replies do not trigger push notifications.

The Mac app comes with push notifications configured. If you run the Runtime Service separately, [set up iPhone notifications](../developers/source-dev.md#set-up-iphone-notifications) first.

## Web

Open [hi harness Web](https://web.hi-harness.com/). Check that the address is `https://web.hi-harness.com/` before pairing.

1. On your computer, follow the [Direct](#direct) or [Relay Hub](#relay-hub) steps to generate a fresh pairing code for this browser.
2. Click **Copy pairing link**, paste it into **Pairing link** on the Web page, and click **Pair & Connect**. You can also choose **Scan QR code**, allow camera access, and scan the code.

![The Web client shows Scan QR code, a Pairing link field, and Pair & Connect.](../assets/multi-device/web-en.png)

## Connection help

- **Can’t scan?** Click **Copy pairing link** on your computer and tap **Paste link** on your phone. Each code works once. Clicking the refresh icon replaces the current code.
- **Want to hide the code?** The **×** closes the dialog. To invalidate the code immediately, click the trash icon next to the copy button.
- **Disconnected after switching networks?** Your saved address may be unreachable. Pair again with a reachable public address or use Hub. If you’ve already paired with Hub, tap **Switch to Hub** when Direct fails.
- **Hub keeps reconnecting?** Check the URL and token. Leave off `/admin` and re-enter the token after changing the URL.
- **Direct works on your phone but fails in a browser?** Ask the administrator to check that the browser trusts the certificate and add `https://web.hi-harness.com` to `gateway.allowedOrigins`.
- **Lost a phone or stopped using a browser?** On your computer, open **Settings → Multi-device → Connected devices**. Click the trash icon on the device row, check its name and click **Revoke access** for each matching entry.

## Advanced settings

For [public Direct access](../developers/source-dev.md#pair-a-device-with-direct-or-hub), expose only the Direct port. Never forward the management port. If an iPhone reports an untrusted certificate, [check the fingerprint](../developers/source-dev.md#trust-an-automatic-direct-certificate-on-iphone). Stop if it differs or you cannot verify it.

If a self-hosted Hub uses a different STUN host or UDP port, open **Advanced settings** in its desktop configuration. Enter either value or both. Blank fields follow Hub. Your phone uses these settings automatically.

If the Runtime and Hub share a router, the Hub may report a private address. To check for a public address as well, enable **Also use Cloudflare STUN** in **Advanced settings** and save. Compatible phones and browsers follow this setting on the next connection. Cloudflare sees the public IP addresses and ports used for discovery. It receives no Hub credentials or application data. The switch defaults to off and resets when you change the Hub address.

To skip peer discovery, turn on **Force relay** on either device.

- **Computer** — Open **Settings → Multi-device → Remote relay (Hub) → Configure**, turn on the switch and save. This applies to all Hub connections to this computer. The switch is hidden when connected to an older Runtime.
- **Phone** — In **Settings → Accounts & connections**, turn on the switch beside a saved Hub sign-in to force relay for that Runtime. Turn it off for automatic selection. Changing the active Hub connection reconnects it without pairing again. Other Runtimes keep their settings. The sign-in screen sets the default for new pairings. Existing pairings retain the previous device preference after an upgrade.

Check **Active path** at the top of **Accounts & connections**, on the current sign-in or in the sidebar. **P2P · UDP** and **P2P · TCP** show the protocol in use. A LAN connection can also use P2P. **Forced relay** means the phone requested relay. **Server-enforced relay** means the Runtime or Hub requires it even with the phone switch off. Older Runtimes may show only **Hub relay**.

**Switched to Hub relay** means the peer connection failed to open or was interrupted. **Hub relay · Slow peer** means the app switched to a faster relay.

If an administrator [requires relay](../developers/source-dev.md#configure-hub-peer-connections), turning off the switch on your device still leaves the relay in use.
