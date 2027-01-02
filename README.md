<p align="center"><img src="public/mark.svg" width="68" alt=""></p>

<h1 align="center">LaserLab</h1>

<p align="center">
  <strong>Build a project in chat. Play the draft. Point at what needs fixing.</strong><br>
  A coding agent and creative studio that runs on your computer.
</p>

<p align="center">
  <a href="https://foundation.emonad.lol/laserlab/"><img src="docs/download.svg" width="266" alt="Download LaserLab for Mac and Windows"></a><br>
  <strong>Mac and Windows desktop preview</strong> · OpenCode 2.4.3 included<br>
  <a href="https://foundation.emonad.lol/laserlab/#mac">Mac first-open help</a> &nbsp;·&nbsp;
  <a href="https://foundation.emonad.lol/laserlab/#windows">Windows setup</a> &nbsp;·&nbsp;
  <a href="https://github.com/LordEmonad/LaserLab/archive/refs/heads/main.zip">Source ZIP</a>
</p>
<p align="center">
  <a href="docs/Setup.md#update-an-existing-installation">Update</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">What changed</a> &nbsp;·&nbsp;
  <a href="https://raw.githubusercontent.com/LordEmonad/LaserLab/main/docs/signal.mp4">Watch Signal (1:44)</a>
</p>

> Why does the ship reach the last tile but never dock? Trace the arrow keys and plan a fix.

Open a project in **Plan** mode to investigate. Switch back to editing to request a patch. On supported web projects, you can play the draft at desktop and phone sizes, mark the frame where something went wrong and inspect the diff before applying it.

<p align="center">
  <a href="docs/chat.png"><img src="docs/chat.png" width="74%" alt="LaserLab on desktop with the Relay project open and Plan selected"></a>
  <a href="docs/phone.png"><img src="docs/phone.png" width="22%" alt="The same unsent Relay question in the phone layout"></a>
</p>

[Try the demo](#try-a-replay-without-an-api-key) · [Connect a model](#choose-a-model) · [Agent tools](docs/Agent-tools.md) · [Make media](#make-media-in-chat) · [Pair a device](docs/Pair.md)

## Quick start

**Desktop preview 6 includes [OpenCode](docs/OpenCode-engine.md).** A worker can now correct a rejected search or tool request while the others keep working.

Add your Fortytwo key in **Settings** and check your spending limits. Connect a folder, select **Laser Blue** and turn **Web** off. Type a coding request and check the engine label next to the composer. No separate OpenCode account or installation is required.

Start with a draft and review the diff. For trusted projects, **Agent access** lets you authorize edits or commands, enable **Swarm** for parallel work and turn on **Persistent** for follow-through. **YOLO** grants edits and arbitrary commands as your user. Commands can affect files outside the project. [Review permissions and costs](docs/Chat.md#choose-chat-defaults) before using it.

Choose your computer on the [download page](https://foundation.emonad.lol/laserlab/). The setup guide opens while the file downloads. The preview has no Apple notarization or Windows publisher signature. Check that you trust the original [release](https://github.com/LordEmonad/LaserLab/releases/tag/v0.3.0-preview.6) before opening it.

| Where you want to work | How to start |
| --- | --- |
| **Mac · macOS 14 or later** | Open **LaserLab.dmg**, drag LaserLab into Applications, then open it there. If Apple can’t verify the app, click **Done** and open **Setup Help** on the disk image for the Privacy & Security button. |
| **Windows 10 or 11 · x64** | Run **LaserLab-Setup.exe** and choose **Install**, then **Finish**. Use the desktop shortcut next time. |
| **Mac or phone using your PC** | Leave LaserLab running on Windows. Start **LaserLab Pair.cmd** and open the one-time link on a trusted network. [Pairing guide](docs/Pair.md) |

Both installers open the workspace in a dedicated LaserLab window. **Updating an existing desktop install?** Quit LaserLab. On Mac choose **Replace** when you drag the app into Applications. On Windows rerun Setup. Both keep your desktop workspace. The [source ZIP](1%20-%20Start%20Here.txt) uses separate storage. [Update and data locations](docs/Setup.md#update-an-existing-installation)

> [!IMPORTANT]
> **Development build.** Start with a copy of a trusted project. Code proposals use a reviewable draft by default. Direct folder creation, moves and deletions take effect immediately, even in **Review first**. Deletions have no undo. [Permissions and backups](SECURITY.md#review-what-can-run)

## Try a replay without an API key

1. Open **Task studio → Replay**. Choose **Load flight demo**, then **Run replay**.
2. Move the slider to step 4. Both ships reach the last tile. The original still says **In flight**. The corrected version says **Docked**.
3. Choose **View pass 2** to check the second run. Open **History** to revisit the evidence.

[![Replay shows the same fourth arrow press in the original and candidate. Only the candidate docks.](docs/replay.png)](docs/replay.png)

The demo compares two bundled versions of Relay. [The original](tests/fixtures/orbit-before/index.html) waits for position 5, but the last tile is position 4. [The candidate](tests/fixtures/orbit-after/index.html) checks for 4. You can run this comparison independently of chat.

## Choose a model

For Fortytwo, open **Settings**, paste your key into **Fortytwo API key** and choose **Save key**. Keep **Remember** checked to store it in Mac Keychain or under your Windows account. Choose **Test connection** to check the model list. For other providers, open **Manage providers**. Choose an enabled model in chat, then check **Model diagnostics** for its tools. New workspaces have a **$0 spending limit**. Review provider pricing and set a limit before sending paid requests.

| Connection | What to use it for |
| --- | --- |
| **Fortytwo** | Laser Blue is the default. Use project tools, compare models, search the web or ask an [agent team](docs/Team.md) for a second opinion. |
| **Ollama or LM Studio** | Use a model served on your computer. **Local models only** limits chat choices. Check media and network tools separately. |
| **ChatGPT via Codex** | Sign in with the host’s Codex CLI. [Connect ChatGPT](docs/Providers.md#codex-with-chatgpt) and check your plan for image generation. |
| **OpenAI API or Claude API** | Connect a provider key. Check model capabilities, billing and where your prompts go in the [provider guide](docs/Providers.md). |

The workspace lives on your computer. Hosted models and online tools receive the data needed for the request. Check **Web** before sending, since hosted search starts enabled for eligible text chats. [Privacy and credentials](SECURITY.md)

## Work on a project

- **Investigate.** Choose **Open folder**, inspect **Project map & notes**, then turn on **Plan**. Mention an eligible file with `@file` to focus the investigation.
- **Delegate in chat.** Ask Fortytwo to “use two subagents in parallel” with or without a project. Open the [subagent tree](docs/Chat.md#use-subagents-in-chat) to inspect their work. Calls can start immediately. Use `/team` for a text review with a cost preview.
- **Run a background agent.** [Ask for a linked worker](docs/Chat.md#run-agents-in-the-background) or use **Agent access → Run in background** for an independent chat. Keep LaserLab running. Optional **Edit files** and **Run commands** apply to one message and its nested agents. Edits are immediate. Commands run as you, can affect files outside the project and have no LaserLab undo.
- **Set a [Persistent goal](docs/Chat.md#use-yolo-and-persistent).** Type `/goal` followed by your request. Check progress and command outcomes in the agent tree. Spending limits apply. For trusted projects, **Agent access → YOLO** grants immediate edits and commands for that job.
- **Change direction.** Choose **Steer** to adjust active work or **Queue** to send the next message after the current reply. Use **Ctrl+K** to find a conversation. Branch, rewind or compact a long chat.
- **Test a draft.** Ask for a specific interaction and expected result. Use [Test draft](docs/Chat.md#test-a-draft-before-writing-files) to collect browser findings. In **Play draft**, choose **Point out an issue** to mark a frame. Review the diff, skipped checks and any sharing options.
- **Extend the agent.** Add project rules, skills, slash commands, MCP servers and plugin tools. Check what each can access in the [agent guide](docs/Agent-tools.md). Use [routines](docs/Workflows.md#routines) for recurring checks.

## Make media in chat

> Make a poster for Relay. One silver ship, five blue docking bays, a green light in the last bay. Leave room for the title.

Set the image and video destinations under **Settings → Model defaults**. Review the brief, references, renderer and cost. Then try “Make a five-second shot of the ship arriving at the green light.” A hosted model can charge for planning even when rendering happens locally.

[ChatGPT Images](docs/Providers.md#chatgpt-images) and imgnAI require their respective accounts. Local H3 Image, H3 Video, Music 3 and [neural voice](docs/NeuralVoice.md) require separate installations. See [media setup](docs/Setup.md#optional-media) before downloading models.

## Continue on another screen

[LAN pairing](docs/Pair.md) gives a trusted browser access to the running workspace. The link expires in five minutes. A signed-in browser can use tools and spend credits. LAN traffic uses unencrypted HTTP. Run `node pair.mjs --stop` when finished. For private HTTPS access through Tailscale, follow the [phone guide](docs/Phone.md).

## Watch Signal

[![Play Signal, the LaserLab trailer](docs/signal.jpg)](https://raw.githubusercontent.com/LordEmonad/LaserLab/main/docs/signal.mp4)

[Signal · 1:44 · MP4](docs/signal.mp4) · The trailer is included in the source ZIP.

## Build and contribute

```sh
npm ci
npm run build
npm test
```

Build before testing so browser tests can run. See [contributing](CONTRIBUTING.md) for browser setup, the code map and test fixtures. [Windows and macOS checks](https://github.com/LordEmonad/LaserLab/actions/workflows/ci.yml) run on pushes and pull requests. Report sensitive problems [privately](SECURITY.md).

---

<a href="https://foundation.emonad.lol/#laserlab"><img src="public/foundation.webp" width="35" align="left" alt=""></a>
Built by **[The Emonad Foundation](https://foundation.emonad.lol/#laserlab)**. Fortytwo sponsors the creator.<br>
[MIT license](LICENSE) · [Notices](NOTICE.md) · [Dependency licenses](docs/Dependencies.md)
