# LaserLab changes

## Unreleased

The [main branch](https://github.com/LordEmonad/LaserLab) includes the following changes since 0.2.0. [Update an existing installation](docs/Setup.md#update-an-existing-installation) before opening an old workspace.

### Fortytwo setup

- Add, test, replace or remove a Fortytwo key from Settings without restarting. The Mac app can remember it in Keychain. Windows uses the current account’s protected storage. Saving leaves spending limits unchanged.

### Projects and chat

- Stream replies and progress. A model can request several tools in one step. LaserLab runs them in order and returns each result to the matching request.
- Open or create a folder from chat, switch projects mid-conversation, inspect files and review a highlighted diff. Projects with a Prettier configuration can format proposed edits before checks.
- **Back up projects before use.** Direct folder creation, moves and deletions take effect immediately. Deleting files has no undo. [Read the permission guide](SECURITY.md#review-what-can-run).
- Use **Plan** for read-only investigation, choose a custom agent, delegate research to a subagent or track a task list. Configure project instructions, skills, slash commands, MCP servers and plugins in the [agent guide](docs/Agent-tools.md).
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
