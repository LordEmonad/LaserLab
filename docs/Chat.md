# Chat with your project

Choose a [connected model](Providers.md) in the header. If the model offers reasoning controls, use the selector beside Send. For paid API calls, the workspace ledger reserves the full possible prompt, reply allowance and any search budget. The actual charge can be smaller. Check provider usage after an interrupted stream.

For project work with Laser Blue, [check the coding engine](#choose-a-coding-engine) before sending. For LaserLab’s tools, plan mode, custom agents, project rules, MCP servers, web search and compaction, see [agent tools and project setup](Agent-tools.md).

For [ChatGPT via Codex](Providers.md#codex-with-chatgpt), expand **ChatGPT model** in the picker. This browser remembers your selection. Choose **CLI default** to clear it. When available, the reply header shows the model reported by Codex. Check **Activity** for rerouting.

To check compatibility before sending, open **Choose model → Model diagnostics**. Inspect another model without switching chats. **Recheck** reads the host configuration without starting inference. See [connection and spending checks](Providers.md#model-diagnostics) for limits and recovery.

## Keep track of work

Open the **Background activity** bell in the chat header. Switch between active replies, agent teams, media jobs, Task studio runs and audits. Select an item to open its conversation, library entry, history or report. Up to four conversations can reply at once, with one active reply per chat. A generator can still queue jobs.

The bell counts new completions first, then active work. **Recently finished** lists up to 24 results. Open a result or choose **Mark all read**. If you left a new chat with an unsent message or file, choose **Resume unsent draft** in the same tab. Stop a job from its own screen.

**Browser alerts** are optional. Check the box to request browser permission on this device. In supported browsers a background tab can send a generic completion notice without chat names, prompts or results. Leave LaserLab open. A suspended phone tab may catch up only when you return. If the panel shows **Reconnecting**, it is displaying the last known status. Use **Retry** to refresh status without submitting the work again.

## Ask for a tool

Try “show me my local library”, “run the tests”, “show me the diff”, “search chats for Night Ferry” or “run the project checks every Tuesday at 4 PM for three runs”. For a recognized request the composer shows its destination. Press Send or select the suggested action. Choose **Use chat** to discuss the request instead. Open **Tools** in the header for examples and a searchable list. Selecting an example inserts a draft.

Clear commands work locally with any chat model selected. In eligible chats, models with tool support can also suggest a tool for a less direct request. A suggestion opens once in the active tab. Use the saved button to revisit it later. A task can still require a project, target, budget or confirmation. Open the result of a completed local generation and select **Make routine** to reuse its prepared direction. Scheduled renders use their saved text and cannot upload a reference or call imgnAI.

On a phone, swipe right from a little inside the left edge to show navigation. Swipe left on the panel to close it. Pull down on the heading of a chat or Studio panel to dismiss it. Swiping over an unzoomed still moves between available items in the viewer. Buttons remain available while zoomed and for keyboard navigation.

**Ctrl+K** searches conversation titles. **Ctrl+Shift+O** opens a new chat. Press Enter to send or Shift+Enter for a new line. On touchscreens use the send button. The options menu renames, exports or deletes the conversation. Deletion keeps cost totals and applied edits. It removes undo history. Closing the tab leaves work running on the local server. Stop from the active chat to cancel.

## Choose a coding engine

**OpenCode** is the default for eligible project messages in Preview 5. The installers include OpenCode 2.4.3. Source checkouts use it when installed. Choose Laser Blue and the default agent, enable subagents and turn off **Web**, **Plan** and **Background**. Enter a project task without attachments or included notes. Check the engine beside the message box. **Agent access → Coding engine** saves your choice for this project chat immediately. Other messages follow LaserLab’s usual routing.

A new OpenCode session can see up to six recent OpenCode exchanges in the same project chat. Previous grants and tool logs stay out of that context. With no direct grants it works in a temporary copy for review. **Edit files**, **Run commands** and **YOLO** act on the real project. Both **Swarm** and **Persistent** work with either setup. During an OpenCode job you can steer the lead or stop the whole job. Choose **LaserLab** before starting for individual worker controls, interrupt, follow-up, monitoring timers or job recovery. See [OpenCode inside LaserLab](OpenCode-engine.md) for permission details and limits.

## Choose permissions

**Plan** with a trusted project to investigate without file edits. In editing mode, direct folder creation, moves and deletions can happen immediately, including under **Review first**. These actions appear in Activity. Deletion can clear a project and has no undo. [See which tools can run](Agent-tools.md#tools-reference) and keep a backup.

The **Permissions** shield in the chat header opens the controls. You can also type “open permissions”. **Review first** is the default. Select the actions you want and choose **Enable hands-free**. The lightning icon shows when it is active. Choices are saved for this workspace in this browser and can survive a restart. Choose **Review first** to turn them off for new requests. Check the separate [agent defaults](#choose-chat-defaults) and **Agent access** controls too. Stop ongoing work from the chat where it runs.

| Permission                 | Example                                                   | What can run                                                                                                                                                                                                                                                                                              |
| -------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run local checks           | “Run the tests”                                           | Supported isolated checks on the selected project. Check the report for skipped files or tests.                                                                                                                                                                                                           |
| Apply checked edits        | “Fix the clock, run the tests and show me a preview”      | Connect a folder first. Applies only to that project. LaserLab checks the original, runs supported checks, rechecks saved files and keeps Undo. A failed check, changed source, missing coverage or interruption can leave a proposal for review. Some checks may be skipped. See the individual results. |
| Generate on this PC        | “Make a poster for the launch” followed by “Make it dusk” | A compatible chat model prepares a brief. The local queue can render it and reuse the latest eligible still in this chat. The model receives chat context and may cost money. Use **Keep private** for direct private work.                                                                               |
| Run isolated browser tasks | “Use the practice browser to select Europa and launch”    | Explicit practice or selected project tasks only. Up to six steps and $0.06. Fortytwo sees the goal and filtered page text and controls. Screenshots stay local.                                                                                                                                          |
| Run shell commands         | “Check the Git status of this project”                    | The main assistant can run arbitrary commands as your user. Commands can change files outside the project and have no LaserLab undo. This grant persists until changed. Subagents need a separate grant per message.                                                                                      |
| Search the web             | “Search the web for the first Wright Flyer flight”        | The search limit is adjustable in Model defaults. Each query can cost $0.008 extra.                                                                                                                                                                                                                       |
| Use imgnAI credits         | “Make an image of a ferry at sunrise”                     | Only if enabled with a numeric per-request cap and a compatible saved default. One prepared image or video request at a known estimate within both caps. Uploads, references and uncertain pricing stay in review.                                                                                        |

The switches for checks and local generation are preselected when setting up hands-free. Nothing runs from opening this sheet. Paid rendering, web, browser and folder writes have separate switches. For draft review, choose **Review first**, leave **Agent access** clear and ask for a proposal. Use **Plan** to withhold built-in project edits and commands. Explicit direct generator workflows, ambiguous targets, dictated tool handoffs, new schedules, script approvals, external sites and Windows controls have additional review steps.

Saving the same brief, opening history or refreshing a chat cannot grant fresh permission. The receipt shows when an edit needs review, when saved files were checked, and how many local renders completed. For a still based on a prior local result, choose **Open in library → Compare with source**. Drag the divider or use the arrow keys. In a gallery selection you can also compare two available stills.

## Make a still with ChatGPT

Choose **ChatGPT via Codex** and ask “Make a poster with ChatGPT. Show the ferry arriving at dusk.” Choose **Review image**, edit **Image brief**, then choose **Generate with ChatGPT**. For ordinary single images, **Prefer ChatGPT Images** is on by default in the picker on this device. Turn it off to use your usual image settings. On an eligible ChatGPT brief for another renderer, choose **Use ChatGPT Images** to switch for one request.

By default the image tool receives only the approved brief. For a revision, select one earlier PNG from the same chat each time you want to share it. Results appear in the chat and carry a **ChatGPT** label in **Local library**. Availability and limits depend on your signed-in account. See [ChatGPT Images](Providers.md#chatgpt-images) for privacy and recovery.

## Use subagents in chat

Choose a Fortytwo model with tool support. Try this in a new text chat without opening a folder.

> Use two subagents in parallel to plan a weekend coding workshop. Ask one to draft a schedule and the other to identify risks. Have the schedule agent delegate a check of the break times to a third subagent. Combine their findings.

Each subagent gets its own assignment and uses the same model as the main reply. Without a folder, agents can analyze text but have no file or web access. With a trusted project open, they can inspect eligible files. The LaserLab engine also supports fetching public pages. Turn on **Plan** to investigate without editing.

For a reviewable change, open an editable project and try “Use two subagents to draft a README update and a separate test file. Combine their drafts for my review.” Keep **Review first** on and leave **Agent access** clear. Inspect the combined diff, then choose **Apply changes** when ready.

**Sending can start paid work immediately.** The model can also delegate when it finds independent work. Check **Settings → Subagents** before sending. The defaults allow two levels below the main assistant, eight subagents per turn and three simultaneous subagent requests. Choose **Off** under **Delegation depth** to disable delegation for new turns in this workspace on this device.

- Expand the subagent count in the reply to see which agents actually started. Select a row to inspect its assignment, status, elapsed time, output and activity. OpenCode reports usage for the whole turn. LaserLab also shows cost estimates by worker. Expand a tool call to see available arguments and results. Sensitive or long details may be hidden or shortened.
- With the LaserLab engine, use **Steer** on a row to update that agent before its next request. **Pause** lets the current step finish. **Resume** lets the agent continue. **Stop** ends that branch, including its descendants. **Stop reply** cancels the current turn. Separate background chats have their own Stop controls.
- In ordinary LaserLab chat, the assistant waits for each foreground batch. With [Swarm](#start-a-swarm), [Persistent or YOLO](#use-yolo-and-persistent), the lead can work alongside its workers. Each worker reports back separately. The lead waits for all reports before finishing.

If the tree never appears, check **Activity** for a declined request, confirm the model and check [delegation limits and permissions](Agent-tools.md#subagent-limits-and-permissions).

**Why does privacy affect delegation?** Fortytwo subagents process their assignments online. A request to keep the conversation on your device blocks delegation. Choose a local model for sensitive work. In Preview 5, a requirement like “The application must work offline after setup” describes the finished app. You can still use Fortytwo to build it. Check that the prompt and project excerpts are safe to share.

### Choose chat defaults

In Preview 5, open **Settings → Chat defaults** to reuse choices across chats and restarts. All three options start off. LaserLab saves them for this workspace in the current browser or desktop profile.

- **Persistent by default** lets the lead work toward a goal across multiple rounds. This can use substantial credits.
- **Background by default** sends each eligible request to a fresh, independent chat. Include all the context it needs in the message.
- **YOLO project** lets you choose a connected project. Check the path, select **Trust this project for YOLO**, read the warning and confirm **Enable YOLO by default**. This grants immediate edits and commands for future eligible messages in that project. Commands can affect files outside the folder. LaserLab checks both the project ID and the path. A different project at the same path needs its own approval. Choose **Remove YOLO trust** to revoke this default.

Check **YOLO**, **Persistent** and **Background** by the message box before sending. Change them for one request, or select **Agent access → Clear choices** to clear the current message’s options. [Swarm](#start-a-swarm) is a one-message choice. Saved defaults remain in place. Changing a default has no effect on work already running.

Use **Web default** to jump to [hosted search settings](#share-context). That setting applies across the workspace. Agent jobs skip hosted search, but permitted commands and URL fetches can still use the network.

Simple greetings like “hi” stay in ordinary chat. **Plan** and requests for review only keep YOLO off. For example, “Review the renderer and show me a plan first” withholds direct changes. A design constraint like “Avoid generic dashboard aesthetics” still allows implementation. Attachments, included notes and custom agents can also make a request ineligible for job defaults.

### Give subagents project access

Open a trusted project in a regular Fortytwo chat. Use the default agent, remove attachments and included notes, and leave **Plan** off. Choose **Agent access** in the composer, select only what the assignment needs, then choose **Apply to this message**. The choices cover nested agents too. One-message overrides expire after sending and [saved defaults](#choose-chat-defaults) apply again to eligible turns. Plan and review-only requests block both grants.

To edit files without shell access, include an explicit instruction such as "Update the report. No shell commands." Then choose **Edit files** in **Agent access**. LaserLab keeps **Run commands** and **YOLO** off for that message. The command ban alone never grants editing permission.

- **Edit files** allows checked writes immediately, even under **Review first**. Ask each worker to handle different files. Expand its **File changes** to inspect the diff. Once the chat is idle, choose **Undo → Confirm undo** to restore an eligible change. Undo checks the current files first. Start with the newest change if several touched the same file.
- **Run commands** allows arbitrary commands as your user, without a prompt for each command. Even with **Edit files** off, commands can change files outside the project. Check live output and exit status in the agent’s activity. LaserLab cannot undo command effects.

If an edit says **Nothing written**, check the worker’s activity for a failed correction. It may be able to [retry against its staged changes](Agent-tools.md#correct-a-staged-edit). Check **File changes** for what actually reached disk.

For a long command, the preview keeps the latest complete lines from each output stream. A truncation mark means some output was omitted. Check the exit status and any final errors. An interrupted command may already have made changes.

Try “Have one subagent fix the typo in README.md and a second fix the heading in docs/Setup.md. Apply both changes and report what changed.” Enable only **Edit files**. Back up the project first. Stopping a worker leaves completed changes in place.

### Use YOLO and Persistent

In a regular Fortytwo chat with subagents enabled, choose the default agent. Use a self-contained request of up to 20,000 characters, without attachments, included notes or private material. Open **Agent access**, select **YOLO**, **Persistent** or both, then choose **Apply to this message** and send. These jobs run with **Web** off. Check **Run in background** if you want a fresh, independent chat. Leave it off to work in this conversation.

- **YOLO** requires an attached project with **Plan** off and a request that allows changes. The lead and nested work agents can immediately apply checked edits and run arbitrary commands as you. Commands can affect files anywhere your account has access. **Undo** covers recorded edits only. Keep credentials out of the project and back up your work first.
- **Persistent** keeps working toward your goal. Use **Steer** to add instructions to the same goal. Persistent grants no extra access. Use it alone for checks, or add **Edit files** to allow checked edits without shell access. With OpenCode, Persistent alone can also produce a draft for review.

You can also type `/goal <your goal>` or `/persistent <your goal>`. As you enter the goal, the composer selects **Persistent** and clears prior edit, command, YOLO, Swarm and background choices. Review the draft and reselect any access you need before sending. A project slash command with the same name takes priority.

For monitoring, choose the LaserLab engine and try “Watch `status.txt` in this project until a line says `Build complete`. Wait between checks and tell me when you see it.” The lead can rest between checks without making model calls. A timer or a **Steer** update wakes it. Keep the local server running. LaserLab will not restart the job after a crash.

Persistent has no fixed deadline, call cap or round limit. Model calls can keep using credits until the lead considers the goal complete, gets blocked, stops making progress, hits an error or runs out of budget. Inspect the agent tree for actual checks and results. Spending limits and [subagent limits](Agent-tools.md#subagent-limits-and-permissions) still apply. Use **Stop** at any time. Completed changes remain in place.

### Start a Swarm

Choose **Swarm** beside the message box or in **Agent access** for one request. You can combine it with **Persistent**, **YOLO** and **Background**. Swarm alone grants no direct access to change your project. It uses additional model calls. Check **Settings → Subagents** for a depth of at least 2, at least 3 agents including the lead and at least 2 concurrent calls. Depth 3 allows a worker to delegate again.

[OpenCode](OpenCode-engine.md#run-and-monitor-a-job) asks the lead to launch parallel workers in its first response. Inspect the tree to see which workers actually started. The planning checks and controls below apply to the LaserLab engine.

The lead first plans two to four parallel assignments, subject to your limits. Give the workers distinct responsibilities and ask the lead to handle integration. LaserLab checks the batch before starting workers and allows one correction for an invalid plan. If it cannot launch a valid group, it reports the problem. Expand the lead in the agent tree to see what happened. Laser Blue Swarm uses direct tool calls without extended reasoning for the split, routine file lookups and hands-on worker steps. A tool error can bring reasoning back for recovery. The lead uses your selected effort for integration and final review. The reply allowance and spending checks still apply.

For a product that needs to run offline, say so in a separate sentence. For example, "The finished simulator must run on Windows and macOS with the network disconnected after setup." LaserLab can attach that sentence directly to each worker's instructions. Look for **Product requirements attached** in the lead's activity. Instructions like "Keep this job offline" still block hosted delegation.

Each active worker shows the current stage and when it last received data. Expand a finished model request to compare local preparation and queue time with the time to response headers, first packet, first output and first tool call. A packet may only be a heartbeat. Tool arguments can take time to finish streaming. LaserLab waits for a complete response before running a tool.

**Steer** queues an instruction for the lead’s next request. **Interrupt & steer** discards an in-flight lead reply to send the update sooner. An interrupted call can still be billed and its usage may stay unconfirmed. A running command, edit or child agent continues. If the lead is between model requests, the update queues.

### Follow up with a worker

Use the LaserLab engine for worker follow-up. Workers in Swarm, Persistent and YOLO jobs share the job’s agent tree. Leave **Background** off to keep the job in this chat. Each parent can continue its own work, send instructions or wait for its workers. Waiting itself makes no model requests. Other active workers can still use credits.

- **While the worker runs**, expand its row and choose **Steer** to add instructions.
- **After a worker finishes or fails**, expand its row and choose **Follow up** while its parent is active. Enter the next assignment and choose **Send follow-up**. This uses the job’s current permissions and can spend credits immediately. It also works for nested workers. Stopped workers stay stopped.
- **After the job ends**, leave the message box empty. Choose a completed or failed worker directly under the lead from **Finished agent** and select **Follow up with agent**. You can also choose **Follow up** in its expanded row. Review **Agent access** and choose **Apply to this message**. Check the target above the message box, enter the next instruction and send.

In the worker’s expanded row, **Latest follow-up** shows its current assignment. Expand **Previous replies** to see earlier results and steering for that worker.

A follow-up after the job ends starts a new job in the same chat with the original project and model. Allow at least two levels and two agents in **Settings → Subagents**. The worker receives the original assignment and reply plus up to four recent follow-ups. Edit, command and YOLO access start off. Swarm and Background are unavailable for this follow-up.

For example, select the worker that tested the keyboard controls and ask “Check the same shortcuts with the sidebar closed. Report any changes.”

### Recover a failed job

For OpenCode, check the project files, command results and usage, then send a fresh request describing what remains. The retry and resume options below apply to the LaserLab engine.

Each model request has its own output limit. In Preview 5, if an agent hits that limit, LaserLab discards the clipped reply and its tool calls. Earlier changes remain on disk. When usage is confirmed and budget allows, the agent can [retry a smaller step](Agent-tools.md#subagent-limits-and-permissions). Each retry is a separate paid request.

Use **Resume job** after a failure, stop, interruption, limit or blocker. It prepares a new request in the original chat. Earlier changes remain on disk. Inspect **Activity**, command results, changed files and estimated cost first.

1. Attach the original project if needed, leave the message box empty and choose **Resume job**. LaserLab selects the original Fortytwo model and reasoning effort. The draft restores the goal and available instructions for the lead, then asks it to verify prior work. Restate important instructions sent only to individual workers.
2. Review **Agent access**. Permissions and modes start off, even for a trusted project. Select only what the remaining task needs. Choose **Swarm** to split the work again or **Persistent** for ongoing checks. The job stays in this chat.
3. Optionally select **Include saved worker results** to share a [limited report](Agent-tools.md#resume-an-unfinished-job) with the new lead. It can include answers from completed direct workers, paths of applied edits and command counts. Review worker answers for sensitive content before sharing.
4. Choose **Apply to this message**, review the draft and press **Send**. Mention any actions that must run only once. **Cancel resume** clears the resume options and keeps the editable draft.

Use **Try again** for the original prompt or [Follow up with agent](#follow-up-with-a-worker) for one worker’s assignment. No job restarts automatically.

### Run agents in the background

Use a regular Fortytwo chat with subagents enabled and no attachments or included project notes. These options open separate conversations. For parallel work inside a single job, see [Start a Swarm](#start-a-swarm).

- **Independent chat.** Choose the default agent, turn off **Web** and select **Agent access → Run in background → Apply to this message**. Send a self-contained request of up to 20,000 characters. The new chat gets that message and any attached project, without previous chat history. Use **Open chat** in the notice or find it in **Background activity**.
- **Linked worker.** In ordinary chat, ask “Start a background subagent to review the tests for missing cases. Tell me when it starts.” Look for **Background agents** in the reply. Select a worker to open its chat or stop it from the row. Use **Parent chat** to return. Keep the same model, project and agent selected. LaserLab adds the completed report to your next eligible message to the parent. There’s no extra model call while the parent is idle.
- **Follow-up.** After the worker finishes, try “Ask that same background agent to check the keyboard controls too.” It can reuse its last four assignments and replies. Review edit and command access for the new turn. Sending your own message directly in the worker chat makes it independent for future requests. The parent can still check its original assignment.

Both support research and explicitly authorized work. Use a foreground turn for reviewable agent drafts. Background chats count toward the four active replies. Keep the local server running. Switching chats or closing a browser tab leaves work running. A server restart interrupts unfinished work and keeps the last saved progress. Check changes and provider usage before retrying. Interrupted agents do not resume automatically.

## Ask a team

Choose **Tools → Agent team** or type `/team 3 Review my plan` for a separate, text-only review. [Preview the context and cost](Team.md) before choosing **Start team**. Two or three specialists work in parallel, then an editor combines their notes into a single answer in this chat.

## Compare models

Select a Fortytwo model, type a prompt in a fresh chat and choose **Compare models**. Confirm to create three separate conversations. LaserLab shows each answer, elapsed time, estimated cost and output tokens. Choose **Continue** to keep chatting with one model. Closing the comparison leaves unfinished replies running. Attachments and an audit summary can be included. Folder and Web tools are disabled for the comparison.

If your device loses its connection after the workspace confirms a comparison, keep the panel open. LaserLab reconnects to the same replies without submitting another request. If submission was never confirmed, first check **Conversations** for completed or running chats. Stopped replies can leave a reservation when the provider has yet to report usage.

## Share context

For image attachments, choose a compatible Fortytwo, ChatGPT via Codex, OpenAI API or Claude API model, or [an Ollama model with confirmed vision support](Providers.md#ollama-or-lm-studio). LM Studio accepts text. Codex receives images attached to the current turn. Reattach a screenshot if the model needs to inspect it again.

Drop or paste an image, or choose files with the paperclip. Attach up to eight items with a combined 12 MiB limit after encoding. Use PNG, JPEG or WebP images up to 8 MiB each, UTF-8 text and code, or PDFs with extractable text. PDF processing runs in the browser. Text is limited to 300,000 characters per file. For scans and diagrams, attach page images. Files and screenshots can contain personal data. The filters cannot catch every secret.

Use the flask to include measured findings from a finished audit. Chat sends the bounded summary and prior conversation to the selected provider model. Start a new chat before changing who may see your conversation. Earlier Ollama and LM Studio turns are excluded from hosted chat history. Eligible hosted turns can be reused if you change hosted providers in the same conversation. At most 60 prior complete turns are replayed, subject to size limits. Earlier omissions are flagged. History lives in the local SQLite database as plain data, including uploads and the before and after contents of changed files. Keep the workstation and backups private.

Hosted web search is on by default for eligible text chats on supported Fortytwo models. Close the Web chip (**Turn off Web**) to skip one reply, or turn off **Settings → Model defaults → Web search → Always enable Web** and choose **Save defaults**. YOLO, Persistent, Swarm, background jobs, private requests, Play draft and Compare keep Web off. Web also works beside project tools and with uploads. Generated queries can include project or upload content and go to an external search provider outside Fortytwo’s zero-retention scope.

Choose a maximum of 1, 4, 8, 16, 32 or 56 searches per reply. The default is 56. [Fortytwo charges $0.008 per search](https://docs.fortytwo.network/docs/pricing), up to $0.448 for 56, in addition to tokens. LaserLab can lower the allowance to fit your spending limits. Activity shows the allowance and actual usage. Each new reply gets a fresh allowance. [Fortytwo limits](https://docs.fortytwo.network/docs/web-search) still apply.

## Work in a folder

Choose a model with tool support. Connect a trusted source folder you can share, or choose an empty directory to start a project. The model receives eligible relative names and can read excerpts, search source and propose coordinated changes across files. The scanner excludes hidden, generated, oversized, linked and apparently sensitive files. A narrow exception allows masked copies of browser scripts containing certain token literals. Credential detection is best effort. Review the folder before connecting. [Workflow details](Workflows.md). Select a subproject for large repositories.

The hands-free **Run shell commands** grant covers the main assistant only. Workers need [Run commands](#give-subagents-project-access) or [YOLO](#use-yolo-and-persistent) for that message. Plan mode and applicable agent restrictions block shell access. See [agent tools and project setup](Agent-tools.md) for LaserLab tools and [OpenCode permissions](OpenCode-engine.md#choose-what-can-change) for OpenCode.

With the LaserLab engine, tell the model where to work — for example “make a folder in ~/projects called laser test and work in it” or “switch to ~/projects/site”. It can open or create the folder (`open_project`), move the conversation to that project and continue working in it, and use `create_folder`, `move_path` and `delete_path` to create, rename or move and delete files or folders inside the active project. Deletions are immediate, confined to the project and recorded in Activity (`delete_path` with `.` clears the folder’s contents while keeping the folder). Plan mode withholds these actions.

The server stages exact replacements or new source files including new subfolders, runs local diagnostics and supported JS/TS unit tests in memory, and shows the original and candidate results. New diagnostics or lost passing checks block approval. Check the scope carefully. Skipped checks and a lack of reported findings do not establish correctness.

For a proposed draft in **Review first**, inspect the diff and use **Apply changes** to confirm before writing. A stale original, link or changed root blocks replacement. **Undo changes** checks the written bytes before restoring the snapshot and removing files created by that draft. These operations are for a single trusted user on a stable checkout. Do not run other writers during review. Keep version control and backups. A multi-file operation cannot guarantee recovery from power loss. Rebuild compiled apps and test the result in its target environment.

## Pick up a project

In **Project map & notes**, choose **Draft handoff**. LaserLab uses local records to summarize recent changes, checks, audits and branch activity. Review the suggested next step, add any missing context and choose **Save locally**. You can also write your own note. Each project holds up to 20 notes of 2,000 characters each.

Check **Share with** before sending. Select a note for the next eligible message or **Pin** it for later chats with that model and folder in this browser. Pins follow the connection ID, so review them after changing the underlying local or Codex model. **Skip pinned notes once** leaves them saved. Editing a note resets existing selections and pins across devices. Clearing notes leaves project files and past conversations intact. Replies can still quote previously shared text.

## Test a draft before writing files

1. Open a trusted static project with an `index.html`. Use a model with tools and ask “Playtest the game on desktop and phone. Press Start, move right and check that Restart returns the score to zero.”
2. Check **Test draft** before sending. A clear playtest request can select it for you. Clear it to skip automated browser execution. For a manual review, keep **Review first** selected.
3. The model can receive measured findings. Screenshots stay on the host unless you select **Share frames with** the displayed provider for this turn. This option requires image support and is hidden for private requests or when files are attached. Screenshots can reveal page content even after masking.
4. Expand **Browser tests**. Compare the recorded actions, findings and available frames before and after input. Select a frame to enlarge or download it. Follow the latest pass when earlier versions are marked superseded. A changing screen alone cannot prove that a control worked.

With sharing enabled, compatible hosted models can receive the four individual frames. A vision-capable Ollama model receives one 640 × 640 grid only when all four captures are available. Desktop appears on the left, phone on the right. The top row shows the page at load and the bottom row shows it after input. Open the original frames in **Browser tests** for detail.

LaserLab can run up to four passes in isolated desktop and phone browsers and give the model a chance to revise the draft. Extra requests use the same spending controls. Confirm the result yourself with **Play draft**, especially if the app needs a server, a signed-in session or external assets. Testing alone grants no write permission.

## Stay in control while the model works

Open **Project map & notes** to find a file or symbol and select a line to include in your message.

Large folders can open with a **Partial project scan** notice. LaserLab gives priority to filenames and relative paths you mention, then documentation and source code. For example, asking about `src/physics.blood` moves that eligible file ahead of bulk measurements. Search covers the files in that turn’s scan. A path cannot override privacy filters, the directory traversal limit or the 2 MiB per-file limit.

The LaserLab engine can prepare a review draft from a partial scan. OpenCode, automatic application, static copies and previews require a complete scan of the eligible files. See [repository limits](Repository.md#what-the-evidence-supports) for details.

While a reply is running, tap **Status** or type “status?” for a local update. This keeps your draft intact and sends nothing to the provider. The Status button also leaves an unsent instruction in the composer. Live progress shows the current step, elapsed time and the last update when available. Bytes received describe the response so far. LaserLab cannot predict its final size or finish time.

Open **Activity** to inspect the main assistant’s timeline. Choose **Tools** to see calls or **Issues** to find problems when those filters appear. Expand a tool row for available arguments, results and timing. The subagent tree shows each agent’s own activity.

During a long request, look for the request number, stage, elapsed time, output allowance and any retries. Processing and tool counters show how many updates arrived from the model. **Preparing a tool call** means the model is still sending arguments. Check the tool row to see whether the action ran.

The agent tree counts running, queued and waiting workers separately. Expand a waiting worker to see whether it needs a report or is resting until the next monitoring check. **Pausing** takes effect before the next model request. **Command still running** means a command is already in progress.

**Cost pending** means usage for the current request has yet to arrive. **Est. so far** covers reported usage. If you see **Usage unconfirmed**, part of the budget may remain reserved. Check the provider’s usage record before sending another paid request.

To redirect the whole reply, type a correction in the main composer and choose **Steer**. This can stop work on earlier assignments. In ordinary LaserLab chat, the main reply accepts up to eight updates of 4,000 characters each per turn. Use **Steer** inside an agent’s row to update only that agent. OpenCode jobs accept updates to the lead only. For a plain OpenCode draft, wait or choose **Stop**.

| Receipt                  | What to do                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------- |
| **Queued**               | The instruction is waiting for the next model request. Choose **Withdraw** to remove it before sending. |
| **Sending**              | Wait for a receipt. The instruction can no longer be withdrawn.                                         |
| **Picked up live**       | Codex or OpenCode acknowledged the update. Check that the result follows it.                            |
| **Picked up**            | The provider accepted a request carrying the update. Review the final diff.                             |
| **Delivery unconfirmed** | Inspect the result first. LaserLab will not resend this instruction automatically.                      |
| **Undelivered**          | The reply ended first. Copy the instruction into a follow-up if it still applies.                       |

When **Live steering available** appears, Codex can take a correction mid-request. A rejected live update can return to the queue. A pending update temporarily hides the draft. Withdrawing the last queued update can reveal it again. Earlier drafts remain available for comparison. Only the current draft can be approved.

If the host restarts, reopen the conversation. A partial response may be visible. **Draft saved for review** means a checked proposal survived. Check the file status and diff even if the answer says the change is finished. A pending draft still needs approval. Check uncertain provider usage before sending another request.

If an older chat retired a new-file draft after a progress question, you may see **Recover draft**. LaserLab checks the original proposal against the current folder. Review the restored draft and choose **Apply changes** when ready.

For a static project with an `index.html`, choose **Play draft** before approval. Switch between **Original** and **Draft**, test desktop and phone layouts, and mark a problem to prepare a message with the location, browser errors and an optional screenshot. Review what you share before sending. On a phone, use **Back to chat** to minimize the preview and **Show preview** to return to the same frame. **Refresh from disk** opens the current saved files. The finish report distinguishes proposed changes, applied files, a plain copy and a run without a draft. Expand the checks to see skipped work.

Creating a test copy switches the conversation to the new project. When a proposed folder name is taken, review the new numbered destination. The original stays in place. Create a new conversation to work in a different folder.
