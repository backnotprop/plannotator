---
title: "Environment Variables"
description: "Complete reference for all Plannotator environment variables."
sidebar:
  order: 30
section: "Reference"
---

All Plannotator environment variables and their defaults.

## Core variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PLANNOTATOR_REMOTE` | auto-detect | Set to `1` or `true` to force remote mode, `0` or `false` to force local mode, or leave unset to auto-detect via `SSH_TTY` / `SSH_CONNECTION`. Uses a fixed port in remote mode; browser-opening behavior depends on the environment. Remote mode binds every interface and turns off some features (listed under [Remote mode behavior](#remote-mode-behavior), "Ask this session" included); every other route stays reachable by anyone who can reach the URL. WSL2 does not need it: local mode is reachable from Windows at `http://localhost:<port>` ([WSL2](/docs/guides/remote-and-devcontainers/#wsl2)). Remote mode also turns off [live local app annotation](/docs/commands/annotate/#local-apps): `plannotator annotate http://localhost:5173` exits with a startup failure suggesting `--static` rather than opening a live session. |
| `PLANNOTATOR_PORT` | random (local) / `19432` (remote) | Fixed server port or inclusive range such as `19432-19463`. A range uses the first available port. When not set, local sessions use a random port; remote sessions default to `19432`. |
| `PLANNOTATOR_LIVE_PORT` | random | Live app proxy port or inclusive range, such as `19440-19447`. Uses the first available port and always binds to `127.0.0.1`. For SSH forwarding, set `PLANNOTATOR_REMOTE=0`, fix the editor's port with `PLANNOTATOR_PORT` (it is random otherwise), and forward both ports, keeping the same port numbers on each side. |
| `PLANNOTATOR_PUBLIC_URL` | unset | Full HTTP(S) origin advertised for a remote session behind a reverse proxy, for example `https://plannotator.example.com`. Plannotator uses it as-is instead of appending the local runtime port. For a configured port range, it applies only to the first port; sessions on later ports fall back to `PLANNOTATOR_URL_HOST` or `localhost` with the runtime port appended. Origin only: credentials, paths, query strings, fragments, and non-HTTP(S) schemes warn once on stderr and fall back to `PLANNOTATOR_URL_HOST` or `localhost`. Strictly display-only and remote-only: it never changes the bind interface or same-machine agent API URL. Can also be set via `~/.plannotator/config.json` (`{ "publicUrl": "https://plannotator.example.com" }`); the env var takes precedence, and setting it to an empty value suppresses the config key. On the port it fronts it wins over `PLANNOTATOR_URL_HOST`, including `plannotator.localhost`. |
| `PLANNOTATOR_URL_HOST` | unset (`localhost`) | Display-only hostname for advertised session URLs, e.g. a Tailscale MagicDNS name or tailnet IP, so remote-mode links are reachable from another device instead of `http://localhost:<port>`. Host only: bare hostname, IPv4, or bracketed IPv6 such as `[fd7a::1]` — the runtime-chosen port is always appended, and a value carrying a scheme, port, path, or whitespace warns on stderr and falls back to `localhost`. Used when `PLANNOTATOR_PUBLIC_URL` is unset or a configured port range selects a later port. Display-only: it never changes which interface the server binds (that stays governed by `PLANNOTATOR_REMOTE`). Local sessions accept `localhost` and `*.localhost`, e.g. `plannotator.localhost` to [isolate preference cookies](/docs/getting-started/configuration/#isolate-localhost-preference-cookies); other hosts are ignored locally with a stderr warning to set `PLANNOTATOR_REMOTE=1`. Remote sessions ignore a `*.localhost` name, since only this computer resolves it. The Inbox also accepts a localhost name, but live app annotation keeps its editor and app proxy on `localhost` for same-site cookies. Can also be set via `~/.plannotator/config.json` (`{ "urlHost": "host" }`); the env var takes precedence, and setting it to an empty value suppresses a config-file `urlHost`. |
| `PLANNOTATOR_INBOX_CF_ACCESS` | unset | Set to `0` to keep the Inbox's Cloudflare Access address closed for a run, after `plannotator inbox cloudflare-access setup` turned it on. It cannot turn it on. |
| `PLANNOTATOR_TAILSCALE` | unset (off) | Set to `1` or `true` to publish every `review`, `annotate` and `last` session started through the `plannotator` CLI (including the ones your agent starts) over your tailnet, as if you passed `--tailscale`. Set to `0` or `false` to run one session locally when config.json has `"tailscale": true`. Plan review and the Inbox ignore it (the Inbox has `PLANNOTATOR_INBOX_TAILSCALE`). |
| `PLANNOTATOR_ALLOWED_HOSTS` | unset | Extra hostnames the session answers on. Every Plannotator server checks the `Host` header of each request: loopback names (`localhost`, `127.x.x.x`, `[::1]`, `*.localhost`) are always accepted; remote mode also accepts IP addresses, this machine's hostname (and its `.local` name), the configured `PLANNOTATOR_URL_HOST` and the host of `PLANNOTATOR_PUBLIC_URL`; a `--tailscale` session accepts its tailnet name; a code-server or Coder port proxy is recognized from its `VSCODE_PROXY_URI`. Codespaces and VS Code dev tunnels present `localhost` and need nothing. Any other hostname gets `403`. If you reach Plannotator through a proxy or tunnel that keeps its own hostname (a reverse proxy, a Docker service name), list it here, comma-separated; a leading dot (`.example.com`) also matches subdomains, and `*` turns the check off. The port is never compared. |
| `PLANNOTATOR_BROWSER` | system default | Custom browser to open the UI in. macOS: app name or path. Linux/Windows: executable path. Can also be a script. Takes priority over `BROWSER`. Also settable per-invocation with `--browser`. `none` (also `false`, `0`, `off`, `no`, `true`, `1`, `:`, any case) opens no browser at all, local or remote: no VS Code, no Glimpse window, no `BROWSER`, no system opener. The session prints its URL and `Not opening a browser (PLANNOTATOR_BROWSER=none).` instead. |
| `PLANNOTATOR_PRESENTER` | unset | An external presenter program (for example the Herdr plugin's) that shows the session in its own surface instead of the browser, and closes it when the session ends. Wins over the `presenter` key in `~/.plannotator/config.json`; set but empty, it turns that off. If the presenter fails, the default browser opens. See [External presenter](/docs/getting-started/configuration/#external-presenter). |
| `BROWSER` | (none) | Standard env var for specifying a browser. VS Code sets this automatically in devcontainers. Used as fallback when `PLANNOTATOR_BROWSER` is not set. Its values `true`, `false`, `none`, `0`, `1` and `:` are ignored (hosts such as Claude Code's agent view set `BROWSER=true`), so the default browser still opens; to open nothing, set `PLANNOTATOR_BROWSER=none`. |
| `PLANNOTATOR_ORIGIN` | auto-detect | Explicit agent-origin override. Valid values: `claude-code`, `amp`, `droid`, `opencode`, `codex`, `copilot-cli`, `pi`, `oh-my-pi`, `gemini-cli`, `kiro-cli`, `mistral-vibe`, `qwen-code`. Invalid values silently fall through to env-based detection. |
| `PLANNOTATOR_READY_FILE` | (none) | Internal host-plugin side channel. When set, Plannotator appends server-ready JSON lines containing the local UI URL. |
| `PLANNOTATOR_SKIP_BROWSER_OPEN` | unset | Internal host-plugin flag. Set to `1` to prevent Plannotator from opening the browser itself when the host will open the URL. |
| `PLANNOTATOR_AI` | enabled | Set to `disabled` to disable Ask AI and the Review Agents / Guided Review execution surfaces, including provider and agent-job endpoints. Saved guides stay: with AI off, the Guide page lists them under "Saved guides" and opens them; only starting a new guide is off. External agents can still open reviews and submit annotations. |
| `PLANNOTATOR_SHARE` | enabled | Set to `disabled` to turn off sharing. Hides share UI and import options. Can also be set via `~/.plannotator/config.json` (`{ "share": "disabled" }`); the env var takes precedence. |
| `PLANNOTATOR_SHARE_URL` | `https://share.plannotator.ai` | Base URL for share links. Set this when self-hosting the share portal. |
| `PLANNOTATOR_GUIDE_VIEWER_URL` | `https://guides.show/v1/` | Base URL of the viewer that downloaded portable guides pin. Must be `https:` (or `http:` on localhost). Also `--viewer-url` on `plannotator guide export`. |
| `PLANNOTATOR_BITBUCKET_TOKEN` | unset | Atlassian API token for [Bitbucket Cloud PR review](/docs/guides/bitbucket/). Needs the scopes `read:user:bitbucket`, `read:repository:bitbucket`, `read:pullrequest:bitbucket` and `write:pullrequest:bitbucket`. Never logged or sent to the browser. Can also be set via `~/.plannotator/config.json` (`{ "bitbucketToken": "..." }`), but the file stores it in plain text; the env var takes precedence. To keep the token out of every environment and file, set `bitbucketTokenCommand` in config.json to a command that prints it, such as a Keychain lookup ([how](/docs/guides/bitbucket/#read-the-token-from-a-command)). |
| `PLANNOTATOR_BITBUCKET_EMAIL` | unset | The Atlassian account email that owns `PLANNOTATOR_BITBUCKET_TOKEN`; the token is sent with HTTP basic auth. When unset, the token is sent as a Bearer token. Config key: `bitbucketEmail`. |
| `PLANNOTATOR_BITBUCKET_API_URL` | `https://api.bitbucket.org/2.0` | Base URL of the Bitbucket Cloud REST API. A testing and proxy knob: point it at a local fake API or a corporate proxy. Must be `https:` (or `http:` on localhost), because credentials are sent to it. |
| `PLANNOTATOR_FORGEJO_TOKEN` | unset | Access token for a Forgejo or Gitea instance, for [Forgejo and Gitea PR review](/docs/guides/forgejo/). Public repositories read without one; posting a review needs it. It is sent only to the origin `PLANNOTATOR_FORGEJO_URL` names. Scopes: `read:repository` and `read:issue` to read a pull request and its attachments, `write:repository` to post a review. Never logged or sent to the browser. Config key: `forgejoTokens` (an object of origin to token), for several instances. |
| `PLANNOTATOR_FORGEJO_URL` | unset | The origin (`https://forgejo.example.com`, or with a port and `http` for a LAN instance) that `PLANNOTATOR_FORGEJO_TOKEN` belongs to. A different host, port or scheme never gets the token. |
| `PLANNOTATOR_GUIDE_SHARE_URL` | `https://guides.show` | Base URL of the guide host that Guided Review share links are created on. Set this to your own deployment of the `apps/guides-show` Cloudflare Worker. Also `{ "guideShareUrl": "..." }` in `~/.plannotator/config.json`; the env var takes precedence. |
| `PLANNOTATOR_DATA_DIR` | `~/.plannotator` | Override the base directory for Plannotator-managed files (plans, history, drafts, config, hooks, sessions).* Some UI preferences remain in functional browser cookies. When unset, an existing `~/.plannotator` is used, unless it holds none of Plannotator's data (no `history/`, `sessions/`, `drafts/`, `inbox/`, `claude-code-mod/` or `install-flags.json`) while `$XDG_DATA_HOME/plannotator` does; if it doesn't exist and `$XDG_DATA_HOME` is set to an absolute path, `$XDG_DATA_HOME/plannotator` is used; otherwise `~/.plannotator`. (The XDG spec's implicit `~/.local/share` default is deliberately not applied — only an explicitly-set `$XDG_DATA_HOME` moves the directory.) `plannotator data-dir` prints the folder in use. |
| `PLANNOTATOR_FEEDBACK_HISTORY` | enabled | Set to `0` or `false` to stop archiving the feedback you submit under `~/.plannotator/feedback/` (or `PLANNOTATOR_DATA_DIR`). When enabled, every plan decision, code review submission, and annotate submission appends one JSON record — plus a readable markdown copy when it carries content — so a review survives an agent that timed out or a terminal you closed. It stores your own review text, the document and code excerpts it quotes, and annotation metadata; it never stores the diff itself, and nothing prunes the directory, so delete `~/.plannotator/feedback/` (or one project subdirectory) to forget. Annotate sessions also honor `PLANNOTATOR_ANNOTATE_HISTORY=0`, which keeps them fully stateless. A review posted straight to GitHub, GitLab or Bitbucket is delivered to the platform and is not archived locally. Can also be set via `~/.plannotator/config.json` (`{ "feedbackHistory": false }`); the env var takes precedence. |
| `PLANNOTATOR_REVIEW_PROGRESS` | enabled | Set to `0` or `false` to stop code review remembering viewed files across sessions. When enabled, each file you mark viewed or unviewed in a local Git or pull-request review gets a small record under `~/.plannotator/review-progress/` (or `PLANNOTATOR_DATA_DIR`) that includes the file's path in plain text. Nothing prunes these records; delete the directory to forget them, and `plannotator uninstall --purge` removes it. When disabled, viewed marks are kept with the annotation draft instead. Can also be set via `~/.plannotator/config.json` (`{ "reviewProgress": false }`); the env var takes precedence. |
| `PLANNOTATOR_AUTO_UPDATE` | off | Set to `1` or `true` to let the `plannotator` binary update itself: at most once a day, after a session starts, it checks GitHub for a newer stable release and, when no other Plannotator session is open, runs the normal install script for that exact version in the background. It never downgrades and never delays a session. Output goes to `~/.plannotator/update.log` (or `PLANNOTATOR_DATA_DIR`), and the next UI load shows "Updated to vX" or "Auto-update failed". Only the binary the install script manages is updated; development builds and the OpenCode and Pi plugins are not. The update reuses the install flags you last ran the script with (recorded in `install-flags.json`). It needs update checks (`PLANNOTATOR_UPDATE_CHECK`): with checks off it never runs. Set to `0` or `false` to force it off. Can also be set via `~/.plannotator/config.json` (`{ "autoUpdate": true }`) or **Settings → General → Keep Plannotator up to date**; the env var takes precedence. See [Updating](/docs/getting-started/installation/#updating). |
| `PLANNOTATOR_UPDATE_CHECK` | on | The update check. At most once every 10 minutes per machine, and when the Inbox starts or its page is reloaded (at most once a minute), Plannotator asks GitHub's "latest release" page which stable release is the latest (falling back to GitHub's API, at most once an hour, when the page cannot be reached), from the machine and never from your browser, and caches the answer in `~/.plannotator/update-state.json` (release notes in `update-notes/`). When a newer release exists, the Inbox shows an **Update** button above Settings, plan review, annotate and code review show a toast (at most once a day) and the right update command in the Options menu (`pi update --extensions` on Pi), and a review you started yourself in a terminal ends with one line saying so. GitHub receives your IP address and the user agent `plannotator-update-check`, nothing else. Set to `0`, `false`, `off` or `disabled` to make no automatic request at all, which stops the toasts, the terminal line and auto-update. You can still update: `plannotator update` checks when you run it, and the Inbox's **Check now** checks when you click it. The Inbox still shows **Update** for a release it already knows of, and checks GitHub once more when you click it. Can also be set via `~/.plannotator/config.json` (`{ "updateCheck": false }`) or **Settings → General → Tell me when a new version is out** (the Inbox: **Settings → About**); the env var takes precedence. |
| `DO_NOT_TRACK` | unset | Set to `1` (any value except empty, `0`, `false`, `no` or `off`), then restart Plannotator, to stop the daily usage totals report. It does not stop the anonymous daily ping; `NO_ANON_PING` does. The Inbox's Settings → About → Privacy has a switch for usage totals too. See the [privacy policy](/privacy/). |
| `NO_ANON_PING` | unset | Set to any value other than `0` (for example `NO_ANON_PING=1`), then restart Plannotator, to turn off the anonymous daily ping and the daily usage totals report. Once a day, each tool you use (Inbox, plan review, code review, annotate, last) sends its name, the version, and how many weeks since this computer first used Plannotator, with no ID. This is the only way to turn the ping off. See the [privacy policy](/privacy/). |
| `PLANNOTATOR_LAUNCH_URL` | unset | Set to `off` to stop the launch announcement check: a released Plannotator downloads `plannotator.ai/launch.json` when it starts (at most every 3 hours while no launch is planned, hourly while one is coming, every 15 minutes during one), to learn whether a launch is on and show one short note about it, once. Turning off the update check or setting `NO_ANON_PING` turns it off too. Any other value is ignored. |
| `PLANNOTATOR_UPDATE_API_URL` | GitHub | Testing or mirror knob: the URL answering like GitHub's API `releases/latest` for the update check. Only `https:` or loopback `http:` is accepted. Set alone, it is the only source asked (GitHub's release page is not). |
| `PLANNOTATOR_UPDATE_LATEST_URL` | GitHub | Testing or mirror knob: the URL answering like `https://github.com/backnotprop/plannotator/releases/latest` (a redirect to `…/releases/tag/vX.Y.Z`) for the update check. Only `https:` or loopback `http:` is accepted. |
| `PLANNOTATOR_INSTALL_SCRIPT_URL` | plannotator.ai | Testing or mirror knob: the install script that `plannotator update`, Update now and auto-update download and run. Only `https:` or loopback `http:` is accepted. |
| `PLANNOTATOR_ANNOTATE_HISTORY` | enabled | Set to `0` or `false` to keep annotate sessions fully stateless: no per-file version history (so no annotate version diff), no durable submitted-feedback records, and no feedback-archive records from any annotate surface. Can also be set via `~/.plannotator/config.json` (`{ "annotateHistory": false }`); the env var takes precedence. |
| `PLANNOTATOR_PLAN_TIMEOUT_SECONDS` | `345600` | OpenCode only. `submit_plan` wait timeout in seconds. Set `0` to disable timeout. |
| `PLANNOTATOR_TODO_PROVIDER` | auto | Pi/oh-my-pi only. Set to `off` (or `0` / `false` / `disabled`) to stop mirroring the approved plan checklist into an editable todo provider during execution. When enabled, Plannotator syncs the checklist only if a provider is detected — currently [pi-todos](https://github.com/mitsuhiko/agent-stuff), detected by its todo directory existing (`.pi/todos` by default, or wherever `PI_TODO_PATH` redirects it when set). The mirror is additive: the progress widget behaves the same either way, and sync is one-way, so edits made in `/todos` never feed back into plan execution. Can also be set via `~/.plannotator/config.json` (`{ "todoProvider": "off" }`); the env var takes precedence. |

\* If you use the VS Code extension, make sure `PLANNOTATOR_DATA_DIR` is visible to both your terminal and VS Code. On macOS, apps launched from the Dock don't inherit shell env vars — launch VS Code from the terminal (`code .`) or set the variable via `launchctl setenv`.

## Managed settings for organizations

An administrator can lock the settings that send anything off the computer, for everyone on it, with a file only an administrator can write:

| Platform | Path |
| --- | --- |
| macOS | `/Library/Application Support/Plannotator/managed-settings.json` |
| Linux | `/etc/plannotator/managed-settings.json` |
| Windows | `%ProgramData%\Plannotator\managed-settings.json` (normally `C:\ProgramData`) |

Make the file readable by every user: a file Plannotator can't read locks nothing.

```json
{
  "share": "disabled",
  "shareUrl": "https://share.example.com",
  "pasteUrl": "https://paste.example.com",
  "guideShareUrl": "https://guides.example.com",
  "telemetry": false,
  "jina": false
}
```

| Key | Values | What it locks |
| --- | --- | --- |
| `share` | `"disabled"` or `"enabled"` | All sharing, including short links and Guided Review share links |
| `shareUrl` | an http(s) URL | The share portal, for a self-hosted one |
| `pasteUrl` | an http(s) URL | The paste service short links use, for a self-hosted one |
| `guideShareUrl` | an http(s) URL | The Guided Review share host, for a self-hosted one |
| `telemetry` | `false` | The anonymous daily ping and usage totals |
| `jina` | `true` or `false` | Whether URL annotation uses Jina Reader |

A value in this file wins over the environment variable, `~/.plannotator/config.json`, a command-line flag and the Settings page, so people on the computer can't change it. Leave a key out to leave that setting to each person. A change applies the next time Plannotator starts: restart the Inbox, and any agent running the Pi or OpenCode integration. If the file is missing, can't be read, isn't valid JSON or is larger than 64 KB, nothing is locked; keys Plannotator doesn't know are ignored, with a warning.

### Windows

Any user can create files under `C:\ProgramData`, so on Windows the file can only turn things off: `"share": "disabled"`, `"telemetry": false` and `"jina": false`. The address keys, `"share": "enabled"` and `"jina": true` are ignored, with a warning. Plannotator also reads `C:\ProgramData\Plannotator\managed-settings.json` when `%ProgramData%` points elsewhere, and applies whatever either file turns off, so changing the variable can't unlock anything. If a file is there but Plannotator can't read it, sharing, telemetry and Jina Reader are turned off. If the `C:\ProgramData\Plannotator` folder already exists before you deploy the file, check who owns it: a user who created it can delete files inside it.

## Claude Code variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PLANNOTATOR_CLAUDE_MOD` | on | Controls the [Plannotator mod](/docs/guides/claude-code/#the-plannotator-mod) for Claude Code 2.1.287 or newer: plan review, code review, annotate and annotate-last without making Claude wait, the `plannotator` tool, and Ask this session. Set to `0`, `false`, `off` or `disabled` to turn it off and use the classic hook. `1`, `true` or `on` turn it on; an empty or other value counts as unset (on). Claude Code reads it when it starts, so restart after a change. Set it in the shell that starts Claude Code or in the `env` block of Claude Code's `settings.json`. Can also be set via `~/.plannotator/config.json` (`{ "claudeCodeMod": false }`); the env var takes precedence. The mod always stays off in `claude -p` and SDK runs and on Windows. |
| `PLANNOTATOR_PLAN_REVIEW` | on | Claude Code only: controls plan review of Claude Code's `ExitPlanMode`, with or without the mod. Plan review in Pi, OpenCode and the other agents is unchanged. Set to `0`, `false`, `off` or `disabled` to let Claude Code show its own plan approval dialog. `1`, `true` or `on` turn it on, and an empty or other value counts as unset (on). Code review, annotate, the `plannotator` tool, Ask this session and the Inbox are unchanged. Restart Claude Code after a change. Can also be set via `~/.plannotator/config.json` (`{ "planReview": false }`). The env var takes precedence. |
| `PLANNOTATOR_AGENT_TOOL` | on for Claude Code and Oh My Pi, off on Pi, OpenCode 2 and DeepSeek Harness | Controls the `plannotator` tool the agent uses to open Plannotator itself, on Claude Code (with the mod), Pi (and the Pi extension in Oh My Pi, which lists the tool as one short line and so has it on by default), OpenCode 2 and DeepSeek Harness (with the `@plannotator/dsh` plugin; restart DSH after a change). Set to `1`, `true` or `on` to give the agent the tool; `0`, `false`, `off` or `disabled` keep it out of the agent's tool list; an empty or other value counts as unset (the host's default). Only the tool is affected: the slash commands, plan review and Ask this session work as before. It is read when a session starts and never during one, because changing the tool list mid-session would invalidate the model's prompt cache: restart Claude Code, OpenCode or Oh My Pi, or start a new Pi session (or `/reload`), after a change. Can also be set via `~/.plannotator/config.json` (`{ "agentTool": true }` or `false`); the env var takes precedence. |
| `PLANNOTATOR_AUTO_RELOAD` | on | Pi and Claude Code. In Claude Code (with the mod and the Inbox tool), an idle session runs `/reload-plugins plannotator` by itself once the Inbox sees a newer Plannotator plugin installed. Off, each session keeps the Inbox tool and the Inbox shows its manual `/reload-plugins` notice instead; restart Claude Code after a change. In Pi: after Plannotator is updated (the install script, `pi update --extensions`), Pi 0.84.2 or newer reloads itself to load the new version once the session is idle: no response running, no queued message, no dialog or Plannotator review, plan review or Ask question open, nothing typed for 15 seconds and an empty editor. It tries once per version and then shows `Plannotator updated to X. Pi reloaded while idle.` Set to `0`, `false`, `off` or `disabled` to turn it off; the session then tells you once to type `/reload`. An older Pi and Oh My Pi always get that note (Oh My Pi says `/restart` and never restarts by itself). Can also be set via `~/.plannotator/config.json` (`{ "autoReload": false }`) or the Inbox's **Settings → About → Reload sessions after an update**, for sessions started after the change; the env var takes precedence. |
| `PLANNOTATOR_INBOX_TOOL` | on for Claude Code and Oh My Pi, off on Pi and OpenCode | Controls the `plannotator_inbox` tool and the reply wake of the [Plannotator Inbox](/docs/reference/inbox/) on Claude Code (with the mod), Pi, Oh My Pi and OpenCode. On every host the tool is only added once you have turned the Inbox on by running `plannotator inbox` once. The same switch turns off the one-line reminder a session with the tool gets at its start (once the Inbox is on), which `inboxReminder` in `~/.plannotator/config.json` also turns off. Set to `1`, `true` or `on` to add it on every host; `0`, `false`, `off` or `disabled` keep it out; an empty or other value counts as unset (the host's default). Read when a session starts and never during one: restart Claude Code or OpenCode, start a new Pi session (or `/reload`), or start a new Oh My Pi session (or `/restart`), after a change. Oh My Pi reads the `pi` key. Can also be set via `~/.plannotator/config.json` (`{ "inboxTool": true }`, or per host: `{ "inboxTool": { "pi": true } }`), which the Inbox's Settings writes; the env var takes precedence. Independent of `PLANNOTATOR_AGENT_TOOL`. |
| `PLANNOTATOR_INBOX_CONNECT` | on | Set to `0` to stop a person's `plannotator inbox` from connecting the agents it finds on this computer. See [Your agents are connected for you](/docs/reference/inbox/#your-agents-are-connected-for-you). |
| `PLANNOTATOR_INBOX_NOTES` | on | Set to `0` so the Inbox never adds its note to an agent's instructions by itself, hides its offer, and refuses new notes. A note already written stays, and Settings → Agents still lists it so you can turn it off. |
| `PLANNOTATOR_INBOX_DEBUG` | off | Set to `1` when you start the Inbox to write a debug log to `~/.plannotator/inbox/debug.log` (or under `PLANNOTATOR_DATA_DIR`). It holds request routes, ids and timings, never message text. It's read at start, so it does nothing for an Inbox that's already running: run `plannotator inbox stop` first, or set `inboxDebug: true` in `config.json` and press Restart. |
| `PLANNOTATOR_MOD_DEBUG` | off | Set to `1` before you start Claude Code to make the Plannotator mod write a debug log to `~/.plannotator/claude-code-mod/debug.log` (or under `PLANNOTATOR_DATA_DIR`). Useful when you report a problem with the mod. |

## Glimpse (native window)

| Variable | Default | Description |
|----------|---------|-------------|
| `PLANNOTATOR_GLIMPSE` | enabled | Set to `0` or `false` to disable the Glimpse native window even when `glimpseui` is installed. Set to `1` or `true` to enable (this is the default). Can also be set via `~/.plannotator/config.json` (`{ "glimpse": false }`). |
| `PLANNOTATOR_GLIMPSE_WIDTH` | `1280` | Width in pixels for the Glimpse native window. |
| `PLANNOTATOR_GLIMPSE_HEIGHT` | `900` | Height in pixels for the Glimpse native window. |

## Annotation variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PLANNOTATOR_JINA` | enabled | Set to `0` or `false` to disable Jina Reader for URL annotation. Set to `1` or `true` to enable (this is the default). Can also be set via `~/.plannotator/config.json` (`{ "jina": false }`) or per-invocation via `--no-jina`. |
| `JINA_API_KEY` | (none) | Optional Jina Reader API key for higher rate limits. Without it: 20 req/min. With it: 500 req/min. Free keys available from [Jina](https://jina.ai/reader/) and include 10M tokens. |
| `PLANNOTATOR_ANNOTATE_HISTORY` | enabled | Set to `0` or `false` to keep annotate sessions stateless: no per-file version history copies, no annotate version diff, no durable submitted-feedback records, and no feedback-archive records from annotate surfaces. Copies are otherwise kept under `history/` in the data directory until manually deleted. Can also be set via the active `config.json` (`{ "annotateHistory": false }`); the env var takes precedence. See [Per-file version history](/docs/commands/annotate/#per-file-version-history). |

## Code review variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PLANNOTATOR_GIT_REMOTE_CHECK` | enabled | Set to `0`, `false`, or `disabled` to stop local Git code review contacting the remote. By default a review runs `git ls-remote --symref origin HEAD` to find the remote default branch and to tell whether your baseline is behind it ("Baseline is behind GitHub"). It runs when the review opens, when the diff loads, when you switch diff type or base (including the "Diff out of date · Refresh" button), and when you press Fetch — at most once a minute, never on a timer, so an idle review page makes no requests. Turn it off when a remote probe is expensive or intrusive, most sharply when SSH authentication is backed by a hardware token: with the check off no `ls-remote` runs at all, the compare target comes from your local refs, and the "behind GitHub" banner never appears — and with it the one-click Fetch, since that button lives in the banner (the endpoint itself stays available). Fetching from your own terminal is unaffected. Can also be set via `~/.plannotator/config.json` (`{ "gitRemoteCheck": false }`) or per-invocation via `plannotator review --no-git-remote-check`; the flag beats the env var, which beats the config key. |
| `PLANNOTATOR_CURSOR_SANDBOX` | enabled | Set to `0`, `false`, or `disabled` to stop passing `--sandbox enabled` when launching Cursor's `agent` CLI for review jobs. The flag pair is omitted entirely (never `--sandbox disabled`), so your own Cursor Agent sandbox configuration governs — for systems where Cursor's sandbox cannot start (e.g. NixOS or AppArmor-restricted Linux). Set to `1` or `true` to keep it enabled (this is the default). Can also be set via `~/.plannotator/config.json` (`{ "cursorSandbox": false }`); the env var takes precedence. Note: opting out means the review job's write protection relies on `--mode ask` plus your own Cursor configuration. |
| `PLANNOTATOR_CLAUDE_SANDBOX` | enabled | Set to `0`, `false`, or `disabled` to turn Claude Code's sandbox off for Claude review and Guided Review jobs (Plannotator passes `--settings '{"sandbox":{"enabled":false}}'`). Use it when your Claude Code settings enable the sandbox but it cannot start, for example on Linux without `bubblewrap` and `socat`: review jobs run in `dontAsk` mode, so the unsandboxed fallback is refused and every shell command fails. By default Plannotator passes nothing and your own Claude Code sandbox setting applies. Turning it off runs job commands without OS containment, the same as for anyone who never enabled Claude Code's sandbox (its default). The job's command allowlist still limits what the model can run, but it is not a containment boundary. Managed settings still take precedence. When a Claude job has every shell command refused, the Agents panel shows a warning pointing here. Can also be set via `~/.plannotator/config.json` (`{ "claudeSandbox": false }`); the env var takes precedence. |

## Paste service variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PLANNOTATOR_PASTE_URL` | `https://plannotator-paste.plannotator.workers.dev` | Base URL of the paste service API. Set this when self-hosting the paste service. |

### Self-hosted paste service

When running your own paste service binary, these variables configure it:

| Variable | Default | Description |
|----------|---------|-------------|
| `PASTE_PORT` | `19433` | Server port |
| `PASTE_DATA_DIR` | `~/.plannotator/pastes` | Filesystem storage directory |
| `PASTE_TTL_DAYS` | `7` | Paste expiration in days |
| `PASTE_MAX_SIZE` | `5242880` | Max encrypted payload size in bytes (5 MB) |
| `PASTE_ALLOWED_ORIGINS` | `https://share.plannotator.ai,http://localhost:3001` | CORS allowed origins (comma-separated) |

## Install script variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PLANNOTATOR_VERIFY_ATTESTATION` | off | Set to `1` or `true` to have the install script run `gh attestation verify` on the downloaded binary. Requires the `gh` CLI but no login: the attestation bundle is fetched from GitHub's public attestations API and verified with `--bundle` (extraction needs node, python3, or jq on macOS/Linux); gh's authenticated fetch is the fallback. Can also be set via `~/.plannotator/config.json` (`{ "verifyAttestation": true }`) or per-invocation via `--verify-attestation`. |
| `PLANNOTATOR_MINIMAL` | off | Set to `1` / `true` / `yes` to install **only** the `plannotator` binary — no CallDiff runtime, skills, hooks, slash commands, or per-agent config. Equivalent to passing `--minimal` (aliased `--binary-only`); pass `--no-minimal` to override. Read by the install scripts only, not the runtime binary. |
| `PLANNOTATOR_INSTALL_CALLDIFF` | off | Set to `1` / `true` / `yes` to install the optional pinned, pruned CallDiff core (about 5 MB on macOS arm64, Node.js 22.18+). It is not installed by default; normally, enabling Call flow in-app consents to a background install of core and only the language packs required by each review. Equivalent to `--with-call-flow` (PowerShell: `-WithCallFlow`) or `{ "installCallFlow": true }`; flag > env var > config. Read by the install scripts only. |
| `PLANNOTATOR_CALLDIFF_PATH` | unset | Development override pointing at a built CallDiff `0.6.0` root with `dist/run.js`; optional grammars must already exist under its `node_modules`. Managed pack installation is disabled for overrides. |
| `PLANNOTATOR_SKIP_CODEX_INSTALL` | off | Set to `1` / `true` to skip writing the Codex integration (`hooks.json` / `config.toml` under `CODEX_HOME`) even when Codex is detected. The installer reports "detected, skipped" honestly and never removes an existing integration. Also via `~/.plannotator/config.json` (`{ "skipInstall": { "codex": true } }`) or the `--skip-codex` flag (flag wins over env var, which wins over config). Read by the install scripts only. |
| `PLANNOTATOR_SKIP_GEMINI_INSTALL` | off | Same opt-out for the Gemini CLI integration (`~/.gemini` policy, settings hook, commands). Config key `skipInstall.gemini`; flag `--skip-gemini`. Read by the install scripts only. |
| `PLANNOTATOR_SKIP_KIRO_INSTALL` | off | Same opt-out for the Kiro CLI integration (`~/.kiro` skills and agent). Config key `skipInstall.kiro`; flag `--skip-kiro`. Read by the install scripts only. |
| `PLANNOTATOR_SKIP_VIBE_INSTALL` | off | Same opt-out for the Mistral Vibe integration (the managed `hooks.toml` block and skills under `$VIBE_HOME`, default `~/.vibe`). Config key `skipInstall.vibe`; flag `--skip-vibe`. Read by the install scripts only. |
| `PLANNOTATOR_SKIP_QWEN_INSTALL` | off | Same opt-out for the Qwen Code integration (the `plannotator` Qwen extension and the skills under `$QWEN_HOME`, default `~/.qwen`). Config key `skipInstall.qwen`; flag `--skip-qwen`. Read by the install scripts only. |
| `PLANNOTATOR_SKIP_OPENCODE_INSTALL` | off | Do-not-write switch for the OpenCode integration (command stubs, plugin cache clear). Config key `skipInstall.opencode`; flag `--skip-opencode`. Read by the install scripts only. |
| `PLANNOTATOR_SKIP_SKILLS_INSTALL` | off | Set to `1` / `true` to skip the skills and slash-command checkout entirely: no `git clone` of the release tag, so nothing is written to `~/.claude/skills`, `~/.agents/skills`, the OpenCode or Gemini command directories, or `~/.kiro`, and the skill-scope cleanup sweeps stay suspended. The binary, hooks, and per-agent config still install, and git stops being a hard requirement. Unlike the per-agent opt-outs above, this covers every scope the checkout writes. Config key `skipInstall.skills`; flags `--skip-skills` (bash/cmd) and `-SkipSkills` (PowerShell). Read by the install scripts only. |
| `PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE` | off | Set to `1` / `true` to stop the install script from updating an already-installed Claude Code plugin. By default, when the `claude` CLI is on PATH and `plannotator@plannotator` is installed, the installer runs `claude plugin marketplace update plannotator` and `claude plugin update plannotator@plannotator --scope user` (it never installs the plugin, and a `--version` pin skips it). Config key `skipInstall.claudePlugin`; flags `--skip-claude-plugin` (bash/cmd) and `-SkipClaudePlugin` (PowerShell). Read by the install scripts only. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Custom Claude Code config directory. The install script places hooks here instead of the default location. |

## Remote mode behavior

When remote mode is forced with `PLANNOTATOR_REMOTE=1` / `true`, or SSH is detected while `PLANNOTATOR_REMOTE` is unset:

- Server binds to `PLANNOTATOR_PORT` (default `19432`) instead of a random port
- Server listens on every interface (`0.0.0.0`) instead of loopback only
- Ask AI's "Ask this session" is off (Ask AI uses a separate AI agent), as are Open in, Update now from a review window, and the agent closing a review it opened, because anyone who can reach the URL could use them. Every other route (approve, deny, feedback, agent review jobs, staging, posting to the pull request, Edit Mode saves, Ask AI with a separate agent) stays reachable by anyone who can reach the URL, so bind or forward the port only on networks you trust
- Browser-opening behavior depends on the environment and configured browser handler
- In headless setups, you may need to open the forwarded URL manually
- [Live local app annotation](/docs/commands/annotate/#local-apps) is unavailable. Annotating a loopback `http` URL that serves HTML exits with a startup failure asking for `--static`, instead of silently converting the page as earlier versions did. Loopback URLs that would not have opened live anyway (unreachable, or not HTML) still convert as before. `--tailscale` sessions refuse live mode the same way, since the session is reachable across your tailnet.

### Legacy SSH detection

These environment variables are still detected for backwards compatibility:

| Variable | Description |
|----------|-------------|
| `SSH_TTY` | Set by SSH when a TTY is allocated |
| `SSH_CONNECTION` | Set by SSH with connection details |

If either is present, Plannotator enables remote mode automatically when `PLANNOTATOR_REMOTE` is unset. When remote mode is on only because of SSH (`PLANNOTATOR_REMOTE` unset), the server listens and advertises exactly as above, and a request that reaches it over loopback (your own `ssh -L` tunnel or editor port forward, or a browser on that machine) gets what a local session gives: Ask this session, link hover cards, and documents outside the project. A request from any other address gets what remote mode gives. Open in, opening a browser and live app annotation stay off over SSH. `PLANNOTATOR_REMOTE=1` keeps remote mode whole for every request. Set `PLANNOTATOR_REMOTE=1` / `true` to force remote mode or `0` / `false` to force local mode.

## Port resolution order

1. `PLANNOTATOR_PORT` environment variable: one integer from `0` to `65535` (`0` means random), or an inclusive range such as `19432-19463`
2. `19432` if in remote mode
3. `0` (random) if in local mode

For a range, Plannotator tries each port from lowest to highest and binds the first available one.

## Custom browser examples

```bash
# macOS: open in Chrome
export PLANNOTATOR_BROWSER="Google Chrome"

# macOS: open in specific app
export PLANNOTATOR_BROWSER="/Applications/Firefox.app"

# Linux: open in Firefox
export PLANNOTATOR_BROWSER="/usr/bin/firefox"

# Custom script for remote URL handling
export PLANNOTATOR_BROWSER="/path/to/my-open-script.sh"

# Never open a browser; copy the printed URL yourself
export PLANNOTATOR_BROWSER=none
```
