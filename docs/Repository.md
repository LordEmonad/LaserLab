# Working with a repository

## Start a task

1. Choose **Add project → Repository** and select a preset or enter the absolute path to the repository root. Attach an existing static browser build if you want browser or game observations alongside the source checks. Confirm permission.
2. In **New task**, enter the question you want answered. Leave it blank for a general review. Before you start, LaserLab reads eligible files locally to count files, lines, languages and test files. It queries the local container runtime for available commands. It neither executes project code nor contacts Fortytwo during this preview.
3. **Audit only** collects findings. Choose **Work on this finding** to open a targeted follow-up. If the model already proposed coordinated source edits, use **Findings → Review proposed edits → Verify proposed edits** to recheck them without new inference. **Autopilot** tries eligible changes during the same task.
4. Check what will be shared. Turn on **Let Laser Blue inspect relevant source excerpts** if the task requires code. Autopilot preselects it when the model is enabled. Under **Checks and access → Source files**, choose up to 16 files to restrict code excerpts and edits, or leave the selection automatic. All eligible files still participate in local diagnostics. Disable model analysis to keep a run local.
5. Start the task. **Live lab** reports progress, costs and checks. Review supporting evidence in **Findings** and diffs in **Experiments**. Accepting a verified change enables a patch download. LaserLab never writes it to the original project.
6. Repeat the browser audit on a fresh build to evaluate gameplay, performance or appearance after applying a patch. A source check cannot demonstrate that a browser interaction improved.

## Fix and verify

From a **completed** repository audit, pick a source finding or a supported browser finding in **Findings**. Click **Fix and verify**, review the proposed goal and access, then **Start verification**. Opening the draft makes no model requests. LaserLab checks the saved source hash and reproduces the selected failure before contacting Fortytwo. Rerun the audit if the input has changed.

- **Source** reruns the same local diagnostics, supported JS and TS tests and previously selected isolated checks. New failures, lost coverage or a remaining matching finding block verification. A source-only result makes no claim about the built app.
- **Browser** requires the repository folder itself to be the static build. Eligible checks cover accessible names on stable control IDs and scripted Foundation or game interactions. This path runs edited HTML, CSS and browser JavaScript on isolated copies. It compares the three viewport profiles, target results, screenshots, scripted checks and source diagnostics. It never invokes a host build script. Keep separate build output in sync yourself when working on a compiled application.
- **Evidence** includes filtered source, the project map, checks and affected controls' visible and accessible labels. Small files up to 64 KiB may be included in full. Screenshots stay local.
- **Edit correction** runs before testing. LaserLab offers short references to eligible source spans it has already shown Laser Blue. It resolves references locally and checks each original string for a unique match, preserving the file's line endings. A mismatch or overlap rejects the entire proposed group. For correctable errors, LaserLab tells the model which edit failed and why, then requests one corrected group per proposal. An abstention, protected text, an attempt to suppress checks or a second rejection stops that proposal. See **Live lab → Request history** for the diagnostic.
- **Measured revision** is separate. If the first isolated trial fails its checks, Laser Blue can revise the patch once against the original source. Corrections and revisions use the same file access, reasoning setting and spending controls as the original analysis. Each model call counts toward the workspace budget. Ordinary audits have no automatic edit correction.
- **Review** the tested attempts and individual states in **Live lab**. A completed run may have zero verified changes. **Save result card** downloads measured counts for a verified browser patch. Under **Experiments**, accepting a verified change unlocks its patch download. Neither action publishes anything.

For Foundation, the static Roblox control and the gallery control in eight project states yield nine checks per viewport. The gallery uses keyboard navigation. Open a row to compare the original and candidate accessible names. The 27 checks cover two controls in three Edge profiles. They cannot certify the entire site or replace testing with assistive technology. Review changes against the upstream templates if the staged public folder is regenerated.

## Comprehensive review

Select **Comprehensive review** to analyze engineering and performance, then design and user experience, then synthesize priorities and a roadmap. Each pass is a separate model call. Optional source inspection adds a selection call. Authorized files of up to 64 KiB can be shared in full after filtering. Larger files use focused excerpts. To include visual evidence, enable browser testing and the screenshot option. Only the design pass receives the initial view at each screen size.

During **Source selection**, Laser Blue can return a short public review plan with the selected IDs. Expand **inspect_repo** in **Live lab** to see the plan and the actual excerpt ranges. The plan describes intended checks. Each validated review becomes available in **Live lab** and **Findings** as soon as it finishes, even while the next pass runs.

**Partial** means local evidence was retained but at least one selected model did not deliver its final analysis. If you cancel, wait for **Audit cancelled**. Check **Findings** for saved sections. **Prepare rerun** opens your previous goal and review settings. Review access before clicking **Start audit**. A rerun starts from the beginning and may incur new charges.

## What the evidence supports

| Capability | Scope |
| --- | --- |
| Inventory | Eligible source files and manifests across languages, relative paths, package scripts by name, and naming-based test discovery. Hidden files, dependencies, generated output, suspected credentials, linked files and many non-source assets are omitted. |
| Static checks | JSON, TS and JS parsing, local import paths and a limited TypeScript diagnostic profile using bundled standard library types. Project-specific plugins and external dependency types are unavailable. Read check details for coverage. |
| In-memory unit tests | A QuickJS WebAssembly worker runs supported pure JS and TS test suites, including simple node:test, assert and Jest-style tests. Up to 24 suites. No host modules, timers, network or installed dependencies. Unsupported tests and resource limits are reported. |
| Optional project commands | Root npm test, build, typecheck and lint scripts, Python unittest and Go tests on filtered files only. Requires suitable locally installed Linux images and Docker. No network, package installation, registry pulls or host mounts. Packages requiring installed dependencies may fail. Exit codes alone do not establish behavior. |
| Source reasoning | Laser Blue gets the goal, selected diagnostic metadata, map summaries and any requested browser results. When enabled, up to eight filtered excerpts per model can be selected by opaque ID from a ranked set of up to 32. No general filesystem, terminal, account or deployment access. |
| Verification | Up to three coordinated implementation edits per model are validated against inspected text. The application recomputes local checks on a separate in-memory version. A verified result requires an observed improvement, no new detected regression, retained coverage and passing checks. Results apply only to the checks run. |
| Website and game | An optional existing static build is tested separately, with one sample on each device. For repeated measurements or HTML-only patch verification, use a browser project. Public HTTPS targets are read-only. |

The repository reader allows up to 4,000 eligible text files, 2 MiB per file, and the smaller of 32 MiB or the configured snapshot size. It examines up to 30,000 entries and 24 levels of directories. Audits need a complete scan within those limits. [Project chat](Chat.md#stay-in-control-while-the-model-works) can work with a partial scan and shows the coverage in Activity. A source fingerprint ties the task to the preview. Reopen the task if files change.

LaserLab skips literal top-level directory rules such as `/local/` or `output/` in a regular UTF-8 root `.gitignore` up to 64 KiB. It does not interpret wildcards, negations or nested ignore files. Keep private data outside the project. Blood files are available for source reading, searching and draft review. The project map recognizes declarations such as namespaces, structures and functions. LaserLab does not run the Blood compiler.

## Limits and verification

Use only authorized repositories. Best-effort filtering cannot guarantee removal of all private information. Review the goal, evidence and source selection before using a provider. Local reports may contain code excerpts and edit diffs. Private summaries withhold detailed evidence. Keep the workspace on a trusted machine.

The isolated tests use real Edge and QuickJS and a simulated Fortytwo connection. Docker behavior is covered by simulated process tests. This does not establish live model accuracy, container availability, successful dependency installation, or support for arbitrary backend services.
