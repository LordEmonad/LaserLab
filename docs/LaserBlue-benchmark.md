# Laser Blue swarm benchmark

This Windows run compares LaserLab with OpenCode v2.4.3 on one small TypeScript project. The practical question was whether a lead and two workers could each implement a file, work concurrently, and finish a correct integration when the user allows edits but forbids shell commands.

## Results

Each row is a single live Fortytwo trial in execution order. Times are seconds. **First edit** measures the first observed change to any assigned file. **Total** includes planning, tool use, worker reports and the final response. Each completed trial passed strict TypeScript checks and stayed within the three-file scope.

| Prompt   | Runner                       | First edit |           Total | Calls | Checks | Estimated USD |
| -------- | ---------------------------- | ---------: | --------------: | ----: | -----: | ------------: |
| Original | LaserLab `0a09042`           |       None | 240.3 (stopped) |    30 |   3/17 |     0.013746* |
| Original | OpenCode                     |       33.2 |            89.9 |    19 |  17/17 |      0.006384 |
| Original | LaserLab, first fix          |       21.7 |           112.8 |    20 |  17/17 |      0.006617 |
| Reworded | LaserLab `0a09042`           |       36.3 |           150.9 |    24 |  17/17 |      0.007375 |
| Reworded | LaserLab, second fix         |       59.4 |            89.0 |    18 |  17/17 |      0.006560 |
| Reworded | OpenCode                     |       32.0 |            55.2 |    15 |  17/17 |      0.004379 |
| Original | LaserLab, reporting fix      |       53.3 |           102.1 |    16 |  17/17 |      0.005823 |
| Original | LaserLab, latest local build |       27.1 |            87.4 |    15 |  17/17 |      0.006228 |

\* The original LaserLab run never wrote a file. Its three passing checks were already satisfied by the starter. One interrupted request lacked usage and is excluded from the estimate. All estimates use the recorded usage and the LaserLab rate snapshot of $0.225 per million uncached input tokens, $0.004 cached and $0.90 output. Actual billing can differ.

## What changed

- **Permission handling.** The original request included “No shell commands” and a numeric invariant, “counters never reset”. The old classifier treated these as restrictions on all edits. The reworded prompt used “Use the editor tools exclusively” and “counters are monotonic” with identical tool permissions. That restored edits even on the old build. The first fix separates explicit edit permission from a standalone command ban and preserves review and privacy constraints. A contradictory edit grant now stops a job before it spends credits.
- **Coordination.** In the first successful LaserLab run the lead wrote its own file while both workers ran. Their reports arrived separately at 43.8 and 57.3 seconds. A combined read and wait failed and had to be repeated. The second fix accepts one worker wait alongside local reads and asks agents to avoid redundant rewrites and long reports.
- **Bounded jobs.** One old-build worker made its edit on the reworded trial but spent its eighth and final request searching again. It failed to report back. The reporting fix included a reminder to reserve time for reporting near the end of a bounded run. Persistent mode has no new request limit.
- **Missing paths.** In a separate live project the model sometimes omitted the file path from a complete edit. The latest build lets the same worker provide the path on its next edit. Scripted tests exercise the repair, including cancellation on steering and conflicts with other workers. The last paid run used the new tool schema but never needed the fallback.

## Where the time went

On the reporting-fix run, both workers completed in four calls each, the lead made its own edit, and the combined read and wait succeeded. LaserLab used three fewer calls than OpenCode on the original prompt but finished 12.1 seconds later. The first model response took 34.4 seconds versus 11.6 seconds for OpenCode. LaserLab dispatched work within 0.1 seconds of receiving that response. Its final reply took another 21.9 seconds.

For 101.9 of 102.1 seconds, LaserLab had at least one model request in flight. OpenCode logged 87.4 of 89.9 seconds. This merges overlapping intervals and includes network and stream processing. Client prompts, token counts and decisions about how many turns to take also affect these timings. The measurements cannot attribute the whole difference to the provider.

On the latest local build the initial response took 13.1 seconds. The two workers started less than 0.1 seconds later, each made one edit, and completed at 40.7 and 69.9 seconds. The lead also edited its file while both ran. All three completed without recorded tool errors. The overall 87.4 seconds was close to OpenCode's 89.9. The spread across the three successful original-prompt LaserLab runs (87.4 to 112.8 seconds) exceeds that small difference. OpenCode was faster on the reworded task. Neither prompt has enough samples to establish a consistent winner.

## Method and limits

The [fixture and both prompts](../tools/benchmark/replay.mjs) use the BLOODCELL HistoryPoint interface and synthetic samples. Each run gets a fresh, identical project. The task assigns normalization and statistics to two parallel workers and reporting and review to the lead. No live project files, chats or samples are inputs. The scorer checks the fixture hash before comparing results. It runs [17 behavioral checks](../tools/benchmark/score.mjs) in QuickJS without host bindings, checks file scope and runs TypeScript separately. Scoring time is excluded.

- The original prompt and fixture hash is `b12d4e3ac6a074a7b05540dc8a667b209c7f517ff099bd0a203bc78a8d4597dc`. The reworded control is `526e3dde86f6f2b1c8de9085039734158686f6907506a79e3d35cb339558a558`.
- Both clients use `fortytwo/laser-blue`, streaming, reasoning effort `none`, an 8,192-token output ceiling per request and tools for local reads, edits and delegation. Shell, web and package installation are excluded. The 240-second and 36-request stops belong to this benchmark only.
- LaserLab runs through its local chat API with Swarm enabled, explicit edit permission and an isolated test workspace. Timing starts at job submission. OpenCode uses its standalone CLI and a fresh profile. Timing includes CLI startup. A temporary loopback adapter keeps the provider key out of the CLI environment and counts child requests as well as lead requests. Native system prompts and tool schemas differ.
- Trials ran serially while a separate project used the same account. Provider load, caching, output length and the agents’ choices vary. An initial instrumentation probe was excluded because its tool filter rejected a request. The baseline used a frozen export of `0a09042` with the same harness. The patched rows are successive development snapshots.
- This tests one constrained coding task. It does not establish overall speed or feature parity, sustained reliability on a large project, shell execution, Persistent mode, or macOS performance.

## Reproduce

Use a configured Fortytwo key (the Windows vault or `FORTYTWO_API_KEY`), Node.js 22.14 or newer, installed LaserLab dependencies and the OpenCode CLI on PATH. Each `--paid` command spends actual provider credits. The harness uses separate job settings, independent of the desktop workspace's spending limits. The LaserLab test workspace has its own $1 cap. Add `--neutral` after `--paid` for the wording control.

```sh
node --import tsx tools/benchmark/compare.mjs laserlab --paid
node --import tsx tools/benchmark/compare.mjs opencode --paid
```

Score each printed trial directory and test the scorer offline.

```sh
node tools/benchmark/score.mjs "<trial-directory>"
node --test tools/benchmark/score.test.mjs
```

Each local trial directory under `tests/fixtures/localqa-*` is ignored by Git. Keep the OpenCode profile and generated files local.
