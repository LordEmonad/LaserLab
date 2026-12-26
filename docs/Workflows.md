# Working in LaserLab

## From a request to a playable copy

1. Open a fresh chat with a [model that supports tools](Providers.md). Attach a trusted local folder using **Open folder**. Start with a folder containing `index.html`. Open **Project map & notes** to see eligible sources, masked files and images. A folder connection can send eligible filenames and requested text excerpts. Codex can inspect an image attached to the current message. [ChatGPT Images](Providers.md#chatgpt-images) requires separate approval to send a reference. Do not connect a folder containing sensitive information.
2. To duplicate without credits, enter a new folder name, choose **Create test copy**, review the file counts, and confirm. To combine changes with duplication, ask for a separate playable version in chat. Review the proposed copy, diff and checks before confirming. LaserLab creates a new subfolder and leaves existing files intact.
3. **Chat in copy** starts a fresh conversation with that folder. Regular code changes have a byte-checked undo. A test copy is an independent folder. Remove it yourself when finished. No automatic cleanup removes copies or worktrees.
4. In chat, **Start preview** opens a local snapshot alongside the conversation. For pending edits, **Play draft** opens separate snapshots of the original and draft. **Point out an issue** lets you mark a spot and prepare a message. Check browser errors and any screenshot before sending. Snapshots use separate loopback ports for 15 minutes. Choose **Refresh from disk** to see saved changes. Relative paths work best. External services, account features, analytics, unsupported file formats and some requests may be unavailable. Content security policy limits browser requests. Only run code you trust. Copying a client does not set up a backend.
5. Browser sources, selected static assets and fonts are included within size limits. Certain token literals and authorization headers are scrubbed. Masked originals are read-only to the model. Other sensitive files are skipped. Test copies are limited to 128 MiB or the smaller workspace cap. Check filenames and missing assets before relying on a preview.

Expand the status row on any new reply. The elapsed clock runs during silent provider waits. Processing update counts are stream events, not token counts. Private model reasoning and the internal steps of hosted search are unavailable. The ledger separates estimated spend and amounts reserved for unfinished requests. Stopping a stream may leave an uncertain charge. Check provider usage before manually retrying.

Use [Draft handoff](Chat.md#pick-up-a-project) to prepare a local summary of recent outcomes. Notes stay local until selected or pinned. Check the model destination before sharing. Replies can quote context into history. Start a new chat for unrelated work.

For a repeatable interaction, ask the model to [test a draft](Chat.md#test-a-draft-before-writing-files). Results show desktop and phone evidence by version. For work that continues while you switch conversations, use [Background activity](Chat.md#keep-track-of-work) to return to a running check, audit or routine.

## Code and review

**Task studio → Branches** requires Git in the standard installation location and a trusted main checkout with a commit. Local Git configuration can run code. A task gets a separate worktree at the committed revision under LaserLab Worktrees in your home folder. Local changes in the original are excluded. Import issue JSON into the task brief if useful. Review untrusted text before sending.

Use **Chat on branch** to draft and apply changes. Return to the task, refresh, select edits, name a checkpoint and review the cumulative diff. Commits are attributed to LaserLab locally. Merge requires a separate confirmation and a clean, unchanged original branch. Resolve deleted files, staged edits, unsupported files or diverged branches in Git. **Draft PR** downloads Markdown locally. It never posts to a remote.

**Checks** validates the filtered snapshot hash at dispatch. The built-in option scans source and runs supported JS/TS tests in an isolated QuickJS worker. In isolated mode, npm test, build, lint, typecheck, Go tests and Python unittest require a supported local Docker image and an engine enforcing seccomp and resource limits. Dependencies and network access are excluded. A skipped check provides no verification. Console output is untrusted and saved locally. Review exported records before sharing.

**Trusted project scripts** in **Task studio → Checks** can run the root package's test, build, lint or typecheck script directly with Node. Read the command and trust the full project and its dependencies before approving. Scripts run as you and can write files, access the network and start other processes. A single approval is bound to the script and source, expires in five minutes and is consumed before dispatch. Stop can end running processes. Changes already written can remain. Chat, routines and automatic retries cannot grant approval.

For conversational edits, [enable hands-free on one folder](Chat.md#choose-permissions) to apply checked changes and verify the saved files. Use Undo to restore the original if those files still match the applied version.

## Replay

Run `node tools/build-demo.mjs` to rebuild both Relay fixtures. The demo runs four right arrow presses. The original checks an unreachable slot. The candidate recognizes docking at the final slot. Scrub matching frames and switch passes. The assertions use exact trimmed text from one matching DOM element. For your game, build two static folders independently, expose a stable state label, choose a viewport and seed, then enter up to 32 actions. Inputs advance the virtual clock 32 ms. A wait advances it by the specified milliseconds. Results can be inconclusive for animations, external dependencies and games using other sources of randomness. Only the chosen state and captured frames are compared.

## Routines

Schedule a one-time, hourly, daily, weekday or weekly run using the server's local clock. Choose up to 100 scheduled occurrences. Run local checks on the current filtered source, repeat saved replay inputs or authorize a model prompt. Prompt runs use fresh conversations. Paid APIs require a per-run cap and available workspace budget. Local models need a running model server. Codex uses your ChatGPT account limits. If you enable **Local models only**, choose Ollama or LM Studio for scheduled prompts and model reviews. Review **History** to open the chat. Generated changes still require human approval. No routine is enabled by installation.

Try “Run local checks every weekday at 9 and summarize failures”. Choose a project and review the schedule. If you opt into a failure summary, select a model and authorize the review. For a paid API, choose a per-review limit. Only failure counts and diagnostic categories are included. An inconclusive run without failed checks does not trigger a summary. Look for missed or interrupted runs at the top of Task studio. Review them before choosing Run now or a new time.

The local server must be running. A closed tab is fine. Runs more than five minutes late or already in progress are skipped. Time zone changes require review. **Run now** is extra. **Pause** affects future runs. **Stop** in History cancels current work. Failed jobs pause the routine. Interrupted jobs are preserved without automatic retries. Manual retries for standalone jobs are capped at two. Check any spending hold before retrying a paid job.

For a Codex prompt with a folder, choose **ChatGPT via Codex**, attach a trusted project and review the scheduled request. LaserLab controls project access and saves proposed changes for review. The Codex CLI on the host needs an active ChatGPT sign-in. **Local models only** blocks these requests.

## Scope of integrations

Issue import and PR Markdown are local. Existing browser audits include axe accessibility findings. Routines replace the need for a separate scheduling daemon for supported actions. External agent tool servers, Hermes account connections, arbitrary host terminals, automatic Git pushes, remote notifications and scheduled source edits are outside this preview.
