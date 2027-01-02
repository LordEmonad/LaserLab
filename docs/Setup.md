# Local setup

Choose your platform on the [desktop download page](https://foundation.emonad.lol/laserlab/). Setup guides appear while the file downloads. Both desktop installers include [OpenCode 2.4.3](OpenCode-engine.md) and provide their own Node.js. No Terminal commands are required.

If you’re using the [source ZIP](https://github.com/LordEmonad/LaserLab/archive/refs/heads/main.zip), extract it into a writable folder and keep it together. The ZIP and desktop installs have separate workspaces. Quit any earlier copy before switching.

## Windows

**Desktop installer · Windows 10 or 11 x64**. Open **LaserLab-Setup.exe**, choose **Install** and leave **Launch LaserLab** checked when you click **Finish**. Use the Start menu or desktop shortcut next time. This preview has no publisher signature. Only open the original installer from the [official release](https://github.com/LordEmonad/LaserLab/releases/tag/v0.3.0-preview.6) if you trust it. Stop if your security software reports malware. The installer includes Node.js and the built interface. LaserLab opens its own window using Microsoft WebView2. The first launch installs that runtime if needed. Browser checks use Edge or download Chromium if Edge is missing.

### Windows source ZIP

Install [Node.js](https://nodejs.org/) 22.14 or a newer LTS release with npm. Double-click **LaserLab.cmd**. For browser testing, use Microsoft Edge. If Edge is unavailable, follow the Chromium step below.

## macOS

**Apple silicon and Intel · macOS 14 or later**

Open **LaserLab.dmg** in Downloads, drag **LaserLab** onto **Applications**, then open **LaserLab** from Applications. If Apple can’t verify the app, choose **Done** and open **Setup Help** inside the disk image or [the Mac guide](https://foundation.emonad.lol/laserlab/#mac). The **Open Privacy & Security** button opens System Settings on supported Macs. Only you can approve LaserLab. See [Mac first open](#mac-first-open).

Keep your Mac online for the first launch while it prepares Node.js, packages and Chromium. Once the workspace appears in LaserLab, eject the disk image. Closing the window keeps jobs running. Click the Dock icon to bring the window back. Use **⌘Q** to quit.

### Mac source ZIP

1. Open the extracted **LaserLab-main** folder in Finder. Double-click **LaserLab.app**, which Finder may show as **LaserLab** with a blue icon. Leave the app in that folder. To make a shortcut, drag it to the Dock.
2. If a folder picker opens, choose the **LaserLab-main** folder you extracted. The launcher needs the adjacent project files. Only select a copy you trust.
3. Let setup finish. The first run needs internet access and can take several minutes. LaserLab downloads and checks a private copy of Node.js, installs the locked packages and prepares Chromium for browser tests. The workspace opens in the app.
4. Click LaserLab in the Dock to bring back a closed window. When jobs finish, use **Quit LaserLab** or **⌘Q**. Double-click the app again to return to the same workspace.

### Mac first open

If you see **“LaserLab” Not Opened** and Apple says it could not verify the app, click **Done** to keep it. This preview has a local signature and no Apple Developer ID or notarization. Only proceed if you trust [the official download](https://github.com/LordEmonad/LaserLab) and know it hasn't been altered. Stop if macOS reports malware or damaged files.

1. Open **Apple menu → System Settings → Privacy & Security**.
2. Scroll down to **Security** and find the message about LaserLab.
3. Select **Open Anyway**. Confirm when asked. Your Mac may ask for your password.

If the button is missing, double-click LaserLab again, click **Done** and return to Privacy & Security. [Apple shows the button for about an hour](https://support.apple.com/guide/mac-help/mh40617/mac). A managed Mac may require help from its administrator.

Your Mac normally remembers this copy. For one-click access next time, drag the app to the Dock. Keep the original in Applications for the DMG, or in the extracted folder for the ZIP. [Apple’s guide to downloaded apps](https://support.apple.com/en-us/102445)

### Mac setup help

**Setup interrupted?** Check your connection, free space and access to the extracted folder, then choose **Try Again**. **View Log** opens a local diagnostic log. Review it for personal paths before sharing. Node stays under `~/Library/Application Support/LaserLab/Runtimes`. The launcher leaves system Node installations alone.

<details>
<summary>Optional command-line setup with your own Node.js</summary>

Install Node.js 22.14 or a newer LTS release with npm. In the extracted folder, run the following commands.

```sh
node start.mjs --setup-only
npx playwright install chromium
npm start
```

</details>

This runs a separate workspace on the Mac. For access to your existing Windows workspace, leave it running on the PC and use [LAN pairing](Pair.md) instead. Windows credential storage, Windows desktop control and PC speech voices require a Windows host. Use session credentials, environment variables or a local chat model on a Mac. Local GPU renderers have their own installation and hardware requirements.

## First launch

Both desktop installers open the workspace inside LaserLab. External links can still open your browser. The Windows source ZIP and command-line launches use a browser tab. Mac and source installs download [locked packages](Dependencies.md) and build the interface on first launch. Windows Setup already includes these files. Later launches reuse the installation. After jobs finish, use **⌘Q** on Mac, close the Windows app and confirm, or press Ctrl+C if running from a terminal.

You can try **Task studio → Replay → Load flight demo** without a provider key. The Mac launcher sets up Chromium automatically. On Windows, browser checks and replays use Microsoft Edge when available. For a Windows PC without Edge or a manual Linux installation, run `npx playwright install chromium` from the project folder after setup. Linux hosts also need the matching system libraries.

## Update an existing installation

Quit LaserLab and back up private data before an update. On Mac drag the new app to Applications and choose **Replace**. You may need to repeat the [first-open approval](#mac-first-open). On Windows rerun the installer. You can leave the previous desktop version installed until then. These desktop installations keep the workspace on disk when you replace or uninstall the app. Treat backups as private and never upload them to GitHub.

- **Mac disk image** stores data in `~/Library/Application Support/LaserLab/Desktop/Data`. Use **Finder → Go → Go to Folder** to reach it.
- **Windows installer** stores data in `%LOCALAPPDATA%\Programs\LaserLab\app\.data`. The app files and helper scripts are in the parent `app` folder.
- **Source ZIP** stores data in `.data` inside the extracted folder. Desktop installs do not automatically import it. To migrate on the same computer, stop both copies, back up both data folders and copy the contents of the old data folder into the new empty data location. Never merge two populated workspaces.

### Updating a source checkout

1. Let work finish, pause scheduled runs and stop the worker. Stop any pairing gateway with `node pair.mjs --stop`.
2. Back up the whole installation, including the hidden `.data` directory. It contains private chats, files, access material and settings. Keep it on the same host and out of Git.
3. For an unmodified clone on `main`, run `git pull --ff-only`. For ZIP installs, extract into a fresh folder, move a copy of your backed-up `.data` into that folder before first launch, and keep the old install stopped. Check saved project and renderer paths.
4. Double-click the launcher in the updated folder, check your chats and spending limits, then enable only the routines you want to resume. Never run two copies of the same workspace at once.

## Connect a model

Use **Settings → Model providers** to choose where chat runs. [Compare provider capabilities and set up a connection](Providers.md). Then choose an enabled model in the chat header. To change the starting model, use **Settings → Model defaults → New chats**.

- **Ollama or LM Studio** uses a local model server on the same computer. Start the service, select **Detect models**, choose a model, then select **Use model**. Enable **Local models only** to restrict chat model choices. Check media services separately.
- **OpenAI API or Claude API** accepts a key for the current server session, a Windows-protected key when available, or a key supplied through the server environment.
- **[Codex with ChatGPT](Providers.md#codex-with-chatgpt)** uses the official CLI on the host. Choose **Sign in with ChatGPT** or, if already signed in, **Test connection** and **Enable**. Open **ChatGPT model** under **ChatGPT via Codex** in the chat picker. Your ChatGPT plan limits apply.

### Fortytwo, the default

Get a dedicated [Fortytwo key](https://platform.fortytwo.network). Set an account or key limit there first. Keep it out of chat, history, screenshots, configuration files and Git.

1. Open **Settings** in the desktop app. Paste your key into **Fortytwo API key** and click **Save key**. It works immediately.
2. **Remember on this Mac** uses Keychain. **Remember on this PC** uses Windows account protection. Clear the checkbox to keep a new key in memory until LaserLab quits. If you replace a remembered key with a session key, LaserLab removes the saved copy.
3. Select **Test connection** to request the Fortytwo model list without sending a prompt. Local-only mode pauses hosted checks. Use **Replace key** or **Remove key** to manage the saved credential. Manage keys on the host computer, outside phone and LAN sessions.
4. Choose a [spending limit](#spending-limits) before sending a paid message. Saving the key never changes your budget.

#### Optional command-line setup

- Windows users can run **Set LaserLab Key.cmd** from the folder. It prompts without echoing, stores the key encrypted for the current Windows account and checks the model list if dependencies are installed. Stop the running server with Ctrl+C, then reopen LaserLab.
- On macOS or Linux, use a secret manager to supply `FORTYTWO_API_KEY` to the server. For an interactive Bash session, stop the existing worker and run this from the project folder. The subshell keeps the temporary key out of the parent shell.

```bash
(
  read -rs -p 'Fortytwo key: ' FORTYTWO_API_KEY || exit 1
  echo
  export FORTYTWO_API_KEY
  npm start
)
```

The environment takes priority over a saved key.

### Spending limits

New workspaces start with a **$0** lifetime limit. In **Settings → Spending and resource limits**, save a workspace limit and optionally a lower per-audit or chat-turn limit. To remove both caps, turn on **No spending limit** and click **Save limits**. Long jobs can spend all available provider credits. A running job keeps any stricter limits it started with. Fortytwo, OpenAI API and Claude API requests share the dollar budget. The app records estimates and reserves funds for pending or uncertain requests. Each provider handles its own billing. These limits do not add credit to an account.

## Optional media

For [ChatGPT Images](Providers.md#chatgpt-images), connect Codex and select **ChatGPT via Codex**. Ask for one image. The model picker has **Prefer ChatGPT Images** on by default for ChatGPT chats on this device. Review and approve each image. This uses the signed-in ChatGPT plan when the image tool is available. LaserLab never switches to another renderer automatically if it fails.

For imgnAI, open its settings and enable the catalog. To generate, enter the Katana API key and secret together. The server can keep them in memory for that session or save them with Windows protection when selected. A valid `IMGN_API_KEY` and `IMGN_API_SECRET` pair in the server environment takes priority.

Set the **imgnAI credit limit** separately from the dollar budget. Use **0** to pause paid generations. Leaving it blank removes the workspace credit ceiling. Review the image and video defaults before sending your first request. imgnAI is online even when chat uses a local model.

Local MiniMax H3 Image, H3 Video and Music 3 need separate compatible installations and model files. Choose **Keep private** before sending a local media request to skip cloud planning.

## Choose what can run

Start with **Review first** in [Permissions](Chat.md#choose-permissions). Before enabling hands-free, check every switch. Local checks and local generation are preselected. Hosted model planning can still incur a charge when rendering runs on your PC.

For [project checks](Workflows.md), start with **Isolated checks**. **Trusted project scripts** need a separate one-time approval and run with your account's file and network access. Read [the security guide](../SECURITY.md) before connecting a project.

[Private phone access](Phone.md) and [PC voice input and replies](NeuralVoice.md) are optional. The launcher does not install local speech or media models.

## Troubleshooting

- If the desktop window fails to open, quit other copies and retry. If a command-line launch opens no tab, enter `127.0.0.1:4288/lab` in a browser on the host. Unlock with the local code from `.data/workspace/access.txt`. The launcher normally signs you in with a one-use link. Keep both private.
- If a model is unavailable, check the [provider status and recovery steps](Providers.md#cost-removal-and-recovery). Session-only keys expire when the worker stops.
- The service listens only on 127.0.0.1. Set `LASERLAB_PORT` to use another port, or `LASERLAB_HEADLESS=1` to suppress browser launch. Only one worker can own a workspace.
- If dependencies are missing after changing branches, stop the worker and run `node start.mjs --setup-only`. For a clean manual reinstall and build, run `npm ci` then `npm run build`.
- Browser audit uploads are separate from chat attachments. Use a static build directory and grant access only to projects you own or are authorized to test.
- If the bundled flight demo or sample audit fails a path check, confirm the project is outside hidden and dependency directories. Static checks reject builds beneath those paths.

## Make a private source copy

Run `node release.mjs "../LaserLab review"` from the project folder with a new destination name. The command stages the files listed in `tools/release-files.json` and refuses to replace an existing directory. Workspace records, installed dependencies, model installations and CLI credentials are outside the source export. Review the files before sharing. From the copy, run `node start.mjs --setup-only` to install dependencies and build it.
