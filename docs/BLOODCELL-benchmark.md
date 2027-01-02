# BLOODCELL on Laser Blue

January 2, 2027 · Windows · OpenCode v2.4.3 and local LaserLab development builds

Two small coding tasks tested how each client divides real work, edits a shared project and hands the result back. OpenCode finished both first attempts sooner. LaserLab's workers overlapped the lead's work, including an actual third level of delegation. The remaining cost was visible in the number and length of requests during planning, implementation and review. These trials cannot establish overall parity.

## Results

Times are seconds. The first edit is the first observed change to a target file. Total time includes final answers and any Persistent review. Calls include every level of the tree. Cost is an estimate in USD.

### Export live simulation history

The lead integrated a keyboard-accessible action while two workers wrote a serializer and a download helper. The unchanged copy passed 6 of 19 checks.

| Run                                 | First edit | Total | Calls |    Cost | Checks |
| ----------------------------------- | ---------: | ----: | ----: | ------: | -----: |
| OpenCode v2.4.3                     |       41.7 | 148.8 |    18 | $0.0153 |  19/19 |
| LaserLab `47ed4ef`                  |       91.5 | 171.8 |    33 | $0.0320 |  19/19 |
| LaserLab with batch and retry fixes |       42.8 | 194.5 |    27 | $0.0191 |  19/19 |
| LaserLab with launch reads          |       64.5 | 224.0 |    23 | $0.0208 |  19/19 |

The original build sent an extra research worker, rejected batched waits and made the lead regenerate a staged edit. The next build launched exactly two workers and reused the staged edit once the imports existed. The last run combined the launch with two reads. One worker revised its helper and finished at 176.8 seconds. Fewer calls did not guarantee an earlier finish.

The evaluator checked the scope of changes, strict TypeScript, a production build and a running WebGL simulation in Chromium. It compared downloaded bytes to the live simulation after mouse and keyboard activation, tested frozen input, duplicate points, nonfinite numbers and line endings, and verified cleanup even when clicking the temporary link threw.

### Settings, display quality, autosave and notifications

Two workers handled settings and persistence. The settings worker delegated display quality one level deeper. The lead owned notifications. The unchanged copy passed 13 of 28 checks.

| Run                                   | First edit | Total | Calls |    Cost | Checks |
| ------------------------------------- | ---------: | ----: | ----: | ------: | -----: |
| OpenCode v2.4.3                       |       47.2 | 143.2 |    29 | $0.0137 |  28/28 |
| LaserLab with Persistent              |       41.7 | 297.9 |    33 | $0.0210 |  27/28 |
| LaserLab rerun, stopped during review |       68.7 | 420.3 |    35 | $0.0224 |  28/28 |

OpenCode's tool trace had two direct delegations and one delegation by a child. In the first LaserLab run, both direct workers started at 19.8 seconds, the nested worker started at 34.9 seconds and all three were done by 134.1 seconds. All four contributors edited their own files. The lead reached its first checkpoint at 233.2 seconds. Persistent review added 64.8 seconds. OpenCode had no mandatory equivalent pass.

The evaluator checked defensive copies, section merging, screen-size fallbacks, storage operations under quota and removal errors, and notification behavior alongside the build and browser checks. The first LaserLab solution missed a notification already marked `.is-out` by another component. Its own timer-driven transition worked in a supplementary check. A separate one-line correction to consult the existing class passed 28/28. The original score above excludes that manual correction.

The next run began on a fresh copy. The settings worker submitted two edits without a filename. LaserLab rejected both before writing. The worker supplied a complete correction after the first error, then read back its work after the second. It finished at 296.4 seconds. The lead reached its checkpoint at 346.2 seconds, leaving 74.1 seconds for Persistent review. The clock stopped the trial during that review at seven minutes. All 28 checks passed on disk, including the exiting notification case. The job did **not** deliver a final answer. Its cost and time in flight cover only the 34 requests with confirmed usage. One last request was interrupted. The updated local tool instructions also tell workers to repeat the filename inside each edit. That final wording change was tested locally and has no paid timing result.

## Method and limits

- Both clients received the same prompt for each task and fresh copies of the same frozen, in-progress BLOODCELL project. The snapshot contained 83 UTF-8 files. No benchmark edits went to the live project. Its independent job continued during the experiment.
- Runs were serial and used the real streamed `fortytwo/laser-blue` model with reasoning effort `none`. Each client used its own system instructions and native tools for reading, searching, delegation and editing. The model had no shell or web tools. A separate evaluator checked each result. These tasks do not measure unrestricted YOLO behavior.
- The benchmark limited each call to 8,192 output tokens and each trial to 52 requests and either 450 seconds for CSV or 420 seconds for nested work. These are test controls. OpenCode had `experimental.subagent_depth` set to 3. LaserLab used Swarm with depth 3, eight agents including the lead and parallelism 3. Only the nested LaserLab trials enabled Persistent.
- LaserLab ran through its local chat API with a separate database. OpenCode used a fresh CLI profile through a loopback gateway. Timing ran from sending the chat request or spawning the CLI to the terminal job state or process exit. File polling ran every 100 ms. Grading time is excluded.
- Estimates use reported usage at $0.225 per million uncached input tokens, $0.004 per million cached input tokens and $0.90 per million output tokens. They exclude the live job. Concurrent streams overlap. On the original CSV comparison, LaserLab had at least one request in flight for 166.9 of 171.8 seconds. OpenCode had one in flight for 145.7 of 148.8 seconds. On the nested rerun that figure was 410.7 of 420.3 seconds. Time with an outstanding request includes model generation and network time. LaserLab also determines which requests to make and how much work each needs.
- These are individual observations across changing builds. Provider load, caching, model choices and client startup vary. The source, task prompts, checkers and per-run observations are kept together in a private local checkpoint. The snapshot SHA-256 is `62b1437148d1dbad244ab75d4f4aa7f9332d473a82f1aa05c9ad48dec16c0304` over the JSON object of sorted relative paths and their UTF-8 contents.

## Source audit

The reference source was [OpenCode v2.4.3](https://github.com/anomalyco/opencode/tree/4e517ca4987fd57daffef1b47dd16c31c165b114). The comparisons below describe the checked paths in these builds.

| Area                 | OpenCode                                                                                                                                                                                                                                                                                                      | LaserLab in this checkout                                                                                                                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delegation           | [Child sessions](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/core/src/tool/plugin/subagent.ts#L111-L188) use a [configurable limit](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/core/src/session/subagent-depth.ts#L14-L20) that defaults to one child generation.              | [Job workers](../server/agentRuns.ts) can run while the lead edits. A lead can receive individual reports, address an active worker or follow up on a completed assignment. Ordinary synchronous tasks can still block.                                                   |
| Reports and recovery | [Report delivery](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/core/src/session/execution/subagent-report.ts#L75-L128) and [restart handling](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/core/src/session/execution/restart.ts#L391-L420) support durable delivery to a parent. | [Resume job](Chat.md#use-yolo-and-persistent) prepares a new request in the same chat, project and model. A user can include limited results from completed direct workers. It requires new permissions and an explicit send. There is no automatic replay after restart. |
| Long jobs            | [Compaction](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/core/src/session/compaction.ts#L1175-L1216) accounts for model context.                                                                                                                                                               | [Job context](../server/jobContext.ts) keeps steering instructions through compaction. [Large reports](../server/agentSessions.ts) retain bounded evidence of command outcomes, edit problems and applied paths.                                                          |
| Shell                | [Retained output](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/core/src/shell.ts#L900-L957) and [interactive job handling](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/core/src/tool/plugin/shell.ts#L501-L564) allow foreground work to move into the background.               | [Command execution](../server/agentTools.ts) retains recent output. Default timeout is 60 seconds and the explicitly requested maximum is now 600 seconds. Expiry terminates the command. Background agents and detached shell processes have different lifetimes.        |
| Editing              | [Edit diagnostics](https://github.com/anomalyco/opencode/blob/v2.4.3/packages/core/src/tool/plugin/edit.ts#L164-L230) offer context for near matches.                                                                                                                                                         | [Workspace edits](../server/agentWorkspace.ts) require unambiguous matches. Failed batches can be corrected or rechecked once dependencies arrive.                                                                                                                        |

Separate local regression tests exercise live steering, nested sibling isolation, same-file conflicts and undo, interrupted jobs, output clipping, cancellation, privacy checks and the desktop and touch interfaces. These tests use controlled responses. The paid trials above used the real provider. No macOS desktop run was performed for this comparison.
