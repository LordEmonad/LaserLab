# Agent team

Use a team for a text-only review with a planner, reviewer and optional tester. Try `/team 3 Review the workshop schedule above. Give me one revision, the biggest remaining risk and a way to test it.`

“Use three agents” goes to ordinary chat, where Fortytwo can [start subagents](Chat.md#use-subagents-in-chat) without a separate confirmation. For project work or [background agents](Chat.md#run-agents-in-the-background), use ordinary chat. For a text review with a cost preview, use `/team`. Team review stays available when chat delegation is off. **Agent access** grants do not give the team file or command tools.

1. In a plain text chat, choose **Tools → Agent team** or send `/team` followed by your goal. The review panel opens.
2. Choose **2 specialists** for a planner and reviewer or **3 specialists** to add a tester. They work independently on your goal. The tester proposes checks you can perform. All roles use the same [selected chat model](Providers.md).
3. Review **Preview shared context** when available. Uncheck **Include recent text exchanges** to send only the goal for this run. That choice leaves the original conversation intact. Future ordinary messages still use the usual chat history.
4. Review the maximum reservation and select **Start team**. The editor uses the finished reviews to write one answer in this conversation. Expand a specialist’s row to inspect its individual notes and estimated cost. Ask follow-up questions as usual.

## What is shared

Specialists receive the goal and up to six eligible text exchanges shown in the preview. The editor also receives the completed specialist notes. Each previous user message is limited to 2,000 characters and each answer to 3,000. For earlier team turns, only the question and final answer appear in the preview. Earlier Ollama and LM Studio exchanges are excluded from hosted team requests. The team has no web, file, project, attachment, computer or generation tools. Leave sensitive information out of the goal and check the preview before sending.

## Cost and recovery

Allow up to three requests with two specialists, or four requests with three. For paid APIs, the panel checks the total reservation against the workspace and per-turn spending limits. Each request reserves the maximum possible prompt and its reply allowance. The ledger replaces that reservation with an estimate based on reported usage. Ollama and LM Studio use local resources. Codex uses your ChatGPT plan. A reduction in available budget can prevent the editor from starting. No automatic retries occur.

A single team has five minutes to finish. If one of three specialists fails, the editor can use the two completed reviews. Fewer than two completed reviews leave the available notes in the chat and skip the editor.

Closing the tab leaves work running on the server. Reopen the conversation to see progress or select **Stop reply** to cancel outstanding requests. If the server stops, reopen the conversation to review saved results and interrupted work. A request with no final usage report can leave money reserved. Check the provider’s usage record before retrying.

[Back to chat](Chat.md)
