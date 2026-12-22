### OpenCode 2: the `plannotator` tool

The OpenCode 2 plugin (`apps/opencode-plugin/server.ts`, `registerPlannotatorTool`)
registers the same `plannotator` tool the Claude Code mod does, through
`ctx.tool.transform` → `tools.add`, with the shared contract itself
(`PLANNOTATOR_TOOL_NAME` / `_DESCRIPTION` / `_INPUT_SCHEMA` and
`parsePlannotatorToolInput` from `packages/shared/plannotator-tool.ts`, never a
copy; `plannotator-tool.test.ts` checks the registered schema IS the shared
object). It is OFF by default on OpenCode 2; turned on (`PLANNOTATOR_AGENT_TOOL=1`
/ `{ "agentTool": true }`, `resolveAgentTool(loadConfig(), process.env,
"opencode")`, read once at plugin setup; a change applies when OpenCode
restarts) it is registered for every workflow (`manual` included), and not at
all where the decision could never come back: a tool draft without `add` (an
older V2 host, probed inside the callback like the native commands' draft) or
a session domain without `prompt`. OpenCode 1 gets no tool in 0.29 (design
decision; its `plugin.tool` route is feasible).

**Open (annotate, review, last).** Each call runs the SAME launch the native
slash commands use (`runNativeCommand` → `handleCliCommand`: a `plannotator`
CLI child, the pull-bridge token so "Ask this session" works, the ready file,
the decision delivered later to the calling session with `session.prompt`),
and the tool returns as soon as the ready file names the url (up to 45 s for
review, 15 s otherwise, then the "starting" text): `Session: pn-…` plus
`plannotatorToolOpenedText`. A refused argument or the CLI's startup error is
the result text (`Plannotator could not start: …`; results are always text,
since the promise adapter turns a rejected `execute` into a defect). The
annotate target is passed as ONE argument (`toolLaunchRequest` builds
`ParsedAnnotateArgs` instead of re-parsing a string, so `my notes.md` stays one
path); review words are quoted for `parseReviewArgs`' string form
(`quoteReviewWord`). A gated tool session delivers its bare approval
(`Plannotator: notes.md (pn-…) — Approved.`), like the mod; a slash command's
bare gated approval still sends nothing. A code review's bare Approve was
always delivered here (and on Pi), so a review's `gate` changes nothing on
OpenCode or Pi; it is accepted because the contract is shared. A list of files (two or more after the
contract drops duplicates) opens ONE bundle review through the same launch:
`handleCliCommand`'s `annotateBundle` passes each entry as its own CLI argument
in the agent's order (never re-split, and a single tool target is never read as
several words), the subject is `plannotatorBundleSubject` (`2 files: a.md,
b.html`) in the result, `list` and the decision heading, and the feedback is
framed under `Files: …` as the slash command's bundle is. An older CLI's
several-paths ambiguity error (`isOlderCliBundleRefusal`) makes the result
`PLANNOTATOR_TOOL_BUNDLE_UNAVAILABLE_TEXT`. When a launch
answered "starting" and its CLI then fails before the page opens, the session
gets one message (`plannotatorLateFailureText`: `Plannotator: notes.md (pn-…) —
Did not open.` plus the CLI's error), delivered with `session.prompt`
(`queue`), so neither the agent nor the person waits for a decision that never
comes; OpenCode 2's plugin context has no toast surface, so that transcript
message is the visible signal. A command that merely ends without a ready file
sends nothing (a CLI older than 0.19.24 writes none and delivers its decision
at exit). Subagents work as on the mod: a subagent's (child) session resolves
to its root session (`resolveRootSession` walks `parentID`), which owns the
review, gets its decision and lists or closes it; only `last` is refused from a
subagent (`PLANNOTATOR_TOOL_SUBAGENT_LAST_TEXT`, the mod's wording), since it
reads the main session's messages. Ask this session for such a review asks the
root session. Not verified live: delivery to the root while it still waits on
the subagent relies on `queue` delivery. A tool launch posts its session-URL
notice into the CALLING session (a subagent's own session, never the root that
receives the decision) and only while the tool call is still open
(`createV2BridgeClient`'s `notice: { sessionID, open }`, closed the moment
`runPlannotatorTool` answers), so the notice is always promoted inside the
caller's running turn; the tool's answer already carries the URL, and a server
that comes up after a "starting" answer posts no notice (the URL is in `list`
and the log). Posting it into the root was a leak (0.28.5 smoke, live on
2.0.22): a background subagent's root, or the parent of an API-created child
session, is idle, so the pending steer sat there and was promoted ALONE as a
model turn when the root next woke (the queued decision promotes one row at a
time), and the model answered "Plannotator session ready: <url>". With the
notice always inside a running turn, tool launches always queue their decision
(`alwaysQueue`; co-promotion is also only attempted for a notice in the
decision's own session), since the slash commands' co-promoting steer (#1515)
would push a late decision into a running turn. No
shell take-over: nothing in the OpenCode 2 plugin API can answer a shell call.

**Session ids, list and close.** `OpenCodeLaunchRegistry` (one per plugin
instance) records every review a session opens: tool calls, its slash commands
(`runNativeCommand` with `launches`), and its `submit_plan` review (listed,
never closable). Every recorded launch's decision message starts with
`plannotatorDecisionHeading` (`withDecisionHeading` in `cli-bridge.ts`), slash
commands included, so `list` and the decision name the same id. Its outcome
uses the mod's words: `Feedback · N comments`, `Approved with notes · N
comments`, `Approved`, and for code review (local or PR) `Changes requested ·
N comments`. The count comes from the CLI's additive `annotationCount` on the
`annotate --json`, `opencode-annotate-last` and `opencode-review` records (an
older CLI omits it and the heading has no count). A PR-platform status post
reads `Review posted` (`PLANNOTATOR_OUTCOME_REVIEW_POSTED`, the same words as Pi) and is decided by the record's `platform` flag (#1719;
`isPlatformPost`, falling back to `isPRMode` only for a CLI without the flag),
never inferred from zero annotations, so description-only PR feedback is
`Changes requested`. `list` and
`close` see only the calling OpenCode session's launches (never the global
`sessions/` registry; another session's id is "not found"). `list` reads
`GET /api/host/status` with the launch's token for `unsent` and `decided`
(`readHostStatusAnswer`; `unknown` for an older CLI). `close` posts
`POST /api/host/close` and reads the answer with `classifyHostCloseAnswer`
(`packages/shared/host-control.ts`, the mod's rule): closed (draft kept, the
tab told, nothing delivered, since the CLI's record is then `dismissed`),
decided (the reviewer's decision is on its way), refused, turned off (left
running; the text says remote mode only when the ready file did, and otherwise
names a server started without a host token), or not answering (left
running). `close all` skips plan reviews silently; only an explicit plan id
gets the "not closable" line. A close that stopped an older CLI is logged as
the agent's close, not as a CLI failure (`isClosedByAgent`). Only a server that
answered as an older Plannotator without the endpoint (an uncoded JSON `404`
or its app page) is stopped instead: SIGTERM to the plugin's own child process
(`terminate` from `runPlannotatorCli`'s observer), which never deletes a
draft; a decision such a CLI is still publishing is lost, as on the mod.

Tests: `apps/opencode-plugin/plannotator-tool.test.ts` (registration against
older drafts and without `prompt`, refusals, and the real launch path against a
stub CLI that serves the real host-control guards: open → url and id → list →
decision heading in the right session, gated bare approval, close with the
token, turned-off close leaves the server up, older CLI stopped, startup
error, a slash command listed). Checked live on OpenCode 2.0.22 with a fake
model: the model's tool call opened annotate and review, `list` showed the
server's count, the reviewer's feedback and a gated approval arrived as new
turns headed with the id, `close all` closed a review holding 2 draft comments
with no turn delivered, and Ask AI showed "Ask this session". A list target
(`["notes.md", "mock.html"]`) opened one `annotate-bundle` session in that
order, `list` named it `2 files: notes.md, mock.html`, its feedback arrived
headed `— Feedback · 2 comments.` under `Files: notes.md, mock.html`, and
`close all` closed a second bundle.

### OpenCode 2: sessions the Inbox starts

In a server the Inbox started (`PLANNOTATOR_INBOX_LAUNCHED=1`), the plugin's wake watches each root session as it is created (`session.created`), not only once it ran, so the Inbox's first message reaches a session that has had no turn; with `PLANNOTATOR_INBOX_LAUNCHED_SESSION` it watches that session from the start (a restart). On the Inbox's shared server (`PLANNOTATOR_INBOX_LAUNCHED_WATCH`) it follows the Inbox's watch list (`follow` in `apps/opencode-plugin/inbox.ts`): each listed session watched, one taken off disposed, and what it watches written back to `<list>.seen`. The rest is "OpenCode" in `inbox-launch.md`. Test: `inbox-v2-wake.test.ts` "OpenCode 2 started by the Inbox".

### OpenCode 2: Agent Commands in the Inbox

The wake's poll sends the session's commands (`InboxWakeTarget.commands`, sent by `InboxWake` on the first poll, when the list changes, and when the answer has `commands_wanted`). `ctx.command.list()` returns prompt templates only (`{ name, description }`, the built-ins `init` and `review` included, and it is empty for about 3 s after a model call: the list is read on every poll and resent when it changes). Each is offered as `run`, because it starts a turn. `compact` is not a command there. `ctx.skill.list()` entries are offered as `skill`, which the model invokes itself. `run` is offered only while the event stream runs and `ctx.session.command` exists (`openCodeAgentCommands`, `inbox-commands.ts`).

A picked `run` command goes through `InboxWake` once the session is idle, never as a steer: the claim is made and `delivered` recorded before `ctx.session.command({ sessionID, name, text: args })` runs, so it runs at most once. A refusal for a reason that passes (a stopped session, a turn running) is `InboxCommandHeld`: the claim is given back and the reply waits. The command starts a turn and doesn't return text. The connection waits for the session's next execution end event (a turn that never shows is checked against `session.wait` after 10 s, a lost end event after 20 s) and posts `command_output` with that turn's last assistant reply (the newest assistant message in `session.context()` that was not there before). A failed or stopped turn posts `ok: false`. Test: `inbox-v2-commands.test.ts`.

### OpenCode 2: a prompt waiting in the terminal (Inbox)

The plugin's Inbox link says `blocked: { kind }` on its polls and in a `state`
event while a session waits on the person in OpenCode (`noteOpenCodePrompt`,
`openCodeBlocked` in `apps/opencode-plugin/inbox.ts`): `permission.asked`
holds a `permission` until `permission.replied` for that request;
`question.asked` holds a `question` until `question.replied` or
`question.rejected` for that request (`requestID`; the names in the installed
SDK's v2 types, 1.19.3); `form.created` holds one until any later `form.*`
event for that form. A permission wins over a question. Everything clears when
the turn ends (`session.execution.succeeded` / `failed` / `interrupted`),
whenever the plugin finds the session not running by any other way (a lost end
event found by the idle cross-check, the event stream gone, the session
deleted: `endOpenCodePrompts`), and nothing is said for a session it does not
think is running. The Inbox's 45 s expiry does not bound a stale word: it
guards only against a plugin that stops polling, so the plugin itself must stop
saying it. Only the kind leaves the plugin, never the action, patterns or the
question's words. OpenCode 2.3 raises `form.created` with the form nested
(`{ form: { id, sessionID, title, metadata: { kind }, fields } }`) and
`form.replied` / `form.cancelled` flat (`{ id, sessionID }`); every event is
read through `openCodeEventData` (`packages/shared/inbox/opencode-launch.ts`),
which flattens `form.created` only. The Inbox side: "Status marks for every
agent" in [inbox-notifications-and-agents.md](inbox-notifications-and-agents.md).
Tests: `apps/opencode-plugin/inbox-blocked.test.ts`; on the real OpenCode 2,
"OpenCode's own question waits on the person" in
`apps/opencode-plugin/inbox-v2.test.ts`.

### OpenCode 2: the installer updates a running service's plugin

The OpenCode 2 service keeps the plugin it loaded. When it is running with an
unpinned `@plannotator/opencode` spec, `install.sh` runs `opencode2 plugin
update <spec>` (`update_opencode2_service_plugin`), which loads the new plugin
without cancelling a turn, a pending permission, a question form or an open
Plannotator review (measured on OpenCode 2.0.22, 5 of 5; `opencode2 reload`
cancels the permission and the form, so nothing automatic uses it). The step
only asks the service, bounds every call, reads the result back from `plugin
list`, never fails the install, and keeps the OpenCode 2 cache while the
service has the plugin. There is no "reload when every session is idle"
action in the Inbox: idleness cannot be held between the check and the
reload, and `plugin update` needs no idle gate. Details and knobs:
`PLANNOTATOR_OPENCODE2_TIMEOUT` in [environment.md](environment.md).
`install.ps1` / `install.cmd` have no OpenCode 2 step yet.

### OpenCode: in-process servers in `plannotator sessions` (#1567)

The plugin's own servers (submit_plan's plan review, `/plannotator-review`,
`/plannotator-annotate`, `/plannotator-last`) run inside OpenCode's process, so
the plugin lists them itself (`apps/opencode-plugin/session-registry.ts`):
`registerInProcessSession` in `packages/server/sessions.ts` writes
`sessions/opencode/<pid>-<port>.json` with `host: "opencode"`, and the
`plannotator sessions` table marks the row `(in OpenCode)` (`--json`: `host`).
They do not run the binary, so they must never hold back its update: the
entries live in a subfolder that `listSessions` / `listLiveSessions` never
read, as no released binary does (every reader lists only the top folder's
`*.json`), and `otherOpenSessions` and the Inbox update dialog also skip any
entry with `host`. Removal: the decision or a throw (`decideListed`, before
`stop()`), submit_plan's abort and timeout (`finally`), and process exit. No
SIGINT/SIGTERM listener is added (it would change OpenCode's own signal
handling); instead each registration deletes entries whose pid is dead, and
`listInProcessSessions` drops and deletes an entry whose pid is dead, whose
loopback port no longer accepts a connection, or that cannot be read. Commands
list the project they detected (or `unknown`); only the plan review detects it.

### OpenCode: which reply `last` opens (#3312)

`/plannotator-last` and the tool's `last`, on OpenCode 1 (embedded runtime and
CLI bridge) and OpenCode 2, read the session through one function,
`pickRecentAssistantMessages` (`apps/opencode-plugin/recent-messages.ts`). It
opens the newest reply to a prompt the person wrote, not a reply to an
injected prompt (an OpenCode 2 `synthetic` row, or an OpenCode 1 user message
whose parts are all synthetic) that OpenCode or a plugin added; such a reply
opens only when there is no other. A reply belongs to its turn's prompt.
OpenCode 1's `parentID` counts only when it names a prompt the person wrote,
since OpenCode 1 parents the rest of a turn on the injected rows it adds inside
it (the "Continue…" row after an auto-compaction, a subtask command's
"Summarize the task tool output…" row). Otherwise the newest prompt row starts
the turn, and an assistant step ends it unless it called a tool the host runs
(not a provider-hosted one, as OpenCode's own `needsContinuation` decides) or
stopped at the output limit (`finish: "length"`); a failed step always ends
it. An injected row stored after a step or a compaction of a running turn, or
OpenCode 2's Plan-mode reminder right after the prompt (entry, or exit after
a revert across a Plan→Build switch; `isOpenCode2PlanReminder`,
`isOpenCode2PlanExitReminder`), stays in that turn: Plannotator's session-URL
notice, OpenCode's continuation rows. Any other injected row right after a
prompt starts its own turn (that prompt got no reply). Known limit: another
plugin that stores a row from a context hook, before the first step as the
Plan plugin does, demotes the person's answer. Compaction rows do not
change the turn, and a compaction summary (`summary: true`) is listed but
opens only when nothing else can. One injected row counts as the person's: an
OpenCode 2 background subagent result (`<subagent sessionID="…">`, from
`SubagentCompletion.deliver`) whose child session is named by a `subagent`
tool call in one of the person's turns, so the reply to that result opens. A
result for a subagent that a wake's turn started, or that no turn here names,
stays injected. A subagent command (`subtask` in the command config) starts
its child with no tool call in the parent, so its result stays injected. Not
handled: the retry row after an incomplete stream follows a failed step, so its reply counts as injected. The
picker lists the reply that opens first (★), then the rest newest first,
capped at 25; the one that opens is kept even when 25 newer replies to
injected prompts exist. `toBridgeMessages` carries a V2 step's `error` and
`finish`, and a row's `text` as a text part. Pi and Claude Code still open the
newest reply with text. Tests: `apps/opencode-plugin/recent-messages.test.ts`.

### T3 Code: Ask this session through an optional Claude hook (opt-in)

`packages/t3-code` (user notes in its README). T3 Code runs Claude through the
Agent SDK, which loads `~/.claude/settings.json` hooks, so a Claude Bash hook
connects ordinary `plannotator review` / `annotate` / `last` commands in a T3
conversation to that conversation: Ask this session becomes a T3 turn, and the
decision arrives as a T3 message. It uses T3's existing MCP API as a client
(no T3 change, no provider-side MCP server, no skill change). Nothing of it
runs for anyone who did not opt in.

The same grant (`plannotator t3 login`) also lets the Plannotator Inbox put a
reply into a T3 Claude thread as a turn, with a `plannotator inbox mcp --t3`
entry: see "T3 Code" in `inbox-notifications-and-agents.md`. That is why
`plannotator t3` is listed (`plannotator --help` points at it, the skill
documents it); its help leads with that setup.

On the machine that runs T3 no grant is needed: the Inbox sends a reply into
a T3 thread, Claude or Codex, with T3's own `t3 thread send`, and a Codex
thread T3 runs is never `codex queue`d ("A thread T3 Code runs" and "T3 Code"
in `inbox-notifications-and-agents.md`). The grant is for a T3 on another
machine. Not on Windows yet: there the local route is off, and a reply goes
in under a grant or waits for the agent's next read.

Where Claude Code runs hooks modules, the Claude Code mod runs in a T3
thread's Claude by itself (T3 0.1.7 and later; "A T3 Code thread" in
`claude-code-mod.md`): it gives the thread `plannotator_inbox` filed as the
thread, puts the Inbox's reply in as a turn while T3 keeps that Claude (only
the process that shows T3's own `t3-code` tools polls; no grant needed), and answers
`plannotator review` / `annotate` / `last` itself. The hook then stands aside
(`claudeModServesThread` in `prepareT3Hook`: the mod's tag `t3:<thread>` in
`PLANNOTATOR_SESSION_TAG`), so no command is acted on twice; it stays for a
Claude Code without hooks modules or with the mod off. The grant remains the
Inbox's way into a thread once T3 released its Claude. A code review the
thread's own Claude opened (its mod's tag exactly `t3:<thread>`) whose Claude
T3 has since stopped is woken by its Send: one turn goes into the thread with
`t3 thread send`, and the decision follows once the new Claude's mod holds the
lease. With no tab open it still ends as any local review does, draft kept
("A mod launch by a T3 Code thread's own Claude" in `code-review.md`,
`apps/hook/server/review-t3-wake.ts`).

- **Opt in / out:** `install.sh --with-t3` writes one `PreToolUse` `Bash` hook
  into `${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json` (`t3-hook install`,
  `packages/t3-code/install-hook.ts`: other hooks and settings kept, a
  `.plannotator-t3.bak` backup before the first change); `--without-t3`
  removes only it. Both are remembered in `install-flags.json` (`with-t3`,
  `without-t3`; POSIX only, no PowerShell spelling) and skipped by
  `--minimal`; a failing step warns and never aborts the install. Without a
  flag the installer touches nothing T3. `plannotator t3 login --url <T3 MCP
  URL>` authorizes once (OAuth, PKCE); `plannotator t3 logout --url …` stops
  that endpoint's workers and deletes the saved grant. `t3-hook` is in
  `HIDDEN_SUBCOMMANDS`; `t3` is not.
- **The gate (per Bash call cost):** the hook runs on every Bash call of every
  Claude session that loads the settings file. The command is
  `case "$CLAUDE_CODE_ENTRYPOINT" in sdk*|t3-code) PLANNOTATOR_DATA_DIR=… '<binary>' t3-hook;; esac`
  (`t3HookCommand`, `packages/shared/t3-hook-command.ts`): only an Agent SDK
  session (T3 names itself `t3-code`; other SDK apps report `sdk-ts`, …)
  starts the binary; an interactive `claude` (`cli`)
  is answered by the shell with no output (~3 ms instead of ~290 ms of CLI
  startup). The binary repeats the check as the first statement of
  `apps/hook/server/index.ts` and in `prepareT3Hook`. Inside an SDK session
  the hook routes only when a saved grant exists and T3 shows the exact
  running tool call (`toolu_…`, Bedrock/Vertex ids included) owned by one
  conversation in the same folder; otherwise, and on any error, it answers
  `{}` (the command runs as written) and logs to `t3-code/hook.log`. The
  whole lookup, connecting included, is bounded at 6.5 s, under Claude's
  10 s hook timeout.
  Limits: the gate opens for EVERY Agent SDK session, not only T3's:
  `claude -p` (`sdk-cli`), other SDK apps, and Plannotator's own Claude
  review-agent jobs (which load user settings). There an opted-in user pays
  the binary's start (~320 ms) per Bash call, and the hook then finds no T3
  owner and answers `{}`. A Claude whose cwd is below the thread's root (it
  `cd`'d into a subfolder) is not routed: the command runs as the ordinary,
  blocking CLI. Claude Code matches permission rules against the rewritten
  command (`plannotator t3-hook open …`), not what Claude typed (from the
  hooks contract; not checked live).
  The launch file under `t3-code/hooks/` is removed after one use, whether
  the open succeeds or fails.
- **Worker:** one detached `plannotator t3 serve` per thread (registry
  `t3-code/<endpoint>/threads/<thread>/daemon.json`, token-guarded loopback
  routes `/health`, `/review`, `/stop`) launches the review CLI with a pull
  bridge (`PLANNOTATOR_SESSION_BRIDGE_HOST=t3`), long-polls it, and delivers
  the host result record. It exits after 10 min with no open review, no
  pending delivery and no review request (`PLANNOTATOR_T3_WORKER_IDLE_MS`);
  the next command starts a new one (a request that meets one that just
  exited is retried once). The OAuth token is read per request and a refused
  MCP session is reopened, so a new login applies without a restart; only a
  delivery already attempted under the old grant is refused (T3's idempotency
  namespace changed). A review whose server died without a decision, a
  launch that never came up (no ready line within 60 s, or its CLI gone,
  e.g. the worker was killed while opening it), or a refused delivery stops
  being waited on, so no later worker inherits it. A settled review drops its
  bridge token from `launch.json` at once; its folder is pruned on worker
  start and idle exit after 24 h (7 days for failed or refused ones).
- **Decisions** (`packages/t3-code/decision.ts`) are worded exactly as the
  Claude Code mod words them (`decision.test.ts` compares against the mod's
  `deliveryFor`): `Changes requested · N comments`, LGTM / Done / Close only
  logged (a gated approval, annotate or review, is sent; `t3 review --gate`), over 12 KB written to the
  review's `feedback.md` and named in the message (T3 caps a message at
  120,000 characters). One deliberate difference: a review posted to the PR
  platform is sent as `Review posted` with its status line. `last` skips
  messages from runs still going (the run that called it).
- **UI:** the bridge advertises `interruptible: false` (pull poll body →
  `sessionBridge.interruptible` on `/api/ai/capabilities`; absent for every
  other host and older servers), and the Ask AI panels then offer no
  "Interrupt and ask now" and label Stop as "Stop listening".
- **Data:** `<data dir>/t3-code/` (grants, hook launches, review results,
  pending deliveries, `feedback.md`, logs; feedback and conversation text,
  nothing pruned). `isAllowedHostResultPath` accepts `result.json` under it.
  Uninstall stops running workers (dry run lists them), removes the hook for
  the installed binary and the `settings.json.plannotator-t3.bak` backup the
  hook install made; `--purge` deletes `t3-code/`.
- **Tests:** `bun test packages/t3-code` (unit); with
  `T3_TEST_EXECUTABLE=<compiled binary>` also the end-to-end proof against a
  scripted T3 MCP server (`connected-session.test.ts`, run on the compiled
  binary in `test.yml`); `scripts/install.test.ts` ("optional T3 hook"),
  `packages/server/uninstall.test.ts`, `packages/ai/session-bridge-pull.test.ts`.

### T3 Code: agents the Inbox starts there

Settings → Agents' "Start new agents in" T3 Code starts the person's Claude Code, Codex, OpenCode or Pi as a new T3 thread (`inbox-launch-t3.ts`; the flow, the words and the fallbacks are in `inbox-launch.md`, "Start in T3 Code"). The thread is T3's: its prompts wait in T3's app, it has no Stop from the Inbox, and replies go in through the T3 wake below (`t3 thread send`). It runs in exactly the Inbox's folder (`t3 project add` first). The model is the person's pick in New message, as Rex starts it; none picked, the newest thread T3 ran that agent on in the project, else T3's first listed model for it, read once with a read-only `mcp-client` session T3 issues for a minute (`t3 auth session issue`) and revoked after. That session never reaches disk, a log, a command line or any address but T3's own loopback `/mcp`, and its scope (`orchestration:read`) gives nothing a local process could not already ask that T3 for. T3 Code not running, too old for that command, or refusing: the agent starts in the background and its line says why.

### Orca: agents the Inbox starts there

Settings → Agents' "Start new agents in" Orca starts the person's Claude Code or Codex as a new Orca chat, the T3 Code way (`inbox-launch-orca.ts`; the flow, the words and the fallbacks are in `inbox-launch.md`, "Start in Orca"). Only Orca's public CLI is used. A Codex chat's first prompt names the message by its id; its Codex reads and answers it as its own Codex thread, and the root then moves to that thread (`orcaWrote`), whose replies go through the Codex wake. OpenCode 2 and Pi start in the background: their Inbox tool is off unless turned on, and Orca's CLI can't turn it on for a chat.

### Orca: waking a chat Orca put to sleep

Orca runs a chat's Claude through the Agent SDK (#3869). Whether Orca stops it by itself between turns is not known (the probe of Orca 1.4.282 saw it still running minutes after a turn; Orca's window has a "Workspace Sleep" action). Once it is not running, its mod stops polling, and the session used to read as ended within a minute, its replies saved for a resume that never came. Now (`packages/server/inbox-orca-chat-wake.ts`, Orca 1.4.281's public CLI only):

- **Which chat.** The mod's poll names it (`orca_chat`, Orca's `ORCA_AGENT_SESSION_ID`; "Which Orca chat the session is" in `claude-code-mod.md`), for a chat the Inbox started in Orca and one the person started there. The Inbox keeps session → chat in `<inbox>/orca-chats.json` (the newest 500), so a restarted Inbox still knows it. A session whose polls never named one (an older mod, any other host) is untouched.
- **Still there.** While such a session does not poll, `orca agent show orca_session_id:<chat> --json` is asked once each time it stops polling (and once after a restart), and again before a send, never on a timer. A send is looked for only when a person's line newly leaves a reply waiting for that session (its addressee, the agent it answers, or a session it tags): a delivery record or another session's write asks nothing. Orca's word stands for a send 60 s when the chat was open (`LOOK_FRESH_MS`) and 10 s when it was not or didn't answer (`LOOK_BACKOFF_MS`), so a burst of writes asks once. A chat (`kind: "chat"`) Orca has in a workspace (`places` not empty, none `blocked`) reads as there (`wakeOnlyStatus` `alive`). That is not "awake": `agent show` has no such field (a sleeping chat still lists its place with its last state), so the sign of sleep is the mod no longer polling; a place `blocked` (a permission waits in Orca's window) takes no mail, and the reply waits. Then: no "Session ended", no "This Claude Code session has ended", and a reply reads with the existing words of a session woken from outside ("Queued for Claude Code; it gets this as its next turn.", then "Delivered to Claude Code, <time>"). A chat gone or open nowhere, a terminal agent (Orca types no mail into one), Orca closed, or no `orca` here: nothing changes, and the session ends with today's words.
- **A doorbell, then the mod hands the reply over.** The mod always puts the reply in itself. Orca's CLI has no public way to put a plain turn into an existing chat: `orca orchestration send` is mail, shown inside Orca's banner (`──── From: PLANNOTATOR-INBOX (plannotator-inbox) (status) ────`, `Subject: …`) with a `[Reply: orca orchestration reply --id …]` line, which Orca adds for every sender but its own (`message-formatting.ts`; `--type` only labels the banner, `--priority` tags it, `--payload` adds a line). On a real Orca 1.4.282 the chat's Claude then started a Bash call, presumably to run that reply line, and the chat sat `blocked` on Orca's "Allow Bash?". So the wake only rings: `orca orchestration send --from plannotator-inbox --to orca_session_id:<chat> --type status --subject "Plannotator Inbox" --body-file - --json` with stdin `Wake signal from the Plannotator Inbox. No reply needed.` (`INBOX_ORCA_DOORBELL_*` in the connection contract; Orca 1.4.265 and later take `--body-file -`), none of the person's words and nothing to run. `--from` names the Inbox because every `ORCA_` variable is stripped (`orcaChildEnv`), and Orca otherwise guesses a sender from the folder's terminals. Nothing is claimed, handed over or marked: the reply keeps "Queued for Claude Code; it gets this as its next turn." until the mod in the woken chat takes it and says `delivered` ("The Orca doorbell" in `claude-code-mod.md`). The ring rule: each waiting reply rings its chat at most once per quiet spell (a spell ends at the session's next poll), at most three times in all (`ORCA_RINGS_PER_REPLY`), and no doorbell goes to a chat within 30 s (`ORCA_RING_GAP_MS`, the time polls stand for a session) of its last one or of the Inbox's start; one held back by that gap is tried once the gap ends (one timer per chat). So a burst of replies rings once (the woken mod takes all that waits); a reply whose doorbell turn took nothing (a freshly woken process still checking it owns the session, or the 2.5 s wait passed) rings again once the chat sleeps again (a timer from each poll of a session with a rung reply waiting fires 31 s after its last poll, `recheck`, so no Inbox window or new reply is needed); a chat that never polls is not rung twice for one reply; a restart rings no chat whose mod polls the new Inbox within 30 s. A refusal rang nothing: the chat reads as not there, so the reply waits as for an ended session, and a later look may ring for it. No answer in 30 s: counted as rung, and a later reply still rings. A session the person turned off is not rung (`hold: orcaWakeHold`): off by `plannotator inbox off` (`offHold`, as the other wakes), or off as of the session's last poll or `state` event, whether or not it still polls (`lastPollSaidOff`: Claude Code's `/plannotator-inbox off` lives in the mod's process and reaches the Inbox only on its polls). A later poll that says on lifts the hold. A reply from a thread on a linked computer, handed to this session as a far wake (inbox-far-wakes.ts), rings as a local one does (`far`: its id is its command's, the id the mod's poll gets it by). A released mod never names its chat, so its session is never rung and ends as before. The same for Send now, a reply sent to this session from another, and a tag. A start whose first prompt Orca kept (`not-delivered`) gets the same doorbell. The `orca` is the one a start in Orca runs, with the launch's env (`launch.orcaCall`: the login PATH, the Mac app's own command), else the Inbox's own. An Orca older than 1.4.265 answers `agent show` with "Unknown command": nothing is sent, and Settings → Agents says to update it ("An Orca too old" in `inbox-launch.md`).
- **Start a new one.** A reply in place of an Orca chat's ended session that starts Claude Code (the reply box's "New Claude Code session") starts it as a new Orca chat (`inOrca` on the launch, whatever "Start new agents in" says), never in the background beside Orca; Orca closed, it starts in the background and its line says "Orca isn't open on this computer, so it started in the background." The saved line's Resume is OpenCode's only (`LaunchHost.adopts`) and so never runs for Claude Code.
- Tests: `packages/server/inbox-orca-chat-wake.test.ts` (the wake on a store), `packages/server/inbox-orca-chat-wake-server.test.ts` (through a real Inbox; CI), `packages/server/inbox-launch-orca.test.ts` ("a reply that starts a new session in place of an Orca chat's").

### Codex Stop hook: which turn the plan belongs to

Codex has no `ExitPlanMode`, so plan review rides its experimental `Stop` hook:
the hook reads the session rollout and returns the plan **the turn that just
stopped** produced. Anchoring on a turn is what keeps an older, already-decided
`<proposed_plan>` from being reopened (#1169), and the turn is resolved in
`resolveCodexStopPlan` (`apps/hook/server/codex-session.ts`) in two tiers:

1. **The payload's own `turn_id`** when the Stop JSON carries the field.
2. **The rollout's own turn markers** when it does not: the id of the LAST
   id-carrying `turn_context` / `task_started` marker in the newest rollout
   segment. A turn still in flight owns the last markers by construction, and
   when Stop fires at turn end the last marker is that turn's own, so one rule
   covers both shapes. The scan then still anchors on that turn's **first**
   marker, so a mid-turn compaction (which re-emits `turn_context` with the same
   id) cannot hide a plan the turn produced before it.

Tier 2 exists because `StopCommandInput.turn_id` only landed in Codex
**rust-v0.117.0** (`rust-v0.116.0-alpha.12`), while the hooks engine itself
shipped in **rust-v0.114.0**: stable `rust-v0.114.0`, `v0.115.0` and `v0.116.0`
fire the Stop hook with no `turn_id` at all. Their rollouts do record the id on
every turn marker (`TurnContext::to_turn_context_item` writes
`turn_id: Some(sub_id)`), which is what the fallback reads. Using it writes one
unconditional line to **stderr** (`logCodexStopTurnIdFallback`; stdout is the
hook's JSON decision channel, and Codex only reads a Stop hook's stderr on
exit code 2, which this hook never uses).

Fail-closed cases are unchanged: a payload that carries `turn_id` as a blank
string — or as anything that is not a string — is truncated or foreign, not an
old Codex, and is refused **before the rollout is read**; a rollout with no
id-carrying turn marker at all skips too. Both skips stay silent unless
`PLANNOTATOR_DEBUG` is set.

The deny→resubmit guard follows the same two shapes. When `stop_hook_active` is
set, the plan is served only if it changed across the boundary the previous
blocking Stop left in the turn. Codex >= 0.117 records that boundary as a
`<hook_prompt>` **user** message (`build_hook_prompt_message`); `rust-v0.114.0`,
`v0.115.0` and `v0.116.0` record it as a **developer** message
(`DeveloperInstructions::new(continuation_prompt)`), so the rollout-fallback
path — and only that path, which keeps every `turn_id`-carrying Codex
byte-identical — also accepts the last developer message in the turn as the
boundary. Without it the guard is inert on exactly the versions the fallback
enables, and an unrevised denied plan is re-served on every Stop of the turn.

### Inbox off for the CLI agents (`plannotator inbox off` / `on`)

Part 2 of `/plannotator-inbox off` (Part 1: "Inbox off for one session" in `claude-code-mod.md`), for the agents with no long-lived Plannotator process to hold the flag. `plannotator inbox off|on [--session <host>:<id>]` (`apps/hook/server/inbox-off-command.ts`, dispatched in `index.ts`; `--open off|on` routes there too, so Gemini's command passes the person's words through `--open {{args}}`; the first word decides, split on whitespace whether the words arrive as one argument or many (`inboxOpenTarget`): `off` or `on` runs the verb and the rest is ignored, a thread id (`msg_…` or a `#thread=` link) opens that thread, and anything else opens the Inbox as before). The session is `inboxCallerOf`'s, as `inbox call` finds it; a shell inside another agent is refused as `inbox call` refuses it. It writes `<dataDir>/inbox/sessions-off.json` (`packages/shared/inbox/session-off-file.ts`, `{ v: 1, sessions: { <id>: { host, at } } }`, 0600 in a 0700 folder, read and rewritten under `sessions-off.json.lock` with a rename; the lock waits at most 2 s and gives up on any error other than "held", as config.json's does), asks a running Inbox to read it again (`POST /api/inbox/control/session-off { session }`, token-guarded), and prints the approved notice and agent sentence (`INBOX_OFF_NOTICE` + `INBOX_OFF_AGENT_TEXT`, or the `on` pair). A shell that names no session (Gemini CLI, Amp, Droid, Claude Code without the mod) writes nothing: the agent is told by the printed sentence, and nothing refuses its sends or labels it.

A Part 1 session keeps its own switch: in a Claude Code (mod), Pi, OpenCode or DeepSeek Harness shell the verb writes nothing and prints `inboxOffOwnSwitchLine` ("Type /plannotator-inbox off in this session instead.", exit 1), and so does a session the running Inbox sees polling (`live.keepsOwnOff`, a T3 thread whose Claude runs the mod: the route answers `polls: true` and the CLI takes its entry back). The server ignores the file for any such session.

Off belongs to the thread and never lapses by time. It stays with the conversation until `on`, or until its wake reports the session ended (`status` `dead`): the entry is removed, so a reused id never inherits it, and the window's label clears at once (the delivery tick runs `sessionsOff.check()`, which calls the same `live.markOff` as `on`). A Codex, Qwen or T3 thread resumed later is still off until `on` is typed.

While off: the four wakes (Codex, Qwen, T3, Antigravity) hold the session's items through one decision (`inboxOffHold`, the wakes' `hold` option), checked after a sweep has recorded which claims are still in use, so a reply `codex queue` already took keeps its claim and is never queued twice, and a held item's retry is dropped, so no retry timer spins while off; `on` sweeps the rest in. Every MCP tool but `read_thread`, `search` and `get_guide_brief` answers `INBOX_OFF_TOOL_TEXT`: in the server for a call whose `agent_session` is off (`offFor` in `inbox-mcp.ts`, also a Part 1 session whose poll says off, through `live.inboxOff`), and before anything is sent in `inbox call` and the stdio shim, which know the session even for tools that carry none (`snooze_thread`, a plain `resolve_message`); an MCP client with no session there (none of Plannotator's) is not refused. The wake-only entry and the no-entry connection carry `inbox_off`, so the window shows "Inbox off" and the thread line exactly as for Part 1. Nothing new in the window: it turns back on with `/plannotator-inbox on` or when the session is gone. Antigravity has no command surface of ours, so only `plannotator inbox off --session antigravity:<id>` reaches it. A reminder hook (backnotprop/plannotator#3600, not on main yet) reads the same file with `readInboxSessionsOff`.

Command files: no file pastes the person's words into a shell line (`tests/inbox-command-args-shell.test.ts`). The core skill (Codex `$plannotator-inbox`, Qwen, Kiro, Vibe), the Claude Code skill (the core skill's words, no `!` line, so the agent picks the command) and OpenCode's prompt file run the fixed `plannotator inbox --open`, or the verb when the person typed `off` or `on`; Gemini runs the command itself before the model reads it, so it passes `{{args}}` (which Gemini shell-escapes) to `--open` and carries one line on the off output; Droid's script runs it and prints its output alone; Amp has no argument on a palette command, so it gets two commands, `plannotator-inbox-off` and `-on`, which run the verb, show the notice and append the sentence as a user message. Tests: `packages/server/inbox-sessions-off.test.ts`, `packages/server/inbox-wake-off.test.ts`, `packages/server/inbox-codex-wake-off.test.ts`, `apps/hook/server/inbox-off-command.test.ts`, `apps/hook/server/inbox-open-link-tail.test.ts`.

`PLANNOTATOR_INBOX=off` reaching `plannotator inbox mcp` makes that shim answer with no tools and no instructions for its whole life (`startOff`, `toolessReply`). That is all it does: the session gets no "Inbox off" label, its replies are not held, `plannotator inbox call` is not refused, and `plannotator inbox on` cannot add tools to a running shim. Codex hands a stdio MCP server none of its own environment (why Ask AI sets the Inbox entry's `env` itself, `packages/server/codex-review.ts`), and the connect step adds a plain `codex mcp add`, so `PLANNOTATOR_INBOX=off codex` has no effect. Whether Qwen Code and Gemini CLI pass it is not checked. See the `PLANNOTATOR_INBOX` row in `environment.md`.
