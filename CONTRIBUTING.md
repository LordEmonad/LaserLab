# Contributing to LaserLab

Start with a small, synthetic example that someone else can reproduce. Describe what the user did, what they expected and what actually happened. Report vulnerabilities privately through [SECURITY.md](SECURITY.md).

## Set up a development checkout

Use Node.js 22.14 or newer, npm and Git. Work in a writable, non-hidden directory. Keep provider credentials and personal workspaces out of your development checkout. You can run the standard tests without a paid account.

```sh
node start.mjs --setup-only
```

The launcher installs locked packages and builds the client without starting the server. Browser tests use Microsoft Edge on Windows and Playwright Chromium elsewhere. Run `npx playwright install chromium webkit` for the Mac browser checks. See [Setup](docs/Setup.md) for host dependencies and troubleshooting.

Use `npm start` to test the full launch path. For server work, `npm run dev` watches TypeScript and serves the last built client. Stop the existing worker before switching between them. Run `npm run build` after changing the interface.

## Find the code

| If you are changing        | Start here                                                                          | Check this behavior                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Chat and tool selection    | `src/Chat.tsx`, `workspaceTools.ts`, `server/chat.ts`                               | A correction reaches the next eligible request or stays visibly undelivered.           |
| Model providers            | `src/Providers.tsx`, `server/providers.ts`, `server/providerTransport.ts`           | Selection, privacy, input support and cancellation agree across the UI and server.     |
| Parallel reviews           | `src/Team.tsx`, `server/team.ts`                                                    | A stop cancels pending specialists and skips an unsent editor.                         |
| Media direction            | `mediaPlan.ts`, `server/mediaDirector.ts`, `server/localMedia.ts`, `server/imgn.ts` | Private requests avoid hosted planning. Refreshing a result cannot submit another job. |
| Project edits and previews | `server/repoSource.ts`, `server/chatCode.ts`, `server/testCopy.ts`                  | An intervening edit blocks stale writes and undo.                                      |
| Jobs and recovery          | `server/replay.ts`, `server/routines.ts`, `server/store.ts`                         | A restart preserves evidence and avoids duplicate dispatch.                            |
| Packaging                  | `tools/build-inputs.mjs`, `release.mjs`                                             | A clean source copy includes new runtime files and excludes workspace data.            |

## Verify a change

### Desktop installers

The [installer workflow](.github/workflows/desktop-installers.yml) builds two artifacts from a clean public commit. It never publishes releases. Trigger it manually for new app versions, including changes outside the packaging paths. Compare `tools/desktop/download.html`, the Foundation download page and the release asset URLs before shipping.

- On macOS 15 with Xcode, Python 3.11+ and Node 22, use `bash tools/desktop/dmg.sh "$PWD/../LaserLab.dmg"`. The bundle embeds the reviewed runtime payload. Its first launch creates a versioned working copy in Application Support and uses the same private data folder across upgrades. CI mounts the image, copies out the app and ejects it, then verifies workspace retention and the signed-in editor in WKWebView across two launches on Intel and Apple silicon.
- On Windows x64 with PowerShell 7, Inno Setup 6, Node 22 and npm, use `./tools/desktop/windows.ps1 -Destination (Join-Path $env:TEMP ('LaserLab-' + [guid]::NewGuid()))`. The installer includes a checksum-verified Node runtime, license, built interface and locked dependencies. The build also verifies the WebView2 SDK checksum and the Microsoft signature on the Evergreen bootstrapper. CI checks installation, shortcuts, startup without a system Node, the signed-in editor in WebView2, single-instance activation, shutdown, restart and preservation of the workspace after uninstall.

Only run the install and uninstall tests on disposable machines. The hosted checks do not reproduce the first-open warning on a quarantined browser download.

### Mac launcher

The ZIP contains a universal Mac launcher. To build a local copy on macOS with Xcode installed, run `bash tools/macos/build.sh "$PWD/../LaserLab.app"` with a fresh destination. Place the new app in a clean checkout alongside `start.mjs` before testing. The [launcher workflow](.github/workflows/mac-launcher.yml) builds both architectures. The app uses an ad hoc signature. It does not carry a Developer ID or notarization.

When changing the launcher, review the Swift code, plist and setup script, rebuild the bundle, and update the five SHA-256 entries under `LaserLab.app/` in `tools/release-files.json`. Keep the executable at Git mode `100755`. The executable bit, signature and exact resource bytes must survive both export and ZIP extraction. The launch test exercises first run, Chromium, quit and a second launch on a disposable Mac.

### Desktop and packaging checks

The [desktop workflow](.github/workflows/ci.yml) builds and checks formatting on Windows and macOS. Both run the export, agent, workspace, pairing and browser tests. The Windows job includes additional provider and project coverage. The Mac job runs Chromium and WebKit. These checks use simulated services and disposable projects.

If you add a runtime file or a test, review it for private content and list it in `tools/release-files.json`. Keep the list sorted. Use `node --import tsx --test tests/release.test.ts` to check the package, including local documentation links and artwork. Before distribution, [stage a fresh source copy](docs/Setup.md#make-a-private-source-copy) and run the build there.

Add a regression test that demonstrates the failure. Run focused tests while iterating. This command exercises media planning and the [agent team](docs/Team.md).

```sh
node --import tsx --test --test-concurrency=1 tests/mediaPlan.test.ts tests/team.test.ts
```

Before submitting, build and then run the full suite. Some browser tests skip when the built interface is missing.

```sh
npm run build
npm test
```

Use synthetic provider responses in automated tests. For tests that open a workspace, set `LASERLAB_TEST=1` before importing the server modules. Use the helper in `tests/testWorkspace.ts` to verify the disposable directory before cleanup. Keep external requests, paid trials and hardware tests separate.

For a [provider](docs/Providers.md) change, cover an unavailable model, a rejected credential, unsupported inputs, interrupted streams and the local-only setting. Use a synthetic credential to check that errors, saved conversations and requests to another service cannot expose it. Stub CLI sign-in and model discovery. Avoid relying on a contributor's installed models, account files or local services.

Try the affected flow in the running app with a keyboard and a narrow viewport. For work that can be interrupted, stop it midway, reload and check the saved state. Report which checks used fixtures, which used real services or devices and what you could not test. Browser emulation alone cannot verify a physical microphone, speaker or phone gateway.

## Prepare a pull request

- Keep the change focused. Include reproduction steps, the user-visible result, the commands you ran and any skipped checks. Use synthetic data for screenshots.
- Explain any new data sent to a provider, possible charges, permissions and recovery behavior. Keep permission to write files, spend credits and publish separate. Validate these decisions on the server.
- Review the complete patch for local paths, credentials, access links, databases, private captures, logs and generated assets. Leave `.data`, installed dependencies and compiled output out of the change.
- Only submit code you can distribute under the [MIT license](LICENSE). Record the source and terms of third-party material. The license grants no trademark rights. See [NOTICE.md](NOTICE.md) and the [dependency inventory](docs/Dependencies.md).

## Check a source export

Run `node release.mjs ../LaserLab-review` with a new destination. The exporter uses the exact paths in `tools/release-files.json`. Review new source files before adding them to that list. It verifies artwork and fixtures by SHA-256 and refuses linked sources. Run `node --import tsx --test tests/release.test.ts` after changing the list. Inspect the staged tree independently before distributing it. Pattern checks cannot recognize every secret.
