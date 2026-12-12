# @justfeng/hi-harness-direct-plugin

Install through the Runtime plugin manager. Direct LAN Access has its own identity and trusted-device list and can run alongside the Hub connector.

Choose the LAN IPv4 address and port (default 7444), enter the host name and optionally a trusted HTTPS static Web client URL. Start the listener on a trusted LAN. Download /ca.crt and compare its SHA-256 fingerprint with the Desktop display before trusting the local CA on the client. Keep the Runtime state directory private.

Show the single-use QR or copy the hhdirect:// link into the Web client. Invites expire in three minutes. Rename sets a local alias. Clear the alias to restore the client name. Revoke disconnects a paired device. Unblock removes the selected IP from the failed-attempt list.

Run npm ci and npm test here. After building packages/secure-transport, run node sync-vendor.mjs to refresh the bundled transport.
