# Plannotator for ZCode

Visual plan review, code review, document annotation, and the Plannotator Inbox, for ZCode Desktop and the ZCode CLI.

The plugin is a thin declaration over the `plannotator` binary: ZCode's hooks open the review window, and the slash commands run the same CLI.

## Requirements

- [ZCode](https://zcode.z.ai) Desktop or the ZCode CLI.
- The `plannotator` binary. The Plannotator installers put it in `~/.local/bin` (macOS/Linux) or `%LOCALAPPDATA%\plannotator` (Windows) and add it to the shell PATH. ZCode Desktop is a GUI process: if it does not see that PATH, install Plannotator with its installer, which writes the hooks and MCP server into `~/.zcode/cli/config.json` with the binary's absolute path, and copies the slash commands with that same path.

## What it adds

| Surface | How |
| --- | --- |
| Plan review | `PermissionRequest` on `ExitPlanMode` opens the plan window and holds the turn until the person approves or requests changes. Request Changes ends the turn with the reviewer's feedback in the deny message, which the agent sees. |
| Planning context | `PreToolUse` on `EnterPlanMode` injects Plannotator's planning context when it is turned on. |
| Code review | `/plannotator-review` |
| Annotate a file, folder, HTML file, or URL | `/plannotator-annotate` |
| Annotate the last reply | `/plannotator-last` (fed by the `Stop` hook) |
| Inbox | `/plannotator-inbox` plus the `plannotator-inbox` MCP server |

## Install

The Plannotator installer is the supported path: it detects ZCode when `${ZCODE_HOME:-~/.zcode}` exists and either holds `cli/config.json` or `zcode` is on PATH, and installs the commands, the hooks, and the MCP server at user scope. It also copies this plugin to the Plannotator data dir.

To install the plugin through ZCode instead, publish it in a marketplace (for example `zai-org/zcode-plugins`); a local marketplace needs a `marketplace.json` beside the plugin directory, with this directory as the plugin's `source`. ZCode's plugin hooks run from local-directory and official-marketplace plugins alike; a marketplace install runs `plannotator` from PATH, while the installer copies use its absolute path.

## Hooks run inline

ZCode ignores `async` and runs hooks in the turn. The plan-review hook therefore holds the turn for the whole review (up to 96 hours); the `Stop` hook only appends one line to the reply cache, so it finishes in milliseconds.

## Network access

The plugin itself makes no network requests. The `plannotator` binary may check for updates, open share links when the person asks, or fetch a URL the person asks to annotate, exactly as it does for other agents.

## Local files

- `~/.plannotator/` (or `$PLANNOTATOR_DATA_DIR`): plans, drafts, history, the Inbox, and `zcode-last/messages.jsonl` (the last 200 replies / 14 days, bounded in size, written by the `Stop` hook).
- `~/.zcode/commands/plannotator-*.md`: the slash commands, written by the installer.
- `~/.zcode/cli/config.json`: hooks and the `plannotator-inbox` MCP server, written by the installer.
- `~/.zcode/skills/` is not touched.

## Uninstall

Run `plannotator uninstall`. It removes the hooks, the MCP entry, the commands, and the plugin source it installed. A plugin installed through ZCode's UI is removed in **Settings → Plugin Management**.
