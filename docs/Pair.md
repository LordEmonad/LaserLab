# Pair a Mac or phone on the same Wi-Fi

LAN pairing gives another device on the same local network a LaserLab browser session without Tailscale or any cloud service. One command prints a one-time link and QR code; opening the link signs that browser in.

## Before you start

- LaserLab is running on the Windows PC (`LaserLab.cmd`) and the workspace is ready (`.data/workspace/access.txt` exists).
- The Mac or phone is on the same Wi-Fi/LAN as the PC. Guest networks with client isolation and VPNs can block device-to-device traffic.
- Windows Firewall allows inbound TCP ports 4289, 4293 and 4294 on Private networks for Node.js. If another device cannot connect, run the command printed by the Pair window in an administrator PowerShell:

```powershell
New-NetFirewallRule -DisplayName "LaserLab Pair" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 4289,4293,4294 -Profile Private
```

## Start pairing

1. Double-click **LaserLab Pair.cmd** in the LaserLab folder (or run `node pair.mjs` in PowerShell). The first run starts a hidden background gateway.
2. The window prints a link such as `http://192.168.1.23:4289/auth/connect/…` plus a QR code. You can close the window afterwards — pairing stays active in the background.
3. Scan the QR with your phone camera, or open or paste the link in Safari or Chrome on the Mac. The browser lands on the workspace.
4. Links work once and expire after 5 minutes. Run **LaserLab Pair.cmd** again (or `node pair.mjs`) for a new link; it reuses the running gateway. To stop the background gateway, run **LaserLab Pair.cmd --stop** (or `node pair.mjs --stop`). `--status` shows the running address.

Options: `node pair.mjs --new --host 192.168.1.23 --port 4289 --no-qr`. `--host` chooses the network adapter and `--port` changes 4289 (preview ports stay 4293 and 4294); they apply when starting the gateway, so run `--stop` first to change them. `LASERLAB_PORT` must match the worker if you changed it.

## Without a link

Opening `http://<pc-ip>:4289/lab` without a session shows a small gate page. Paste a pairing link or token, or enter the workspace unlock code from `.data/workspace/access.txt` (the same code the desktop launcher uses). Ten wrong attempts lock that device for 5 minutes.

## Sessions

Opening a valid link sets an HttpOnly, SameSite=Lax `llPair` cookie for 30 days on that PC address. It stays valid until you change the workspace unlock code or clear cookies. Changing Wi-Fi networks can change the PC's IP address and require a new link.

## Security and limits

- **Same LAN only.** The connection is plain HTTP, so use it on a trusted home or office network. Do not publish these ports through Funnel, router port forwarding or a public tunnel; use [private phone access](Phone.md) over Tailscale for remote access.
- **A paired browser has the same powers as the desktop workspace** — it can review or apply edits, run tools and spend within your limits. Keep Review-first permissions unless you trust the network and device.
- **Voice input needs HTTPS** (or localhost), so microphone capture is not available over the plain-HTTP LAN link; use the desktop workspace or the Tailscale gateway for voice.
- **One pairing link is active at a time.** Previews require the same pairing cookie and use ports 4293/4294; a new preview replaces the active pair.
- **Background gateway.** It keeps running after the Pair window closes until you run **LaserLab Pair.cmd --stop** (`node pair.mjs --stop`) or reboot the PC. The desktop workspace can keep running.

## Troubleshooting

- **Can't connect from the Mac or phone** — check that both devices are on the same network, the Pair window shows the PC's active Wi-Fi address, and the firewall rule above exists. Guest and office networks may isolate clients.
- **Link expired or already used** — run **LaserLab Pair.cmd** again for a fresh link.
- **Wrong PC address or multiple adapters** — run `LaserLab Pair.cmd --stop`, then `node pair.mjs --host <ip>` with the address shown by `ipconfig`.
- **Unlock code rejected** — use the current code in `.data/workspace/access.txt`; changing it also signs out existing paired browsers.
- **Ports busy** — stop the other process or pass `--port`; ports 4293 and 4294 are reserved for previews.
