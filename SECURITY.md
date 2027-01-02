# Reporting security problems

**Desktop downloads** · The preview has no Apple notarization or Windows publisher signature. Download only from the [official release](https://github.com/LordEmonad/LaserLab/releases/tag/v0.3.0-preview.4). Check the SHA-256 values there before approving a download. Stop if your system detects malware or damage. Keep launcher logs private. The app signs in to the local workspace with a one-use ticket. Keep WebView2 profile data and Mac website data private too.

**Mac launcher** · The disk image contains the app and reviewed project files. Its local signature covers the project archive. The source ZIP launcher runs files from the selected folder, including the package install and build scripts. Only choose a trusted checkout. Both verify the Node.js download against a pinned checksum for the selected CPU. The [Mac guide](docs/Setup.md#macos) links to the Privacy & Security pane. It cannot change any security preferences.

If the repository offers **Security → Report a vulnerability**, use that private channel. For a privately supplied build, contact the maintainer who shared it. If neither option is available, ask a maintainer for a private reporting channel without describing the problem publicly.

Send a minimal reproduction with dummy files, the affected version and a description of the impact. Never send keys, sign-in codes, access links, personal paths, databases, screenshots of private projects or raw traces.

## Protect the workspace

LaserLab is for one trusted user. Keep the desktop worker on loopback. Protect the entire `.data` directory, especially the reusable unlock code, provider credentials, chat history and project records. Review reports, logs and screenshots for private content before sharing them.

The [private phone gateway](docs/Phone.md) grants workspace access to permitted devices using the owner's Tailscale identity. Those devices can spend credits, approve file changes and run tools on the host. Use private Serve only. Never expose LaserLab through Funnel, public port forwarding or a general reverse proxy.

## Provider boundaries

- Check the active provider before sending a prompt, attachment or source excerpt. Start a fresh chat when changing the intended audience. [Provider setup and data flow](docs/Providers.md)
- **Local models only** restricts chat model choices. Check the model service on the host and use a downloaded model. Optional imgnAI services still use the network. Browser speech recognition can use network services too.
- Closing a tab leaves the server running. Session-only API keys can remain available to other signed-in devices until the worker stops. Set the Fortytwo key on the host in Settings. Mac desktop builds can remember it in Keychain. Windows protection for saved keys applies to the current Windows account. It does not encrypt the chat database.
- [Codex](docs/Providers.md#codex-with-chatgpt) uses the official CLI on the host and processes requests online. Eligible project excerpts, images attached to the current turn and explicitly shared playtest frames can reach ChatGPT. LaserLab controls tool requests, file writes and media approvals. Ordinary chat excludes native CLI tools, shell access and CLI web search. Only enter a one-time sign-in code on the official page opened for your own request. Keep CLI account files, sign-in URLs and codes private.
- [Draft tests](docs/Chat.md#test-a-draft-before-writing-files) execute trusted project code in isolated browser contexts. The selected model can receive measured results. Captured frames stay on the host unless you enable sharing for that turn. Masking cannot hide every sensitive detail. Inspect your project before allowing captures to leave the host.
- [Background activity](docs/Chat.md#keep-track-of-work) uses the authenticated workspace. Its optional browser notices omit names, prompts and results. The browser can still display the app name and time on a lock screen. Leave alerts off on shared devices.
- [ChatGPT Images](docs/Providers.md#chatgpt-images) enables the native image tool in an isolated generation step. **Generate with ChatGPT** sends the approved brief to OpenAI. If you select a previous PNG from this chat, that image also leaves the host, even if generated locally. Sharing is off by default for every image. **Prefer ChatGPT Images** changes the suggested destination without granting permission to share or generate.

If an API key may have leaked, revoke it at the provider and check usage. Remove or replace the key in LaserLab and any server environment that supplies it. Restart the worker after changing environment credentials. Disabling a provider in LaserLab leaves credentials intact and keeps the Codex CLI signed in.

## Review what can run

- **YOLO** lets the lead and nested work agents edit files and run commands under your account. A command can affect files anywhere your account can access, even if the prompt names a single folder. Undo only covers recorded file edits. Review the project and keep a backup.
- **Remembered access in the development build.** [Chat defaults](docs/Chat.md#choose-chat-defaults) can enable YOLO on future eligible messages for a project you explicitly trust. This survives restarts in the same workspace and browser profile. Use **Remove YOLO trust** to turn it off for future requests. Check the composer before sending, including after choosing **Review first** in the separate hands-free controls.
- **Persistent** can keep spending credits while working toward a goal. Set a spending limit before starting. Automatic retries after a truncated reply can incur additional charges. **Stop** ends the job and leaves completed work in place. Changing defaults does not stop active jobs.
- **Plan** with a trusted project before asking for edits. Direct folder creation, moves and deletions can run immediately even in **Review first**. Deletion can clear a whole project and has no undo. Keep separate backups and test on a disposable project. [Agent tools and permissions](docs/Agent-tools.md)
- Review project rules, scripts and formatter configuration. Prettier can load executable project configuration. Local MCP servers launch programs and remote MCP servers can receive tool inputs. Inspect each server, plugin and permission before enabling it.
- [LAN pairing](docs/Pair.md) runs a separate gateway over unencrypted HTTP. Only pair trusted browsers on a trusted network. Anyone with a valid session can operate the workspace. Close the gateway with `node pair.mjs --stop` when finished. Closing the terminal leaves it running.

- **Review first** is the default. [Hands-free permissions](docs/Chat.md#choose-permissions) can authorize project writes, local renders and paid requests. A restored tab can retain these choices. Select **Review first** to revoke them for new requests. Stop active work and pause unwanted routines separately.
- Connect only trusted projects. Local Git configuration and project code can execute commands. Check generated diffs, run independent tests and keep backups.
- **Trusted project scripts** run directly in the selected folder with your operating system permissions. They can read private files, write outside the project and use the network. Review the script and its dependencies before granting one run. Approval expires after five minutes. Stopping a script does not reverse changes it already made. Use **Isolated checks** for supported tests that do not need host access.
