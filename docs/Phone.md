# Use LaserLab from your phone

Open the same chats, projects and previews you use on your Windows PC. The PC runs LaserLab and keeps the workspace and Fortytwo key. **Your phone can spend credits, approve file changes and run tools on the PC.** Protect both devices and use a private account. Review [host access and trusted scripts](../SECURITY.md) before granting access.

Need access from your Mac or phone on the **same Wi-Fi only**? [LAN pairing](Pair.md) (`LaserLab Pair.cmd` or `node pair.mjs`) prints a one-time link and QR code without Tailscale. The gateway below adds access from anywhere through your private Tailscale network.

## Before you start

- [Set up LaserLab](Setup.md) on Windows. Install [Tailscale](https://tailscale.com/download) in its default location on the PC and install the app on your phone.
- Connect both devices to the same private Tailscale network under the **same owner login**. Use untagged devices. LaserLab verifies the Windows Tailscale service and the [identity supplied by Serve](https://tailscale.com/docs/features/tailscale-serve#identity-headers). Any permitted device signed in as that owner can reach the workspace.
- Check that your network policy permits the phone to reach the PC on TCP ports 9443–9445. Enable [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates). Certificate logs can make the PC’s full DNS name public. Choose a non-sensitive name first.

## Start the workspace

1. Open **LaserLab.cmd** on the PC. Wait until the desktop workspace loads. Leave it running and keep the PC awake.
2. Open **LaserLab Phone.cmd** from the same folder and leave it running. After a restart, repeat steps 1 and 2. If you changed `LASERLAB_PORT` from 4288, use a free port between 1024 and 65535 other than the gateway's loopback ports 4290–4292. Open PowerShell in that folder, set `$env:LASERLAB_PORT` to the same value as the worker and run the gateway manually.

```powershell
node phone.mjs
```

3. After **Private phone gateway listening on loopback** appears, open another PowerShell window. Check the [Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) and [Funnel](https://tailscale.com/docs/reference/tailscale-cli/funnel) configurations.

```powershell
tailscale serve status
tailscale funnel status
```

If ports 9443, 9444 or 9445 already serve something else, stop here. Leave those routes intact. **Use private Serve only.** Never publish LaserLab through Funnel, a router port forward or a direct proxy to the desktop worker.

4. Set up these three routes once. In order, they handle the workspace, original preview and draft preview.

```powershell
tailscale serve --bg --https=9443 http://127.0.0.1:4290
tailscale serve --bg --https=9444 http://127.0.0.1:4291
tailscale serve --bg --https=9445 http://127.0.0.1:4292
tailscale serve status
```

## Open it on your phone

With Tailscale connected, type the HTTPS address shown for **9443** into your phone’s browser. End the address with `:9443/lab`. Keep the address private. No QR code, desktop sign-in link or API key is needed.

On iPhone, open the page in Safari and choose **Share → Add to Home Screen → Open as Web App → Add**. [Apple’s Home Screen guide](https://support.apple.com/guide/iphone/bookmark-a-website-iph42ab2f3a7/ios) covers menu variations.

## Return to work

Use the [Background activity](Chat.md#keep-track-of-work) bell in chat to see what finished while the phone was asleep. **Retry** refreshes the last known status. Optional browser alerts require permission and an open tab. A suspended browser may wait until you return.

In a preview, choose **Back to chat** to minimize it. **Show preview** in the header restores the same frame. To mark a moving canvas, choose **Point out an issue** and wait for **Frame frozen**. Check the screenshot and location before sending them.

## Voice and playback

Use the microphone beside Send in the **9443** workspace. Allow microphone access there. The phone provides the microphone and speaker. **Dictate** lets you edit a transcript before adding it to chat. **Live** can send a turn when you pause, using the selected model and eligible chat and project context. Check the provider and usage limits first. Keep the tab in front while speaking. Switching apps pauses voice.

For English transcription on the host, check that **Microphone · Whisper on PC** is active. Browser speech may process audio online. Follow [PC voice setup](NeuralVoice.md) for local transcription, neural voices and **Test speaker**. The workspace gateway also carries audio playback and seeking for supported media. No extra Serve route is required for voice or downloads.

If a speaker test works on the PC but fails on the phone, check the phone's audio output and try **No sound? Try alternate player** when available. After updating LaserLab, restart the phone gateway as well as the worker so the gateway recognizes the current audio requests.

## Navigation, permissions and drafts

Tap **Open navigation** or swipe right from just inside the left edge of the conversation. Start away from controls and leave the very edge for your browser’s Back gesture. Swipe left across the sidebar to close it.

Open **Permissions** in the chat header to review the [hands-free options](Chat.md#choose-permissions) for this tab. A reload or restored browser session can retain them. Choose **Review first** to disable automatic actions for future requests and stop active tasks separately. Turning off the gateway only disconnects remote access. Check running work and schedules on the PC before leaving it unattended.

**Settings → This browser tab → Recover chat drafts** is off by default. If you turn it on, reloading this tab can put unsent text back in the composer when the conversation, model and latest turn still match. Review the draft before sending. Files, projects, Web, private requests and media tools stay in memory only.

This option keeps up to eight drafts of 8,000 characters each for up to eight hours in plain text in your browser’s session storage. Use it only on a trusted device and avoid sensitive text. A duplicated tab can inherit a copy. Turning recovery off clears this tab’s saved drafts. It leaves the separate hands-free settings unchanged.

## Updates on an open phone

After switching from a build without live updates, refresh the tab once when you have no unsent draft. Leave it open after that.

The visible workspace checks the PC for a new interface every 30 seconds and again when you return to the tab. Style changes take effect in place. For larger interface updates, open the chat sidebar and tap **Update ready** when enabled. An idle, empty New Chat can refresh itself. If you have a draft, an attachment, a preview or an active reply, finish it first. Closing or manually refreshing the tab can discard unsent work.

On the PC, run **npm run build** in the LaserLab folder after changing the interface. The gateway and worker can stay running. Worker and gateway code changes still require restarting the affected process. The app does not download new versions from GitHub.

## Troubleshooting

- **Preview unavailable** — Open **Start preview** or **Play draft** again. One phone preview pair is active at a time. A new pair replaces the last one. Links expire after 15 minutes. Use trusted projects, since browsers may retain preview storage between sessions.
- **Access denied** — Check the owner login, device tags and exact HTTPS address. Restart the gateway if the Windows Tailscale service restarted or you switched accounts.
- **Workspace unavailable** — Check that the PC is awake, the desktop app is running and its port matches the gateway setting.

## Turn phone access off

[Background Serve routes persist across restarts](https://tailscale.com/docs/reference/tailscale-cli/serve). Check `tailscale serve status` first. Run only the lines for routes that still match the LaserLab mappings above.

```powershell
tailscale serve --bg --https=9443 off
tailscale serve --bg --https=9444 off
tailscale serve --bg --https=9445 off
tailscale serve status
```

Verify that the three routes are gone and other services remain. Press **Ctrl+C** in the `node phone.mjs` window. The desktop workspace can stay open.
