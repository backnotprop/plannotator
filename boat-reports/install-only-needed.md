# The CLI install writes only what the person's own apps need

The owner's rule: "we should not be adding config if the user doesn't have those apps."

## In short

- A full install on a machine with no supported agents now writes only:
  - the binary;
  - Plannotator's own files under `~/.plannotator`.
- Before this change, that machine also got 26 skill and command files in `~/.claude/skills`, `~/.agents/skills` and `~/.config/opencode/commands`.
- The change covers all three installers: `scripts/install.sh`, `install.ps1` and `install.cmd`.
- install.sh was run for real in sandboxes. **PowerShell is not installed on this machine, and there is no cmd.exe**, so the two Windows installers were checked only by reading them and by source-scan tests.
- An existing install loses nothing. A folder that already holds Plannotator's copies keeps being updated even when its agent is gone, and the sandbox runs removed no file.

## What changed

### Detection

Detection is done once, next to the existing agent detection.

| What gets written | When it is written |
|---|---|
| Claude Code skills, in `${CLAUDE_CONFIG_DIR:-~/.claude}/skills` | Either the `claude` command is on PATH, or the Claude config folder holds something besides `skills`. |
| `~/.agents/skills` | At least one agent that reads it is found: Codex, Qwen Code, Pi, Oh My Pi, Gemini CLI, OpenCode or Vibe. Claude Code is not on this list. Vibe is on it because the Windows installers already rely on Vibe reading `~/.agents/skills`, and install.sh now does the same. |
| OpenCode command stubs | Any one of these is true: `opencode` or `opencode2` is on PATH; OpenCode's data folder (`${XDG_DATA_HOME:-~/.local/share}/opencode`) exists; its cache folder exists; or `~/.config/opencode` holds something besides `skills` and `commands`. |
| Gemini, Kiro, Vibe files | Same rule as before (the home folder exists), with one new exception: a home folder that holds only `skills` no longer counts. That is the folder `npx skills add -g` creates. An empty home folder still counts, as it did before. Codex, Qwen and ZCode already had rules like this. |
| The OpenCode plugin cache, `~/.bun/install/cache/@plannotator`, and Pi's jiti cache (`/tmp/jiti`, or `%TEMP%\jiti` on Windows) | These are cleared only when OpenCode or Pi (or OMP) is found. |

### Existing copies keep updating

- A skill folder keeps being updated when it already holds Plannotator's copies. "Copies" means any of `plannotator-review`, `plannotator-annotate`, `plannotator-last`, `plannotator-inbox` or `plannotator` with a `SKILL.md` inside.
- The OpenCode commands folder keeps being updated when it already holds any `plannotator-*.md` stub.
- Nothing new is ever deleted. The existing cleanup sweeps, which remove only Plannotator's own stale files, are unchanged.

### No app, no git

- When nothing needs the skills checkout, it is skipped and git is no longer required.
- The clone, the sparse checkout and the git hard-fail all now depend on `skills_fetch_needed` (`$skillsFetchNeeded` in ps1, `SKILLS_FETCH_NEEDED` in cmd).

### What the installer prints

- Each skill folder that is left out gets one line:
  - `Claude Code: not found, so no skills were written.`
  - `Shared agent skills: no app that reads ~/.agents/skills was found, so none were written.`
  - `OpenCode: not found, so no commands were written.`
- When `~/.agents/skills` is written, the line names the agents it is for, for example `Installed shared agent skills to … (for Codex)`.
- The closing sections changed:
  - The OPENCODE USERS section appears only when OpenCode is found, its stubs were already there, or `--skip-opencode` was passed.
  - The CLAUDE CODE USERS section appears only when Claude Code is found or its skills were already there.
  - Otherwise the run ends with `PLANNOTATOR INSTALLED` and this line: "Install an app later? The next Plannotator update sets it up, or run this installer again."
- No new questions, flags or confirmations.

### Other

- **An agent installed later.** Auto-update, "Update now" and `plannotator update` re-run the installer, so the next update picks the new agent up. `plannotator update` does nothing when you are already on the latest version, so the message tells you to run the installer again instead.
- **Explicit flags.** The only explicit per-agent install flag is `--with-t3` (install.sh only). It still writes into the Claude config folder whether or not Claude Code is found. I added no new flags, to keep the change small.
- **Not changed:**
  - The annotate agent-terminal runtime (out of scope).
  - `plannotator-run` (out of scope).
  - Kiro still gets its extras.
  - I did not move this logic into the binary.

### Docs

- `apps/marketing/src/content/docs/getting-started/installation.md`: a new section on what gets written and when. I also fixed the lines that said `~/.claude/skills` and `~/.agents/skills` are always written, and the line saying the OpenCode cache is always cleared.
- `guides/claude-code.md`: the Claude skills are written only when Claude Code is found. Its source path is now correct: `apps/skills/claude/`.
- `docs/agent-guides/environment.md`: the OpenCode skip row no longer says "no detection leg".
- `docs/agent-guides/project-and-development.md`: a new paragraph, "Installer detection", under Installation.

### Tests

These are all in `scripts/install.test.ts`.

- New block, "install.sh writes only what the person's apps need". It runs the installer for real in a temp HOME with a stubbed PATH and a git shim that copies this checkout. It covers:
  - no apps: the exact list of files written, using a git that fails every call;
  - only Claude Code;
  - only Codex;
  - only OpenCode;
  - an old install whose apps are gone: every file kept, Plannotator's copies replaced, the person's own skill and command untouched;
  - folders that hold only skills (`.claude`, `.gemini`, `.kiro`, `.vibe`, `.config/opencode`) do not count;
  - the Bun cache is cleared only with OpenCode found.
- New source scan, "Windows installers write only what the person's apps need". It checks the same gates in ps1 and cmd.
- Updated tests:
  - The closing-summary tests: OpenCode and Claude Code are now detected agents in the matrix, and there is a new "Claude Code detected" case.
  - The diagram and #1238 tests now seed a Claude Code and Codex home, because they relied on the old writes that happened no matter what.
  - The Qwen "install still finishes" check.
  - The source-scan strings that changed, such as Gemini, Kiro and Vibe detection and the git gate.
  - The repo-copy git shim now also copies `apps/opencode-plugin/commands`.

## Files written: before and after (install.sh, sandboxed)

### Setup

- **Harness:** `/tmp/slim-proof/run.sh`, outside the repo.
- **Sandbox:**
  - a fresh temp `HOME` for each run;
  - `PATH` = a stub folder plus `/usr/bin:/bin`, and none of the agent CLIs exist in `/usr/bin`;
  - `env -i`, so no real environment leaks in.
- **Fake binary:** a fake `plannotator` that only logs its calls. It is served from `127.0.0.1` through `PLANNOTATOR_RELEASE_DOWNLOAD_URL`, with a real `.sha256`.
- **git shim:** its clone copies this checkout's `apps/` folders, so there is no network.
- **Flags:** `--version v99.9.9 --non-interactive --no-extras`.
- **Agent stubs:** each agent stub exits 1 and logs its calls.
- **Script versions:** "Before" is `HEAD`'s install.sh and "after" is this branch's. Both ran on identical sandboxes.
- **Scenarios:**
  - **none:** an empty HOME.
  - **claude:** a `claude` stub on PATH, plus `~/.claude/settings.json`.
  - **codex:** a `codex` stub on PATH.
  - **opencode:** an `opencode` stub on PATH.
  - **old-install:** `~/.claude/skills/plannotator-review`, `~/.agents/skills/plannotator-review` and `~/.config/opencode/commands/plannotator-review.md` from an "old" install. Next to them sit the person's own `~/.claude/skills/my-own-skill` and `~/.config/opencode/commands/my-command.md`. No agent is present.
  - **skills-only:** `~/.claude/skills`, `~/.gemini/skills` and `~/.kiro/skills`, each holding someone else's skill and nothing else.

Every run exited 0 and **no run removed a file**: I compared the file lists from before and after each run.

### New files per run

| Scenario | Before (HEAD) | After (this branch) |
|---|---|---|
| none | 30 | 4 |
| claude | 30 | 13 |
| codex | 32 | 19 |
| opencode | 30 | 21 |
| old-install | 27 new, plus 3 old copies replaced | 27 new, plus 3 old copies replaced (identical) |
| skills-only | 55 (it wrote Gemini and Kiro integrations for apps that are not there) | 4 |

### What each run wrote

Grouped by skill folder. A folder's file count is shown when it has more than one file.

**Every run, before and after.** Plannotator's own files:

- `.local/bin/plannotator`
- `.plannotator/install-flags.json`
- `.plannotator/install-prefs`
- `.plannotator/migrations/2026-06-extras-default-install-removed`

**Before, in every scenario.** On top of the own files:

- `.claude/skills/` (9 files): `plannotator-review/`, `plannotator-annotate/`, `plannotator-last/`, `plannotator-inbox/`, `plannotator/` (2), `diagram/` (3)
- `.agents/skills/` (13 files): `plannotator-review/` (2), `plannotator-annotate/` (2), `plannotator-last/` (2), `plannotator-inbox/` (2), `plannotator/` (2), `diagram/` (3)
- `.config/opencode/commands/` (4 files): `plannotator-review.md`, `plannotator-annotate.md`, `plannotator-last.md`, `plannotator-inbox.md`
- **codex** also got `.codex/config.toml` and `.codex/hooks.json`.
- **skills-only** also got the following, for apps that are not installed:
  - `.gemini/commands/*.toml` (3 files)
  - `.gemini/policies/plannotator.toml`
  - `.gemini/settings.json`
  - `.kiro/agents/plannotator.json`
  - 19 files under `.kiro/skills/`, including the extras and their `SKILL.test.ts`

**After:**

- **none:** Plannotator's own files only.
- **claude:** the own files plus `.claude/skills/` (the 9 files above). Nothing in `.agents` or `.config`.
- **codex:** the own files plus `.agents/skills/` (13 files), `.codex/config.toml` and `.codex/hooks.json`. Nothing in `.claude` or `.config`.
- **opencode:** the own files plus `.agents/skills/` (13 files) and `.config/opencode/commands/` (4 files). Nothing in `.claude`.
- **old-install:**
  - All three old copies were replaced with this release's: same content check as the test.
  - The missing siblings were added in all three folders.
  - `my-own-skill/SKILL.md` and `my-command.md` still read `mine`.
  - Nothing was removed.
- **skills-only:** Plannotator's own files only.

The fake binary was called only with `install-runtime agent-terminal` in every run. That is the annotate runtime, which is out of scope.

### What the runs printed

Excerpts from the "after" runs:

```
== none
Claude Code: not found, so no skills were written.
Shared agent skills: no app that reads ~/.agents/skills was found, so none were written.
OpenCode: not found, so no commands were written.
  PLANNOTATOR INSTALLED
Install an app later? The next Plannotator update sets it up, or run this installer again.
== claude
Shared agent skills: no app that reads ~/.agents/skills was found, so none were written.
OpenCode: not found, so no commands were written.
Installed Claude Code skills to ~/.claude/skills/
  CLAUDE CODE USERS: YOU'RE ALL SET!
== codex
Claude Code: not found, so no skills were written.
OpenCode: not found, so no commands were written.
Installed shared agent skills to ~/.agents/skills/ (for Codex)
  CODEX USERS
  PLANNOTATOR INSTALLED
== opencode
Claude Code: not found, so no skills were written.
Installed shared agent skills to ~/.agents/skills/ (for OpenCode)
Installed OpenCode commands to ~/.config/opencode/commands/
  OPENCODE USERS
== old-install
Installed Claude Code skills to ~/.claude/skills/
Installed shared agent skills to ~/.agents/skills/
Installed OpenCode commands to ~/.config/opencode/commands/
```

## Commands and results

| Command | Result |
|---|---|
| `bun install --frozen-lockfile` | Exit 0: 2477 packages. |
| `bun test scripts/install.test.ts` | **407 pass, 151 skip, 0 fail.** The skips are the PowerShell-executing tests, since there is no `pwsh` here, plus the Windows-only blocks. |
| `bun test scripts/install-download.test.ts` | 21 pass, 7 skip, 0 fail. I did not change this file, but it runs install.sh. |
| `bun test tests/agents-md-size.test.ts` | 3 pass. I edited an agent guide. |
| `bun run typecheck` | Passed with no errors. |
| `/tmp/slim-proof/run.sh {before,after} {none,claude,codex,opencode,old-install,skills-only}` | 12 runs, all exit 0. File lists above. |

## What I did not check

- **install.ps1 and install.cmd never ran.** There is no PowerShell or cmd.exe here. I read them and pinned the gates with source scans.
  - The PowerShell-executing tests in `install.test.ts` skipped. They run on Windows CI and on any host with `pwsh`.
  - Batch details that only a real `cmd.exe` would prove:
    - the new `:DirHasOtherThan`, `:AppHomeFound` and `:HasPlannotatorSkills` routines;
    - the `if A if B (...) else (...)` shape on the `~/.agents` copy;
    - the `goto closing_no_claude` jump.
  - **These need a Windows run** (two linked machines are not involved; this is installer-only).
- **macOS bash 3.2** was not run. The new sh code uses only constructs that already appear in the script, plus `.[!.]*`/`..?*` globs.
- **Which agents read `~/.agents/skills`.**
  - The reader list is taken from the repo's own guides and installer comments:
    - Codex, Qwen and Pi from `plan-review.md` and `bundled-skill.ts`;
    - Vibe from the Windows installers' comments;
    - OMP from the earlier report.
  - Gemini CLI and OpenCode come from my knowledge of their docs and were not checked against them.
  - Cursor, Copilot, Amp and Droid are not detected by the installers at all, so they get the shared skills only when another reader is present.
- **OpenCode found through its data or cache folder** is an assumption: that OpenCode always creates them and nothing else does. A desktop-only OpenCode with none of those folders would be missed until its first run.
- **A Claude Code that leaves `~/.claude` with only `skills/` and no `claude` on PATH** would be missed. In practice Claude Code writes `settings.json`, `projects/` and other files there.
- **An old Plannotator `~/.claude/commands/` folder** makes `~/.claude` count as Claude Code. I took that to be the right call under "existing installs keep updating".
- **`/tmp/jiti` gating** was not exercised in a test, because the path is a fixed host path that tests must not touch. It is checked by reading the sh code and by the ps1 source scan. The Bun-cache half of the same gate is tested for real.
- **Real agent CLIs and real `npx skills add`** were not run, per the rules.
