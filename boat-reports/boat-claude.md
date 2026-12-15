# boat-claude: Claude Code on boat

## What I built

Claude Code runs on a boat machine the way Codex already does. The thread, the launch and every record stay on the Inbox's computer. Only the `claude` process runs on the machine.

- **`packages/server/inbox-launch-claude-boat.ts`**
  - `createClaudeBoatLaunchHost(ctx)`: a `LaunchHost` for `claude-code` launches with `boat`.
  - `claudeWithBoat(local, boat)`: puts that host behind today's Claude Code host as one `claude-code` host. Every launch with `boat` goes to the boat host and every other launch runs exactly as before. The engine, the wakes and the window still see a single Claude Code.
- **`tests/helpers/fake-claude-stream.ts`**:
  - A fake `claude -p` that speaks stream-json.
  - `claudeWorld`, one harness that runs either side on the real launch engine:
    - **here:** today's host with `tests/helpers/fake-claude`, whose session polls a stand-in bridge;
    - **on boat:** the stream fake on the fake boat, fed by the same wake `inbox.ts` now makes.
  - `claudeConversation` and `claudeConversationsCompared`.
- **`packages/server/inbox-launch-claude-boat.test.ts`**: 13 tests.
- **`packages/server/inbox-launch-boat.test.ts`**: the word-for-word comparison now covers Claude Code too.

## How it works

- **One process per session, on the launch's machine.** The machine is opened with `LaunchBoat.open`; nothing from this computer is passed in env:

  ```
  claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio
         (--session-id <uuid> | --resume <uuid>) [--model M] [--effort E]
         [--allow-dangerously-skip-permissions] [--permission-mode bypassPermissions|auto]
         --settings '{"permissions":{"allow":["mcp__plannotator__plannotator_inbox"],…},"enableAllProjectMcpServers":true}'
         [--mcp-config '{"mcpServers":{"plannotator":{"type":"stdio",…seat.inbox}}}']
  ```

  - The permission mode, model and effort come from the launch record, as here (`launchChoiceArgs`).
  - The MCP server is named `plannotator`, so the Inbox tool is allowed by the same rule as here.
- **Turns**
  - The person's items reach it through a wake: `createInboxVibeWake` with host `claude-code`, the same mechanism as Vibe and Muse.
  - Each turn is one `user` line, written only once the turn before has ended. A reply sent during a turn therefore runs next, as the plugin takes it here.
  - `ctx.boat.beforeTurn(launch)` is awaited before every turn's line, and its words go first.
  - `ctx.boat.turn(id, true)` is called when a turn is written and `turn(id, false)` at its `result`.
- **Run line**
  - `live()`: busy, `busySince`, polls, `idleSince`, `taken`/`tookId`/`tookAt`, `lastOutputAt`, and `callOpen` (an open tool or a waiting question).
  - `sessions()`: waiting/"permission prompt" while a question is open, otherwise busy or idle, and stopped once the process exits — as `claude agents --json` reports here.
- **Permissions**
  - A `can_use_tool` request becomes the card the hook asks here: the same `claudePermissionTerms`, options and file target.
  - The person's answer goes back as the decision the hook would print (`inboxPermissionDecisionFor`), wrapped in a `control_response`.
  - Cards are withdrawn ("No longer waiting.") at turn end, process end and Stop.
  - The card key includes the session and a per-process number, because a resumed process starts its request ids over.
- **Failed turn:** an `assistant` message with `error`, or a `result` with `is_error`, gives `turnError()` without `noted`. The engine then writes the same note it writes from the transcript here.
- **Stop:**
  1. An `interrupt` control request goes in if a turn is running.
  2. stdin is closed.
  3. SIGTERM is sent only if the process is still running after 5 s.
  4. An interrupted turn leaves no failure note.
  5. A reply after Stop starts `--resume` on the same session.
- **Sleep**
  - **Asleep between turns:** the process is only marked asleep and reads as an idle agent. The next turn starts `--resume` on the same machine and session.
  - **Asleep during a turn:** the process is killed and the turn is lost, as when a process here is killed. The line reads stopped, not by the person, and a reply goes on.
- **Steps:** `assistant` and `user` messages are turned into the mod's own events (`turn_start`, words thinking/writing, `tool` with its text inputs, `tool_end` with the command's last line or the edit's `+a −d`, `turn_end`) and passed to `ctx.steps.claude`. Sub-agent messages (`parent_tool_use_id`) are skipped.
- **No per-agent cost while idle.** There is no timer, no polling and no request. The only short wait is a 300 ms check at start time for an immediate refusal.

## Flags and message shapes, and where each came from

**Confirmed in Claude Code's CLI reference** (code.claude.com/docs/en/cli-reference, read 2026-12-15):

- `-p`/`--print`
- `--input-format stream-json` and `--output-format stream-json` (the doc's own example pairs them with `--verbose`)
- `--session-id` (must be a valid UUID), `--resume <id>`
- `--model`, `--effort` (low…max)
- `--permission-mode` (`auto`, `bypassPermissions`, …), `--allow-dangerously-skip-permissions`
- `--settings` (a path or an inline JSON string), `--mcp-config` (JSON files or strings; with `-p` it waits for pending servers before the first turn)
- `--permission-prompt-tool` exists. Its documented value is an MCP tool name.
- From the headless page (/en/headless): with stream-json, `system`/`init` is first and carries model and permission mode; a `result` message ends each turn; SIGTERM exits with 143 and leaves a pending permission prompt unanswered; "With `--input-format stream-json`, a message still queued … starts a new turn".

**Confirmed in the Agent SDK reference** (/en/agent-sdk/typescript):

- Permission prompts travel as a `control_request` envelope with a `request_id`, and a `control_response` must echo that `request_id`.
- `CanUseTool` gets the tool name, its input, `suggestions`, `toolUseID` and `blockedPath`.
- `PermissionResult` is `allow` (with `updatedInput`/`updatedPermissions`) or `deny` (with `message`).
- `interrupt()` works in streaming input mode.
- An `assistant` message can carry `error`.

**Taken from the Agent SDK's transport, not from a docs page. A real run must confirm each of these:**

1. `--permission-prompt-tool stdio` as the value that sends prompts to the host over stdout/stdin.
2. The request: `{"type":"control_request","request_id":"…","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{…},"permission_suggestions":[…],"tool_use_id":"…"}}`.
3. The answer: `{"type":"control_response","response":{"subtype":"success","request_id":"…","response":{"behavior":"allow","updatedInput":{…},"updatedPermissions":[…]}}}`, or `…{"behavior":"deny","message":"…"}`.
4. Interrupt: `{"type":"control_request","request_id":"…","request":{"subtype":"interrupt"}}`.
5. A turn: `{"type":"user","message":{"role":"user","content":[{"type":"text","text":"…"}]},"parent_tool_use_id":null,"session_id":"…"}`.
6. A tool's structured result in `tool_use_result` on the `user` message (`stdout`, `structuredPatch`). Used only for step details.
7. The API-error turn: `assistant.error` together with `result.is_error: true` and `result` holding the API's words.
8. `"type":"stdio"` inside `--mcp-config`.
9. With `-p`, Claude Code starts in Manual mode when no `--permission-mode` is given (the launch is in the person's own mode). The docs say this for v2.1.302+.

## Commands run, with results

| Command | Result |
|---|---|
| `bun install --frozen-lockfile` | 2477 packages installed |
| `npx tsc --noEmit -p packages/server/tsconfig.json` | clean |
| Same options over the excluded test and helper files (temp tsconfig, removed afterwards): `inbox-launch-claude-boat.test.ts`, `fake-claude-stream.ts`, `inbox-launch-boat.test.ts` | clean |
| `bun test packages/server/inbox-launch-claude-boat.test.ts packages/server/inbox-launch-boat.test.ts` | 18 pass, 0 fail (~26 s) |
| `bun test packages/server/inbox-launch-claude.test.ts inbox-launch-permission.test.ts inbox-launch-turn-error.test.ts` (with the two above) | 119 pass, 0 fail |
| `bun test packages/server/inbox-launch-trust-send.test.ts inbox-launch-claude-trust.test.ts` (start the real Inbox, which now has the boat wake) | 80 pass, 0 fail |
| Engine wiring reverted (`createClaudeLaunchHost(context)` alone), both boat test files | **all 11 Claude-on-boat tests fail**. The 6 that pass are Codex's 4 and two pure unit tests of my parsers. |
| Card key reverted to the bare request id | "a process started again … asks its own card" fails |
| `bun test tests/agent-cli-stubs.test.ts tests/child-env-guard.test.ts tests/never-real-home.test.ts tests/never-touch-the-real-inbox.test.ts tests/windows-hide-guard.test.ts tests/compile-no-autoload-guard.test.ts` | 57 pass, 1 fail: `agent-cli-stubs` flags `tests/e2e/inbox-waiting-on.spec.ts:71` and `inbox-send-lands-at-end.spec.ts:66`. These are files I did not touch, and it fails the same way with my changes stashed. **Pre-existing.** |
| `bun scripts/mobile/check.ts` | "the mobile contract is in step with the product". No wire field changed, so `scripts/mobile/all.ts` was not run. |

## Each requirement and its test

| Requirement | Test |
|---|---|
| Run line in every state (waiting for permission, idle, working, stopped, failed), the permission card's words and choices, the failed turn's note, Stop, a reply after Stop — the same as here, word for word | `inbox-launch-boat.test.ts` › "a whole Claude Code conversation reads the same on boat as here" |
| Reply while a turn runs | "a reply sent while a turn runs goes in after it, as here" (both sides, compared) |
| Model and effort | "the model and effort chosen are the ones it runs with, as here" (compared with the `--bg` argv here) |
| Stop and the reply after it | "Stop interrupts the running turn …" (`interrupt` sent, no failure note, `--resume` on the same session) |
| Silent | "a working turn with nothing said for ten minutes reads silent; one waiting on the person never does" |
| Steps | "its steps are the plugin's" (compared with the same turn's mod events fed through `createRunStepFeeds`); plus a unit test for sub-agent messages and tool-end details |
| `turn` and `beforeTurn` | "its machine stays up while it works …; beforeTurn's words go before every turn" |
| Asleep between turns | "asleep between turns it reads as an idle agent …" |
| Asleep during a turn | "asleep during a turn, that turn is lost …" |
| Nothing of this computer goes over | "nothing of this computer goes over" (no login-shell value, home, data dir, folder or the person's `settings.json` in any start's argv, env or cwd) |
| Permission answers | "Deny and Allow for this session answer the request as the hook's decision would" |
| Resumed process | "a process started again on the session asks its own card …" |

## Where the two fakes can't be compared, or the comparison is narrower

- **The bridge here is a stand-in.** The local side uses `tests/helpers/stub-bridge.ts` behind a small front server, which also stands in for the MCP `send_message` and passes the permission route to the engine's real `permissionRoute`. It is not `inbox.ts`'s full bridge. The permission hook itself is the real one from source (`apps/hook/server/inbox-permission-hook.ts`).
- **The answer's path differs.** The boat fake posts its answer to a stand-in `/fake-mcp` named in `seat.inbox`'s env, in place of a real `plannotator inbox mcp` on the machine (that is part B). Both sides write the answer through the same handler, so the thread matches.
- **Steps and silence aren't compared across hosts.** Today's fake writes no steps and gives no `lastOutputAt` (silence here comes from the transcript's mtime). So the steps are compared against the mod's own events for the same turn, and "silent" is tested on boat only.
- **The allowed difference:** `attach_command`. No command for a terminal can reach a Claude Code on boat, the same exception as Codex.

## Gaps against an ordinary thread (no new screen invented)

- **Approve in Terminal.** The card still offers it, so the choices match here. On boat no Terminal can reach the dialog, so picking it leaves the request unanswered until Stop. The nearest ordinary case: someone here picks Approve in Terminal and never opens Terminal.
- **ExitPlanMode and AskUserQuestion.** Here the plugin's plan review or Claude Code's own dialog takes them. On boat there is no plugin, so the request waits unanswered and the line reads "waiting on Terminal", as for a local session stuck on its own dialog.
- **Readiness is checked against this computer.** The dispatcher keeps today's `available`, `trusts`, `startOf` and `choices`, which read this computer's Claude Code (install, plugin, folder trust, the person's default mode). So a boat launch is still gated by Claude Code here. Fixing that needs per-place readiness in the engine, which belongs to boat-start rather than this host.
- **"Your own mode"** (`own_mode`) runs without `--permission-mode` on boat: the person's `defaultMode` lives in their settings here, and those don't go over.
- **Inbox restart during a turn loses the turn.** The detached process goes on unread until the next reply's `open` ends it. Codex on boat behaves the same.

## What I'd change in the interface (`inbox-launch-boat.ts`; I did not change it)

1. **Sign-in on the machine.** `BoatSeat` should carry the agent's sign-in env, e.g. `seat.env` with `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`. Nothing in my part gives Claude Code a login there, and `spawn(argv, env)` has nothing to pass.
2. **Re-attach after a restart.** `BoatSeat.spawn` should return the process's `ref`, and there should be an `attach(ref)`, so an Inbox restart could pick up a running turn instead of losing it. `attachBoatProcess` already exists underneath.

## Not checked

- Whole suites and e2e specs.
- A real Inbox (`startInboxServer`) carrying a boat launch end to end: `inbox.ts` does not yet pass `boat` to `createInboxLaunch` (not my part). The wake I added there is the same construction the harness builds and tests directly, but it is not exercised through `startInboxServer`.
- Windows.
- A thousand at once: nothing of mine grows per idle agent, but I did not run a scale test.

## Only a real boat machine (and a real Claude Code) can confirm

- Every shape in the "Taken from the Agent SDK's transport" list above.
- That `--mcp-config` with `plannotator inbox mcp` reaches this Inbox.
- That `-p` with stream-json input keeps the process alive between turns and queues a message sent mid-turn.
- That `--resume` after the machine slept finds the session: the transcript must survive on the machine's disk (boat keeps the disk on sleep).
- That an interrupt ends the turn with a `result`.
- That `system`/`init` reports the mode a permission card is built from.

## Files touched outside my own

- **`packages/server/inbox.ts`** (+27/−7): `claudeBoatWake`, the `createInboxVibeWake` that feeds Claude Code launches with `boat`, plus its entries in the existing wake lists (`sessionWakes`, `wakeOnlyStatus`, `turnWaitsOf`, `uncertainItemsOf`, `uncertain`, `lookAgain`, `onStart`, the first sweep, stop). Without it nothing hands a boat Claude Code its items.
- **`packages/server/inbox-launch-boat.test.ts`**: one import and one appended test, the Claude Code comparison asked for.
- **`docs/agent-guides/inbox-launch.md`**: one sentence in "Agents on boat".
- **`packages/server/inbox-launch.ts`** (named as mine for this): one import, and `claude` becomes `claudeWithBoat(createClaudeLaunchHost(context), createClaudeBoatLaunchHost(context))`.
