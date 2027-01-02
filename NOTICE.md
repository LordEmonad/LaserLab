# Attribution and scope

The [MIT license](LICENSE) covers original LaserLab source code. This distribution uses custom interface artwork and screenshots of a demonstration workspace. The Signal trailer and its poster are promotional material by The Emonad Foundation. They are separate from the source code license. The repository includes no model weights or voice packs. Product names identify the client and compatible services. No trademark rights or endorsement are granted. Use your own branding for forks.

The Foundation reports sponsorship by Fortytwo. The project is an independent client. Trial costs are estimates, with no claim of superiority over other clients.

The Windows installer and Mac disk image include the standalone [OpenCode 2.4.3 CLI](https://github.com/anomalyco/opencode/releases/tag/v2.4.3) by the OpenCode contributors, distributed under its [MIT license](tools/desktop/OpenCode-LICENSE.txt). The installer includes a copy of that notice. The source ZIP does not include the CLI.

The following sources also informed the design of LaserLab's own tools.

- [OpenCode permission policy](https://github.com/anomalyco/opencode/blob/1df3dca34ca83a4894fb6c1bf90c84ebbb2cf3ac/packages/core/src/permission/policy.ts) and [worktree operations](https://github.com/anomalyco/opencode/blob/1df3dca34ca83a4894fb6c1bf90c84ebbb2cf3ac/packages/core/src/worktree/git.ts), MIT. A user selects a specific action and root.
- [Codex execution policy](https://github.com/openai/codex/blob/1c48bf80c58773e3fd012667fa450b66cd5092c0/codex-rs/core/src/exec_policy.rs), Apache 2.0. Inspect command details before approving execution.
- [Hermes manual runs](https://github.com/NousResearch/hermes-agent/blob/4f19896848cf7d09d934ec99c12f1c2e6c7de6ec/cron/extra_fire.py) and [time handling](https://github.com/NousResearch/hermes-agent/blob/4f19896848cf7d09d934ec99c12f1c2e6c7de6ec/cron/jobs_time.py), MIT. An extra manual run preserves the scheduled occurrence. The local implementation uses the host time zone and a five-minute window.

The ZIP includes a locally signed Mac launcher built from [Swift source](tools/macos/Launcher.swift). The Mac app downloads [Node.js](https://nodejs.org/en/download/archive/v22.24.0) and Playwright’s Chromium build on first launch. Windows Setup includes the Node.js binary and its license under `runtime`, and installs npm dependencies with their license files. The Windows app includes the Microsoft WebView2 bindings, loader and Evergreen bootstrapper. See `WebView2-LICENSE.txt` and `WebView2-NOTICE.txt` in the installation folder. See the [dependency inventory](docs/Dependencies.md). Retain upstream licenses and notices when redistributing compiled software.
