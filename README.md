# LaserLab

An AI workspace for code, voice and creative tools. Run LaserLab on your computer, ask for a change in chat, then play the result and point at what to fix.

[Download source](https://github.com/LordEmonad/LaserLab/archive/refs/heads/main.zip) · [Windows checks](https://github.com/LordEmonad/LaserLab/actions/workflows/ci.yml) · [Security](SECURITY.md) · [MIT license](LICENSE)

[![Watch Signal, the full LaserLab trailer](docs/signal.jpg)](https://raw.githubusercontent.com/LordEmonad/LaserLab/main/docs/signal.mp4)

**[Signal · 1:44 · MP4](docs/signal.mp4)** · [Quick start](#quick-start) · [Choose a model](docs/Providers.md) · [Project workflows](docs/Workflows.md) · [Contribute](CONTRIBUTING.md)

If the player is unavailable, download the MP4 from the file page or open `docs/signal.mp4` in your checkout.

## Quick start

Install [Node.js](https://nodejs.org/) 22.14 or a newer LTS release with npm. Extract the source and open a terminal in the folder containing `package.json`. Use a writable folder outside hidden directories and `node_modules`. Windows is the tested desktop platform. macOS and Linux have setup instructions and await full device testing.

```sh
npm start
```

On Windows you can also double-click **LaserLab.cmd**. The launcher installs locked packages, builds the interface and opens a browser tab. Leave the terminal open while you work. [Setup and troubleshooting](docs/Setup.md)

### Try a replay without an API key

1. Use Microsoft Edge on Windows. For Playwright Chromium on macOS or Linux, run `npx playwright install chromium` after setup.
2. Open **Task studio → Replay**. Choose **Load flight demo**, then **Run replay**.
3. Scrub to the last arrow-key press. The original stays **In flight** and the candidate reaches **Docked**. Open **History** to revisit the comparison.

### Choose a chat model

Open **Settings → Model providers** to connect a service. Select an enabled model in the chat header.

| Where you want to work | Choose                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- |
| Full project workflow  | **Fortytwo** is the default. Choose Laser Blue, DeepSeek or Qwen.                                           |
| On this computer       | Detect a model in **Ollama** or **LM Studio**. Enable **Local models only** to restrict chat model choices. |
| With an API key        | Connect the **OpenAI API** or **Claude API**.                                                               |
| With ChatGPT           | Choose **ChatGPT via Codex**, then open **ChatGPT model** for available models or **CLI default**.          |

[Provider setup and limits](docs/Providers.md) covers credentials, model identifiers, costs and privacy. **Compare models**, hosted web search, model-guided browser planning and AI audit reviews use Fortytwo. A new workspace starts with a **$0** spending limit.

## From a prompt to a playable draft

<p align="center">
  <a href="docs/chat.png"><img src="docs/chat.png" width="75%" alt="Desktop workspace with a pocket planetarium request ready to send"></a>
  <a href="docs/phone.png"><img src="docs/phone.png" width="22%" alt="The same unsent request in the phone layout"></a>
</p>

Choose **Open folder** in a chat with tool support, such as Fortytwo or [ChatGPT via Codex](docs/Providers.md#codex-with-chatgpt). Start with an empty folder or a trusted static project. Inspect the eligible files in **Project map & notes**, then try this request.

> Build a pocket planetarium in a single index.html. Let me spin the sky and tap a star to hear its story. Include keyboard controls and a text version of every story.

- **Steer** a reply while it runs. Try “Keep it usable without audio.”
- Ask “Playtest the planetarium on desktop and phone. Check that selecting a star opens its story.” Check [Test draft](docs/Chat.md#test-a-draft-before-writing-files) before sending. Browser findings can reach the model. Screenshots stay on the host unless you opt in.
- **Play draft** to test an eligible static proposal. Switch to a narrow viewport and use **Point out an issue** to mark a control that is hard to reach.
- Review the diff and skipped checks before **Apply changes**. **Undo changes** can restore files while their contents still match the applied version.

Switch conversations while work continues. The [Background activity](docs/Chat.md#keep-track-of-work) bell opens replies, media and checks. For your next session, [draft a handoff](docs/Chat.md#pick-up-a-project) from recent project outcomes. Review and save it locally, then decide which model can see it.

For a second opinion, describe the project in a plain text chat and ask “Use three agents to review the launch plan. Give me the biggest risk and a way to test it.” [Agent team](docs/Team.md) shows the context and reservation before starting. A planner, reviewer and tester work independently, then an editor combines their notes. These roles propose checks for you to run.

## Create media in the same conversation

Choose separate image and video destinations under **Settings → Model defaults**. With a compatible renderer configured, try these messages in order.

> The planetarium opens on a paper observatory beneath an indigo sky. One amber window is lit.
>
> Make a poster for it. Leave room for the title.
>
> Make a five-second video of that scene. Move slowly toward the amber window.

Use a model with tool support. In **Review first**, inspect the editable brief, reference image, destination and estimated cost. Open the result in chat and ask for revisions there. A text description of a scene and an uploaded first frame give the renderer different inputs. Check which one your selected model accepts.

For a single still with [ChatGPT Images](docs/Providers.md#chatgpt-images), choose **ChatGPT via Codex** and ask “Make that poster with ChatGPT.” Choose **Review image**, edit the brief and choose **Generate with ChatGPT**. Sharing a previous PNG from this chat is optional each time. Your signed-in plan must support the image tool.

MiniMax H3 Image, H3 Video and Music 3 need separate local installations. **imgnAI** is an optional online service with its own credits. A hosted chat model can charge for preparing a brief even when rendering runs locally. For a local request, choose **Keep private** before sending to skip hosted planning.

## Continue on your phone

Use [private phone access](docs/Phone.md) to revisit projects on a running Windows host. [Local neural voices](docs/NeuralVoice.md) have a separate setup. Try [scheduling a routine](docs/Workflows.md#routines) with “Run the project checks every Tuesday at 4 PM for three runs.” Review the project, time and permissions before saving.

## Before you share or ship

- Keep the desktop worker on loopback and protect the entire `.data` directory. It contains readable chats, uploads, file snapshots and access material. [Security and private reporting](SECURITY.md)
- **Review first** is the default. Check [permissions](docs/Chat.md#choose-permissions) before automating work. Trusted scripts run with your operating system permissions.
- Run your own tests against the target application. A static preview cannot reproduce every backend, external service or browser integration.

LaserLab is built by **The Emonad Foundation**. Fortytwo sponsors the creator. The [MIT license](LICENSE) covers original code. No trademark rights are granted. See [notices](NOTICE.md), [dependency licenses](docs/Dependencies.md) and the [contributor guide](CONTRIBUTING.md).
