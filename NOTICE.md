# Attribution and scope

The [MIT license](LICENSE) covers original LaserLab source code. This distribution uses custom interface artwork and screenshots of a demonstration workspace. The Signal trailer and its poster are promotional material by The Emonad Foundation. They are separate from the source code license. The repository includes no model weights or voice packs. Product names identify the client and compatible services. No trademark rights or endorsement are granted. Use your own branding for forks.

The Foundation reports sponsorship by Fortytwo. The project is an independent client. Trial costs are estimates, with no claim of superiority over other clients.

The following sources informed the design. Their code is not bundled or copied into the implementation.

- [OpenCode permission policy](https://github.com/anomalyco/opencode/blob/1df3dca34ca83a4894fb6c1bf90c84ebbb2cf3ac/packages/core/src/permission/policy.ts) and [worktree operations](https://github.com/anomalyco/opencode/blob/1df3dca34ca83a4894fb6c1bf90c84ebbb2cf3ac/packages/core/src/worktree/git.ts), MIT. A user selects a specific action and root.
- [Codex execution policy](https://github.com/openai/codex/blob/1c48bf80c58773e3fd012667fa450b66cd5092c0/codex-rs/core/src/exec_policy.rs), Apache 2.0. Inspect command details before approving execution.
- [Hermes manual runs](https://github.com/NousResearch/hermes-agent/blob/4f19896848cf7d09d934ec99c12f1c2e6c7de6ec/cron/extra_fire.py) and [time handling](https://github.com/NousResearch/hermes-agent/blob/4f19896848cf7d09d934ec99c12f1c2e6c7de6ec/cron/jobs_time.py), MIT. An extra manual run preserves the scheduled occurrence. The local implementation uses the host time zone and a five-minute window.

See [dependency inventory](docs/Dependencies.md). This source distribution excludes installed dependencies, compiled bundles and runtimes. Retain upstream licenses and notices when redistributing compiled software.
