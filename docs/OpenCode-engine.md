# OpenCode inside LaserLab

The Preview 6 installers include **OpenCode 2.4.3** on Windows x64 and on both Intel and Apple silicon Macs. LaserLab selects it automatically for eligible Laser Blue project requests. Both engines use your Fortytwo connection and credits. No OpenCode login is required.

## Choose the engine

1. Connect a project, select **Laser Blue** under Fortytwo and use the default agent. Keep subagents enabled in **Settings**. Turn off **Web**, **Plan** and **Background**.
2. Type a project request of up to 20,000 characters. Leave out attachments, included notes and private material. Each turn starts a new OpenCode session. For follow-ups, LaserLab includes up to six recent successful OpenCode exchanges from the same project chat, up to 24,000 characters. It leaves out previous tool logs and permissions.
3. Check the engine label beside the message box. Click it or open **Agent access → Coding engine** to switch. LaserLab saves this choice immediately for this project chat on this device. Check the active permissions separately, then press **Send**.

If OpenCode is unavailable or a message is ineligible, the composer uses LaserLab’s usual routing. Greetings, general questions, media requests, slash commands and separate background chats stay with LaserLab. If an OpenCode run fails after submission, LaserLab does not automatically send the request again.

Desktop builds use their own copy. In a source checkout, LaserLab checks absolute paths on `PATH`, `~/.opencode/bin` and standard Homebrew and system bin directories. On Windows it looks for `opencode.exe`. Use a trusted installation outside the project. The source ZIP does not include the CLI.

## Choose what can change

- **Draft for review** uses a temporary copy of eligible source files. Choose **Review first** in Permissions and leave direct edits, commands and YOLO off. Review-only instructions withhold write tools. For an editing request, inspect the diff and diagnostics before choosing **Apply changes**. A deletion, rename or unsupported change can block the whole draft.
- **Edit files** allows the lead and eligible workers to make checked edits directly in the project. Open an agent’s **File changes** to review its diff. Once the turn ends, use **Undo** for eligible edits. If several edits touched the same file, start with the newest.
- **Run commands** allows the lead and eligible workers to run arbitrary shell commands as you. Even with **Edit files** off, commands can change files outside the project, use the network and have effects LaserLab cannot undo. Command access alone does not create a review draft. A saved hands-free shell grant covers the lead only.
- **YOLO** grants both direct edits and commands to the lead and eligible workers. Check [saved defaults](Chat.md#choose-chat-defaults) before sending. Stopping a job or changing a default leaves completed actions in place.

## Run and monitor a job

**Swarm** asks OpenCode to divide the work among parallel workers in its first response. Set at least two levels, three agents including the lead and two concurrent calls in **Settings → Subagents**. A third level permits nested delegation. Check the tree to see which workers actually started.

**Persistent** asks the lead to review the goal in the same session after the initial result and continue unfinished work. It can stop when the goal is met, progress stalls, a blocker arises or a spending limit is reached. If Fortytwo cuts off a stream before OpenCode receives a reply, Persistent can retry that model request once per turn after checking the remaining budget and access. Unconfirmed charges stay reserved. Both modes can spend additional credits. Neither grants direct access on its own.

Expand the agent tree for assignments and tool activity. Usage covers the whole turn. While an OpenCode job runs, **Steer** sends an update to the lead. For a plain draft, wait for completion or choose **Stop**. To change grants, stop and send a fresh request. Check completed edits, command results and usage before repeating work.

Choose **LaserLab** before starting if you need **Interrupt & steer**, individual worker controls, [worker follow-up](Chat.md#follow-up-with-a-worker) or [Resume job](Chat.md#recover-a-failed-job). A finished or interrupted OpenCode session cannot be reopened.

## Recovery during a run

When a model proposes an invalid search filter, an unavailable tool or an invalid set of arguments, LaserLab withholds the entire proposed batch before any command, edit or delegation can run. The agent gets a short explanation and up to two chances to submit a corrected request. You can follow these in **Activity**. No rejected arguments are copied into the feedback.

Each correction counts toward usage. The same access and spending limits apply. If a worker cannot correct the request, its parent can continue and the other workers can finish. A lead that cannot recover reports a failure. Stop, loss of access and provider errors can still end a run. A reservation for missing provider usage is an estimate. Check the provider log to confirm charges.

## How LaserLab connects

- [Process startup](../server/openCodeProcess.ts) starts a private loopback service with a temporary profile. LaserLab checks the process identity, authentication, version and [configuration](../server/openCodeConfig.ts). The profile excludes personal OpenCode settings, project plugins, external MCP servers and built-in Web tools.
- [Drafts](../server/openCodeDraft.ts) use a [filtered snapshot](../server/openCodeSnapshot.ts) and OpenCode’s own file tools. OpenCode requires a complete project scan. The snapshot excludes hidden paths, masked files and recognized instruction files. LaserLab closes the session before checking proposed changes against the original scan and current files.
- With a direct grant, OpenCode starts in an empty folder. A private [LaserLab MCP server](../server/openCodeMcp.ts) exposes [project tools](../server/openCodeActions.ts) for filtered reads, searches and the granted actions. LaserLab checks each call against the active project, worker and permissions. It records edits by worker and refreshes project files after commands. File filters do not sandbox shell commands.
- [Session handling](../server/openCodeSession.ts) tracks parent and child sessions, pending work and worker reports. The [gateway](../server/openCodeGateway.ts) keeps the Fortytwo key in LaserLab, checks spending before each request and validates replies before forwarding them. You can see activity while waiting, but text does not stream token by token. Interrupted requests can leave usage unconfirmed.

For offline validation, run the OpenCode tests with `node --import tsx --test --test-concurrency=1 "tests/openCode*.test.ts"` after building LaserLab. Set `LASERLAB_TEST_OPENCODE=1` to exercise the installed service through authenticated chat with a simulated upstream provider. No Fortytwo key is needed for these tests.

## Windows direct editing test

A January 2, 2027 run on a disposable copy of the same 83-file BLOODCELL project used Laser Blue with YOLO, Persistent, Swarm and three levels enabled. The lead, two workers and one nested worker each changed one assigned file. The lead ran a Node syntax check and completed a second-round review. The run took 144 seconds and 30 requests, with an estimated cost of $0.0187. The first edit landed at 47 seconds. Independent evaluation passed all 28 checks, including strict TypeScript, production bundling, browser behavior and file scope.

This trial used a modified prompt authorizing direct edits and one shell command. Its eight-minute and 76-request test limits did not trigger. The trial is a functional check. The draft timings below used a different prompt and access policy.

## Historical Windows draft benchmark

On January 2, 2027, the earlier draft-only integration ran the [nested BLOODCELL task](BLOODCELL-benchmark.md#settings-display-quality-autosave-and-notifications) on a private 83-file snapshot. The trials used the same user task, Laser Blue model, reasoning effort and independent 28-check evaluator. The integration added a short instruction about the disposable draft. The harness limited outputs to 8,192 tokens and stopped at 420 seconds or 52 requests. These limits applied only to the trial.

| Client                                         | Wall time | Calls |     Estimated USD | Checks | Final answer          |
| ---------------------------------------------- | --------: | ----: | ----------------: | -----: | --------------------- |
| OpenCode 2.4.3 CLI                             |   143.2 s |    29 |           $0.0137 |  28/28 | Yes                   |
| LaserLab native with Persistent                |   297.9 s |    33 |           $0.0210 |  27/28 | Yes                   |
| LaserLab native with revised Persistent review |   420.3 s |    35 | $0.0224 confirmed |  28/28 | Stopped during review |
| LaserLab using OpenCode 2.4.3                  |   174.6 s |    37 |           $0.0213 |  28/28 | Yes                   |

The integrated run started two direct workers at 21.6 seconds and a nested worker at 35.6 seconds. Its first successful edit was recorded at 42.9 seconds. Each of the four participants edited one assigned file. The last worker finished at 112.8 seconds and the lead at 169.6 seconds. LaserLab then checked the proposal. The measurement includes applying the draft to a disposable benchmark copy. Independent grading happened afterward and included a live WebGL simulation, strict TypeScript, production bundling and notification timing.

These are individual runs of earlier builds. Neither OpenCode trial used Persistent. The figures do not measure current direct edits, commands, steering or Persistent, establish macOS behavior or isolate the cost of integration.
