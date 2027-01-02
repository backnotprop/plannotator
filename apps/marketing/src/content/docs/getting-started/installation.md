---
title: "Installation"
description: "How to install Plannotator for Claude Code, Codex, OpenCode, Kiro CLI, ZCode, Pi, Amp, Droid, and other agent hosts."
sidebar:
  order: 1
section: "Getting Started"
---

Plannotator runs as a plugin for your coding agent. Install the CLI first, then configure your agent.

## Prerequisites

Install the `plannotator` command so your agent can use it. The installer
requires `git` (it fetches the skills and command files from a sparse checkout
of the release tag) and fails with a clear message if git is missing. On a
machine with none of the supported agents it fetches nothing, so git is not
needed there.

The installer writes only what the agents on your machine need, and says in
one line per agent what it set up:

- Claude Code skills go to `~/.claude/skills` (or `$CLAUDE_CONFIG_DIR/skills`)
  only when Claude Code is found: the `claude` command, or a Claude config
  folder holding more than a `skills` folder.
- The shared skills go to `~/.agents/skills` only when an agent that reads
  them is found: Codex, Qwen Code, Pi, Oh My Pi, Gemini CLI, OpenCode, Vibe,
  DSH, Copilot CLI, Amp, Cline, Cursor or AtomCode.
- OpenCode command stubs go to `~/.config/opencode/commands` only when OpenCode
  is found: the `opencode` or `opencode2` command, or OpenCode's own config,
  data or cache folder.
- A folder that holds nothing but a `skills` folder (what `npx skills add -g`
  makes) does not count as the agent being installed.
- The OpenCode plugin cache, Pi's `/tmp/jiti` cache and the Bun package cache
  are cleared only when OpenCode or Pi is found.

A folder that already holds Plannotator's skills or commands keeps being
updated even if its agent is gone, and nothing of yours is removed. Install an
agent later and the next Plannotator update (or running the install command
again) sets it up.

**macOS / Linux / WSL:**

```bash
curl -fsSL https://plannotator.ai/install.sh | bash
```

**Windows PowerShell:**

```powershell
irm https://plannotator.ai/install.ps1 | iex
```

### Guided install

When run in a terminal for the first time, the installer asks two questions:

1. **Install the extra skills?** (compound planning, setup-goal, visual explainer) — answering yes launches `npx skills add` so you pick which agents get them in its UI. Skipped automatically if the extras are already installed.
2. **Make any skills callable by the model?** — answering yes opens a picker (space toggles on macOS/Linux/PowerShell; numbered toggles in the cmd installer). Chosen skills have `disable-model-invocation` removed from their *installed* copies (and the Codex sidecar flipped to match); everything else stays user-invoked only.

Answers are saved to `<data dir>/install-prefs` and reused silently on re-runs — pass `--reconfigure` to change them. **Automated installs are unaffected**: runs without a terminal (CI, scripts) never prompt and keep the defaults (no extras, nothing model-invocable). Automation can opt in explicitly with `--extras` / `--no-extras` / `--model-invocable <list>` / `--non-interactive`.

**Windows CMD:**

```cmd
curl -fsSL https://plannotator.ai/install.cmd -o install.cmd && install.cmd && del install.cmd
```

The install script respects `CLAUDE_CONFIG_DIR` if set, placing hooks in your custom config directory instead of `~/.claude`.

<details>
<summary><strong>Pin a specific version</strong></summary>

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --version vX.Y.Z
```

```powershell
& ([scriptblock]::Create((irm https://plannotator.ai/install.ps1))) -Version vX.Y.Z
```

```cmd
curl -fsSL https://plannotator.ai/install.cmd -o install.cmd && install.cmd --version vX.Y.Z && del install.cmd
```

Version pinning is fully supported from **v0.17.2 onwards**. v0.17.2 is the first release to ship native ARM64 Windows binaries and SLSA build-provenance attestations. Pinning to a pre-v0.17.2 tag may work for default installs on macOS, Linux, and x64 Windows, but ARM64 Windows hosts will get a 404 and provenance verification will be rejected.

</details>

<details>
<summary><strong>Optional Call flow runtime (not installed by default)</strong></summary>

Code review's **Call flow** layer uses a pinned, pruned CallDiff runtime and needs Node.js 22.18 or newer, so it is never installed by default. The normal path is in-app: the Call flow toggle names the changed languages and estimated total, and enabling it consents to one background install of the core (about 5 MB on macOS arm64) plus only the needed grammar packs. There is no second confirmation. If a later review introduces another language, installed languages are still analyzed while that pack installs automatically and a quiet skipped-files notice reports progress. Each target gets one automatic attempt per review session; after a failure, the panel shows a Retry action. The panel's **Languages** list shows cumulative installed size and supports installing a pack ahead of need.

For scripted or headless installs, `--with-call-flow` (PowerShell: `-WithCallFlow`), `PLANNOTATOR_INSTALL_CALLDIFF=1`, `{ "installCallFlow": true }`, and `plannotator install-runtime call-flow` install the core; review-specific packs remain selectable in the UI. `--minimal` always excludes it.

</details>

<details>
<summary><strong>Binary-only install (nothing but the CLI)</strong></summary>

Pass `--minimal` (aliased `--binary-only`) to install **only** the `plannotator` binary — no CallDiff runtime and none of the per-agent skills, hooks, slash commands, or config for Claude, Codex, OpenCode, Gemini, Kiro, Qwen Code, or ZCode. The only thing installed is the binary (the Windows PowerShell installer also adds the install directory to your user `PATH`), and because it skips the sparse checkout, **minimal mode does not require `git`**.

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --minimal
```

```powershell
& ([scriptblock]::Create((irm https://plannotator.ai/install.ps1))) -Minimal
```

```cmd
curl -fsSL https://plannotator.ai/install.cmd -o install.cmd && install.cmd --minimal && del install.cmd
```

For `curl … | bash` pipelines you can set `PLANNOTATOR_MINIMAL=1` in the environment instead of passing the flag; pass `--no-minimal` to force a full install even when that variable is set.

</details>

<details>
<summary><strong>Skipping individual agent integrations</strong></summary>

Want the full install but not every agent integration? Each one has its own opt-out. `--skip-codex` keeps the installer from writing `hooks.json` / `config.toml` under your Codex home even when Codex is detected; `--skip-gemini` and `--skip-kiro` do the same for `~/.gemini` and `~/.kiro`; `--skip-opencode` skips the OpenCode command stubs and cache clear even when OpenCode is detected; `--skip-qwen` skips the Qwen Code extension and skills; `--skip-zcode` skips the ZCode commands, hooks, MCP server and plugin source. Skipping never removes an integration a previous install already wired, and the installer reports the state honestly (for example `Codex: detected, skipped (--skip-codex)`, never a false "not detected").

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --skip-codex
```

PowerShell: `-SkipCodex` / `-SkipGemini` / `-SkipKiro` / `-SkipOpencode` / `-SkipQwen` / `-SkipZcode`. Windows CMD: same `--skip-*` flags as bash.

For unattended updates, set the environment variables `PLANNOTATOR_SKIP_CODEX_INSTALL=1` (likewise `_GEMINI_`, `_KIRO_`, `_OPENCODE_`, `_QWEN_`, `_ZCODE_`) or persist the choice in `~/.plannotator/config.json`:

```json
{ "skipInstall": { "codex": true } }
```

Precedence: flag over environment variable over config file.

</details>

<details>
<summary><strong>Skipping the skills and slash commands</strong></summary>

The `/plannotator-*` skills and slash commands are fetched with a sparse `git clone` of the release tag. `--skip-skills` turns that fetch into a no-op: nothing is written to `~/.claude/skills`, `~/.agents/skills`, the OpenCode or Gemini command directories, or `~/.kiro`, the extras are not offered, and the skill-scope cleanup sweeps stay suspended. The binary, hooks, and per-agent config still install, and git stops being a hard requirement. Use it where the tag being installed cannot be fetched from GitHub, or where you manage the skills yourself.

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --skip-skills
```

PowerShell: `-SkipSkills`. Windows CMD: `--skip-skills`. For unattended runs set `PLANNOTATOR_SKIP_SKILLS_INSTALL=1`, or persist it:

```json
{ "skipInstall": { "skills": true } }
```

Same precedence: flag over environment variable over config file. The installer reports `Skills: skipped (...)` and stops claiming the `/plannotator-*` commands are ready, so a skipped run is never mistaken for a complete one.

</details>

## Updating

To update, run the install command again. It installs the latest release over the old one, and a Plannotator session that is open while it runs keeps working. When OpenCode is found, it also clears cached OpenCode plugin versions (OpenCode 1 and OpenCode 2), so OpenCode loads the latest `@plannotator/opencode` after a restart. An agent you installed since the last run is set up by this run.

The install script also updates the Claude Code plugin when it is already installed and the `claude` command is on your PATH: it runs `claude plugin marketplace update plannotator` and `claude plugin update plannotator@plannotator --scope user` for you, then tells you to restart Claude Code. It never installs the plugin, and a failure never fails the install (it prints the commands to run instead). A run pinned with `--version` leaves the plugin alone, because the plugin update always installs the newest plugin. Skip this with `--skip-claude-plugin` (PowerShell: `-SkipClaudePlugin`), `PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE=1`, or `{ "skipInstall": { "claudePlugin": true } }` in `~/.plannotator/config.json`. It updates the Pi extension only when the `pi` command is on your PATH while it runs. Otherwise update them in the agent:

- **Claude Code:** refreshing the marketplace alone does not update an installed plugin. Run `claude plugin marketplace update plannotator`, then `claude plugin update plannotator@plannotator`, then restart Claude Code. Inside Claude Code you can run `/plugin marketplace update plannotator`, then open `/plugin`, go to **Installed**, select **plannotator** and choose **Update now**.
- **Pi:** run `pi update --extensions`. A plain `pi update` updates only Pi itself.

### `plannotator update`

`plannotator update` does the same thing in one command: it asks GitHub for the newest stable release and, if it is newer, runs the install script for it with the choices from your last install (the flags recorded in `~/.plannotator/install-flags.json`), showing the installer's output as it goes. `plannotator update --check` only says whether a newer release exists. Open reviews keep running on the old version; new ones start on the new one.

### Update check

Every few minutes (at most once every ten minutes, and when the Inbox starts or its page is reloaded), the machine (never your browser) asks GitHub which stable release is the latest and caches the answer. A new release shows within minutes. When a newer one exists:

- the Inbox shows an **Update** button above Settings, which opens a dialog with what's new and **Update now** (see [the Inbox](/docs/reference/inbox/#update));
- plan review, annotate and code review show a short toast at most once a day, with **Update** (or the command to copy, on Pi: `pi update --extensions`), and the Options menu shows the right update command for your agent;
- a review you started yourself in a terminal ends with one line: `Plannotator X is available (you have Y). Update: plannotator update`.

Turn the check off with **Settings → General → Tell me when a new version is out** (the Inbox: **Settings → About**), with `{ "updateCheck": false }` in `~/.plannotator/config.json` or `PLANNOTATOR_UPDATE_CHECK=0`. Off makes no automatic request to GitHub at all (and stops auto-update, which needs the check). You can still update: `plannotator update` and the Inbox's **Check now** check when you ask, and the Inbox keeps its **Update** button for a release it already knows of.

### Automatic updates (opt-in)

Plannotator can do this for you. Turn on **Settings → General → Keep Plannotator up to date**, or set it yourself:

```json
{ "autoUpdate": true }
```

in `~/.plannotator/config.json`, or `PLANNOTATOR_AUTO_UPDATE=1` in your environment (the environment variable wins). It is off by default.

When it is on, the `plannotator` binary checks GitHub for a newer stable release at most once a day, after a review session has started. It never downgrades. If a newer release exists and no other Plannotator session is open, it runs the same install script shown above for that exact version, in the background, with your saved install choices: the `skipInstall` keys in `config.json`, the answers from your first install, and the install flags you last ran the script with. Each install records its flags (`--minimal`, `--no-minimal`, `--skip-codex`, `--skip-gemini`, `--skip-kiro`, `--skip-vibe`, `--skip-opencode`, `--skip-qwen`, `--skip-zcode`, `--skip-skills`, `--skip-claude-plugin`, `--with-call-flow`, `--verify-attestation`, `--skip-attestation`, or the PowerShell equivalents such as `-SkipSkills`) in `~/.plannotator/install-flags.json`, and auto-update passes the same ones again. Running the install script by hand with none of those flags records an empty set, so later updates go back to the defaults. Nothing waits for it: the check adds no time to a review, and a failed check or install only writes a line to `~/.plannotator/update.log`. The next time Plannotator opens you see "Updated to vX", or "Auto-update failed" with the path to that log.

Auto-update only applies to the binary the install script manages (`~/.local/bin/plannotator`, or `%LOCALAPPDATA%\plannotator\plannotator.exe` on Windows). A development build, a binary installed some other way, and the OpenCode and Pi plugins are never updated by it.

## Uninstall

`plannotator uninstall` removes recognized installed components while
preserving local Plannotator data by default:

```bash
plannotator uninstall
```

This removes the conventional binary, the managed `sem` runtime,
installer-provided skills and commands, managed hook/config entries,
recognizable global integrations, and detected host plugins. Shared settings
are changed only when their Plannotator entries can be identified safely;
custom files and separately installed optional skills are preserved.

To remove known local plans, history, drafts, guides, settings, and other
Plannotator data too, use:

```bash
plannotator uninstall --purge
```

Purge also stops a running [Inbox](/docs/reference/inbox/) before it removes
the Inbox's data. Purge requires typing `purge` at the prompt. The CLI warns that this data is
local-only: it is not stored on a Plannotator server and cannot be recovered
after purge. `--yes` (or `-y`) skips confirmation for automation, and is
required when no interactive terminal is available. `--dry-run` previews the
recognized removal set without changing anything.
Host integrations are always part of uninstall. If a broken or unavailable
host prevents safe cleanup, the command names the blocking plugin manager or
configuration, gives exact manual cleanup instructions, and stops before
deleting the binary. Complete that cleanup and rerun uninstall.
It also keeps the binary when an agent's config file can't be read (another
tool's too), or when a hook it did not install still runs Plannotator. The
error names the file, the tool, and what to do. A `plannotator-inbox` entry
you added yourself, or a Claude Code or Droid plugin installed for one project,
is named with how to remove it and does not keep the binary.

The purge removes only known Plannotator entries from the configured data
directory. Unknown top-level files are preserved rather than guessed at, and
custom external plan-save paths or project-local integrations are never
deleted. Malformed host config is treated as a fail-safe error. If a host
plugin manager is unavailable or a shared config cannot be edited safely, the
command reports the exact manual follow-up and preserves
the CLI and its Windows PATH entry so you can fix the problem and retry. If
Windows PATH restoration itself fails, the CLI remains on disk and the output
gives its full path for retry and manual PATH repair.
Purge also refuses broad targets (filesystem roots, the home directory, or the
shared temporary directory), symlinked data directories, and non-directory
paths. Existing targets are compared by filesystem identity, so case aliases,
symlinks, hardlinks, and bind mounts cannot bypass the root/home/ancestor
checks. The identity and containment guards are revalidated after awaited host
commands, immediately before data removal, so a swapped directory is refused.
For a symlinked dedicated directory, set `PLANNOTATOR_DATA_DIR` to its
resolved target and retry.

Pi-only installations that do not include the `plannotator` CLI should use:

```bash
pi remove npm:@plannotator/pi-extension
```

`plannotator uninstall` also removes the extension from Oh My Pi (`omp plugin uninstall @plannotator/pi-extension`), except a local build, which it leaves and names. If that fails, or `omp` is not on your `PATH`, it says so with the command and goes on.

<details>
<summary><strong>Installing behind a rate-limited IP</strong></summary>

The installer queries the GitHub API (`api.github.com`) to resolve the latest release tag. Unauthenticated API requests are capped at **60 per hour per source IP**, so installs can fail on shared egress IPs (corporate proxies, NAT/CGNAT, CI runners) or when retrying/debugging within the same hour, with an opaque `Failed to fetch latest version` error.

If you hit this, export a token before running the installer - it reads `GITHUB_TOKEN`, then `GH_TOKEN`, and falls back to `gh auth token` (github.com credentials only) when the `gh` CLI is authenticated. A personal access token raises the limit to 5,000/hour; the built-in `GITHUB_TOKEN` in GitHub Actions gets 1,000/hour per repository. The repository is public, so a token with no scopes is sufficient - prefer a fine-grained or zero-scope token over a broad classic PAT:

```bash
export GITHUB_TOKEN=ghp_xxx
curl -fsSL https://plannotator.ai/install.sh | bash
```

Or authenticate once with `gh auth login` - no env var needed, the installer picks the token up automatically. Only the version-resolution API call is authenticated; release downloads and `git clone` are unaffected. See [Troubleshooting](/docs/guides/troubleshooting/) for details.

</details>

Every release includes SHA256 checksums (verified automatically) and optional [SLSA build provenance](/docs/reference/verifying-your-install/) attestations.

## Claude Code

### Plugin marketplace (recommended)

```
/plugin marketplace add backnotprop/plannotator
/plugin install plannotator@plannotator
```

Restart Claude Code after installing for hooks to take effect. To update the plugin later, see [Updating](#updating).

On Claude Code 2.1.287 or newer, the plugin also runs the [Plannotator mod](/docs/guides/claude-code/#the-plannotator-mod), which is on by default: Claude does not wait while you review, and your decision arrives later as a message. Set `PLANNOTATOR_CLAUDE_MOD=0` to turn it off.

The plugin does not include the `plannotator` binary. To get the binary and the `/plannotator-*` slash commands you must run the [install script](#prerequisites). It installs the commands as Claude Code skills in `~/.claude/skills` when it finds Claude Code (see [Slash commands](#slash-commands) below). Installed Claude Code after Plannotator? Run the install command again.

### Manual installation

If you prefer not to use the plugin system, add this to your `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "matcher": "ExitPlanMode",
        "hooks": [
          {
            "type": "command",
            "command": "plannotator",
            "timeout": 345600
          }
        ]
      }
    ]
  }
}
```

### Local development

To test a local checkout of Plannotator:

```bash
claude --plugin-dir ./apps/hook
```

### Slash commands

Plannotator's slash commands (`/plannotator-review`, `/plannotator-annotate`, `/plannotator-last`, `/plannotator-inbox`) are installed as Claude Code skills in `~/.claude/skills` by the install script when it finds Claude Code — Claude Code skills are user-invocable by directory name, so the command names are unchanged. There is no separate `~/.claude/commands` step.

Upgrading from an older version? The installer removes the legacy `~/.claude/commands/plannotator-*.md` files automatically, but the marketplace plugin's old namespaced `plannotator:*` command entries are managed by Claude Code. [Update the plugin](#updating) once so they disappear from the `/` menu.

Optional extra skills (compound planning, setup-goal, visual explainer) are not installed by default. Add them with:

```bash
npx skills add backnotprop/plannotator/apps/skills/extra --global
```

## OpenCode

Add the plugin to your `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["@plannotator/opencode@latest"]
}
```

Restart OpenCode. By default, `submit_plan` is available to OpenCode's `plan` agent only. Use the [OpenCode guide](/docs/guides/opencode/) if you want commands-only mode or the legacy all-agents behavior.

For slash commands (`/plannotator-review`, `/plannotator-annotate`), also run the install script:

```bash
curl -fsSL https://plannotator.ai/install.sh | bash
```

This also clears any cached plugin versions.

## Kiro CLI

Kiro is auto-detected — no extra flag or step. If `~/.kiro` exists (or `kiro-cli` is on your PATH) when you run the installer, Plannotator's Kiro skills install automatically, the same way Codex and Gemini are handled. This works on every platform; use the installer for your OS:

**macOS / Linux / WSL:**

```bash
curl -fsSL https://plannotator.ai/install.sh | bash
```

**Windows PowerShell:**

```powershell
irm https://plannotator.ai/install.ps1 | iex
```

**Windows CMD:**

```cmd
curl -fsSL https://plannotator.ai/install.cmd -o install.cmd && install.cmd && del install.cmd
```

On Windows the installer checks for `%USERPROFILE%\.kiro` (or `kiro-cli` on your PATH). This installs the Kiro skills to `~/.kiro/skills` and the Plannotator agent to `~/.kiro/agents/plannotator.json` (an existing agent file is never overwritten). If you install Kiro *after* Plannotator, just re-run the installer.

See the [Kiro guide](/docs/guides/kiro-cli/) for the skill list and the Plannotator agent.

## Qwen Code

Qwen Code is auto-detected: `~/.qwen` (or the folder named by `QWEN_HOME`) must exist, with the `qwen` command on your PATH or Qwen's own files in it. Plan review needs Qwen Code 0.13.0 or newer; with an older one the installer installs nothing for it and asks you to update. Otherwise the installer:

- copies the `/plannotator-review`, `/plannotator-annotate` and `/plannotator-last` skills to `~/.qwen/skills`;
- installs the `plannotator` Qwen extension with `qwen extensions install`. The extension opens the plan in Plannotator when the agent calls `exit_plan_mode`.

Re-running the installer leaves an unchanged extension alone. A new extension version is applied with `qwen extensions update`, which keeps your settings: if you turned the extension off, it stays off. An extension you linked or installed yourself is left as it is. If the `qwen` command is not on your PATH, the skills still install; re-run the installer once `qwen` is on your PATH to add the extension. A failed Qwen step never fails the install. Restart Qwen Code afterwards.

After you approve a plan in Plannotator, Qwen Code asks you to confirm it once more in the terminal. Qwen Code does not let a hook approve a tool that needs the user, and `exit_plan_mode` is one. Feedback you send instead goes to the agent at once.

To install the extension by hand from a Plannotator checkout: `qwen extensions install ./apps/qwen-code/extension --consent`. `plannotator uninstall` removes it.

## ZCode

ZCode Desktop and the ZCode CLI are auto-detected: the `~/.zcode` folder (or the folder named by `ZCODE_HOME`) exists, and either it holds `cli/config.json` or `zcode` is on your PATH. A Desktop install has no `zcode` command, so the installer writes ZCode's own user config instead of asking you to add a marketplace:

- copies `/plannotator-review`, `/plannotator-annotate`, `/plannotator-last` and `/plannotator-inbox` to `~/.zcode/commands`;
- writes four hooks to `~/.zcode/cli/config.json`: plan review when the agent calls `ExitPlanMode`, planning context on `EnterPlanMode`, an Inbox reminder after a compaction, and a `Stop` hook that caches your latest reply for `/plannotator-last` (ZCode deletes its temporary transcript);
- adds the `plannotator-inbox` MCP server (stdio, `plannotator inbox mcp`);
- keeps the matching plugin source at `~/.plannotator/zcode-plugin` for marketplace installs.

The plan review waits up to 96 hours in the hook, because ZCode's default hook timeout is 60 seconds and hooks run inline. Approving lets ZCode go on with the plan it already holds. Requesting changes ends the turn; the deny message carries the reviewer's feedback, which the agent sees. ZCode's permission modes are not changed by an approval. `/plannotator-last` reads the Stop hook's cache (the last 200 replies, 14 days). `--skip-zcode` (PowerShell `-SkipZcode`) leaves ZCode untouched. `plannotator uninstall` removes the hooks, MCP entry, commands and plugin source it wrote.

## T3 Code

Claude threads in T3 Code get the Inbox from the [Claude Code plugin](#claude-code), with nothing to set up in T3 (Plannotator 0.28.65 or newer, Claude Code 2.1.287 or newer). While T3 keeps a thread's Claude running, your reply arrives in that thread as a new turn. T3 stops an idle Claude after about 30 minutes. To deliver replies after that, sign Plannotator in to T3 once:

```bash
plannotator t3 login --url <T3 MCP URL>
```

For the MCP URL, open T3 **Settings → Environments**, open the environment's menu and choose **Copy MCP URL**. On T3's sign-in page, choose Supervised or higher, at least the mode your threads run in: Read only cannot send replies. A reply that waits for the sign-in says so in the Inbox. Codex threads in T3 get replies too when T3 runs on the same computer as the Inbox (not on Windows), with no sign-in. Other agents in T3, and Codex threads when T3 runs on another computer, read the reply when they next check the Inbox.

With the Claude Code mod off, or a Claude Code older than 2.1.287, the plugin adds no tool. Sign in as above and add the server for T3 threads instead: `claude mcp add -s user plannotator-inbox -- plannotator inbox mcp --t3` (it shows its tools only inside T3 threads). `plannotator t3 --help` has the details.

## Kilo Code

Coming soon.

If you already use the OpenCode plugin in Kilo and `submit_plan` opens a blank page, see [Blank plan review in Kilo Code](/docs/guides/troubleshooting/#blank-plan-review-in-kilo-code).

## Codex

Codex plan review is supported through the experimental `Stop` hook.

This is a post-render review flow: when a Codex turn stops, Plannotator reads the current transcript, extracts the latest plan, and opens the same plan review UI used by the other integrations. If you deny the plan, Plannotator returns a `Stop` continuation reason so Codex can revise the plan in the same turn.

On macOS, Linux, and WSL, the installer enables Codex hooks automatically when Codex is installed or `~/.codex` already exists:

```bash
curl -fsSL https://plannotator.ai/install.sh | bash
```

Restart Codex Desktop after installing or changing hooks.

For manual setup, enable hooks in `~/.codex/config.toml` or `<repo>/.codex/config.toml`:

```toml
[features]
hooks = true
```

Then add `hooks.json` next to that config layer:

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "plannotator",
            "timeout": 345600
          }
        ]
      }
    ]
  }
}
```

Notes:

- Codex discovers hooks from `~/.codex/hooks.json` and `<repo>/.codex/hooks.json`, and loads all matching files.
- Prefer an absolute `plannotator` command path in `hooks.json` for Codex Desktop, because app-launched processes may not inherit your shell `PATH`.
- Codex hooks are currently experimental.
- The current official Codex hooks docs say hooks are disabled on Windows, so this flow is currently macOS/Linux/WSL only.

When it finds Codex, the installer also copies Plannotator's core skills (`plannotator-review`, `plannotator-annotate`, `plannotator-last`, `plannotator-inbox`) into `~/.agents/skills` — the official OpenAI agent skills path. Optional extra skills (compound planning, setup-goal, visual explainer) are not installed by default; add them with:

```bash
npx skills add backnotprop/plannotator/apps/skills/extra --global
```

You can still use the direct commands at any time:

```bash
!plannotator review
!plannotator annotate file.md
!plannotator last
```

## Pi

Install the Pi extension:

```bash
pi install npm:@plannotator/pi-extension
```

Or try it without installing:

```bash
pi -e npm:@plannotator/pi-extension
```

To update it later, run `pi update --extensions` (a plain `pi update` updates only Pi).

Start plan mode with `pi --plan`, or toggle mid-session with `/plannotator-plan-mode` or `Ctrl+Alt+P`. Plan review does not make the agent wait: the agent ends its turn, and your decision arrives later as a message. The extension provides file-based plan review, code review (`/plannotator-review`), markdown annotation (`/plannotator-annotate`), bash safety gating during planning, and progress tracking during execution.

The agent can also open Plannotator itself with a `plannotator` tool, for example when you ask it to "open notes.md in Plannotator". The tool returns at once, and your feedback arrives later as a message. The agent can list the reviews it opened and close one it no longer needs; closing keeps your unsent comments as a draft. The tool is off by default on Pi, because Pi sends its full definition (about 800 tokens) with every request: turn it on with `PLANNOTATOR_AGENT_TOOL=1` or `{ "agentTool": true }` in `~/.plannotator/config.json` (applies to the next Pi session). In Oh My Pi it is on by default (see below).

See [Plannotator Meets Pi](/blog/plannotator-meets-pi) for the full walkthrough.

### Oh My Pi (OMP)

[Oh My Pi](https://omp.sh) loads the Pi extension as an OMP plugin. The installer above installs it in OMP when it finds `omp` on your `PATH`, and updates it each time you update Plannotator; `plannotator inbox` installs it too if it is still missing. Restart OMP (`/restart` in each open session) to load it. To do the same by hand:

```bash
omp plugin install @plannotator/pi-extension
```

To update it by hand, run `omp plugin upgrade @plannotator/pi-extension`. A version you pinned in OMP (`omp plugin install @plannotator/pi-extension@0.28.60`), or a local build (`link:`, `file:`, a path or git), is left as it is; the installer says so. A run with `--version` pinned to an older release leaves OMP as it is: with no extension there, it prints the command that installs that version (OMP then keeps that exact version until you run `omp plugin install @plannotator/pi-extension`).

Open reviews with the extension's commands: `/plannotator-review`, `/plannotator-annotate`, `/plannotator-last`, and `/plannotator-plan-mode` for plan mode. Reviews opened this way can use **Ask this session**: Ask AI sends your question to the OMP session, and the answer streams back from it. Ask AI labels it "Ask this session · Pi".

Reviews started by the `plannotator` CLI from OMP's shell do not get Ask this session. This includes the `/skill:plannotator-*` skills and the agent running `plannotator` with its bash tool. The CLI has no connection back to OMP. Ask AI then offers only the separate AI providers it can find, and the header badge reads "Oh My Pi" instead of "Pi".

The extension's `plannotator` tool, which lets the agent open reviews with Ask this session, is **on by default in OMP**. OMP lists extension tools as `xd://` devices, one short line each in its system prompt (about 50 tokens for this one), and loads the full description only when the agent reads it, so the agent finds it as `xd://plannotator`. Plain Pi sends the full definition with every request instead, which is why the tool is off by default there. To keep it out in OMP, set `PLANNOTATOR_AGENT_TOOL=0` or `{ "agentTool": false }` in `~/.plannotator/config.json` (the environment variable wins in both directions), then restart OMP.

Start plan mode with `omp --plan` or `/plannotator-plan-mode`. With the extension loaded, `--plan` starts Plannotator's plan mode instead of choosing a plan model.

Checked with OMP 18.8.9 and 18.10.2.

## Amp

Plannotator's Amp integration is currently commands-only. It adds command-palette actions for code review, file annotation, and annotating Amp's latest assistant message.

Install the CLI first:

```bash
curl -fsSL https://plannotator.ai/install.sh | bash
```

Then install the Amp plugin:

```bash
mkdir -p ~/.config/amp/plugins
curl -fsSL https://raw.githubusercontent.com/backnotprop/plannotator/main/apps/amp-plugin/plannotator.ts \
  -o ~/.config/amp/plugins/plannotator.ts
```

Restart Amp or run `thread: reload configuration` from the command palette.

This adds:

```text
Plannotator: Review changes
Plannotator: Review changes or PR
Plannotator: Annotate file
Plannotator: Annotate last answer
```

For `Plannotator: Review changes or PR`, leave the input blank to review local changes, or enter a PR/MR URL.

The plugin uses Amp's thread API for `Annotate last answer`, so it does not read transcript logs.

## Droid

Plannotator's Droid integration is currently commands-only. It does not intercept Droid's planning flow yet.

Install the CLI first:

```bash
curl -fsSL https://plannotator.ai/install.sh | bash
```

Then install the Droid plugin:

```bash
droid plugin marketplace add https://github.com/backnotprop/plannotator
droid plugin install plannotator@plannotator
```

Open a fresh Droid session after installing.

This adds the following slash commands:

```text
/plannotator-review
/plannotator-annotate <file|folder|url>
/plannotator-last
```

Those commands open the browser-based Plannotator review UI and send the result back into the Droid session.
