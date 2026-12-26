# Chat with your project

Choose a [connected model](Providers.md) in the header. If the model offers reasoning controls, use the selector beside Send. For paid API calls, the workspace ledger reserves the full possible prompt, reply allowance and any search budget. The actual charge can be smaller. Check provider usage after an interrupted stream.

## Ask for a tool

Try “show me my local library”, “run the tests”, “show me the diff”, “search chats for Night Ferry” or “run the project checks every Tuesday at 4 PM for three runs”. For a recognized request the composer shows its destination. Press Send or select the suggested action. Choose **Use chat** to discuss the request instead. Open **Tools** in the header for examples and a searchable list. Selecting an example inserts a draft.

Clear commands work locally with any chat model selected. In eligible chats, models with tool support can also suggest a tool for a less direct request. A suggestion opens once in the active tab. Use the saved button to revisit it later. A task can still require a project, target, budget or confirmation. Open the result of a completed local generation and select **Make routine** to reuse its prepared direction. Scheduled renders use their saved text and cannot upload a reference or call imgnAI.

On a phone, swipe right from a little inside the left edge to show navigation. Swipe left on the panel to close it. Pull down on the heading of a chat or Studio panel to dismiss it. Swiping over an unzoomed still moves between available items in the viewer. Buttons remain available while zoomed and for keyboard navigation.

**Ctrl+K** searches conversation titles. **Ctrl+Shift+O** opens a new chat. Press Enter to send or Shift+Enter for a new line. On touchscreens use the send button. The options menu renames, exports or deletes the conversation. Deletion keeps cost totals and applied edits. It removes undo history. Closing the tab leaves work running on the local server. Stop from the active chat to cancel.

## Choose permissions

The **Permissions** shield in the chat header opens the controls. You can also type “open permissions”. **Review first** is the default. Select the actions you want and choose **Enable hands-free**. The lightning icon shows when it is active. Choices use tab session storage for this workspace. They can survive a reload or a restored browser session. Choose **Review first** to turn them off for new requests and use Stop on any work already underway.

| Permission                 | Example                                                   | What can run                                                                                                                                                                                                                                                                                              |
| -------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run local checks           | “Run the tests”                                           | Supported isolated checks on the selected project. Check the report for skipped files or tests.                                                                                                                                                                                                           |
| Apply checked edits        | “Fix the clock, run the tests and show me a preview”      | Connect a folder first. Applies only to that project. LaserLab checks the original, runs supported checks, rechecks saved files and keeps Undo. A failed check, changed source, missing coverage or interruption can leave a proposal for review. Some checks may be skipped. See the individual results. |
| Generate on this PC        | “Make a poster for the launch” followed by “Make it dusk” | A compatible chat model prepares a brief. The local queue can render it and reuse the latest eligible still in this chat. The model receives chat context and may cost money. Use **Keep private** for direct private work.                                                                               |
| Run isolated browser tasks | “Use the practice browser to select Europa and launch”    | Explicit practice or selected project tasks only. Up to six steps and $0.06. Fortytwo sees the goal and filtered page text and controls. Screenshots stay local.                                                                                                                                          |
| Search the web             | “Search the web for the first Wright Flyer flight”        | A direct search can incur up to four queries and $0.032 extra. Queries leave the device.                                                                                                                                                                                                                  |
| Use imgnAI credits         | “Make an image of a ferry at sunrise”                     | Only if enabled with a numeric per-request cap and a compatible saved default. One prepared image or video request at a known estimate within both caps. Uploads, references and uncertain pricing stay in review.                                                                                        |

The switches for checks and local generation are preselected when setting up hands-free. Nothing runs from opening this sheet. Paid rendering, web, browser and folder writes have separate switches. You can limit an individual request with “review only” or “ask me first”. Use **Review first** when you need a firm pause between planning and execution. Explicit direct generator workflows, ambiguous targets, dictated tool handoffs, new schedules, script approvals, external sites and Windows controls have additional review steps.

Saving the same brief, opening history or refreshing a chat cannot grant fresh permission. The receipt shows when an edit needs review, when saved files were checked, and how many local renders completed. For a still based on a prior local result, choose **Open in library → Compare with source**. Drag the divider or use the arrow keys. In a gallery selection you can also compare two available stills.

## Ask a team

Choose **Tools → Agent team** or type “use three agents to review my plan”. [Preview the context and cost](Team.md) before starting. The specialists work in parallel, then an editor combines their notes into a single answer in this chat.

## Compare models

Select a Fortytwo model, type a prompt in a fresh chat and choose **Compare models**. Confirm to create three separate conversations. LaserLab shows each answer, elapsed time, estimated cost and output tokens. Choose **Continue** to keep chatting with one model. Closing the comparison leaves unfinished replies running. Attachments and an audit summary can be included. Folder and Web tools are disabled for the comparison.

If your device loses its connection after the workspace confirms a comparison, keep the panel open. LaserLab reconnects to the same replies without submitting another request. If submission was never confirmed, first check **Conversations** for completed or running chats. Stopped replies can leave a reservation when the provider has yet to report usage.

## Share context

For images, choose a Fortytwo, OpenAI API or Claude API model. Ollama, LM Studio and Codex accept text input. Drop or paste an image, or choose files with the paperclip. Attach up to eight items with a combined 12 MiB limit after encoding. Use PNG, JPEG or WebP images up to 8 MiB each, UTF-8 text and code, or PDFs with extractable text. PDF processing runs in the browser. Text is limited to 300,000 characters per file. For scans and diagrams, attach page images. Files and screenshots can contain personal data. The filters cannot catch every secret.

Use the flask to include measured findings from a finished audit. Chat sends the bounded summary and prior conversation to the selected provider model. Start a new chat before changing who may see your conversation. Earlier Ollama and LM Studio turns are excluded from hosted chat history. Eligible hosted turns can be reused if you change hosted providers in the same conversation. At most 60 prior complete turns are replayed, subject to size limits. Earlier omissions are flagged. History lives in the local SQLite database as plain data, including uploads and the before and after contents of changed files. Keep the workstation and backups private.

Web is optional and applies to one Fortytwo text-only reply. Search requires provider and key support. It allows up to four searches, with additional fees. Generated queries leave the zero-retention scope. A thread with attachments, repository work or audit data cannot enable Web.

## Work in a folder

Choose a model with tool support. Connect a trusted source folder you can share, or choose an empty directory to start a project. The model receives eligible relative names and can read excerpts, search source and propose coordinated changes across files. The scanner excludes hidden, generated, oversized, linked and apparently sensitive files. A narrow exception allows masked copies of browser scripts containing certain token literals. Credential detection is best effort. Review the folder before connecting. [Workflow details](Workflows.md). Select a subproject for large repositories. The model gets up to 32 tool steps per turn. There is no arbitrary shell or deployment tool.

The server stages exact replacements or new source files including new subfolders, runs local diagnostics and supported JS/TS unit tests in memory, and shows the original and candidate results. New diagnostics or lost passing checks block approval. Check the scope carefully. Skipped checks and a lack of reported findings do not establish correctness.

In **Review first**, inspect the diff and use **Apply changes** to confirm before writing. A stale original, link or changed root blocks replacement. **Undo changes** checks the written bytes before restoring the snapshot and removing files created by that draft. These operations are for a single trusted user on a stable checkout. Do not run other writers during review. Keep version control and backups. A multi-file operation cannot guarantee recovery from power loss. Rebuild compiled apps and test the result in its target environment.

## Stay in control while the model works

Open **Project map & notes** to find a file or symbol. Pin a saved project note to include it on eligible project messages in this browser. Review the text from the composer, skip it once or unpin it. Only the note IDs are saved in browser storage. The workspace keeps the notes. Past replies can still quote them. Select the line you want to include in the message. During a reply, type a correction and choose **Steer**. The instruction joins the next model request. **Picked up** means the provider accepted the request. If the run ends first, the instruction stays marked undelivered. Earlier drafts remain available for comparison. Only the current draft can be approved.

For a static project with an index.html, choose **Play draft** before approval. Switch between **Original** and **Draft**, test desktop and phone layouts, and mark a problem to prepare a message with the location, browser errors and an optional screenshot. Review what you share before sending. **Refresh from disk** opens the current saved files. The finish report distinguishes proposed changes, applied files, a plain copy and a run without a draft. Expand the checks to see skipped work.

Creating a test copy switches the conversation to the new project. When a proposed folder name is taken, review the new numbered destination. The original stays in place. Create a new conversation to work in a different folder.
