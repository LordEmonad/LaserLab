# Local setup

Install [Node.js](https://nodejs.org/) 22.14 or a newer LTS release with npm. Extract or clone the project into a writable folder outside hidden directories and `node_modules`. Check the installed versions and start LaserLab from that folder.

```sh
node --version
npm --version
npm start
```

On Windows you can also double-click **LaserLab.cmd**. The first launch downloads [locked packages](Dependencies.md), builds the client and opens your local workspace. Keep the terminal open. Later launches reuse up-to-date files. To install and build without starting the worker, use `node start.mjs --setup-only`.

You can try **Task studio → Replay → Load flight demo** without a provider key. Browser checks and replays use Microsoft Edge on Windows when available. Otherwise run `npx playwright install chromium` from the project folder after setup. Linux hosts also need the matching system libraries.

## Connect a model

Use **Settings → Model providers** to choose where chat runs. [Compare provider capabilities and set up a connection](Providers.md). Then choose an enabled model in the chat header. To change the starting model, use **Settings → Model defaults → New chats**.

- **Ollama or LM Studio** uses a local model server on the same computer. Start the service, select **Detect models**, choose a model, then select **Use model**. Enable **Local models only** to restrict chat model choices. Check media services separately.
- **OpenAI API or Claude API** accepts a key for the current server session, a Windows-protected key when available, or a key supplied through the server environment.
- **[Codex with ChatGPT](Providers.md#codex-with-chatgpt)** uses the official CLI on the host. Choose **Sign in with ChatGPT** or, if already signed in, **Test connection** and **Enable**. Open **ChatGPT model** under **ChatGPT via Codex** in the chat picker. Your ChatGPT plan limits apply.

### Fortytwo, the default

Get a dedicated [Fortytwo key](https://platform.fortytwo.network). Set an account or key limit there first. Keep it out of chat, history, screenshots, configuration files and Git.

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

New workspaces start with a **$0** lifetime limit. In **Settings → Spending and resource limits**, save a workspace limit and optionally a lower per-audit or chat-turn limit. Fortytwo, OpenAI API and Claude API requests share the dollar budget. The app records estimates and reserves funds for pending or uncertain requests. Each provider handles its own billing. These limits do not add credit to an account.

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

- If no tab opens, enter `127.0.0.1:4288/lab` in a browser on the host. Unlock with the local code from `.data/workspace/access.txt`. The launcher normally signs you in with a one-use link. Keep both private.
- If a model is unavailable, check the [provider status and recovery steps](Providers.md#cost-removal-and-recovery). Session-only keys expire when the worker stops.
- The service listens only on 127.0.0.1. Set `LASERLAB_PORT` to use another port, or `LASERLAB_HEADLESS=1` to suppress browser launch. Only one worker can own a workspace.
- If dependencies are missing after changing branches, stop the worker and run `node start.mjs --setup-only`. For a clean manual reinstall and build, run `npm ci` then `npm run build`.
- Browser audit uploads are separate from chat attachments. Use a static build directory and grant access only to projects you own or are authorized to test.
- If the bundled flight demo or sample audit fails a path check, confirm the project is outside hidden and dependency directories. Static checks reject builds beneath those paths.

## Make a private source copy

Run `node release.mjs "../LaserLab review"` from the project folder with a new destination name. The command stages the files listed in `tools/release-files.json` and refuses to replace an existing directory. Workspace records, installed dependencies, model installations and CLI credentials are outside the source export. Review the files before sharing. From the copy, run `node start.mjs --setup-only` to install dependencies and build it.
