# Reporting security problems

If the repository offers **Security → Report a vulnerability**, use that private channel. For a privately supplied build, contact the maintainer who shared it. If neither option is available, ask a maintainer for a private reporting channel without describing the problem publicly.

Send a minimal reproduction with dummy files, the affected version and a description of the impact. Never send keys, sign-in codes, access links, personal paths, databases, screenshots of private projects or raw traces.

## Protect the workspace

LaserLab is for one trusted user. Keep the desktop worker on loopback. Protect the entire `.data` directory, especially the reusable unlock code, provider credentials, chat history and project records. Review reports, logs and screenshots for private content before sharing them.

The [private phone gateway](docs/Phone.md) grants workspace access to permitted devices using the owner's Tailscale identity. Those devices can spend credits, approve file changes and run tools on the host. Use private Serve only. Never expose LaserLab through Funnel, public port forwarding or a general reverse proxy.

## Provider boundaries

- Check the active provider before sending a prompt, attachment or source excerpt. Start a fresh chat when changing the intended audience. [Provider setup and data flow](docs/Providers.md)
- **Local models only** restricts chat model choices. Check the model service on the host and use a downloaded model. Optional imgnAI services still use the network. Browser speech recognition can use network services too.
- Closing a tab leaves the server running. Session-only API keys can remain available to other signed-in devices until the worker stops. Windows protection for saved keys applies to the current Windows account. It does not encrypt the chat database.
- Codex uses the official CLI on the host and processes requests online. Only enter a one-time sign-in code on the official page opened for your own request. Keep CLI account files, sign-in URLs and codes private.

If an API key may have leaked, revoke it at the provider and check usage. Remove or replace the key in LaserLab and any server environment that supplies it. Restart the worker after changing environment credentials. Disabling a provider in LaserLab leaves credentials intact and keeps the Codex CLI signed in.

## Review what can run

- **Review first** is the default. [Hands-free permissions](docs/Chat.md#choose-permissions) can authorize project writes, local renders and paid requests. A restored tab can retain these choices. Select **Review first** to revoke them for new requests. Stop active work and pause unwanted routines separately.
- Connect only trusted projects. Local Git configuration and project code can execute commands. Check generated diffs, run independent tests and keep backups.
- **Trusted project scripts** run directly in the selected folder with your operating system permissions. They can read private files, write outside the project and use the network. Review the script and its dependencies before granting one run. Approval expires after five minutes. Stopping a script does not reverse changes it already made. Use **Isolated checks** for supported tests that do not need host access.
