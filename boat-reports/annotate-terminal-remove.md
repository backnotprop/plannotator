# Removing the agent terminal from annotate

The owner confirmed complete removal. Compared with `0bc4d351a`, the change deletes 6,897 lines and adds 270 across 110 files, **6,627 fewer lines** including ADR 3 and excluding this report and pictures. A full install that previously downloaded the optional runtime saves **about 118 MB** on disk. That is the supplied estimate for the unpacked runtime. I did not download it again or measure a separate binary size change. Installs that already skipped it save no runtime space.

## What changed

I searched tracked source, hidden workflows, documentation and tests for `agent-terminal`, `agentTerminal`, `webtui` and `node-pty` before editing, then followed references including Agent TUI, PTY, xterm, config keys, the shortcut and delivery state.

- Removed the panel, sidebar controls, double Shift binding, placement and display preferences, width and docking logic, terminal theme, paste exception, lazy module and portal mapping. Feedback uses the regular session submission. Ask AI uses the selected provider or Ask this session.
- Removed Bun and Pi terminal capabilities and PTY bridges, the Node sidecar, runtime manager, config exports, shared types, vendoring, WebTUI and its exclusive dependencies. Removed the download and release smoke steps, SBOM entry, terminal test fixtures and manual theme script.
- Updated both READMEs, guides, marketing docs and privacy page, UI notes and skill. Added [ADR 3](../adr/0003-remove-annotate-agent-terminal.md). Earlier ADRs and release notes are unchanged.
- Old config keys, browser preferences and environment values are inert. Legacy installer switches are accepted without being saved. The old binary invocation `install-runtime agent-terminal` returns success silently for existing scripts. No runtime is installed.
- After binary replacement, all three installers remove only `vendor/agent-terminal` under the resolved data directory, including on minimal updates. They skip linked vendor or runtime directories. Uninstall still removes that legacy folder. The update test checks that adjacent CallDiff data survives.

## What stayed

- The 1024px breakpoint keeps Contents and Files available in narrow windows. The normal annotation panel, clipboard feedback templates, draft context and AI chat remain. BundleSwitcher uses Lucide. Other controls use the shared menus, icons and keyboard infrastructure.
- Ask this session and reference cards use the SSH checks. Live app annotation needs the proxy, WebSockets and guarded shutdown. Pi uses its session directory for Files and relative links. Review still uses its own working directory.
- CallDiff uses `install-runtime call-flow`. The independent Plannotator TUI, Herdr announcement and Inbox terminal launchers remain. The test CLI stubs still protect Inbox, review and ACP runs, including agy, OpenClaw, Hermes, Kilo and Grok.
- The organization-wide star snapshot still counts the separate WebTUI repository. The Inbox feedback search index still contains historical issue, PR and release titles. Neither provides an annotate feature. Legacy cleanup coverage remains in uninstall tests and the Windows release smoke check.

## Chromium comparison

| Theme | Before | After |
| --- | --- | --- |
| Light | [Before](annotate-terminal-remove/before-light.png) | [After](annotate-terminal-remove/after-light.png) |
| Dark | [Before](annotate-terminal-remove/before-dark.png) | [After](annotate-terminal-remove/after-dark.png) |

Used `bun run dev:hook` and Playwright with the installed Chromium-based Google Chrome in headless mode at 1440 × 900. The same mocked file session advertised the old capability in both runs. I inspected all four pictures. ImageMagick `compare` and `convert -trim` located every changed pixel in the 154 × 26 rectangle at (7, 55) in both themes. Agent disappeared and Contents moved left. The header, document, toolbar and annotations column matched.

In a separate dark run I collapsed the sidebar, reopened Contents, opened AI chat with a mock provider, switched back to Annotations and added a global comment. Send Feedback posted the comment in both the text and annotations array to a mocked feedback endpoint and showed Feedback Sent. The DOM tests also exercise the session bridge with an in-process stand-in.

## Commands and results

All scripts and tests used scratch HOME and PLANNOTATOR_DATA_DIR. The sandbox runner isolates test files and supplies browser and CLI guards. No real agent CLI, GitHub CLI or signed-in service was used.

- `bun install --frozen-lockfile` passed before edits and after `bun install --lockfile-only`. Used Bun 1.4.4 for the final install and builds. The preinstalled 1.3.14 was below the repository's compile floor.
- `bun run typecheck` passed. `bun run --cwd apps/review build && bun run build:hook && bun run build:opencode` passed in order, with bundler warnings including third-party eval, CSS pseudo-elements and chunking.
- `bash -n scripts/install.sh`, Bun YAML parsing, `git diff --check` and `node --test scripts/release-security/release-evidence.test.mjs` passed (4 evidence tests).
- A clean-room run of the updated skill in a scratch directory invoked only `plannotator install-runtime call-flow` on a recording stub. Running the old terminal install command via `bun apps/hook/server/index.ts` with an empty PATH and old environment settings exited 0 with no output or data. Two temporary Bun/Pi checks verified stale settings on disk and in config requests were ignored, the plan omitted the capability and the former PTY URL returned 404.

### Targeted test runs

Each group below used `bun run test:sandbox`. The first group passed 110 tests. The editor and UI group passed 123 and had the one unrelated failure below. Sidebar, shortcuts and OpenCode routing passed another 38. Installer, download, update and uninstall passed 616 with 159 skips. The latter runs used Bun 1.4.4 and a 30-second timeout for download, update and uninstall after earlier toolchain failures and a timeout.

```bash
bun run test:sandbox packages/server/{annotate,request-host}.test.ts apps/pi-extension/server/{annotate-fixed-port,request-host-guard,request-host,serverAnnotate-live,session-folder}.test.ts apps/pi-extension/vendored-config-write.test.ts
bun run test:sandbox packages/editor/{App.annotateView.test.tsx,App.compactToc.mobile.test.tsx,App.decisionControl.test.tsx,App.askSessionAnnouncement.test.tsx,annotateSubmission.test.ts,askScope.test.ts,askSessionDrafts.test.tsx,components/AppHeader.documentName.test.tsx,components/AppHeader.webmcpIndicator.test.tsx} packages/ui/components/Viewer.askAISelectionLine.test.tsx packages/ui/utils/{decisionSpec,diagramAskAI,pasteInsert}.test.ts tests/agent-cli-stubs.test.ts
bun run test:sandbox packages/ui/components/sidebar/SidebarContainer.{mobile,tabs}.test.tsx packages/ui/shortcuts.test.ts apps/opencode-plugin/annotate-agent-routing.test.ts
bun run test:sandbox scripts/install.test.ts
bun run test:sandbox scripts/install-download.test.ts packages/server/update-prepare.test.ts packages/server/uninstall.test.ts -- --timeout=30000
bun run test:sandbox tests/e2e/inbox-machine-update.spec.ts
```

The Chromium update spec ran against two sandboxed Inboxes. Four tests passed and the fifth skipped because no older binary was supplied.

**Existing failure.** The PATH scan in `tests/agent-cli-stubs.test.ts` flags `inbox-waiting-on.spec.ts:71` (fake login exports) and `inbox-send-lands-at-end.spec.ts:66` (Git init). I reproduced both findings with the original test from `0bc4d351a` using `--test-name-pattern=an e2e spec that builds`. The final standalone run passed the other eight tests. I left the guard and those two unrelated fixtures unchanged.

## Limits

No full suites, native Pi host, live agent or model, production release, real home upgrade, Windows CMD or PowerShell execution, marketing build, or physical phone check. The screenshots use a fixture and the installer exercises use isolated synthetic releases.
