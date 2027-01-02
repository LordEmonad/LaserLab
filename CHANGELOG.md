# LaserLab changes

## [0.3.0 preview 6](https://github.com/LordEmonad/LaserLab/releases/tag/v0.3.0-preview.6)

- An invalid search or tool proposal in an OpenCode worker can be corrected while other workers continue. Both direct and draft requests support this recovery.
- Activity shows correction attempts. Rejected batches never run. The agent can try up to two corrections under the existing permissions and spending limits. See [recovery during a run](docs/OpenCode-engine.md#recovery-during-a-run).
- Both installers still include OpenCode 2.4.3. Quit LaserLab and [update in place](docs/Setup.md#update-an-existing-installation) to keep the desktop workspace.

## [0.3.0 preview 5](https://github.com/LordEmonad/LaserLab/releases/tag/v0.3.0-preview.5)

- Both desktop installers now include [OpenCode 2.4.3](docs/OpenCode-engine.md) for Laser Blue coding. Connect a project with Web off and check the selected engine before sending. The source ZIP uses a compatible local CLI when available.
- Review a draft, grant direct edits or commands, or combine YOLO with Persistent. Swarm can delegate to parallel and nested workers. Follow their activity, steer the lead, stop the turn or undo eligible file edits.
- Persistent can recover once from an interrupted Fortytwo stream before any partial tool call is delivered to OpenCode. Unknown charges stay reserved. Commands run as you and cannot be automatically undone.
- The LaserLab engine remains available for Web, individual worker controls, background chats and additional project tools.

- Use [Chat defaults](docs/Chat.md#choose-chat-defaults) to remember Persistent and Background for eligible messages. Enable YOLO separately for each trusted project. Override a default beside the message box.
- Simple greetings stay in ordinary chat. Fortytwo agents can build an app that must work offline after setup. Requests to keep the conversation local still block delegation.
- Agent replies use an [output allowance](docs/Agent-tools.md#subagent-limits-and-permissions) based on the model, reasoning effort, task and available budget. If the provider cuts off a reply, LaserLab discards its tool calls and can retry a smaller step. Retries count toward spending limits.
- Track long requests in the agent tree. [Resume a failed job](docs/Chat.md#recover-a-failed-job) with an editable follow-up after checking prior actions.

## [0.3.0 preview 4](https://github.com/LordEmonad/LaserLab/releases/tag/v0.3.0-preview.4)

This desktop preview adds background agents, nested work and Persistent goals. The changes below cover the previews since 0.2.0. [Update an existing installation](docs/Setup.md#update-an-existing-installation) before opening an old workspace.

### Fortytwo setup

- Add, test, replace or remove a Fortytwo key from Settings without restarting. The Mac app can remember it in Keychain. Windows uses the current account’s protected storage. Saving leaves spending limits unchanged.

### Projects and chat

- Ask Fortytwo to [run parallel or nested subagents](docs/Chat.md#use-subagents-in-chat) with or without a project. Inspect the saved tree, expand tool calls, steer an agent or stop a branch. Adjust limits in **Settings → Subagents**.
- Let subagents draft changes to separate files in an editable project. The main assistant can combine those proposals into one diff for review.
- Use **Agent access** to grant immediate checked edits or commands for one message and its nested agents. Inspect file diffs and undo eligible edits after the turn. Commands run as you and have no automatic undo.
- Set a [Persistent goal](docs/Chat.md#use-yolo-and-persistent) with `/goal`, `/persistent` or **Agent access**. The lead can keep working, accept updated instructions and wait between requested checks without making model calls during the wait. Spending limits apply. Enable YOLO separately to grant checked writes and arbitrary commands for that job.
- [Run a background agent](docs/Chat.md#run-agents-in-the-background) in a new chat or ask the main assistant to launch a linked worker. Each can continue after you switch chats while the local server runs. The parent gets a report on your next eligible message and can send follow-ups to the same worker.
- Requests like “use three agents” now stay in chat and can start paid work immediately. Use `/team` to preview and confirm a separate text-only review.
- Stream replies and progress. LaserLab can run adjacent subagent requests together and keeps other tools in order.
- Open or create a folder from chat, switch projects mid-conversation, inspect files and review a highlighted diff. Projects with a Prettier configuration can format proposed edits before checks.
- **Back up projects before use.** Direct folder creation, moves and deletions take effect immediately. Deleting files has no undo. [Read the permission guide](SECURITY.md#review-what-can-run).
- Use **Plan** for read-only investigation, choose a custom agent or track a task list. Configure project instructions, skills, slash commands, MCP servers and plugins in the [agent guide](docs/Agent-tools.md).
- Search chats with **Ctrl+K**, rewind a turn, branch or compact a conversation. Choose **Queue** for a follow-up and **Steer** to redirect ongoing work.
- Hosted web search starts enabled for eligible text chats. Check **Web** in the composer or change the default in Settings.

### Creative tools and devices

- [Download the desktop preview](https://foundation.emonad.lol/laserlab/) for Mac or Windows. Both installers open the workspace inside LaserLab. Quit and replace the Mac app or rerun Windows Setup to upgrade from the first desktop preview and keep your chats. The disk image includes a first-open guide with a Privacy & Security shortcut. Windows Setup includes Node.js and creates Start menu and desktop shortcuts.

- On macOS 14 or later, double-click **LaserLab.app** in the shared ZIP. The [Mac launcher](docs/Setup.md#macos) installs its own Node.js and Chromium, opens your browser and provides a Quit button.
- Prepare media briefs, find earlier work and draft routines from the conversation. Follow jobs in Background activity and choose local renderer folders in Settings.
- Pair a Mac or phone over trusted Wi-Fi with a one-use link or QR code. [LAN pairing](docs/Pair.md) uses HTTP and runs in the background until stopped.
- Use the revised model and effort menus and phone controls. [Windows and Mac setup](docs/Setup.md) distinguishes a local installation from a paired browser.

### Distribution

- The source export includes the new agent modules, interface files and their automated tests. Packaging checks compare the export with the source tree and validate the shared Foundation and LaserLab artwork.
- GitHub Actions builds on Windows and macOS with separate browser and project checks. [Contributing](CONTRIBUTING.md) explains how to run tests locally.

## [0.2.0](https://github.com/LordEmonad/LaserLab/releases/tag/v0.2.0) · December 26, 2026

Added browser playtesting on static drafts, issue capture during play, live steering, progress updates, project handoffs, Codex project tools and ChatGPT Images with a separate approval.

## [0.1.0](https://github.com/LordEmonad/LaserLab/releases/tag/v0.1.0)

First public source release.
