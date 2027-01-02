# Choose a model provider

LaserLab runs the workspace on your computer. The **model in the chat header** determines where the next request goes. A renderer, a browser task and a scheduled job each have their own settings. Check the destination before sending sensitive material.

Open **Settings → Model providers** to configure a connection. Select the model in the chat header, then start a fresh chat for a different provider. To change the starting model, open **Settings → Model defaults → New chats** and save your choice.

## Choose a connection

| Connection         | LaserLab model ID                                                                | Chat inputs                | Usage                     |
| ------------------ | -------------------------------------------------------------------------------- | -------------------------- | ------------------------- |
| Fortytwo · default | `fortytwo/laser-blue`, `deepseek/deepseek-v4.1-flash-1214`, `qwen/qwen4-35b-a3b` | Text and images            | Fortytwo API              |
| Ollama             | `ollama/local`                                                                   | Text and confirmed vision  | Your computer             |
| LM Studio          | `lmstudio/local`                                                                 | Text                       | Your computer             |
| OpenAI API         | `openai/gpt-4.1-mini`, `openai/gpt-4.1`                                          | Text and images            | OpenAI API                |
| Claude API         | `anthropic/claude-sonnet-4-6`, `anthropic/claude-haiku-4-5`                      | Text and images            | Anthropic API             |
| Codex              | `codex/chatgpt`                                                                  | Text and compatible images | Signed-in ChatGPT account |

The two local IDs refer to the models you select during detection. Choose a model that fits your hardware and supports your task. A server that lists a model may still reject structured replies, tool requests or long conversations.

### Fortytwo

Create a dedicated [Fortytwo API key](https://platform.fortytwo.network). In **Settings → Fortytwo API key**, paste the key and click **Save key**. Choose **Test connection** and set your spending limit. The desktop app can remember the key using Mac Keychain or Windows account protection. The server variable `FORTYTWO_API_KEY` takes priority if set. [Step-by-step setup](Setup.md#connect-a-model)

Fortytwo provides hosted web search, model-guided browser and computer actions, AI audit reviews and **Compare models**. The bundled [flight replay](Workflows.md#replay) runs without a provider account.

### Ollama or LM Studio

1. Install [Ollama](https://docs.ollama.com/quickstart) or [LM Studio](https://lmstudio.ai/docs/developer/core/server) on the **same computer as the LaserLab server**. Download a local chat model. For LM Studio, load the model and start its local server.
2. Keep the service on loopback. LaserLab looks for Ollama at `127.0.0.1:11434` and LM Studio at `127.0.0.1:1234`. When using a phone, these addresses still refer to the host computer.
3. Under **Model providers**, choose **Detect models** for that service. Select the local model in **Model**, then choose **Use model**.
4. Select the provider in the chat header and try “Reply with the word ready.” Keep the model server running during use.

Use a genuine local model, especially if your installation also offers cloud models. Check the local server's own settings. A loopback connection alone cannot establish what that service does with a prompt.

**Image input.** LaserLab enables Ollama image attachments and optional playtest frame sharing only when the selected model reports vision support. After restarting LaserLab or replacing a model, choose **Test connection** to refresh this evidence. If vision remains unavailable, use text or select a model that reports support. LM Studio currently accepts text.

For [draft tests](Chat.md#test-a-draft-before-writing-files), explicitly shared Ollama screenshots travel as one 640 × 640 grid when all four frames are available. You can still inspect individual full-size captures in chat.

If Ollama or LM Studio returns HTTP 500, 502, 503 or 504 before streaming starts, LaserLab can retry the local request once per turn. **Retrying local connection** appears in the reply activity. A new queued correction can prevent the retry. This recovery path never switches to a hosted model.

**Local models only** restricts LaserLab's chat model choices. It also blocks hosted provider tests and new sign-ins while enabled. This setting does not disable the entire computer's network access. Optional imgnAI services remain online, and browser speech recognition can use a network service. Review media defaults and existing routines separately.

### OpenAI API or Claude API

1. Create a dedicated API key through the [OpenAI developer platform](https://developers.openai.com/api/docs/quickstart/) or [Claude developer platform](https://platform.claude.com/docs/en/get-started). Check account access and provider limits first.
2. In **Model providers**, enter the key under **OpenAI API** or **Claude API**. Choose **Remember on this PC** only if you want Windows to protect a saved copy for the current account. Otherwise LaserLab holds the key in memory for the server session.
3. Choose **Save and enable**, then **Test connection**. This checks the provider's model list without requesting a generated reply. Availability for a particular model can still depend on your account.
4. Set the workspace spending limit, select a model and send a short test message without files. A generated response can incur charges.

For a managed installation, supply `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` through the server environment. Environment credentials take priority over keys stored by LaserLab. Restart the worker after changing its environment. Choose **Enable** if prompted. Never put a key in chat, a committed file, a screenshot or an issue.

### Codex with ChatGPT

Install the [official Codex CLI](https://developers.openai.com/codex/cli/) on the host. Check that `codex --version` works in the terminal that starts LaserLab. Restart the worker if you changed the executable search path.

1. Open **Settings → Model providers → Codex**. Choose **Sign in with ChatGPT** or use **Test connection** to check an existing sign-in. If the CLI already uses ChatGPT, skip the device code. If it uses an API key, switch to [ChatGPT sign-in](https://developers.openai.com/codex/auth/) in the CLI first.
2. If a code appears, select **Open sign-in page** and enter it only on the official page. Return to LaserLab and choose **Test connection**. Never paste account cookies or tokens into LaserLab.
3. When the status reads **Signed in with ChatGPT**, choose **Enable** if shown.
4. Open the chat model picker. Under **ChatGPT via Codex**, expand **ChatGPT model**. Choose a model from the live list or select **CLI default** to let the CLI choose.

The model choice stays in this browser. **CLI default** clears the browser's override. The connection ID `codex/chatgpt` stays the same. If a saved model becomes unavailable, reopen the list and choose a current model or **CLI default**.

When the CLI reports a model, the reply header shows its identifier. If Codex reroutes the request, the header shows the latest reported model. Expand **Activity** to see model changes. When no identifier appears, the exact model is unconfirmed.

#### Working with Codex

In a trusted project, try “Find the keyboard handler and draft a fix for repeated key presses.” Codex can request LaserLab tools to inspect eligible source, propose a diff or prepare a media brief. LaserLab handles workspace actions, approvals and [scheduled folder prompts](Workflows.md#routines). Check the selected folder, permissions and renderer before continuing.

Codex uses your ChatGPT plan online. Eligible conversation text and project excerpts can leave the host. **Local models only** blocks both Codex chat and ChatGPT Images. Ordinary chat runs in a temporary read-only CLI thread without native CLI tools, shell commands or CLI web search. With a compatible model, PNG, JPEG and WebP images attached to a message go to ChatGPT for that turn, including any project tool steps. LaserLab omits the pixels from later turns. Attach an image again to share it again. LaserLab retains its own chat history and controls file changes.

#### ChatGPT Images

Choose **ChatGPT via Codex**. If your signed-in account and model have access to the image tool, you can make one still at a time. There are three ways to open the review.

- Ask “Make a poster with ChatGPT. Show a paper observatory under an indigo sky.” Choose **Review image** on the brief.
- For ordinary single images, **Prefer ChatGPT Images** is on by default in the model picker on this device. Turn it off to use your usual image settings. Explicit requests for local H3 or imgnAI take precedence.
- On an eligible single-image brief prepared by ChatGPT for another renderer, choose **Use ChatGPT Images** to open the same review.

Edit **Image brief** (up to 4,000 characters). By default, the image tool receives only this brief. If the chat has an earlier completed local or ChatGPT image, **Share a reference with ChatGPT** lets you select one PNG. The limits are 16 MiB, 8 megapixels and 4,096 pixels per side. Check the thumbnail before approving, especially if the original was private. Choose **No image** to clear it.

Choose **Generate with ChatGPT** to send the brief and any selected image to OpenAI. Only this isolated generation step enables the native image tool. Sharing a reference requires a fresh selection for each image. Your ChatGPT plan limits apply. If the tool is unavailable or a request fails, LaserLab does not switch renderers automatically.

Find the result in the conversation or look for **ChatGPT** in **Local library**. For a follow-up, try “Keep the observatory and turn the window light amber.” Select the previous image again if you want ChatGPT to see its pixels.

If no image arrives, check the job in **Local library**, then confirm your sign-in, model access and plan limits before choosing **Review and retry** in the chat. Select any reference again. The CLI can also keep a copy of the image in its generated images folder.

## What the selected model can do

- **Conversation and projects.** Ask a plain question first. Eligible earlier turns can follow a conversation between hosted providers. Start a fresh chat to keep the contexts separate. For an eligible project workflow, LaserLab controls which source excerpts the model receives and presents proposed changes as diffs. Review the files and checks before writing. Model support for structured actions varies.
- **Agent team.** A planner and reviewer work in parallel, with an optional tester. An editor combines the completed notes. Review the context and usage before confirming a team. [How team review works](Team.md)
- **Media.** A model with tool support can prepare an editable brief using conversation context. The renderer receives the approved direction and selected inputs. Use **Keep private** on a local request to skip hosted planning. imgnAI uses separate credentials and credits. [Media setup](Setup.md#optional-media)
- **Routines.** Review the saved model and schedule. Check existing jobs before changing a connection or replacing a local model. [Scheduling and recovery](Workflows.md#routines)

## Model diagnostics

Open **Choose model → Model diagnostics**. Use **Inspect a model** to compare capabilities without changing the selected model or sending a prompt. Look for **Image input**, **Project edits**, **Draft playtest**, **Steering** and media support. A local model can still decline a tool request at runtime.

- **Recheck** refreshes the LaserLab host state. **Host reachable** confirms this device can read the worker's settings. Use **Test connection** in **Model providers** to check a configured service.
- **Minimum hold** estimates the reservation required before a paid turn. Compare it with the available amount and any existing reservations. Your provider balance and plan limits are separate.
- If progress stalls, inspect the current reply's **Activity**. A connection can keep sending packets without producing output. If a completed request shows **Usage unconfirmed**, compare the hold with provider usage before retrying. Opening diagnostics does not resubmit a request.

## Cost, removal and recovery

Fortytwo, OpenAI API and Claude API requests share the workspace's dollar limits. A new workspace starts at **$0**. A request can require a larger reservation than its final estimate. If a stream ends without usage information, check the provider account before retrying. LaserLab deducts no API cost estimate for Ollama, LM Studio or Codex. Local compute, ChatGPT plan limits and imgnAI credits are separate.

| Symptom                                 | Next step                                                                                                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| No local models appear                  | Confirm the server, port and installed model on the host. Run **Detect models** again.                                                             |
| A hosted option is unavailable          | Check **Local models only**, provider status and account access. Confirm the intended destination before changing a privacy setting.               |
| A request fails after a connection test | Try a new text-only conversation. Check model access, context length, required tool support and available budget.                                  |
| A key still works after removal         | Check the server environment. **Disable** keeps saved credentials. **Remove key** clears the app's copy. Revoke the key at the provider if needed. |
| Codex remains signed in                 | Disabling it in LaserLab preserves the CLI account. Use the CLI's sign-out controls to end that session.                                           |

[Local setup](Setup.md) · [Chat permissions](Chat.md#choose-permissions) · [Protect the workspace](../SECURITY.md)
