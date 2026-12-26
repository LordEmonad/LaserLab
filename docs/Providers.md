# Choose a model provider

LaserLab runs the workspace on your computer. The **model in the chat header** determines where the next request goes. A renderer, a browser task and a scheduled job each have their own settings. Check the destination before sending sensitive material.

Open **Settings → Model providers** to configure a connection. Select the model in the chat header, then start a fresh chat for a different provider. To change the starting model, open **Settings → Model defaults → New chats** and save your choice.

## Choose a connection

| Connection         | LaserLab model ID                                                                | Inputs          | Usage                     |
| ------------------ | -------------------------------------------------------------------------------- | --------------- | ------------------------- |
| Fortytwo · default | `fortytwo/laser-blue`, `deepseek/deepseek-v4.1-flash-1214`, `qwen/qwen4-35b-a3b` | Text and images | Fortytwo API              |
| Ollama             | `ollama/local`                                                                   | Text            | Your computer             |
| LM Studio          | `lmstudio/local`                                                                 | Text            | Your computer             |
| OpenAI API         | `openai/gpt-4.1-mini`, `openai/gpt-4.1`                                          | Text and images | OpenAI API                |
| Claude API         | `anthropic/claude-sonnet-4-6`, `anthropic/claude-haiku-4-5`                      | Text and images | Anthropic API             |
| Codex              | `codex/chatgpt`                                                                  | Text            | Signed-in ChatGPT account |

The two local IDs refer to the models you select during detection. Choose a model that fits your hardware and supports your task. A server that lists a model may still reject structured replies, tool requests or long conversations.

### Fortytwo

Create a dedicated [Fortytwo API key](https://platform.fortytwo.network). Use **Set LaserLab Key.cmd** on Windows or supply `FORTYTWO_API_KEY` to the server. Restart LaserLab and choose a spending limit. [Step-by-step setup](Setup.md#connect-a-model)

Fortytwo provides hosted web search, model-guided browser and computer actions, AI audit reviews and **Compare models**. The bundled [flight replay](Workflows.md#replay) runs without a provider account.

### Ollama or LM Studio

1. Install [Ollama](https://docs.ollama.com/quickstart) or [LM Studio](https://lmstudio.ai/docs/developer/core/server) on the **same computer as the LaserLab server**. Download a local chat model. For LM Studio, load the model and start its local server.
2. Keep the service on loopback. LaserLab looks for Ollama at `127.0.0.1:11434` and LM Studio at `127.0.0.1:1234`. When using a phone, these addresses still refer to the host computer.
3. Under **Model providers**, choose **Detect models** for that service. Select the local model in **Model**, then choose **Use model**.
4. Select the provider in the chat header and try “Reply with the word ready.” Keep the model server running during use.

Use a genuine local model, especially if your installation also offers cloud models. Check the local server's own settings. A loopback connection alone cannot establish what that service does with a prompt.

**Local models only** restricts LaserLab's chat model choices. It also blocks hosted provider tests and new sign-ins while enabled. This setting does not disable the entire computer's network access. Optional imgnAI services remain online, and browser speech recognition can use a network service. Review media defaults and existing routines separately.

### OpenAI API or Claude API

1. Create a dedicated API key through the [OpenAI developer platform](https://developers.openai.com/api/docs/quickstart/) or [Claude developer platform](https://platform.claude.com/docs/en/get-started). Check account access and provider limits first.
2. In **Model providers**, enter the key under **OpenAI API** or **Claude API**. Choose **Remember on this PC** only if you want Windows to protect a saved copy for the current account. Otherwise LaserLab holds the key in memory for the server session.
3. Choose **Save and enable**, then **Test connection**. This checks the provider's model list without requesting a generated reply. Availability for a particular model can still depend on your account.
4. Set the workspace spending limit, select a model and send a short test message without files. A generated response can incur charges.

For a managed installation, supply `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` through the server environment. Environment credentials take priority over keys stored by LaserLab. Restart the worker after changing its environment. Choose **Enable** if prompted. Never put a key in chat, a committed file, a screenshot or an issue.

### Codex with ChatGPT

Install the [official Codex CLI](https://developers.openai.com/codex/cli/) on the host. Check that `codex --version` works in the terminal that starts LaserLab. Restart the worker if you changed the executable search path.

1. Under **Codex**, choose **Sign in with ChatGPT** and then **Open sign-in page**. Follow the official sign-in instructions. If a one-time code appears, enter it only on that page.
2. Return to LaserLab and choose **Test connection**. If the CLI is already signed in with ChatGPT, start with this step. Select **Enable** if prompted.
3. Choose **ChatGPT via Codex** in the chat header and send a text message.

LaserLab uses the local CLI’s app server for an ephemeral, read-only thread. Model processing still uses your ChatGPT account online. This adapter accepts text and has no direct project access. For a folder edit or media brief, use a model with tool support. LaserLab can retain the conversation in its own local history after the CLI thread ends.

This route uses [ChatGPT sign-in](https://developers.openai.com/codex/auth/) and the applicable account limits. It does not require an OpenAI API key. Never paste browser cookies, session tokens or CLI authentication files into LaserLab.

## What the selected model can do

- **Conversation and projects.** Ask a plain question first. Eligible earlier turns can follow a conversation between hosted providers. Start a fresh chat to keep the contexts separate. For an eligible project workflow, LaserLab controls which source excerpts the model receives and presents proposed changes as diffs. Review the files and checks before writing. Model support for structured actions varies.
- **Agent team.** A planner and reviewer work in parallel, with an optional tester. An editor combines the completed notes. Review the context and usage before confirming a team. [How team review works](Team.md)
- **Media.** A model with tool support can prepare an editable brief using conversation context. The renderer receives the approved direction and selected inputs. Use **Keep private** on a local request to skip hosted planning. imgnAI uses separate credentials and credits. [Media setup](Setup.md#optional-media)
- **Routines.** Review the saved model and schedule. Check existing jobs before changing a connection or replacing a local model. [Scheduling and recovery](Workflows.md#routines)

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
