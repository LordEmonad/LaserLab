# Agent tools and project setup

This page covers the **LaserLab** coding engine. If the composer shows **OpenCode**, see [OpenCode inside LaserLab](OpenCode-engine.md) for its file tools, permissions and job controls. Switch engines under **Agent access → Coding engine**.

LaserLab offers project tools, web tools, MCP server tools, media and routine tools. The main assistant can request several tools together. Adjacent subagent calls can run concurrently. Other tools run in order. In ordinary chat, once a batch brings the count to 48 tool calls or more, the next model request omits project tools. See [subagent limits](#subagent-limits-and-permissions) for worker and job behavior.

**File operations are immediate.** The agent can open or create a project, create folders and move or delete files without a draft. Deleted files cannot be restored through draft undo. Use Plan for investigation and keep backups.

Common examples

- "Plan how to add a pause button before changing files." — turn on **Plan** for a read-only investigation.
- "Read @src/app.ts and fix the timer." — mentions the file, then proposes an edit draft for review.
- "Use two subagents in parallel to check the build scripts and review the tests." — asks Fortytwo to split the investigation. Expand the [subagent tree](Chat.md#use-subagents-in-chat) to see what ran.
- "/review the timer fix" — expands the project command template with `$ARGUMENTS`.
- "Search the web for the current release notes." — uses hosted Web, or external `web_search` when a key is set.

## Tools reference

These tools live in the server's chat loop. "Project turns" means a connected project folder and a model with tool support; an empty folder can accept proposed edits and direct file operations. "Extras" are the tools that ride along with function tools: `todo_write`, `webfetch`, `task`, `list_media`, `list_routines`, `create_routine`, project plugin tools (`plugin_<plugin>_<tool>`), connected MCP tools and external `web_search`. The Fortytwo extras (`todo_write`, `webfetch`, `task`, `list_media`, `list_routines`, `create_routine`) are offered only to Fortytwo models, in plain chats and in project chats with at least one eligible file (never in empty folders); they ride along while function tools are active or in plain chats, and are withheld in the tool-free summary step after a draft is proposed.

### Project read, search and edit tools

| Tool                     | What it does                                                                                                  | When offered                                                                                                                                    | Notes                                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_source`            | Reads a range in one listed file, starting at a 1-based line (`file`, `line`).                                | Project turns with eligible source files; kept in Plan mode and by agents that deny `edit`.                                                     | Reads the turn's scanned eligible files only; up to 1,000 lines and about 65,000 characters per call.                                                                              |
| `search_source`          | Finds a literal phrase across eligible files (`query`, 2–160 characters).                                     | Same as `read_source`.                                                                                                                          | Case-sensitive; stops after 40 matches; returns `file:line` excerpts.                                                                                                              |
| `propose_edits`          | Stages one coordinated patch: 1–32 edits of `file`, exact `before`, `after`; empty `before` creates a file.   | Project turns, including empty folders. Withheld in Plan mode and with agents that deny `edit`.                                                 | Checked in memory (diagnostics, supported JS/TS unit tests) and shown as a diff; nothing is written until you choose **Apply changes**.                                            |
| `repair_edit`            | Corrects one edit by 1-based `index` in the current draft; send only the changed `file`, `before` or `after`. | Only after a draft exists; withheld in Plan mode and by `edit` deny.                                                                            | Rechecks the whole draft.                                                                                                                                                          |
| `propose_test_copy`      | Proposes a separate static test folder (`name` plus up to 32 edits; `edits: []` for a plain copy).            | Project turns with eligible files; withheld in Plan mode and by `edit` deny.                                                                    | Copies eligible browser source, fonts, images and audio; original stays untouched. Applying switches the chat to the copy; existing folder names get a numbered suffix for review. |
| `propose_visual_upgrade` | Adds finished CSS and/or JavaScript as new files linked into `index.html` (`name`, `css`, `javascript`).      | Project turns with `index.html` (refused without it); withheld in Plan mode and by `edit` deny.                                                 | Empty `name` edits the current folder; a name makes a separate copy. `css` and `javascript` are capped at 90,000 characters each; placeholders and Markdown are refused.           |
| `play_draft`             | Runs a measured desktop and phone browser scenario against the draft or saved page.                           | Test draft turns on a previewable project with `index.html` and an unblocked draft; at most 4 passes. Withheld in Plan mode and by `edit` deny. | Screenshots stay local unless shared for the turn; writes nothing; findings are added to the turn's **Browser tests**.                                                             |

**Prettier formatter hook.** When the project has its own Prettier configuration (the resolved config file must sit inside the project root), prepared drafts are formatted before checks and diffs: up to 20 changed files and 300,000 characters, `.prettierignore` respected, parse failures leave the file unchanged, and output is capped at 1.5×. The draft diff, checks, apply and undo all use the formatted bytes. Projects without a Prettier config are untouched.

### Project and file management tools

| Tool            | What it does                                                                                   | When offered                                                                                                                                              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open_project`  | Opens an existing local folder as the active project, or creates it first with `create: true`. | Fortytwo turns (plain or project) when not in Plan mode, Play mode, `auto`, or a private, media, audit or attachment turn, and while no draft is pending. | `path` must be absolute or start with `~/`; optional `name` and `create`. Folders pass the same repository validation as the app (outside system, personal-data and LaserLab folders; symlinks refused). Records `projectSwitch` on the turn, updates the conversation scope, rescans files, and lets the model continue working in the new folder in the same turn. An existing project for the same folder is reused. |
| `create_folder` | Creates a folder and missing parents inside the active project (`path`).                       | Tool-capable project turns without a pending draft; withheld in Plan mode and by agents that deny `edit`.                                                 | Project-relative forward-slash path; symbolic-link parents are refused. Immediate and logged in Activity.                                                                                                                                                                                                                                                                                                               |
| `move_path`     | Moves or renames a file or folder inside the active project (`from`, `to`).                    | Same as `create_folder`.                                                                                                                                  | Refuses to overwrite an existing destination; creates destination parents; stays inside the project root. Immediate and logged.                                                                                                                                                                                                                                                                                         |
| `delete_path`   | Deletes files or folders (`paths`, 1–100 project-relative). Folders are removed recursively.   | Same as `create_folder`.                                                                                                                                  | Use `["."]` to clear everything inside the project folder while keeping the folder itself. Deletion is immediate and logged in Activity; there is no undo. Paths stay inside the project root, symbolic-link parents are refused, and the LaserLab workspace `.data` folder is protected.                                                                                                                               |

`open_workspace_tool` action `folder` only opens the folder picker for browsing; when the user names a folder to work in or asks to create a new folder, the model calls `open_project` instead.

### Agent and research tools

| Tool                              | What it does                                                                                                                                             | When offered                                                                                                                                                                                                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_file`                       | Reads a UTF-8 text file with numbered lines; `path`, optional `offset` (1-based) and `limit`.                                                            | Project turns with at least one eligible source file; kept in Plan mode and by agents that deny `edit`.                                                                                                     | Default 400 lines, maximum 2,000; 2 MiB file cap; refuses absolute paths, `..` and symlink escapes; binary files are refused.                                                                                                                                                                                                                                                                                                                                                                   |
| `glob_files`                      | Finds files by path pattern (`**`, `*`, `?`, `{a,b}`), optional `path` and `limit`.                                                                      | Same as `read_file`.                                                                                                                                                                                        | Default 100, maximum 1,000; skips `node_modules`, `.git`, `.data`, build/output folders, binaries and symlinks; hidden files only when the pattern names a hidden segment.                                                                                                                                                                                                                                                                                                                      |
| `grep_files`                      | Searches file contents with a JavaScript regular expression, or literal text with `literal: true`; optional `path`, `include`, `caseSensitive`, `limit`. | Same as `read_file`.                                                                                                                                                                                        | Default 100, maximum 1,000 matches; stops at 30 seconds or 5,000 files; skips hidden, build and binary files and files over 2 MiB; match text is cropped to 400 characters.                                                                                                                                                                                                                                                                                                                     |
| `run_shell`                       | Runs a command in the project folder (`command`, up to 4,000 characters, optional `timeoutSeconds`).                                                     | The main assistant needs **Run shell commands**. A job lead or work agent needs **Run commands** or **YOLO** under **Agent access** for that message. Plan mode and applicable agent restrictions block it. | Runs as you in `cmd.exe` on Windows or `/bin/sh` elsewhere. Default 60 seconds. An agent can request up to 600 seconds for a long build, test or simulation. When the command exits, times out or is stopped, LaserLab closes its process group. Start a temporary preview server and finish using it within one command. Each output stream is capped at 16,000 characters. Check the exit status and output preview. Commands can change files outside the project and have no LaserLab undo. |
| `diagnose_project`                | Reports TypeScript/JavaScript type errors and warnings for the saved project; optional `path` and `limit`.                                               | Project turns with eligible files; kept in Plan mode and by agents that deny `edit`, and available to the `task` subagent.                                                                                  | Uses the TypeScript compiler over up to 60 files, tsconfig-aware; default 30 diagnostics, maximum 100; reads saved files on disk, not pending drafts; TypeScript/JavaScript only.                                                                                                                                                                                                                                                                                                               |
| `task`                            | Starts a worker with a `description` (up to 200 characters), `prompt` (up to 20,000), optional project `agent` and `mode`.                               | Eligible Fortytwo chats, including plain text, empty folders and Plan mode.                                                                                                                                 | Foreground calls return the answer (up to 12,000 characters), applied paths, draft references or an error. Linked background calls return a chat reference. [Job workers](#coordinate-job-workers) return an agent ID immediately and report results later.                                                                                                                                                                                                                                     |
| `start_swarm`                     | Assigns two to four distinct tasks in a batch.                                                                                                           | Swarm lead at startup, subject to [limits](#subagent-limits-and-permissions).                                                                                                                               | Each assignment has a description, prompt and mode. The lead can read integration files in the launch request. LaserLab validates the entire batch before starting reads or workers.                                                                                                                                                                                                                                                                                                            |
| `agent_message`                   | Sends `{ id, prompt }` to a direct child in the same job. The prompt can be up to 4,000 characters.                                                      | A lead or parent worker.                                                                                                                                                                                    | Steers an active child or reopens a completed or failed child with its history.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `wait_for_agents`                 | Waits for the next report with `{}` or for a specific child with `{ id }`. A new instruction can also wake the caller.                                   | A lead or parent worker. Batch waits with each other or with local file reads.                                                                                                                              | Waiting makes no model calls. Other workers can keep using credits.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `task_status`                     | Checks a linked background `chat` and optionally waits up to 60 seconds (`wait_seconds`).                                                                | The originating conversation with the same model, project and agent selected.                                                                                                                               | Reports status, agent progress, applied paths and any final answer or error for the linked turn.                                                                                                                                                                                                                                                                                                                                                                                                |
| `submit_draft` / `combine_drafts` | Prepare a worker proposal or combine successful proposals for review.                                                                                    | Foreground drafting in an editable project.                                                                                                                                                                 | No immediate writes. Selected drafts must touch separate files.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `apply_edits`                     | Writes checked edits to the project immediately.                                                                                                         | A job lead or work agent with **Edit files** or **YOLO**.                                                                                                                                                   | Inspect **File changes** on the agent row. Undo checks the saved files before restoring them.                                                                                                                                                                                                                                                                                                                                                                                                   |

### Media library and routine tools

| Tool             | What it does                                                                                                                                                                                                                                            | When offered                                                                                                                                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_media`     | Lists recent generated media from the local library (local image, video and music renders plus the imgnAI gallery) with kind, status, prompt excerpt and URLs (`kind`: `any`, `image`, `video`, `music` or `text`; optional `query`; optional `limit`). | Fortytwo extras: plain chats and project chats with eligible files while tools are active; withheld in the tool-free summary step after a draft. | Read-only; never generates, edits or deletes. Newest first across both sources; default 10, maximum 30; prompts excerpted to 160 characters and matched case-insensitively along with model names; URLs limited to `/…` or `http(s)://…`, up to 4 per item; returns `{ items, total, truncated }`. Skipped if a steering update is pending.                                                                                                                                                                                                                                                                                                                                                            |
| `list_routines`  | Lists saved scheduled routines newest first with mode, schedule summary, paused/enabled state, next and last run, missed count and optional model (`limit`).                                                                                            | Same as `list_media`.                                                                                                                            | Read-only; never runs, edits, pauses or removes a routine. `limit` 1–30 (default 10); returns `{ routines, total }`. Skipped if a steering update is pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `create_routine` | Prepares a new scheduled routine that runs `prompt` in a fresh chat at the scheduled time (`title` 1–80 characters, `prompt` 1–4000 characters, `schedule`, optional `model` and `budgetUsd`).                                                          | Same as `list_media`.                                                                                                                            | Saved **paused** (`enabled: false`, reason `Paused`); nothing runs until you review and enable it in Routines. Schedules use the server's local time zone: `hourly` (on the hour; no `time`), `daily` + `time`, `weekdays` (Monday–Friday) + `time`, or `weekly` + `weekday` 0–6 (0 = Sunday) + `time`; `time` is 24-hour `HH:MM`. `model` is any chat model (default `fortytwo/laser-blue`); `budgetUsd` defaults to 0.05 and clamps to 0.01–1.00 (local and Codex models are stored with budget 0). Titles or prompts with credentials or sensitive content are rejected, local-only mode blocks non-local models, and the store holds at most 40 routines. Skipped if a steering update is pending. |

### Web tools

| Tool                           | What it does                                                                                                                      | When offered                                                                                                                                                                    | Notes                                                                                                                                                                                                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fortytwo:web_search` (hosted) | Fortytwo's hosted web search, passed in the request's tool list with a `max_uses` allowance.                                      | Fortytwo turns with Web on.                                                                                                                                                     | $0.008 per search; default and maximum 56 per reply, adjustable to 1, 4, 8, 16 or 32 in **Settings → Model defaults → Web search**. The allowance is lowered automatically to fit spending limits. Only Fortytwo models accept `web`; off for private requests, Play draft and Compare. |
| `web_search` (external)        | Searches the web through Tavily, Exa or Brave and returns up to 5 normalized results (title, URL, snippet).                       | When `TAVILY_API_KEY`, `EXA_API_KEY`, `BRAVE_SEARCH_API_KEY` or `BRAVE_API_KEY` is set on the server; offered as an extra tool on eligible turns for any compatible chat model. | Query up to 400 characters; 20-second timeout; results deduplicated, snippets up to 500 characters; keys stay on the server; billed by that provider. Not controlled by the Web chip and not part of the Fortytwo search allowance.                                                     |
| `webfetch`                     | Fetches a public http(s) URL and returns readable text, or raw HTML with `format: "html"`, plus title, truncation and byte count. | Offered as an extra tool on eligible Fortytwo turns, including plain chats.                                                                                                     | No API key. Blocks localhost, private, loopback, link-local and carrier-grade NAT addresses, credential URLs and non-http(s) schemes; refuses redirects; 2 MiB body cap, 20,000-character output cap, 20-second timeout; HTML, XHTML, plain text, Markdown, JSON and XML only.          |

### Built-ins and MCP

| Tool                  | What it does                                                                                                                | When offered                                                                                                                                                          | Notes                                                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `todo_write`          | Creates or replaces the turn's visible task list (`todos`: `content`, `status` of `pending`, `in_progress` or `completed`). | Fortytwo turns (plain or non-empty project) while tools are active.                                                                                                   | Up to 30 items, content up to 300 characters; an invalid list is refused without replacing the saved list. Shown as a checklist above the reply.    |
| `use_skill`           | Loads the full instructions of one project skill by `name`.                                                                 | Project turns where skills were found in the project or global skills folder; kept in Plan mode and by agents that deny `edit`.                                       | Skill names and descriptions are already listed in the prompt; the loaded body is capped at 8,000 characters.                                       |
| `open_workspace_tool` | Routes a direct "use a LaserLab feature" request (`action`) and prepares that app tool.                                     | Plain chats and first steps of command-word turns where workspace routing applies; must be the only call in its step.                                                 | Prepares the tool for the current request; it cannot authorize work or spending.                                                                    |
| `prepare_media`       | Proposes an editable media brief for review (`kind`, `brief` or `images`, optional `lyrics`).                               | Plain and project chats on tool-capable models when media briefs are allowed (not text-only, no attachments, audit or comparison); must be the only call in its step. | No generation or spending authority; the brief still needs your approval. Project chats can receive it in the same request as read and edit tools.  |
| `mcp_<server>_<tool>` | Calls a tool exposed by a configured MCP server.                                                                            | Eligible project and plain turns while MCP servers provide tools (extras).                                                                                            | See [MCP servers](#mcp-servers); 20-second timeout per call, sanitized errors with secrets redacted; not filtered by Plan mode or agent deny rules. |

### Project plugin tools

`.laserlab/plugins/*.js` and `.opencode/plugins/*.js` add project-local tools. Each file defines:

```js
var plugin = {
  name: 'my-plugin',
  tools: [
    {
      name: 'my-tool',
      description: 'What it does',
      parameters: { type: 'object', properties: {} },
      run(args) {
        return 'result'
      },
    },
  ],
}
```

- **Offered as** `plugin_<plugin>_<tool>` (shortened with a hash past 64 characters) with the Fortytwo extras in project chats that have at least one eligible source file; withheld in the tool-free summary step after a draft. Limits: 20 files, 40 tools total (200 per plugin), 64 KiB per file, names 1–40 characters starting with a letter, descriptions capped at 300 characters.
- **Sandboxed.** Plugins run in QuickJS with 16 MiB memory, a 384 KiB stack, about 1.5 s metadata and 3 s call deadlines, abort awareness on Stop, and no host APIs. `run(args)` may return a string or JSON-serialisable value (output capped at 20,000 characters); errors and timeouts are sanitized. Calls are skipped if you queued a steering update.
- **Activity.** Successfully loaded tools log `Plugin tools loaded` (up to six names); load failures log `Plugin tools skipped`; each call logs `Tool · plugin_…` and `Plugin · <plugin>/<tool>`.

## Modes and agents

### Plan mode

The **Plan** button in the composer is available when a project folder is connected. It sends `planMode: true` on that turn and resets when you switch conversations.

- Read-only tools stay: `read_source`, `search_source`, `read_file`, `glob_files`, `grep_files`, `diagnose_project`, `use_skill`, plus extras such as `todo_write`, `webfetch`, `task`, `list_media`, `list_routines`, `create_routine` and connected MCP or external search tools. Hosted Web stays available if Web is on.
- Edit tools are removed: `propose_edits`, `repair_edit`, `propose_test_copy`, `propose_visual_upgrade`, `play_draft`, `run_shell`, `open_project`, `create_folder`, `move_path` and `delete_path`.
- A plan-only system instruction is added ("investigate with read-only tools and return a concrete, reviewable plan"), and hands-free auto-edit is disabled on the client and server.

### Subagent limits and permissions

[Ask for subagents in chat](Chat.md#use-subagents-in-chat) to split work across separate contexts. Each agent gets an assignment, relevant facts and the turn’s Fortytwo model. In ordinary chat, callers wait for foreground results. A [linked background agent](Chat.md#run-agents-in-the-background) runs in a separate conversation. Inside a job, parents can [keep working while children run](#coordinate-job-workers).

**Settings → Subagents** saves these limits for new turns in the current workspace on this device.

| Setting            | Default | Range                                                                                   |
| ------------------ | ------- | --------------------------------------------------------------------------------------- |
| Delegation depth   | 2       | Off or 1–3 levels below the main assistant. At 1, only the main assistant can delegate. |
| Subagents per turn | 8       | 1–12 total across all branches, including completed agents.                             |
| Concurrent calls   | 3       | 1–4 subagent model requests at a time, up to the per-turn total.                        |

Ordinary subagents get up to eight model requests each. A YOLO job lead can use additional requests to finish a task. Persistent also allows descendants to continue working while they make progress. The parent turn includes foreground agent usage. Linked background chats record their own usage while sharing the original task’s agent count, concurrency and spending limits. An independent background chat starts its own turn. All count toward workspace spending. Missing usage reports can leave reservations in place.

**Output per request in Preview 6.** The agent’s role and reasoning effort determine the starting allowance. Reasoning counts toward the output total. The model’s output limit, estimated space left in its context and available budget can lower the allowance. LaserLab reserves the maximum possible input cost plus the selected output allowance before each request. Reported usage determines the final estimate.

| Reasoning effort                            | Worker without draft or edit tools | Job lead or worker with draft or edit tools |
| ------------------------------------------- | ---------------------------------: | ------------------------------------------: |
| Instant or Light (`none`, `minimal`, `low`) |                       4,096 tokens |                                8,192 tokens |
| Balanced (`medium`)                         |                              8,192 |                                      16,384 |
| Deep (`high`)                               |                             16,384 |                                      32,768 |
| Maximum (`xhigh`, `max`)                    |                             32,768 |                                      65,536 |

If the provider reports an output limit and confirms usage, LaserLab discards that response, including all its tool calls. It can ask the agent for a smaller, complete action up to two more times. Each retry increases the target by half the initial allowance, subject to the same caps. Earlier tool results remain available. Each attempt counts toward the request and spending limits. Missing usage reports and transport failures do not trigger these retries. [Recover a failed job](Chat.md#recover-a-failed-job) before repeating any actions.

Without a project, agents work from the assignment alone. With a project, permitted tools include `read_file`, `glob_files`, `grep_files`, `diagnose_project` and `webfetch`. A source snapshot also enables `read_source` and `search_source`. Project excerpts can reach Fortytwo. Public URL fetches can contact external sites. Keep credentials and private material out of prompts and steering updates.

**Choose the task mode.** `task` defaults to `research`. Research agents can delegate more research. Plan mode keeps agents in research mode.

- **Draft.** In an editable project, `mode: "draft"` lets workers use `submit_draft` against the original files. The main assistant can use `combine_drafts` to assemble successful proposals for disjoint files. Worker drafts expire with the turn. A saved project draft survives a restart. Under **Review first**, inspect the diff and choose **Apply changes** to write it.
- **Work.** Grant [Agent access](Chat.md#give-subagents-project-access) to enable `mode: "work"`. **Edit files** allows immediate `apply_edits` writes. **Run commands** allows `run_shell` independently. A work agent can delegate authorized work to descendants. Review the settings for each turn, including any [saved YOLO default](Chat.md#choose-chat-defaults). The header’s hands-free controls are separate.
- **Background.** Only a main chat can request `background: true` for a linked worker. The composer’s **Run in background** starts an independent chat directly, with Web off and no prior conversation. Either can handle research or authorized work. Neither can submit drafts or start another separate background chat. Ordinary nested tasks still count toward the limits above.
- **Follow-ups.** The parent can pass `background: true` and `resume` with the linked chat ID to reuse an idle worker. Use the same model, project and specialist. Each round gets its own turn, permissions and undo records. The worker receives up to four recent assignments and successful replies, truncated to 3,000 and 6,000 characters respectively. LaserLab includes up to four new reports with the next eligible parent request, each with up to 2,400 characters of the answer. `task_status` reports the latest linked round. A chat with unrelated messages is ineligible for reuse.

Subagents inherit restrictions from their callers. For example, `{ "action": "task", "resource": "*", "effect": "deny" }` blocks further delegation. Use a target name in `resource` to restrict one agent. For delegation and subagent tools, an `ask` rule blocks the action because these agents cannot request approval. A child cannot grant itself more access.

### Coordinate job workers

Inside a job, `task` returns `{ id, status: "started" }` on launch. The caller can work independently or call `wait_for_agents` when it needs a result. Each child’s completion report arrives as a separate `wait_for_agents` tool result. LaserLab delivers these reports before a parent can finish, including for nested assignments. These workers share one chat and the job’s spending and delegation limits.

Call `wait_for_agents` with one direct child ID per call in the same batch to wait for all specified reports. Local reads may share that batch. The lead can inspect finished work while waiting for another child. Keep edits, messages, shell commands and new launches separate from the wait.

Two workers in the same job may request the same Node verification command at once. LaserLab recognizes bare `node --test` and simple Node check or test script paths. The second request receives `already_running` without another agent's output or exit code. The check can run again as soon as the first invocation ends.

**Command output.** `run_shell` keeps the latest complete lines up to 16,000 characters each for stdout and stderr. It drops older lines and skips any single line longer than the limit. A normal exit includes a final line without a newline. A timeout or stop discards an unfinished line. Look for `…[truncated]` when output was omitted. Live previews show up to 4,000 characters per stream after masking. A worker’s command summary for its parent keeps the exit status and shortened stream endings within 800 characters.

Use `agent_message` to update a direct child. An active worker receives the instruction at its next step (`queued`). A completed or failed child reopens with the same ID (`resumed`) without using another slot in the per-turn total. A stopped worker stays stopped. See [Follow up with a worker](Chat.md#follow-up-with-a-worker) for the controls in chat.

When reopened, the worker receives the original assignment and up to four recent follow-ups. Each exchange includes up to 6,000 characters of the reply or error and up to 4,000 characters of steering. A [follow-up after the job ends](#http-endpoints-added) gets a new worker ID and counts toward the new job’s limits. A research worker stays read-only. A work agent needs fresh edit or command access for the new job.

### Correct a staged edit

If `apply_edits` reports staged changes after a TypeScript or missing import failure, the same worker can submit corrections against its proposed text using `include_staged: true` on its next edit. Omitting the flag replaces that batch. Failed candidates stay off disk.

Once another worker has saved a missing dependency, the original worker can retry its existing batch with `{"edits":[],"include_staged":true}`. This reruns validation against current dependencies and **writes the staged edits immediately** if checks pass. Permissions and file conflict checks still apply.

If a correction targets a missing file or its `before` text has zero or multiple matches, the error identifies the correction by number, starting at 1. Check the hint and use an exact, unique match. When the error says the original staged batch remains, resubmit **all** corrections together with `include_staged: true`, including any that came before the error. Every check runs again. A mismatch in a fresh batch creates no staged changes.

If a worker omits the file path from one otherwise complete edit, it can provide just the intended path on its next call with `{"edits":[],"retry_file":"src/example.ts"}`. LaserLab never guesses a file. The repair belongs to that worker, expires on the next edit or steering instruction, and goes through the same checks as a fresh edit.

### YOLO and Persistent jobs

For [one Fortytwo job](Chat.md#use-yolo-and-persistent), send any combination of `swarm: true`, `yolo: true` and `persistent: true` to `POST /api/chat/send`. Use the default agent with subagents enabled, Web off and up to 20,000 characters of plain text. Omit attachments, notes and private requests. The job stays in the current chat by default. Add `background: true` to start an independent chat.

- **[Swarm](Chat.md#start-a-swarm)** starts with a parallel batch. Set depth to at least 2, total agents to at least 3 including the lead and concurrent calls to at least 2. An explicit request such as "Use exactly two parallel workers." constrains the initial batch. A count outside the available limits stops the launch before the first model request. Swarm alone grants read-only access. The lead can work alongside the group and use individual worker reports to integrate results.
- **YOLO** requires a selected project. Plan mode and review-only requests block it. The lead and nested work agents can write checked edits immediately and run arbitrary commands as you, including outside the project. Only checked edits have LaserLab undo. The isolated scanner may lack project dependencies. YOLO allows existing type or relative import diagnostics to remain when comparison finds no new diagnostics or loss of coverage. The change record flags remaining failures. Verify with the project’s own tools.
- **Persistent** keeps the goal and steering updates together. The lead checks proposed answers against the goal and continues while it can make progress. For explicit monitoring requests it can wait without making model calls. A timer or steering update wakes it. This mode grants no extra access. Combine it with `allowAgentEdits`, `allowAgentShell` or `yolo` only when needed.

Persistent jobs have no fixed round count, model call cap or deadline. Spending limits and the [child agent limits](#subagent-limits-and-permissions) still apply. Persistent work ends on model-assessed completion, a blocker, lack of progress, an error, insufficient budget or **Stop**. Stopping leaves completed changes in place. Grants apply to one job. The composer can apply a [saved default](Chat.md#choose-chat-defaults) to later eligible requests. Interrupted jobs do not restart automatically.

### Resume an unfinished job

For [Resume job](Chat.md#recover-a-failed-job), send the original turn’s UUID as `resumeJob` with a fresh prompt to `POST /api/chat/send`. Use the same chat, project and model. The original job must have stopped, failed, reached a limit or reported a blocker. Interrupted jobs count as stopped. Copied jobs and linked worker chats are ineligible. Omit `background` and `continueAgent`. Choose fresh permissions and modes.

The new lead starts with the submitted prompt. Set `includeJobResults: true` only with explicit consent to add saved results. LaserLab can include up to 1,500 characters per successful direct worker answer (6,000 total), up to 24 relative paths of applied edits including nested workers’ changes, and command outcome counts. It filters for sensitive content and does not attach command logs, raw diffs, unfinished answers or worker steering records. Answers can still quote project content. Review the results before sharing and verify them against the current project.

### Built-in agents

Every project chat includes two read-only built-in agents unless a custom agent with the same name overrides them: `reviewer` (mode `subagent`, "Read-only code reviewer") and `explainer` (mode `all`, "Explains code without changing it"). Both deny `edit` and `shell` with resource `*`, so they remove the edit tools and `run_shell` exactly like custom deny rules. Custom agents take priority under the 50-agent cap, and the final list is sorted by name. Because the built-ins are always present, the composer's **Agent** select and the `task` tool's `agent` list include them alongside project agents; `task` can choose `reviewer`, `explainer` or any custom agent whose mode is `subagent` or `all`.

### Custom agents

LaserLab reads OpenCode-style agent definitions from `.opencode/agents/**/*.md` and `~/.config/opencode/agents/**/*.md`, and from an `agents` map in `opencode.json` or `opencode.jsonc` at the project root, in `.opencode/`, or in `~/.config/opencode/`. Project definitions override global ones with the same name; up to 50 agents.

Markdown agents use frontmatter fields `name` (optional; defaults to the relative path without `.md`), `description` (optional; defaults to the first 100 characters of the prompt), `mode` (`primary`, `subagent` or `all`, default `all`) and `model` (optional string). The body is the agent's system prompt. Config agents use `description`, `system` (or `prompt`), `mode`, `model` and `permissions`, an array of `{ "action", "resource", "effect" }` with effect `allow`, `deny` or `ask`. For the main assistant, use `deny` with resource `*` or an empty resource to remove a tool group. Use `edit` for edits, visual upgrades and playtests or `shell` for `run_shell`. See [delegation permissions](#subagent-limits-and-permissions) for `task` rules.

In a project chat, the composer shows an **Agent** select listing the built-in and custom agents. The chosen agent's instructions are injected into the system prompt, its deny rules apply, and hands-free auto-edit is disabled; an unknown agent name is rejected before any model request. Files over 64 KiB (config files over 1 MiB) and definitions that look like they contain secrets are skipped; config agent prompts are capped at 24,000 characters. Set `"mode": "subagent"` (or `"all"`) to make a custom agent selectable by the `task` tool. The agent `model` field is returned by the API but is not used to switch models.

Example `.opencode/agents/reviewer.md`:

```markdown
---
description: Reviews changes without editing
mode: primary
---

Review the diff carefully. List risky changes first and cite file paths.
```

Example `opencode.json` agent entry:

```json
{
  "agents": {
    "inspector": {
      "description": "Read-only inspector",
      "system": "Inspect only. Never change files.",
      "permissions": [
        { "action": "edit", "resource": "*", "effect": "deny" },
        { "action": "shell", "resource": "*", "effect": "deny" }
      ]
    }
  }
}
```

## Project rules

### Instructions

Project chats inject `AGENTS.md` from the project root, falling back to `CLAUDE.md`. Global instructions come from `~/.config/opencode/AGENTS.md`, falling back to `~/.claude/CLAUDE.md`. Both locations are used when present (global first, then project); in each location `AGENTS.md` wins over `CLAUDE.md`. Loaded sources are logged in Activity as **Project instructions loaded**. Files are skipped if they are symlinks, binary or not UTF-8, over 64 KiB, or match credential checks; combined instructions are truncated at 24,000 characters.

### Skills

Skills live in `.opencode/skills/<name>/SKILL.md` (a plain `.md` file directly under `.opencode/skills/` also works) or `~/.config/opencode/skills/`. Project skills override global ones by name; up to 50. Frontmatter requires `description`; `name` comes from frontmatter for `SKILL.md` and from the filename for loose files. The prompt lists each skill's name and description, and the model calls `use_skill` to load the body (capped at 8,000 characters). Files over 64 KiB or containing detected secrets are skipped.

Example `.opencode/skills/release/SKILL.md`:

```markdown
---
name: release
description: Steps for preparing a release
---

Run the checks, review the diff, then update the changelog.
```

### Commands

Commands live in `.opencode/commands/**/*.md` (the legacy `.opencode/command/` folder is also read) and `~/.config/opencode/commands/` or `command/`. Nested folders become part of the name, for example `team/deploy`; project commands override global ones by name; up to 50. Frontmatter accepts `description` (defaults to the first 100 characters), `agent` and `model`; the body is the template.

With a project attached, type `/` at the start of the composer to open the command list (up to 8 prefix matches). Choosing a command inserts its template, replacing `$ARGUMENTS` with whatever you typed after the command name. The composer loads this list from `GET /api/chat/project-rules/:id`, which returns `{ instructions, sources, commands, skills, agents }`. Command `agent` and `model` frontmatter are returned by the API but are not applied automatically.

Example `.opencode/commands/review.md`:

```markdown
---
description: Review current changes
---

Review the pending changes for $ARGUMENTS. List bugs first.
```

Typing `/review the timer fix` and choosing the command inserts "Review the pending changes for the timer fix. List bugs first."

## @file mentions

In a project chat, write `@path/to/file` in your message to attach that file's text. Paths are relative to the project root; leading slashes, `..`, emails such as `name@example.com`, and missing files are ignored. Trailing punctuation is stripped. At most 5 distinct files and 60,000 characters in total; each file is read like `read_file` (first 400 lines). Content is appended to the user message as labelled untrusted file data, not as system instructions, and is recorded in Activity as **Mentioned files loaded**.

## Web

**Hosted Fortytwo search** is on by default in every eligible Fortytwo chat, now including project, upload and audit chats (`webDefault: true`). The composer shows a **Web · up to N searches** chip; click its × (or the **Web** button in the composer) to turn Web off for that reply (it returns on the next reply unless you change the default).

- Cost: $0.008 per search. **Settings → Model defaults → Web search** sets "Always enable Web" and the maximum searches per reply: 1, 4, 8, 16, 32 or 56 (default 56, up to $0.448 per reply).
- LaserLab reserves the search allowance with the reply hold and lowers it if needed to fit spending limits. Activity shows the allowance and actual usage; each reply gets a fresh allowance.
- Queries leave Fortytwo's zero-retention scope and can include project or upload content.
- Private requests keep hosted Web off. Jobs, independent background chats, Play draft, Compare and non-Fortytwo models reject `web`. A job with a project may still use `webfetch` or authorized commands that contact other sites.

**External `web_search`** is a function tool when a server key is configured: `TAVILY_API_KEY` first, then `EXA_API_KEY`, then `BRAVE_SEARCH_API_KEY` or `BRAVE_API_KEY`. **Settings → Web search** shows whether it is active and which keys enable it; `GET /api/state` reports the provider in `webSearch` (or `null`). It is offered to any compatible chat model, independent of the Web chip and hosted allowance. **`webfetch`** needs no key and is offered as an extra tool with the guards listed in the table above; like external `web_search`, it is not switched off by the Web chip.

## MCP servers

LaserLab reads OpenCode MCP configuration from `~/.config/opencode/opencode.json(c)` first, then the project's `opencode.json(c)` and `.opencode/opencode.json(c)`. JSONC comments and trailing commas are accepted. Later files override servers with the same name. Both the V2 shape (`mcp.servers`) and the legacy V1 shape (`mcp` directly containing servers) work. Server names may contain letters, digits, `_` and `-` (1–40 characters); `"enabled": false` skips an entry.

```json
{
  "mcp": {
    "servers": {
      "docs": {
        "type": "local",
        "command": ["npx", "-y", "some-mcp-server"],
        "cwd": ".",
        "environment": { "LOG_LEVEL": "info" }
      },
      "remote": {
        "type": "remote",
        "url": "https://mcp.example.com/rpc",
        "headers": { "Authorization": "Bearer {env:MY_MCP_TOKEN}" }
      }
    }
  }
}
```

**Local (`type: "local"`).** `command` must be a non-empty string array; `cwd` defaults to the connected project folder (or the server's working directory in plain chats); `environment` is merged over the server process environment. The process starts on the first chat turn that loads the config (not when LaserLab starts) and speaks newline-delimited JSON-RPC over stdio (`initialize`, `notifications/initialized`, `tools/list`, `tools/call`). It is closed when the turn ends, killing the child process tree (on Windows with `taskkill /T /F`).

**Remote (`type: "remote"`).** `url` must be http(s) with no embedded credentials; up to 32 headers; `{env:NAME}` placeholders expand from the server process environment, and a header whose variable is missing is dropped. JSON and SSE responses are supported, and `Mcp-Session-Id` is echoed on later requests.

Tools are exposed as `mcp_<server>_<tool>`: characters outside letters, digits, `_` and `-` become `_`, and names longer than 64 characters or colliding get a short hash suffix. Each description ends with `(Server: <name>)`. Calls time out after 20 seconds, respect Stop/cancel, return sanitized errors with secret values redacted, and a failing server does not block the others. Activity logs **MCP tools connected**. In test mode (`LASERLAB_TEST=1`), only project configuration is read, so host MCP servers are never spawned. MCP tools are external programs: Plan mode and agent deny rules do not filter them, and their side effects are outside LaserLab's draft review.

## Sessions

- **Streaming.** `GET /api/chat/:id/stream` is a server-sent events stream for an active reply: `event: delta` frames (`{ turn, text }`), throttled `event: update` snapshots (same shape as `/live`), a final snapshot, then the stream closes; idle chats answer `204`. The chat view subscribes with `EventSource`. While a reply is active it also reconciles with `/live` snapshots every 1.5 s, skipping the poll while SSE frames arrived in the last 2.5 s and discarding any snapshot whose request overlapped an SSE frame; it falls back to 320 ms `/live` polling if the stream cannot open within 4 s or errors. Steering and withdrawing push an immediate `update`.
- **Steer vs Queue.** While a reply is running, **Steer** (or Enter) injects your text into the current turn as a steering update. **Queue** instead stores the typed message, clears the composer and shows a `Queued · …` chip with a cancel ×; when the active reply finishes or is stopped, the queued text is put back in the composer and sent automatically as the next message. Typing something else in the composer cancels the queued message instead of overwriting it, and switching chats drops it.
- **Project scope.** `open_project` sets `projectSwitch` on the turn. `chatScope` follows the latest applied test copy or project switch (in turn order), and the chat view moves its current folder to match with a “Now working in …” note. Later turns, draft reviews and previews use the new folder; manual folder changes outside `open_project` still require a new chat.
- **Rewind.** When idle, `POST /api/chat/:id/rewind { turn }` removes the selected reply and later turns, undoing applied drafts and recorded agent edits from this conversation in reverse order. It returns the removed prompt to the composer and clears a summary that would cover removed turns. Applied test copies block rewind. Command effects and separate background chats are outside this history.
- **Branch.** Choose **Branch** on a completed reply while idle. `POST /api/chat/:id/fork { turn }` copies history through that reply and any summary covering only those turns. Background links and agent undo controls stay in the original conversation.
- **Compact.** The conversation options menu shows **Compact older replies** once there are more than 3 turns (later it reads **Compact newer replies**). `POST /api/chat/:id/compact` summarizes all but the newest two replies through `fortytwo/laser-blue` (Fortytwo key and positive available budget required; 1,400 output tokens maximum; 120-second timeout; each prompt and answer clipped to 3,000 characters; total transcript clipped to 40,000 characters). An existing summary is merged, the saved summary is capped at 12,000 characters, and the token charge is recorded in the ledger. Later turns put the summary in the system prompt and replay only turns after it; full turns stay stored locally and the options menu shows how many replies are summarized. Compaction refuses while a reply is active or when nothing new can be compacted.
- **Search.** **Ctrl+K** opens chat search. After 180 ms it calls `GET /api/chat/search?q=` (2–200 characters) and lists full-text hits above title matches under **Messages · N matching conversations**, with a snippet and match count; choosing a hit opens the conversation. Search is case-insensitive across conversation titles, prompts and replies, caps at 100 matches per chat and returns at most 30 conversations.
- **Todos.** The model's `todo_write` list is saved on the turn (`ChatTurn.todos`) and rendered as a compact checklist above the reply (`✓` completed, `◐` in progress, `○` pending).

## Permissions and spending

The **Permissions** shield in the chat header opens the controls (typing "open permissions" works too). **Review first** is the default and means no hands-free grants. Tick the actions you want and choose **Enable hands-free**; grants are stored in `localStorage` under `laserlab.permissions.v1.<workspaceId>`, per workspace and browser, so they survive reloads. **Review first** clears them for future requests; use Stop for work already running.

| Option                     | What it allows                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run local checks           | Scan saved source and run supported tests in isolation.                                                                                                 |
| Apply checked edits        | Hands-free apply, only in the selected project; rechecked and undoable.                                                                                 |
| Generate on this PC        | Render prepared briefs locally.                                                                                                                         |
| Run isolated browser tasks | Practice or connected project tasks, up to 6 steps and $0.06.                                                                                           |
| Run shell commands         | Let the model run commands in the project folder with your user rights. Commands are not reviewed one by one, so enable it only for projects you trust. |
| Search the web             | Explicit search requests only, up to the configured per-reply search limit.                                                                             |
| Use imgnAI credits         | One prepared generation per request with known pricing, capped in credits (when imgnAI is enabled).                                                     |

- **Shell grants.** `allowShell` enables the main assistant’s command tool. `allowAgentShell` enables commands for work agents. `yolo` grants a job’s lead and work agents both commands and checked writes. Check **Agent access** and any [saved defaults](Chat.md#choose-chat-defaults) even when the header shows **Review first**. Changing permissions later does not revoke an active turn. Stop each running chat separately.
- **Spending.** `/api/chat/send` reserves the full possible prompt, reply output and search allowance before dispatch; actual usage settles against it. Workspace and per-turn spending limits still apply, compaction requires available budget, and the `task` subagent checks the budget before each step. `run_shell` has no LaserLab charge of its own, but commands run with your user rights. Private requests, desktop control, external sites, project scripts and schedules keep their own approval steps.

## HTTP endpoints added

- `GET /api/chat/search?q=` — full-text chat search; `q` must be 2–200 characters.
- `GET /api/chat/:id/stream` — SSE reply stream (`delta` and `update` events, then close); `204` when no reply is active.
- `GET /api/chat/project-rules/:id` — `{ instructions, sources, commands, skills, agents }` for a repository project.
- `POST /api/chat/:id/rewind` with `{ turn }` — removes a completed turn and later turns, undoes applied drafts and agent edits, returns `{ chat, prompt }`.
- `POST /api/chat/:id/fork` with `{ turn }` — creates a branched conversation and returns it.
- `POST /api/chat/:id/compact` — summarizes older replies; returns `{ chat, summarized }`.
- `POST /api/chat/send` accepts `planMode`, `agent`, `allowShell`, `allowAgentEdits`, `allowAgentShell`, `swarm`, `yolo`, `persistent`, `background` and `agentLimits` (`depth`, `total`, `parallel`) alongside `web` and `webLimit`. For a direct background request, omit `id`, `parent` and `agent`, turn Web off and send no attachments or notes. `GET /api/state` includes `webSearch` (configured external provider name or `null`).
- To [continue a finished worker](Chat.md#follow-up-with-a-worker) after a job ends, pass its UUID as `continueAgent` to `POST /api/chat/send` in the same chat, project and model. Choose a completed or failed direct child of the previous job’s lead. Send fresh permissions. Omit `swarm` and `background`.
- `POST /api/chat/agent` takes `chat`, `turn`, agent `id` and `action` (`pause`, `resume`, `steer`, `followup` or `stop`). Include `text` for `steer` or `followup` (up to 4,000 characters). Use `followup` while the job and the finished worker’s parent are still active.
- `POST /api/chat/agent/undo` takes `chat`, `turn`, agent `id` and a zero-based change `index`. The chat must be idle, the original project selected and the changed files still as written.

## Environment variables

| Variable               | Used for                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `FORTYTWO_API_KEY`     | Fortytwo chat, hosted web search, compaction (`fortytwo/laser-blue`), `task` subagent and media/routine/todo/webfetch extras. |
| `TAVILY_API_KEY`       | External `web_search` via Tavily (checked first).                                                                             |
| `EXA_API_KEY`          | External `web_search` via Exa (checked second).                                                                               |
| `BRAVE_SEARCH_API_KEY` | External `web_search` via Brave.                                                                                              |
| `BRAVE_API_KEY`        | Fallback name for the Brave key.                                                                                              |
| `LASERLAB_TEST`        | Set to `1` in tests: MCP reads only project config and never spawns host servers.                                             |

`run_shell` and local MCP servers inherit the server environment except that `run_shell` drops names matching `API_KEY`, `SECRET`, `TOKEN`, `PASSWORD`, `CREDENTIAL`, `FORTYTWO`, `OPENAI`, `ANTHROPIC`, `IMGN`, `CODEX`, `EXA_` or `TAVILY`.

## Limitations

- **Subagents** have no MCP, plugin, hosted search or project management tools. They can inspect a project and fetch public URLs when allowed. Direct edits and commands require separate [work permissions](#subagent-limits-and-permissions). Delegation is unavailable for private or local-only requests, audits, playtests and media generation turns.
- **Plan mode is not a sandbox for external tools.** It removes LaserLab's edit and shell tools, but MCP tools, `webfetch`, `task`, `todo_write`, `list_media`, `list_routines`, `create_routine`, external `web_search` (when configured) and hosted Web (when on) remain available. MCP tools are also not gated by agent `deny` rules.
- **Routines created by the agent stay paused.** `create_routine` only prepares a routine (`enabled: false`, reason `Paused`); nothing runs until you review and enable it in Routines, and neither routine tool runs, edits, pauses or removes existing routines. The store caps routines at 40.
- **Diagnostics are partial.** `diagnose_project` covers TypeScript/JavaScript only, at most 60 files of up to 400 KiB each, reads saved files rather than unsaved drafts, and JavaScript needs `allowJs` in `tsconfig.json`.
- **Commands run as your user.** Each shell grant permits arbitrary commands without per-command review. The environment filter is name-based. Commands can read private data and change files outside the project, even with **Edit files** off. Stopping the chat or undoing an agent edit leaves command effects in place.
- **Search and fetch limits.** External `web_search` requires a provider key and is billed by that provider; hosted search requires a Fortytwo model and key and its allowance can be cut by spending limits. Neither the Web chip nor the hosted allowance controls external `web_search` or `webfetch`. `webfetch` only fetches public http(s) URLs, refuses redirects, accepts only HTML/text/JSON/XML content types, and returns at most 20,000 characters.
- **File operations are direct.** `create_folder`, `move_path` and `delete_path` act immediately (no draft) and are logged in Activity; deletion has no undo, so use version control for history. They are never offered in Plan mode or to agents that deny `edit`. `delete_path` stays inside the project root, refuses symbolic-link parent paths, and skips the LaserLab `.data` workspace if a project contains it.
- **Read tools use different filters.** `read_source` and `search_source` read only the turn's scanned eligible files. `read_file`, `glob_files`, `grep_files` and `diagnose_project` work on the project folder directly: they refuse absolute paths, `..` and symlink escapes; `glob_files` and `grep_files` skip hidden files unless the pattern names a hidden segment and skip dependency/build folders; `read_file` refuses binaries and files over 2 MiB. Project scan rules (hidden, generated, oversized, linked and sensitive exclusions) still limit the prompt's file list, `read_source` and `search_source`.
- **Agent configuration.** Main-assistant `deny` rules for `edit` and `shell` use a wildcard or empty resource. [Delegated work](#subagent-limits-and-permissions) also respects inherited restrictions and treats `ask` as blocking. Agent `model` and command `agent`/`model` frontmatter do not switch models or agents automatically.
- **Mentions are bounded.** At most 5 files and 60,000 characters per message, first 400 lines of each file, project chats only; unsafe or missing paths are skipped without an error.
- **Compaction cost and scope.** Compaction uses the Fortytwo provider and records token usage in the ledger; it refuses while a reply is active, needs more than two turns, and replays only a summary plus later turns to the model (local storage keeps every turn).
- **MCP relies on your configuration.** Local MCP entries spawn whatever `command` the config names, remote entries use the headers you configure, calls time out after 20 seconds, and MCP tool output is treated as untrusted data.
