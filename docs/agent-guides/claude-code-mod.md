### Claude Code mod: non-blocking plan review, annotate, review and last

Where Claude Code runs hooks modules ("Claude Mods": function hooks, CLI only),
the plugin's `hooks/hooks.json` also loads `apps/hook/hooks/mod/register.ts`.
**The mod loads on every Claude Code with hooks modules (2.1.287 and later).**
Its one hook that needs a newer Claude Code, `tool.run` by name (#3915), lives
in a second plugin from the same marketplace, `plannotator-run`
(`apps/hook-run`), which Claude Code before 2.1.326 refuses on its own (see
"Behind Claude Code's guard" and "Version skew"). No Plannotator session then holds a tool
call open: the mod starts the CLI detached, returns at once, and delivers the
reviewer's decision later as a plugin turn (`$.prompt.submit`, read by Claude
as a message from the `plannotator` plugin). The UX spec is an
owner-reviewed draft (design record, not in this repo); its open questions
are not answered yet, and the conservative choices below are the ones taken.

**On by default; opt out with `PLANNOTATOR_CLAUDE_MOD=0` or `{ "claudeCodeMod": false }`.**
The owner's call: every Claude Code that runs hooks modules (current Claude Code
loads them even with `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS` unset) gets the
non-blocking flows, the `plannotator` tool and the Bash take-over of
agent-run `plannotator` commands (below). With the knob off `session.start` stops before doing
anything (no `$.command.register` or `$.tool.register`, no `$.env.set`, no
`$.store`, no process) and every other hook passes straight through with
`next(e)`, so the classic PermissionRequest hook and the `/plannotator-*`
skills run as they do without mods. (One gap: a `/rename` or `/clear` that beats
`session.start` to its decision still records the name; see "The session's name".)
See the env table row.

**Sessions the Inbox launched** carry a second PermissionRequest hook in their
`--settings` file (`plannotator inbox permission-hook`, `inbox-launch.md`,
"Permission prompts"). It prints nothing for ExitPlanMode, so plan review stays
with the mod or the classic hook exactly as above.

**Inert without mods.** Checked live: Claude Code 2.1.150 (no hooks modules)
validates and loads the plugin with the `modules` key, ignores it, and runs the
classic PermissionRequest command hook (the blocking review) exactly as before;
2.1.288 with modules on runs the mod and never reaches that command hook (the
engine harness loads the mod's module on 2.1.287 and 2.1.325; there the
companion plugin `plannotator-run`, if installed, is refused alone and changes
nothing). The mod
stands down by itself (every hook passes through) only for Plannotator's own Ask
AI child (`PLANNOTATOR_ASK_AI_CHILD=1`: Plannotator's agent must never get
Plannotator's tools or reach the person's Inbox), where the user turned it off
(the knob, "Off switch" below), and where it finds no shell for its scripts
("The shell" below), leaving the classic hook and the `/plannotator-*` skills in
charge. A mods-capable Claude Code whose rollout switch is off could not be
reproduced locally; the engine only inserts modules into the hook chain when
they load, so it should behave like 2.1.150.

**Every session, interactive or not.** The mod runs in every Claude Code
session; a feature stays classic only where it cannot work. `resolveAllowed`
sorts the session (`sessionKindOf`, `SESSION_KIND_FEATURES` in `enabled.ts`)
and each kind gets what works there:

| Session | `plannotator_inbox` | Reply wake | `plannotator` tool, commands, Bash take-over | Plan review |
| --- | --- | --- | --- | --- |
| `terminal` (interactive) | yes | yes | yes | the mod's |
| `panel` (VS Code chat panel) | yes | yes | yes | the mod's |
| `panel` (Orca chat) | yes | yes | yes | Orca's own plan card |
| `desktop` (the Claude desktop app's Code tab) | yes | yes | no: the classic CLI | the classic hook |
| `t3` (a T3 Code thread) | yes, as the thread | yes, as the thread | yes | T3's own Plan mode (the classic hook is switched off) |
| `headless` (`claude -p`, any other SDK app) | yes | no | no: the classic CLI | the classic hook |

The one real barrier is that a run without a person (`claude -p`, an SDK
script) ends when its turn ends, and at `session.start` the mod cannot tell a
one-shot run from a long-lived host. So nothing a headless session is promised
for later may depend on its process: its Inbox sends carry no wake mark (the
Inbox tells the agent to read the thread later), no reminder is added, the
bridge is never polled, and reviews, annotations and plans keep the classic
flows, which wait for the decision inside the run (the plan hook is bounded
by its 4-day `timeout` in `hooks.json`). What changes for a `-p` user: the
model has `plannotator_inbox` with no MCP entry to add; nothing else.

**The VS Code extension's chat panel (#3111).** Claude Code's VS Code
extension hosts the CLI through the Agent SDK, so its sessions raise
`session.start` with `isInteractive: false` and `surface: null`. The panel has
a person reading it and shows a plugin's turn ("Prompt from the <plugin>
plugin", Claude Code's VS Code docs), so it is its own kind
(`isPanelSession` in `enabled.ts`; `panel` on `Allowed`):
`CLAUDE_CODE_ENTRYPOINT` is exactly `claude-vscode` (the extension sets it in
the environment it spawns the CLI with; read in the 2.1.322 extension), and
none of `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION` or a `PLANNOTATOR_SESSION_TAG`
naming another session is set. The entrypoint is inherited (Claude Code
rewrites only `cli`), so a `claude -p` started from inside a panel session
(Claude's Bash, or an agent job of a CLI the mod started) would read
`claude-vscode` too; the extension deletes `CLAUDECODE` and
`CLAUDE_CODE_CHILD_SESSION` from the panel's own environment, and Claude Code
sets them in every process it starts, so either one, or the mod's tag for
another session, makes such a run headless. The tag naming this session is the
process's own (a module reload raises `session.start` again). In a panel
session the mod runs as in the terminal (the tools, the wake through
`$.prompt.submit`, the non-blocking flows, Ask this session, auto reload). The
person's Enter in the panel reaches Claude Code as the SDK host's own turn,
`origin.kind` `sdk`, so there it reads as `composer` (`promptOriginKind`): a
typed prompt takes over an Ask question's turn and pulls the leases to this
process, as in the terminal. What the panel draws differently: status lines
and toasts show above the prompt box; `$.prompt.suggest` shows nothing (the
review "address the comments" suggestion is not seen); `$.prompt.read` answers
empty (auto reload's "a prompt is being typed" gate sees no draft there); the
`CommandOutput` render hook on `/reload-plugins` does not run (Terminal and
Desktop only). The `AbovePrompt` band is not built anywhere (see Plan review),
and the panel has no `AbovePrompt` site either. A wake the host refuses
resolves `{ drop }` (after Stop, "the host has ended its input", a
`--max-turns` limit) and is held as after a Stop in the terminal: the reply
stays pending, no delivery is tried until the person's next prompt or a
main-loop turn start, and the window says "Stopped". Not seen yet in a real
panel.

**The panel hosts.** `isPanelEntrypoint` reads one table, `PANEL_HOSTS` in
`enabled.ts`: each entrypoint a panel host gives its sessions, with whether
the mod reviews ExitPlanMode there. Every panel host gets the same checks
(the nested-run variables, a tag naming another session) and everything
above except, where its flag says the host draws its own plan card, plan
review (`panelHostOwnsPlanMode`, `hostPlanMode` on `Allowed`).

**Orca chat (#3325).** Orca uses the same panel path with
`CLAUDE_CODE_ENTRYPOINT=orca`, but draws its own "Review proposed plan" card
(Approve plan / Keep planning) for ExitPlanMode: with the mod's plan review on
as well, a real run opened both, and approving Orca's card left Plannotator's
plan server running with its tab open. So in Orca the mod reviews no plan: its
`tool.call` and `classic.PermissionRequest` hooks pass ExitPlanMode on. Once
the mod passes it on, Claude Code runs the plugin's classic PermissionRequest
command hook (`plannotator`, started by the session's `claude` itself; seen in
a real Orca 1.4.259 run), as it also does when a guard plugin
(`cc-plugin-sec-default`) sends `classic.*` past the mod. So at `session.start`,
before any request of its own, the mod sets `PLANNOTATOR_PLAN_REVIEW=0` in the
process's environment (`HOST_PLAN_CARD_ENV`, the existing switch, #2299) and
`PLANNOTATOR_PLAN_REVIEW_SET_BY=claude-code:<session id>` beside it
(`HOST_PLAN_CARD_MARKER`; it follows the session id after `/clear`). The hook
process inherits both and exits 0 with no decision, and Orca's card decides.
The switch is set for every process with Orca's entrypoint, also one the panel
guard sorted `headless` (an Orca started from a terminal inside a
Plannotator-enabled Claude Code session inherits that session's
`PLANNOTATOR_SESSION_TAG`, so its sessions are `headless`, with the Inbox tool
alone, but its plans still go to Orca's card). It is never set over the
person's own explicit on value (`1`, `true`, `on`), and the person's own off
value stays unmarked (`planSwitchAction`). Binaries 0.28.52 and later honor the
switch, so no binary change is needed; with an older binary (see "Version
skew") Orca shows both plan UIs, as before this change. Orca also shows both
when the switch never reaches the hook: the mod off, a Claude Code that does
not load the mod (before 2.1.287: no hooks modules), or a managed-settings `env` that names
`PLANNOTATOR_PLAN_REVIEW` (the mod's `env.set` is then refused).

Everything the session starts inherits both variables: a `claude -p` from
Claude's Bash (it has no dialog, so its own permissions decide ExitPlanMode,
and with none Claude Code denies it), but also a review server, the Inbox, an
"Open in" terminal or a tmux server, from which a person may later start a
terminal Claude Code. Two guards keep that session's plan review: its mod
treats a `0` whose marker names another session as unset and clears both
(`clear` in `planSwitchAction`), and a binary from this change on honors a
marked `0` only in the hook of the session that set it (`planReviewEnvFor`)
and drops both from its own environment at startup, so nothing it starts
inherits them (`scrubModSessionEnv`, `apps/hook/server/mod-session-env.ts`).
A person's own `0` has no marker and is always honored. With an older binary
and the mod off in that later session, the inherited `0` still turns its plan
review off.

Seen in a real Orca 1.4.259 run: Orca's card shows and waits, no Plannotator
plan server starts, and the debug log says the switch was set and that both
ExitPlanMode and its permission request were passed on.

**Which Orca chat the session is (#3869).** Orca puts a chat's Claude to sleep
between turns, so the mod stops polling and the Inbox used to read the session
as ended. In Orca's own chat session (`panel` with entrypoint `orca`; never VS
Code's panel, a nested run sorted `headless`, or a terminal) every Inbox poll
carries `orca_chat` (INBOX_ORCA_CHAT_POLL_FIELD, the contract): Orca's
`ORCA_AGENT_SESSION_ID`, which Orca 1.4.281 sets in every process of a chat
(`structured-session-child-env.ts`) and which the chat keeps across `/clear`
(`inboxOrcaChatFromEnv`; an id outside Orca's own pattern is not sent). The
same for a chat the Inbox started in Orca and one the person started there.
While the session no longer polls, the Inbox wakes that chat through Orca
(`packages/server/inbox-orca-chat-wake.ts`, "Orca: waking a chat Orca put to sleep"
in `opencode-t3-and-codex.md`). Version skew: an older Inbox ignores the
field; an older mod never sends it, and the session ends as before. Tests:
`inbox-orca-chat.test.ts` (the poll, the rule), `register-vscode.test.ts`
("Orca's chat: every poll names the chat").

**Another session's message to a coordinator.** While a poll answer carries `messages_wanted` (the session is a
coordinator's chat), `prompt.submit` asks the Inbox before a prompt from another session (origin `peer` or
`peer-send-message`) enters, and answers `{ drop }` once the Inbox kept it (`InboxLink.keepMessage`, 2 s). No answer, an
older Inbox or any doubt: it goes in. See "Words from outside a thread" in `inbox-coordinator.md`. Tests:
`inbox-messages.test.ts`, `packages/server/inbox-coordinator-outside.test.ts`.

**The Orca doorbell (#3869).** The Inbox wakes a sleeping chat with an Orca
message that only rings (`INBOX_ORCA_DOORBELL_BODY`, "Wake signal from the
Plannotator Inbox. No reply needed."); Orca shows it as a turn inside its
banner with a `[Reply: orca orchestration reply …]` line. In Orca's own chat
session (`panel`, entrypoint `orca`, a chat id) `prompt.submit` knows that turn
by its exact shape (`isInboxOrcaDoorbell`: the whole prompt, ends trimmed, is
the banner line `──── From: PLANNOTATOR-INBOX (plannotator-inbox) (status) ────`,
`Subject: Plannotator Inbox`, the body line, at most one Orca reply line and
the 60-character rule, optionally inside Orca's one-message wrapper; only
Orca's ids vary. A prompt that quotes these lines among other words, such as a
pasted transcript, is a plain prompt. Not ours, not `isMeta`, not a slash
command) and, before the hooks beneath run, takes the oldest reply waiting here
into that very turn (`InboxLink.takeForDoorbell`): the same gates, poll
(`waitMs` 0), lease, claim and `alive` as a wake turn. A launched session's
reminder is not added to the reply: the doorbell is a prompt of its own and
carries the conversation's first-prompt reminder already, so it goes in once.
The turn's `prompt.submit` `context` gets one entry, last
(`inboxOrcaDoorbellContext`):
`The message that started this turn is only a wake signal from the Plannotator Inbox. It needs no reply through Orca.`,
a blank line, then the reply's usual wake text (`inboxWakeText`). Context, not
the append Send now uses: the reply is then in the turn's first model request,
while an appended row is read only at a next request, which a short turn may
never make. Once the prompt entered, `delivered` is written and acknowledged
(not awaited by the hook); a prompt the engine drops gives the claim back, and
the reply goes in as any reply does. Until then no other delivery starts in
this process. Nothing in hand (the person took the reply back, the Inbox did
not answer within 2.5 s, `ORCA_DOORBELL_WAIT_MS`, or a delivery is under way
here): the entry is the note and ` End this turn now.`, and anything that
still waits goes in at the next idle as today (a take that lands after the
wait is given back; the Inbox rings again about 31 s after the chat's last
poll, once it sleeps again, with or without an Inbox window open, by the ring
rule in `opencode-t3-and-codex.md`). The prompt text itself is never
changed. Version skew: a released mod never names its chat (`orca_chat` is
new), so the Inbox never rings it and its session ends as before; a chat the
Inbox started in Orca never links to it either, and its line reads "Started,
but not connected to the Inbox. Is Plannotator's plugin on in that folder?".
No setting: the doorbell applies to every Claude Code session in an Orca chat
once both the Inbox and the mod have this code. Tests:
`register-vscode.test.ts` ("Orca's doorbell …": the reply in the doorbell's
context and delivered once, nothing waiting, a dropped prompt, a take that
lands too late, a launched chat's reminder once, a quoted doorbell, the same
text outside an Orca chat); `inbox-orca-chat-wake.test.ts` (the exact shape).

**The Claude desktop app's Code tab (#3239).** The desktop app runs a Code
tab's Claude Code through the Agent SDK with `CLAUDE_CODE_ENTRYPOINT`
`claude-desktop` (`claude-desktop-3p` with a third-party inference provider),
and deletes `CLAUDECODE` and `CLAUDE_CODE_CHILD_SESSION` from that environment
(both read in the 4.23118 app; Cowork's `local-agent` stays `headless`).
`isDesktopCodeTabSession` in `enabled.ts` applies the panel's checks, so a
`claude -p` started inside a Code tab is `headless`. A `desktop` session is a
`headless` one plus the Inbox link's tick (`wake: true`): the link ticks from
the start and its sends carry the wake mark. What rides on that tick comes
with it, as in the terminal: the reply wake, Send now (`$.session.append`),
Inbox Ask AI questions (`InboxLink.startAskClient`; the question runs as a
plugin turn of the Code tab's conversation), auto reload (`auto-reload.ts`),
and the session's liveness on the Inbox's Agents list (its polls). The
person's prompt arrives as `sdk` and reads as `composer` (`promptOriginKind`),
so typing in the Code tab takes over an Ask AI turn and pulls the Inbox lease
to this process, as in the panel. It gets no reminder, no `plannotator` tool,
no commands and no Bash take-over, and ExitPlanMode goes on to the classic
hook. Before this, a Code tab was `headless`, so its first send was stored
without `wakes` ("Saved for Claude Code…"). Its reply then went in only when
the self-heal's second look armed the tick (`ensureTicking`, about 60 s after
the session started). A wake the app refuses (`{ drop }`) is held as in the
panel.

**A T3 Code thread.** T3 Code (pingdotgg/t3code) runs a thread's Claude through
the Agent SDK with no `settingSources`, so the user's plugins, this one
included, load as in the terminal. From T3 0.1.7 its environment carries
`CLAUDE_CODE_ENTRYPOINT=t3-code` (`mergeClaudeProcessEnvironment`, unless the
person's settings override it) beside the thread's `T3CODE_THREAD_ID`, and T3
deletes `CLAUDECODE` and `CLAUDE_CODE_CHILD_SESSION` from it, as the VS Code
extension does. T3 0.1.5 and 0.1.6 do neither, so their threads are
`headless` (sends without the wake mark, nothing polls): 0.1.7 is the floor.
`t3ThreadOf` in `enabled.ts` reads a thread when the entrypoint is exactly
`t3-code`, the thread id is one T3 gives (`isT3ThreadId`, core's rule), no
nested-run variable is set, and no `t3:` tag names another thread. A tag of
another host (`claude-code:<id>`, with its `PLANNOTATOR_SESSION_PROJECT`) is
what T3 inherited from the shell it was started in, a terminal of a Claude
Code session, and every Claude it runs inherits it: it never decides, and the
shim (`inboxHostSessionFromEnv`) gives the thread precedence over it wherever
the entrypoint is `t3-code` and `CLAUDE_CODE_CHILD_SESSION` is unset.

*Which process is the thread.* T3's own short runs (a title, a capability
probe) inherit the same environment, the thread id included when T3's own
environment holds one, and so does a `claude -p` that drops `CLAUDECODE`. So a
`t3` session is only a candidate until it shows T3's own MCP server: T3 adds
`t3-code` through the Agent SDK options of a thread's run alone, it reaches
the session a few seconds after the start, and no variable carries it.
`t3ThreadOwnHere` (`register.ts`, `InboxLinkOptions.owner`) looks for an
`mcp__t3-code__` tool in `$.tool.list()` (`isT3ThreadOwnTools`), else for a
`t3-code` server among `$.session.usage({ breakdown: 'summary' })`'s
`mcpTools`, which lists a tool behind ToolSearch that was not searched for
yet too (the list's own docs do not say whether it holds those). The link asks
at start, every 2 s, and at each touch and send, for 3 minutes from the first
ask or the last touch (`INBOX_OWNER_WAIT_MS`), then every 30 s for as long as
it lives; each ask is bounded at 2 s, so a hang holds neither a tick nor a
call. A yes stays for the process. Where `$.tool.list` is missing or throws,
the engine cannot tell, and the link runs as it did before the check (owner
at once, its creation a touch), so on such an engine a title run may take the
lease again. With `PLANNOTATOR_MOD_DEBUG` the debug log says
`inbox: t3 thread confirmed after <ms> ms via <tools | mcp server | no $.tool.list here …>`
or, at the end of the 3 minutes, `inbox: t3 thread not confirmed: <why>`
(no id). Until a yes the link writes no lease, never polls the bridge, claims
or delivers nothing, and a touch (the person's `sdk` prompt included) only
notes its time. A `plannotator_inbox` send from it first asks again for up to
8 s, waiting in `$.process.run` (the call takes that much longer at most),
and goes with the wake mark either way, as the thread's: the agent reads the
words a confirmed thread gets (`INBOX_REPLY_ARRIVES_TEXT` and
`INBOX_REPLY_LOOK_TEXT`, or `INBOX_REPLY_T3_WHILE_RUNNING_TEXT` where no T3
wake reaches the thread). A run that is not the thread is told too much
there; a `claude -p` from the thread's Bash is headless and reads
`INBOX_REPLY_READ_LATER_TEXT`. Once a yes, its creation is no touch: it takes the
thread's lease (`claude-code-mod/<thread>/inbox/watcher.json`, renewed every
5 s, stale after 20 s, released at `session.end`) only when it is free or
stale, or when the person acts in it (a send confirmed while it waits is that
touch). A T3 restart resumes the same Claude session under a new process,
which shows `t3-code` again and takes the lease once the old one released it
or went stale. While no process shows it (a T3 that adds no such server),
nothing polls for the thread, so the person's reply waits in the Inbox under
"Waiting for T3 Code. …" (`inboxT3WaitLine`) or goes in through the T3 wake;
nothing says it was delivered. A server the person named `t3-code` in their
own Claude Code settings would show in T3's title runs too and defeat the
check.

The mod then works as the thread, not as the Claude session:
`plannotator_inbox` files as host `t3`, the thread id and "T3 Code"
(`inboxT3Agent`), the tag is `t3:<thread id>` (so the shim and every
`plannotator inbox call` the thread runs are the same agent,
`inboxHostSessionFromEnv`), the wake polls the bridge as host `t3` and the
thread, and its files live under the thread id with every character a file
name cannot hold read `_` (`inboxSessionDirName`; the Inbox's
`inboxModClaimDir` reads the same name). `PLANNOTATOR_SESSION_PROJECT` is left
unset for a thread id holding `:` (its parser splits on the first two colons);
the tag still names the thread. The reply goes in through `$.prompt.submit`,
which T3 takes as a turn Claude started by itself (its wake continuation, as
for a Monitor event), so a T3 thread needs no `plannotator t3 login` while T3
keeps its Claude. One owner per reply (`t3ModDelivers` in
`packages/server/inbox.ts`): while the thread polls, and for an item the mod's
claim folder holds, the T3 wake leaves the reply alone; once the poll is stale
(T3 releases an idle Claude after 30 minutes, later while it has background
work), the T3 wake sends what still waits, under a grant, and the bridge poll
never hands the mod what the T3 wake handed for a send in flight. ExitPlanMode
passes on to T3's own Plan mode. Once the mod passes it on, Claude Code runs
the plugin's classic command hook too, which would open Plannotator's blocking
review beside T3's card, so a thread gets Orca's switch (`PLANNOTATOR_PLAN_REVIEW=0`
with its marker, never over the person's explicit on value; see "Orca chat"):
the hook gives no decision and T3's card decides. Not seen yet in a real T3,
neither before (the classic review in a thread) nor after. Commands and the Bash take-over are the mod's,
and the opt-in T3 Bash hook (`prepareT3Hook`, `claudeModServesThread`) stands
aside in a thread whose tag the mod set. Not seen yet in a real T3: how T3
draws a plugin-started turn. A review decision after T3 released the Claude is
restored by the Claude session id, which T3 resumes under the same thread.

Tests: `session-kind.test.ts` (the thread rule against core's for every id
form, the allow/deny table, the identity against the shim's, the claim folder
against the Inbox's, the feature table, the panel hosts and which one draws
its own plan card), `register-vscode.test.ts` (the real
registered hooks on a fake `$`: every panel host and a T3 thread register both tools,
poll as their session or thread and deliver once; each refusal is held and
goes in once after the person's prompt; the mod's plan review opens in VS Code,
and in Orca it does not, while Orca's code review
stays the mod's; every process with Orca's entrypoint and a T3 thread leave a marked
`PLANNOTATOR_PLAN_REVIEW=0` in their environment and no other session does,
the person's own value is never overwritten, and a terminal or panel
session that inherited another session's marked `0` reviews plans and
clears it; the real classic plan hook, run as a process in the environment
the mod left, exits 0 with no decision for Orca and a T3 thread, opens a review in another
session's hook with that environment, and opens one for the VS Code panel;
`mod-session-env.test.ts` (the CLI drops the marked `0` and keeps it for its
own session's hook only); the `sdk` origin pulls the lease, a
task notification does not; each headless session gets `plannotator_inbox`
alone, filed as its session, without the wake mark, no poll, the classic
flows; an Ask AI child and the knob off stay inert; a thread under an
inherited `claude-code:` tag files as the thread; a run without the `t3-code`
tools never takes the lease while the thread delivers once; tools that never
show leave no lease and no poll, and are asked again every 30 s; a first send
before the tools waits for them and goes marked; late tools, a confirmation
after the 3 minutes (by a touch or the slow ask), a server behind ToolSearch,
a restart, a `session.end` and two live processes each deliver once; an
engine without `$.tool.list` runs as before; a hung list holds nothing; the
panel and the headless sessions never ask for the tool list),
`packages/server/inbox-t3-wake.test.ts` (one owner per reply) and engine-harness
cases in `apps/hook/tests/register.test.ts`.

**A prompt waiting in the terminal (Inbox).** `TerminalPrompts`
(`terminal-prompts.ts`) learns when the person must answer where the session
runs only from hooks the mod has anyway, and never changes an answer: no
wildcard hook and no hook on another tool's permission (the guard test in
`register.test.ts` allows no glob, wildcard or negation at all, #4752). A
question: the `tool.call` hook sees an `AskUserQuestion` call (its dialog is
inside the call) until the call settles, on every engine. A permission: Bash
only, where the Bash-matched `tool.check` hook reads a verdict of `ask`, until
the mod hears of that call's `tool.run` or the call settles. It is told only in
a process that has seen `tool.run` fire, which is Claude Code 2.1.326+ with the
companion plugin `plannotator-run`, which reports each run it hears through
`$.plannotatorRun.open` (`onToolRan`), and not where a guard sends `tool.run`
past the user tier. Without the companion the mod hears no `tool.run` on any
engine, 2.1.326-2.1.328 included, so no permission is told there (an accepted
cost, "One hearer at `tool.run`" below). Elsewhere an approved call's run is
unseen and would read as "asking" for its whole run, so no permission is told
there at all. Another tool's permission prompt is never seen, so never told. A
prompt also ends at that loop's next `turn.step` or at the turn's end. An `ask`
is told only once it has held 1.5 s (`TERMINAL_PROMPT_SETTLE_MS`), so auto mode
or a hook that answers at once never flashes (whether auto mode's classifier can
take longer after an `ask` is not yet checked live). Never noted: a Bash command
the mod takes over (`answeredByUs`). The InboxLink's `blocked` option sends
`blocked: { kind }` in a `state` event on change and on every poll, with
`blocked_at` (when its word last changed), after the registry check (nothing
while no Inbox has run). Only the kind leaves the session. With the knob off the
mod registers nothing and none of this runs. The Inbox side: "Status marks for
every agent" in
[inbox-notifications-and-agents.md](inbox-notifications-and-agents.md). Tests:
`terminal-prompts.test.ts`, the guard in `register.test.ts`, and the engine
matrix's case in `tests/register.test.ts`.

**Files.** `register.ts` holds every `$` call (`claude plugin validate` follows
`$` only through top-level functions and inline hooks) and builds a `Host` of
closures; `controller.ts` (`PlannotatorMod`) is the per-session state machine;
`launch.ts` (detached launcher, launch-directory layout, command table, copy),
`delivery.ts` (turn vs log, 12 KB inline limit), `plan.ts` (ExitPlanMode
decisions and deny copy), `turns.ts` and `bridge.ts` (Ask this session),
`shell-words.ts` (argument splitting), `tool.ts` (the `plannotator` tool contract, a copy of `packages/shared/plannotator-tool.ts`), `take-over.ts` (agent-run Bash `plannotator` commands answered through the tool), `inbox.ts` and `inbox-contract.ts` (the Plannotator Inbox connection, below; the contract a copy of `packages/shared/inbox/connection.ts`), `shell.ts` (the shell the scripts run in, below) and `paths.ts` (absolute paths, Windows' included). The mod is self-contained: a plugin
installed from the marketplace is only `apps/hook/`, and a hooks module may
import only its own files.

**The shell.** `$.process.run` runs an argv with no shell, so each file
operation the engine has no call for (the `mkdir` claims, `rm`, the debug log's
append, `kill`, the detached launch) is a short script. Every argv builder
names its script (`ShellScriptId`) and gives its POSIX text, and `shellArgv`
turns that into the argv of the shell `resolveShell` picked at `session.start`:
`/bin/sh` on macOS and Linux. Windows has no `/bin/sh`: there it is Git Bash
where it is installed (`git-bash.ts`), else Windows PowerShell 5.1
(`powershell.ts`), which every Windows 10 and 11 has. `PLANNOTATOR_MOD_SHELL`
(`sh` or `powershell`) holds Windows to one of the two; `sh` without Git Bash
leaves the mod inert. Before using a Windows shell, `pickShell` runs one probe
script in it; a shell that fails (PowerShell under Constrained Language Mode, or
a security product that blocks a hidden `-EncodedCommand` run) gives way to the
next, and none leaves the mod off. The first process on a session records its
shell in `claude-code-mod/<session>/shell`, and every later process on that
session uses it over its own `PLANNOTATOR_MOD_SHELL`: the two shells claim a
decision differently and record different pids, so one session never mixes
them. macOS and Linux skip the probe and the pin. Git Bash is the standard name of the bash that ships with
Git for Windows, and Claude Code uses the same name and the same bash for its
own shell commands. The mod finds it through `CLAUDE_CODE_GIT_BASH_PATH`
(Claude Code's setting), then next to a `git.exe` on `PATH`, then under
`%PROGRAMFILES%` and `%LOCALAPPDATA%\Programs`, and finds PowerShell under
`%SYSTEMROOT%` or `%WINDIR%`; no drive or folder is fixed. Git Bash runs the
POSIX scripts as they are except where MSYS reports something differently: its `ps` has no `-o`, so
the stop check reads the pid's command line from `/proc`, and `pwd` prints
`/c/…`, so the scripts that print a folder use `pwd -W`. In PowerShell each
script has a twin with the same arguments, output and exit codes; it travels as
`-EncodedCommand` with each argument written in as base64 (PowerShell also ends
a string at `‘ ’ ‚ ‛`, so escaping `'` would not be enough), prints lines ending in `\n` alone, and reads stdin as bytes (with no console a
process decodes stdin in the system code page). Its launch hands the CLI to a
hidden watcher process that writes the CLI's (Windows) pid and exit code; the
watcher looks a bare CLI name up as an `.exe` on `PATH` only, since
`Process.Start` would search the session's folder first and run a
`plannotator.exe` committed to a repository. Its transcript peek prints no file id (NTFS's needs a compiled call per read).
Each bash call takes about 15 ms and each PowerShell call about 200 ms. The variables `resolveShell` reads are read in `register.ts`
(`shellEnvOf`), each named as a literal: Claude Code refuses to load a hooks
module whose `$.env.get` takes anything else (`env-get-literal.test.ts`).
Every check for an absolute path goes through `isAbsolutePath`, since Claude
Code gives a Windows session its folders as `C:\…`, and the home folder is
`USERPROFILE` on Windows (as the CLI's `homedir()` reads it), else `HOME`. Off
Windows a review's target and name keep a backslash as an ordinary character
in a file name. The
`claude-code-mod-windows` job of `windows.yml` runs the mod's Windows tests
(paths, Git Bash, the shell pick, every PowerShell twin, the compaction hook).

**Detached launch.** `$.process.run` is one-shot (10 minutes at most) and a hook
has a 10 s budget of its own time, so the mod runs a tiny `/bin/sh` wrapper
(`LAUNCH_SCRIPT`) that starts `plannotator <subcommand> <args>` in the
background with stdin/stdout/stderr on files and returns in milliseconds. The
launch directory is `${PLANNOTATOR_DATA_DIR or ~/.plannotator}/claude-code-mod/<session id>/<launch id>/`:
`stdin`, `ready` (`PLANNOTATOR_READY_FILE`), `result.json`
(`PLANNOTATOR_HOST_RESULT_FILE`), `stdout`, `stderr`, `pid`, `exit` (written
after the CLI exits), `revision.json` + `.ack` (plan revisions),
`messages.json` (`PLANNOTATOR_HOST_MESSAGES_FILE`, `last`'s picker list),
`watcher.json` and `settled/by` (see "Two processes on one session" below) and
`feedback.md` (oversized feedback). Waiting inside a hook (for the ready file, a
revision ack) happens in a `$.process.run` shell loop (`waitForAny`), never a
`$.clock` wait, which would spend the hook's budget and let the engine run the
call on without the mod. Once a review is open, a 1 s `$.clock.every` timer
(the mod has no listener) reads `result.json`, notices an `exit` with no result
("the review server stopped … your draft is saved"), and every 15 s checks the
pid with `kill -0`. Open launches and a pending plan approval persist in
`$.store` and reattach on `session.start` for the same session id
(`--resume`, `--continue`, a restart; on 2.1.290 `--continue` keeps the session
id). The fork paths do NOT reattach: `--fork-session` and `/clear` start a new
session id, so the reviews stay with the old id and come back only when that
session is resumed (re-adopting them across a fork is a follow-up).
`session.start` does not fire for
`/clear` or an in-process resume (the process goes on under another session
id), so `session.end` disposes the instance (timer and bridges stop; nothing is
delivered into the next session) and the next hook that needs the mod makes a
new one for the current id, restoring that session's open reviews. Only an end
of the session the instance serves disposes it (`disposesOnSessionEnd`,
`self-heal.ts`): no `agentId`, and a `sessionId` that is the instance's, the
one the process is in now (an instance still serving an older id is stale), or
none (an older engine). The event decides first, so the dispose (the lease
release, the hand-off writes) goes out inside the hook's time bound; the
process's id is asked only when the event names another session. `/clear`
(whose `session.end` names the id it leaves) and a quit still dispose. The
rule is defensive: on 2.1.318 `session.end` names this session and carries no
`agentId`. Seen live: an Inbox reply to an idle session did not go in until the
person typed, and a disposed instance is one way that happens (nothing polls
the Inbox). As a safety net, a 30 s `$.clock.every` (`MOD_HEAL_EVERY_MS`),
armed at the first `session.start` the mod runs in (after the commands and
the tool, never holding them), makes a missing or disposed instance again
(through `currentMod`, so never two; one disposed by this session's own
`session.end` is left for one whole period, since `/clear` moves the id just
after it). That instance is `healed`: its Inbox link starts without a touch,
so a live lease another process holds stands. A live instance's Inbox tick
that stopped firing (the engine ends an interval at a refused period) is
armed again at the next look, 30 to 60 s after it stopped
(`InboxLink.ensureTicking`). The self-heal's own timer, silent for two
periods, is armed again at the next `turn.complete` (one timer, the old one
cancelled). With `PLANNOTATOR_MOD_DEBUG=1` each `session.end` logs its
`sessionId`, `agentId`, reason and whether it disposed, a rebuild or re-arm
logs a `self-heal:` line, and each reason a waiting reply is not submitted
(`inbox: not delivering <id>: <reason>`, at most once a minute per reason)
is logged. For a conversation that goes on under a new session id (#4208),
each instance a module makes logs the session it serves now and the one
before (`inbox: this module serves session …`; every line carries its
module's tag and its process's pid, so a reloaded module, a second process
on one conversation and one process moving between its ids read apart), each
item handed to the link names the session it polled as, and each
`continued-in` look logs what it found, how many folders and bytes it read,
whether it left files for the next look, and which calls failed with which
exit code (ids, counts and exit codes, never a path). The launch
directory is created owner-only (`umask 077`, `chmod 700`) before `stdin` is
written; once a decision is delivered its files are removed (`cleanupArgv`),
except `feedback.md`, which Claude reads afterwards. A launch whose server
crashed keeps its directory (its `stderr` explains why). Servers outlive the
terminal on purpose: the wrapper ignores SIGHUP and starts the CLI under
`nohup` (a closing terminal otherwise took the server with it), so closing the
terminal does not lose a review; verified live, `claude --continue` reattached
and delivered it. On Linux, a systemd unit that is stopped kills every process
in it, and T3 Code stops each thread's scope
(`app-t3code.slice/…/t3code-claude-<id>.scope`) minutes after a turn. So when
the wrapper runs in some unit other than a login session (an agent host's
scope, a user service, a desktop app's or terminal's scope), it starts the CLI
and its exit waiter in a scope of their own with
`systemd-run --user --scope`, and in a session of their own (`setsid`, when
installed), because T3 Code also kills its Claude's whole process group
(`kill -KILL 0`) when it stops the thread. It reads that from `/proc/self/cgroup`: a
`0::` or `name=systemd` line ending in `session-*.scope` (SSH, a console, and
screen or tmux started there), a file that cannot be read, or no systemd-run
keeps the plain launch exactly as before. The reason: a server in a login
session survives logout (with the distribution default
`KillUserProcesses=no`), while a scope in the user manager is stopped with
it, about 10 s after the user's last session ends, unless lingering is on
(`loginctl enable-linger`). If systemd-run cannot start the scope, the wrapper
falls back to the plain launch; `scope-started` in the launch directory stops
a CLI that already started from being launched a second time. The launch
directory and the CLI's words reach the scope in `PLANNOTATOR_SCOPE_ARG_<n>`
variables, never on systemd-run's command line, because systemd-run 254 and
later expands `$NAME`, `${NAME}` and `$$` there. macOS, Git Bash and
PowerShell never take this path. The plain launch (macOS, Linux without
systemd, a login session, a systemd-run that failed) also starts the CLI and
its exit waiter in a session of their own (`PLAIN_WORKER`), so a killed agent
process group (T3 Code on a Mac) does not take the review along:
`setsid --wait` when `setsid --wait true` works, else perl's `POSIX::setsid`
(every macOS has `/usr/bin/perl`; the probe adds about 8 ms, inside the
background subshell), else exactly as before. Either replaces the wrapper's
subshell in place, so the pid file, the `exit` file and the stop script work
as before; the words go through `"$@"` and perl's `exec { $ARGV[0] } @ARGV`,
never a shell. Git Bash (`uname` `MINGW*`/`MSYS*`/`CYGWIN*`) keeps the old
launch. Tests: `launch-systemd.test.ts`. They do not
outlive the session for long: every lease
write names the Claude Code process (`pid`, asked once per instance through
the `host-pid` script, `$PPID` / the PowerShell parent; recorded only when two
runs agree and it is over 1; Git Bash records none), and a code review whose
lease stamp has not moved for 2 minutes of the CLI's own clock while that pid
no longer runs tells its page that nobody can take a Send, and once no tab has
had it open for 2 more minutes ends by itself, keeping its draft and writing no result (exit 3:
the mod then logs "The review of <subject> ended while no Claude Code session
was open for it. Your comments are saved as a draft; open a review of the same
changes to get them back." when the session is resumed). An idle or compacting
session never loses its review: its process still runs. The launch timer is
re-armed when it went silent for 10 s (`ensureLaunchTicking`, from every hook
through `currentMod` and from the 30 s self-heal look). A review open across
`/clear` or an in-process `/resume` stays with the conversation that asked for
it: its lease is released but names a process that still runs, so it is not
ended, and its decision waits for that conversation to be resumed. A decision
written before an end is delivered on resume as before.
Tests: `apps/hook/hooks/mod/review-agent-gone.test.ts`. See "When the agent
that asked for a review is gone" in `code-review.md`.

*Two processes on one session.* `claude --continue` while the first process
still runs gives two Claude Code processes the same session id, and both
reattach the same launches. One of them watches each launch: `watcher.json` in
the launch directory is a lease (`{ owner, at, touchedAt }`, the owner a random
id per mod instance) renewed every 5 s. The process the person works in wins
it: restoring a launch, a prompt typed in that process (origin `composer`), a
slash command, Claude's `plannotator` tool and ExitPlanMode all touch that
process's launches and take the lease at once; a live holder keeps it against
an older or equal touch, and anyone takes it once it is 20 s old
(`LEASE_STALE_MS`: the holder exited, slept or hung). A disposed instance
(`session.end`) releases it at once. Only the watcher runs the bridge (so the
two never supersede each other) and delivers, re-reading the lease right
before it settles, so a decision follows the person within a tick. Plan
approvals live in `$.store` and every ExitPlanMode re-reads them, so an
approval received (or already used) by the other process is honored once;
ExitPlanMode and the tool also adopt this session's launches the other process
started, so a revision goes into the open review instead of opening a new one.
Delivery is claimed once per launch, whichever file settles it (`result.json`,
`exit` with an older CLI's stdout, or a dead `pid`): `claimArgv` makes the
launch's `settled/` directory (mkdir has exactly one winner) and writes the
claimant's id to `settled/by`, so a claimant whose process call timed out wins
again on the next tick, while every other process loses. A process that loses,
or finds a `settled/` claim naming someone else or the launch's `stdin` gone
(cleaned up after the other delivered), forgets the launch quietly, so its
status line no longer says "waiting for you". A per-launch in-flight flag keeps
the 1 s timer, which never waits for a slow check, from checking one launch
twice at once. Residual window: an approval's `$.prompt.submit` resolves only once Claude
is idle (feedback joins the running turn, see "Feedback while Claude works"), so a claimed decision can wait for the whole of Claude's current turn,
and a process that quits or dies in that time takes the delivery with it
(nobody else delivers a claimed launch: the claimant may still be waiting to
deliver it, so a second delivery could never be ruled out). It is not lost
silently: the claimant keeps the launch's record in the store and renews its
lease while it waits, writes `settled/delivered` once `$.prompt.submit`
returns, and releases the lease at `session.end`. A restore of the session
(and any process that watched the launch and saw the claim) checks a claimed,
undelivered launch whose decision is still on disk: while its claimant's lease
is fresh it waits; once the lease is released or 60 s stale
(`UNDELIVERED_AFTER_MS`) it logs once, with a toast, "A decision for <subject>
arrived but wasn't delivered — it's saved in <dir>/result.json" (`stdout` for an
older CLI) and writes `settled/reported`, so it is said once.
`cleanupArgv` removes `stdin` first and keeps `settled/` while `feedback.md`
keeps the directory, so a claim made after cleanup started loses.
`persist` keeps this session's records it does not know (the other process
launched them) unless it settled them. After restore, off the session-start
path (5 s cap), the stored launch records older than a minute are pruned
(`pruneArgv`): any cleaned up (no `stdin`) or settled for good (`settled/`
marked delivered or reported, or with no decision on disk; a claimed,
undelivered decision stays for its session to report); for other
sessions, any whose server died without a decision (`kill -0` fails, no
`result.json`, no `exit`); and for other sessions older than 14 days
(`LAUNCH_EXPIRED_MS`, a session nobody resumed), any whose server is gone, decision
or not. A live server always keeps its record; this session's dead servers are
left to the timer, which reports them. The store is read again before the
write, so a record another process added meanwhile is kept.
The debug log (`PLANNOTATOR_MOD_DEBUG=1`) is appended (`debugAppendArgv`,
O_APPEND) with a tag on every line (`[<per-module-load hex> pid <pid>]`;
the pid is the shell's parent, asked twice as for the launch lease, `?` when
unknown), because rewriting the whole
file from each process's own buffer clobbered the other's lines and left NUL
bytes. Past 1 MiB it is rotated to `debug.log.1` under a lock
(`debug.log.rotating`, mkdir; one older than a minute is a dead writer's) with
the size checked again inside it, so two writers never rotate twice and move a
fresh log over the old one.

**Host result file (`PLANNOTATOR_HOST_RESULT_FILE`).** New CLI side channel
(`apps/hook/server/host-result.ts`), taken from the env at startup and scrubbed
like the bridge token: when a review, annotate, annotate-last or
`claude-mod-plan` session settles, the CLI writes ONE JSON record there
atomically (temp + rename): `{ v: 1, surface, decision, message, noop,
annotationCount?, platform?, withNotes?, approvedPlan?, permissionMode?,
documents?, target? }` (`documents`: a review of several files names each file with its
comment count, in review order).

**Decision targets.** Every decision a host delivers names its FULL target, as
the server that took the decision resolved it, never the words the agent typed
(a real report: a bare approval headed only `QUESTIONS.md` was acted on as an
earlier decision about a different `QUESTIONS.md`). The CLI writes `target`
(absolute file or folder path, URL, a bundle's files in order, the reviewed
directory, patch file or PR URL, the plan file; none for annotate-last) into
the host result record, the ready line (`ServerReadyMetadata.target`, set once
per process by `setServerReadyTarget`), the `--json` annotate record and the
`opencode-review` record (additive), and the `sessions/` registry
(`apps/hook/server/decision-target.ts`). Hosts put it on the line after the
heading (`plannotatorDecisionHeading(subject, id, outcome, target)` →
`Target: <path>` / `Targets:` + `- <path>` lines; `plannotatorTargetLines`), and
the tool's opened text carries the same line. The mod stores the target on its
`LaunchRecord` (from the ready line, else its own resolution of the words
against the session directory, for a CLI older than the field), names the
record's target when there is one, and logs a line when the two differ. Pi sets
it from its in-process resolution; the OpenCode bridge reads the ready line and
the JSON records, and uses the CLI's resolved path in its `File:` line too.
Same-named open reviews are told apart in headings, status and toasts by
`plannotatorDistinctSubjects` (shortest distinct path tail:
`releases-2026-10-04/QUESTIONS.md`). Plain CLI stdout ("The user approved.")
is unchanged; the strict-gate record carries `target` like the `--json` record. A code review's target is taken at DECISION time,
not at launch: both review servers put `target` on the decision (the active PR's URL after an
in-place `/api/pr-switch`, the workspace root, or the working tree the active diff reads), and the
CLI record, the `opencode-review` record and Pi use it (a static patch keeps the patch file the CLI
named); a decision about a different PR than the launch opened is headed with that PR
(`plannotatorDecisionSubject`). The mod's own fallback for an older CLI never guesses: only a URL or
PR URL, an absolute path, or a review with no words (the session directory) counts; a bare or
relative name, or review prose, gets no Target line rather than a confidently wrong one.
`message` is composed from the configured prompts exactly as other hosts do
(review: the CLI's own output; annotate: the file/message feedback and
approved-with-notes prompts OpenCode and Pi use; plan: `composePlanDeniedMessage`
/ the approved prompts), so the mod never re-implements prompts. Stdout is
unchanged for every caller. `noop` marks what never starts a turn: Done with
nothing to send, review LGTM, Close, a truly empty review submit (no feedback
text and no annotations), and a review posted straight to the PR platform
(`platform: true`, logged plus a `$.prompt.suggest` to address the comments).
A gated launch (`deliverApproval`: the tool's or a taken-over command's
`gate: true`, annotate or review) still delivers a `noop` approval; a review
LGTM record's `message` is the configured approved prompt for that (a CLI
before #1907 wrote `""`, and the turn is then the heading alone). `plannotator
review --gate` is accepted by the shared `parseReviewArgs` (`gate: true`) and
changes nothing in the CLI, whose approval is printed anyway.
**The platform post is marked explicitly, never inferred from zero
annotations:** the review editor puts only code comments in `annotations`, while
PR description comments, PR comment notes and VS Code editor comments reach
the agent in the feedback markdown, so a review made only of those has an empty
`annotations` and is ordinary feedback (delivered, `noop: false`,
`annotationCount: 0`, and given the request-changes suffix). The platform path's
status post sends `platform: true` in its `/api/feedback` body; both review
servers carry it onto the decision only when it is boolean `true`, and every
consumer decides on that flag: `reviewHostResult` (noop + `platform`),
`buildReviewOutput` (CLI stdout and `--json`, which Amp reads; the status line
gets no suffix), OpenCode's embedded `/plannotator-review`, the OpenCode CLI
bridge (`opencode-review` always emits `platform` as a boolean; a missing field
means an older CLI and falls back to the old `isPRMode` rule), Pi
(`classifyReviewOutcome`, `apps/pi-extension/review-outcome.ts`; the event API's
`code-review` result carries the same field). Client and server ship together
in each binary and package, so the flag is always present where it is needed.
The mod's `legacyResult` (an older CLI's stdout) never inferred the platform
post; there a status line arrives as a feedback turn, as before. The feedback
archive does not classify the platform post either: its decision comes from
`approved` and whether the body has content. Introduced in 0.28.0, where zero
annotations read as the platform post and the mod sent nothing (fixed 0.28.4;
the mod also guards records from those CLIs, see "Version skew").
An annotate Done with nothing to send still posts the legacy
zero-state sentence ("User reviewed the document and has no feedback.") as
`feedback`, because plain stdout, `--json` and the OpenCode/Pi consumers print
or deliver those bytes; the editor additionally marks that body
`nothingToSend: true`, which both annotate servers carry onto the decision only
alongside empty `annotations`/`codeAnnotations` (`isNothingToSendFeedbackBody`,
`packages/shared/annotate-decision.ts`), and `annotateHostResult` turns it into
a `noop` record. Every plugin host that turns a decision into an agent message
skips it the same way: Pi's
`classifyAnnotateOutcome` reads it as "Annotation closed (no feedback).", the
OpenCode embedded handlers (`commands.ts`) send no prompt (on OpenCode 1 the
command's own message still runs its one empty turn, the known OC1 limit; no
second turn is added), and the OpenCode CLI bridge (OpenCode 1 CLI runtime and
OpenCode 2 native commands) reads the additive `nothingToSend: true` the CLI
adds to its `--json` / `opencode-annotate-last` record in that case only, as do
the Amp plugin (`formatAnnotationFeedback`) and the Droid plugin
(`emitAnnotateDecision`), which also read `annotate --json`. Skill-run hosts
(the classic Claude Code skill, Codex, Gemini, Copilot, Vibe, Kiro) still hand
the model the plain-stdout sentence, which is the unchanged stdout contract. The
feedback archive still records a bare Done as `feedback` with the sentence.
Multi-message annotate-last merges SSE external (agent / WebMCP) comments into
the current message's entry (`mergeExternalsIntoMessageEntries`), so they reach
the exported feedback, the submit body and the nothing-to-send check. The mod's `legacyResult` recognizes the two zero-state
sentences printed by a CLI older than the result file (#1701). The submit
body's `annotations` carries every document's comments (folder sessions,
linked documents, every message in multi-message annotate-last;
`collectSubmittedAnnotations` in `packages/editor/feedbackDocuments.ts`), so
`annotationCount` matches the feedback text.

**Version skew.** Claude Code first: the mod loads on **Claude Code 2.1.287 or
later**, the first with hooks modules. What each range gets:
- Before 2.1.287: no hooks modules ("Inert without mods"): the classic
  PermissionRequest hook, the `/plannotator-*` skills (the installer puts them
  in the user's skills folder, not the plugin) and the CLI. No `plannotator`
  tool, no `plannotator_inbox` tool, no Inbox reply wake.
- 2.1.287-2.1.325: the whole mod. These engines have no `tool.run` and refuse a
  module that names it, so the mod names none; the companion plugin
  `plannotator-run`, if installed, is refused alone ("hooks module did not
  load: ... "tool.run" is not an event"; a debug-log line, or a dim transcript
  line where the plugin folder hot-reloads) and the mod is unaffected. The
  installers never install it there (they read `claude --version`).
- 2.1.326 and later: the whole mod, but behind the guard (Team and Enterprise
  logins, managed settings) a held `plannotator` call or taken-over Bash
  command opens only with the companion installed; without it the call reaches
  "no hook answered this call" (the tool) or runs as written (Bash), and the
  Inbox's Agents list never shows "waiting on a permission". Where no guard
  holds calls the companion changes nothing but that Agents-list signal. On
  2.1.326-2.1.328 the mod itself once opened held calls through a `tool.*`
  glob; #4752 removed it ("One hearer at `tool.run`").

The two plugins have no `dependencies` link: on 2.1.287 a `plugin update` that
adds a dependency does not install it and marks the main plugin "failed to
load".

**The companion is installed silently** (owner: no friction, no extra step for
users): no README, site page, `--help`, installer line or Inbox text names it,
and every user-facing floor says 2.1.287, as 0.29.8 did. Three points add it,
each only on Claude Code 2.1.326 or later, only next to a user-scope
`plannotator@plannotator` the person has not disabled, unless the person
removed it (below), and each prints nothing about it. All three read Claude
Code's version the same way: the first line of `claude --version` that reads
`<x.y.z> (Claude Code)` (a wrapper may print its own line first); no such line
(a bare x.y.z, another program) is unknown and adds nothing.

The companion is installed once per Claude Code config folder, so "the person
removed it" is kept per folder: the shared marker `claude-run-companion.json`
(data dir) holds `companionSeenIn`, one entry per folder's real path (lower
case on Windows), `{"seen":true,"mainInstalledAt":"…"}` with the main plugin's
registry `installedAt` when the companion was installed or found there.
Removed means: this folder has an entry, its `mainInstalledAt` is the main
plugin's `installedAt` now, and the companion is absent. Anything else (no entry
for the folder, such as a second `CLAUDE_CONFIG_DIR` profile or a restored data
dir; the main plugin uninstalled and installed again, which gives a new
`installedAt` while `plugin update` keeps it, seen on 2.1.287 and 2.1.330; an
older marker's single `companionSeen` flag; an unreadable marker) means never
installed there, so it is installed.
1. The installers (`install.sh` `update_claude_plugin_if_installed`,
   `install.ps1`, `install.cmd`): after the main plugin's update and before
   its result line, `claude --version` (its own 20 s limit) then `claude
   plugin install plannotator-run@plannotator --scope user`, or `plugin
   update` when it is there (its own 60 s limit; a time-out prints nothing);
   below 2.1.326 or an unknown version nothing (`environment.md`,
   `PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE`). Nothing either when Claude Code's
   user `settings.json` has `enabledPlugins["plannotator@plannotator"]: false`
   (what `claude plugin disable` writes; only under `enabledPlugins`). They
   apply the marker rule above; an install that succeeds, or a companion found
   there, writes this folder's entry and keeps the others.
2. The Inbox's Update, which runs the same installer.
3. The daily self-install (`packages/server/claude-run-companion.ts`), from the
   CLI on each session it registers and from the Inbox's Claude Code version
   read (only with the Claude Code plugin enabled): at most once a day per data
   dir. The day is claimed with an exclusive create (two processes starting
   together run it once) and spent before anything runs, so a failure is tried
   the next day, never in a loop; an install cut short is retried the next day,
   which lists first. Never awaited, one `update.log` line. The CLI starts it
   only inside a Claude Code session (`CLAUDECODE`, or the mod's
   `claude-code:` tag), never for Codex, OpenCode, Pi or Gemini sessions, and
   only as a released build (no source or dev run); it runs in a detached
   child of the same binary (the internal `claude-run-companion` subcommand:
   own process group, no stdio, unref'd), so the CLI's `process.exit` neither
   waits for it nor kills it, and nothing reaches the hook's output. `claude`
   runs from the home folder. It runs `--version`, `plugin list --json`, then
   the install (one `plugin marketplace update plannotator` and a second install
   when the install's output says the marketplace does not know the companion:
   not found, not exist, no such or unknown, the installers' pattern). A main
   plugin row with `"enabled": false` (`plugin list --json` on 2.1.287, 2.1.329
   and 2.1.330 after `plugin disable`) is `main-plugin-disabled`: nothing is
   added and the marker is kept. A failure logs one line of why (the output's
   last non-empty line, colour sequences and control characters stripped, at
   most 120 characters) on the same `update.log` line. It applies the marker
   rule above (the folder from `CLAUDE_CONFIG_DIR` or `~/.claude`, `installedAt`
   from `plugin list --json`). A check that finds the main plugin gone forgets
   that folder's entry; `plannotator uninstall` forgets every entry and also
   clears the day spent (`checkedAt`) so an install right after is checked by
   the next session. The marker is written to a temp
   file and renamed. It is off with update checks off, under a test, and with the
   installers' Claude Code plugin opt-outs. Seen run locally on 2.1.329 and 2.1.330 (macOS arm64; a
   marketplace from a worktree): installed, `plugin list` showed both enabled,
   and a second run ran nothing; on 2.1.287 and 2.1.325 only `--version` ran.
A plugin installed while a session runs loads at Claude Code's next start.
`plannotator uninstall` removes it with the main plugin (`uninstall.ts`, an
optional user-scope step: a failure is a warning, older installs never had it);
the installers have no uninstall of their own. Nothing else ever uninstalls it.
The `plannotator-run` entry in `.claude-plugin/marketplace.json` must stay while
installs exist (removed or renamed, installed users get "Plugin plannotator-run
not found in marketplace plannotator" and a failing update;
`tests/claude-code-plugins.test.ts` guards it); `plannotator uninstall` is how
it is retired.

Who can still be without it, and sees what 0.29.8 shows on 2.1.329+ (on 2.1.326+
behind the guard, the tool's "no hook answered", a Bash takeover running as
written; no "waiting on a permission" on the Agents list): a project- or local-scope-only install; an organisation plugin
allowlist that refuses `plannotator-run`; OpenPackage installs and `claude
--plugin-dir` (no marketplace record); the installers' Claude Code plugin
opt-outs, or a `--version` pin together with update checks off; no `claude`
found; someone who removed or disabled it, or disabled the main plugin (a
person opts out by removing or disabling it, and it stays out: a removal is
remembered per config folder, until the main plugin is installed again, by the
marker the installers and the daily check share, and
neither ever enables a disabled plugin); someone whose
Plannotator binary has not updated since this release, or who never runs a
CLI session inside Claude Code nor the Inbox; and, until it restarts, the
session already running when it was added.

**Reload safety (`run-live.ts`).** A reload (`/reload-plugins`, the mod's
auto reload after an update) replaces the module and keeps `$.store`; whether
the engine runs `engine.create` again is not known (the test kit cannot drive a
reload). So each module load writes a fresh token into the process's own
environment (`PLANNOTATOR_RUN_LOAD`, through `$.env`) each time it makes a
session's instance: `session.start` (raised again after a reload), `/clear`,
an in-process `/resume`, a fork. Only a newer load in the same process can
replace it, so a replaced module's `$.plannotatorRun.open` finds another
token and opens nothing (the companion passes the call on). The live module
always opens: after `/clear`, a resume or a fork (same process, same token),
and when a second process opens the same session (`claude --resume` or `-c`
in another terminal, the Inbox's start again): each process has its own
environment and serves the calls it hears (a call id belongs to one process).
A mark it could not write, cannot read, or never wrote (inherited from a
parent Claude Code) never makes it refuse; it stands down only when it knows
it was replaced. A call opened at `tool.run` is noted in `$.store` by
`tool_use_id`, so a later load never opens it again (a store error counts as
not taken). That the environment reads back across a reload is the repo's
understanding (the session tag above relies on it), not seen in a real
engine; if it did not, every load would open, and the once-only gates still
keep a call from opening twice. The action `{ e, sessionId }` is a contract
between the two plugins, which update separately: keep it compatible both
ways.

**Below the mod's floor (2.1.287).** Settings → Agents in the Inbox says so (Claude Code "Not connected", the version and the floor as the
reason) only when all of these hold: Plannotator's plugin is enabled and the
mod on; no Claude Code session has polled this Inbox since it started (live
or not: a session that slept or ended still counts, since a mod that polled
proves Claude Code is new enough; the table is in memory, so a fresh start
forgets); and the `claude` that New thread would start (the Inbox's PATH,
then the last login shell's PATH, then `~/.local/bin` and `~/.claude/local`:
launch's plain env) answers `--version` with a line `X.Y.Z… (Claude Code)`
below the floor. Anything else (no `claude`, a timeout, a failure, a line
without ` (Claude Code)`) keeps "Connected". The `--version` answer is asked
once per read and kept a minute whatever it was, so a `claude` that hangs
costs one 5 s wait a minute, not one per read; an updated binary is asked at
once. It is asked by every read of the agents (`GET /api/inbox/agents`: each
window load reads it, Settings → Agents again while open), by each start's
automatic note pass (not with `PLANNOTATOR_INBOX_NOTES=0`), after a connecting
run, and when code review only is turned off; an e2e spec whose Inbox
has the plugin enabled therefore needs `PLANNOTATOR_TEST_SANDBOX` and a PATH
of its own (`tests/e2e/agent-cli-stubs.ts`). The automatic note in `CLAUDE.md` follows the same rule: for a Claude
Code judged too old it is not written and not marked asked, so it is written
by the next pass that finds it new enough: a later start, or a connecting run
(where a session that polled since the start counts). Rule in `packages/server/inbox-claude-code-floor.ts` and
`claudeCodeTooOld` in `inbox-agents.ts`; `CLAUDE_CODE_MOD_MIN_VERSION` in
`packages/core/inbox-types.ts` is the one copy of the floor in code; see
`/api/inbox/agents` in `server-and-storage.md`. The same signal opens the
Inbox window's one-time "Update Claude Code to use the Inbox" dialog, once
ever per computer, but only after the Inbox has run 3 minutes with no Claude
Code poll (longer than the bridge's 60 s backoff cap, `BRIDGE_RETRY_MS.max`, so
sessions reconnecting after an update or restart count) ("The \"Update Claude
Code\" alert" in `inbox-window.md`). New thread uses the same
floor on its own signal, the `claude` a Start would run: below it, with the
plugin, the mod and its Inbox tool on, Claude Code is offered with Start held
and the note says why, whether or not another Claude Code has polled
(`inbox-launch.md`, "Claude Code too old for the mod: Start held"; the held
note names 2.1.314, launch's own floor, since that is what makes Start work).
With the floor at 2.1.287 these three fire only where there are no hooks
modules at all. The CI engine harness runs the mod's suite on every engine
from 2.1.287 ("Behind Claude Code's guard"), not the classic hook and skills.
Do not add an `engines` range to the manifest: it is honoured only from 2.1.323
and it breaks the manifest on Claude Code 2.0.15-2.1.75.

The CLI: the plugin installs from the repo's main branch and the
binary updates separately, so with the mod on by default it routinely runs
against an older CLI. Verified by running the real mod controller against the
released 0.27.25 and 0.27.10 binaries as processes:
- ExitPlanMode: an old CLI has no `claude-mod-plan` (0.27.11+ prints `Unknown
  command: claude-mod-plan`; older CLIs read the unknown subcommand as the
  classic hook and print `No plan content in hook event`), exit 1 within
  ~0.3 s. The mod recognizes either (`cliLacksModPlan` in `plan.ts`), lets the
  call through to Claude Code's own flow, where the plugin's classic
  PermissionRequest hook runs the familiar blocking review, logs ONE line
  telling the user to update the CLI, removes the launch directory, and sends
  every later ExitPlanMode straight to the classic flow without probing again.
  The flag lives on the mod instance, not in `$.store`, so a restart or
  `--resume` probes once more (and picks up a CLI updated in between). An old
  CLI that refuses only after the hook stopped waiting (15 s) is caught by the
  timer: same fallback, plus a plugin turn asking Claude to call ExitPlanMode
  again, since it was told a review was open. While the hook waits, the timer
  leaves the launch alone (`starting`), so only one of the two reports it. Any
  other startup failure also falls back, with the CLI's error logged. Plan
  review is therefore blocking, not broken.
- Review, annotate, last, the `plannotator` tool and taken-over Bash runs (the
  same launch as the tool): work. The old CLI writes
  the ready file (0.19.24+) and no result record; a decision that exits 0 is
  delivered from its stdout (`legacyResult` in `delivery.ts`), with the default
  review approval prompt read as an LGTM (logged, no turn) and the
  approved-with-notes prompt as "Approved with notes" (a user-customized
  approved prompt cannot be told apart and arrives as feedback). Close and an
  empty Done log only.
- Data dir (#2305): a mod with the stray-folder rule (`resolveDataDir` in
  `launch.ts`) and a CLI from before it can disagree only on a machine where a
  stray `~/.plannotator` sits beside an XDG folder with data (the mod picks the
  XDG folder, the old CLI the stray one). It heals itself on the old CLI's first
  server run: that run writes `sessions/` into the stray folder, which then
  holds data, so the mod picks it too from its next session start.
- Review platform flag (0.28.0 to 0.28.3 CLIs): those CLIs wrote `platform:
  true, noop: true` for ANY request-changes review with zero code annotations,
  so feedback made only of PR description, PR comment or editor comments would
  be logged and never delivered. The mod carries a narrow old-CLI guard
  (`misreadAsPlatformPost` in `delivery.ts`): a review record is treated as the
  real platform post only when its message is one of the editor's status lines
  (`isPlatformStatusLine`: `Pull request|Merge request approved|reviewed on …`
  or `Changes requested on …`, the shapes `statusMessage` in
  `packages/review-editor/App.tsx` builds); any other non-empty `platform`
  record is delivered as review feedback (without the request-changes suffix,
  which those CLIs never added to it). A fixed CLI sets `platform` only on the
  real status post, which always matches, so it never takes this path. If the
  editor's status-line wording changes, update the pattern and its test.
- `last`: the old CLI ignores `PLANNOTATOR_HOST_MESSAGES_FILE` and opens the
  newest message from stdin (no picker), though the command line still says
  "N messages, newest first".
- Ask this session: the old server answers `404` on `/api/ai/bridge/poll`, the
  mod's bridge stops, and Ask AI offers only its providers.
- A CLI before 0.19.24 writes no ready file: commands wait their full 45 s /
  15 s and say "Starting…", and decisions still arrive at exit.
- Inbox reply title (#2464): the title is the Inbox's call, not the mod's. A
  newer Inbox sends `subject: null` on a plain reply in a thread with no name,
  which every mod since the first Inbox connection words `a reply` (its notices
  `(a thread)`); an older Inbox sends the subject, and a newer mod prints it as
  before. Either way the reply is delivered. See "The title on the wake's first
  line" in `inbox-notifications-and-agents.md`.
- The tool's `list` and `close` (contract v2): a CLI without
  `/api/host/status` lists its reviews with `unsent: unknown`. `close` counts as
  closed ONLY a JSON answer with a numeric `unsentAnnotations`
  (`classifyHostCloseAnswer` in `controller.ts`): 0.24–0.28.3 answer a JSON
  `404` and 0.19.24–0.23.x (before the `/api/*` 404 guard, #748) their app page
  with `200 text/html`, and both read as "an older Plannotator", never as
  closed. A CURRENT CLI with host control turned off (remote mode) answers
  `404 { code: "host_control_disabled" }` instead, which the mod never TERMs:
  the close reports that the review runs in remote mode and should be closed
  from the tab. Only for an older CLI does the mod TERM the process
  (`STOP_SCRIPT`), and only if the launch's `result.json` / `exit` is still
  absent and the pid still names a `plannotator` process (`ps -o args=`);
  nothing answering on the port (a stale or reused pid after a reboot) is never
  signalled, and where `ps` cannot verify a pid (missing, as on Debian slim
  without procps, or without `-p`, as BusyBox's) the script signals nothing
  and the close says the review was left running. In every such case the close
  reports failure. After a TERM close, a decision record without `closedBy` (or an
  older CLI's exit 0) is the reviewer's and is delivered as usual. **Remaining
  window:** these CLIs publish a decision only after a 1.5 s post-decision
  sleep and nothing on their HTTP surface says a decision is pending, so a
  decision the reviewer makes in the ~1.5 s before the TERM is lost (and those
  CLIs had already deleted the draft on submit; the feedback archive record
  survives where it is on). A CLI with the endpoint has no such window: its
  close is refused with `409` once the reviewer decided.

**Commands.** `/plannotator-review`, `/plannotator-annotate` and
`/plannotator-last` keep their names (spec open question 7, conservative): when
the user's core skills hold the names (Claude Code refuses
`$.command.register` for a user skill's name), the mod's `command.run` hook
answers the skill's command itself, so the skill's blocking bang line never
runs; a name nobody holds is registered (`immediate: true`). Arguments are split
like the skill's shell line (`splitShellWords`: quotes and backslashes, no
expansion; on Windows a backslash and a single quote are plain characters and
only double quotes group, so `C:\Users\me\O'Brien\plan.md` stays one word, the
same argv under Git Bash and PowerShell) and passed to the same CLI parsers (`review`, `annotate`; `last`
runs `annotate-last --stdin`, see the next paragraph). The command returns
"Opened <subject> in Plannotator · <url>" once the ready file appears (up to
45 s for review, 15 s otherwise), or the CLI's own startup error. Under the mod
the CLI's tolerant annotate handoff (several unresolvable words) is shown to
the user as that error, not handed to Claude.

**`last` and its message picker.** The classic path reads up to 25 recent
assistant messages from the transcript file and shows a picker (newest open by
default). The mod has no transcript file to hand over, so it builds the same
list from `$.session.messages()` (`recentAssistantTexts` in `launch.ts`: newest
first, at most 25, text-less rows skipped, consecutive assistant rows joined as
one response, the way the transcript path groups chunks by message id) and,
when there is more than one, writes `messages.json` `{ v: 1, messages:
[{ messageId, text }] }` and sets `PLANNOTATOR_HOST_MESSAGES_FILE` to it. stdin
still carries the newest text. `$.session.messages()` rows carry no id or
timestamp, so ids are derived from the text (`cc-` + 16 hex of its SHA-256, a
`-n` suffix for repeats), stable as newer messages arrive; there is no
timestamp. The CLI (`apps/hook/server/host-messages.ts`) honors the variable
only with `--stdin`, only for a `messages.json` under the data dir's
`claude-code-mod/`, takes it at startup and scrubs it from the env, and
validates fail-closed (v 1, 1..25 entries, string fields, unique ids, 2 MiB per
message, 8 MiB file); a malformed file is a startup error (exit 1). The mod
(`pickerFile`) budgets the SERIALIZED file, 256 KiB under that cap, because
JSON escaping inflates text (ESC becomes `\u001b`): older messages that do not
fit are left out, and when the newest alone does not fit no file is written
(stdin only). Why a
variable and not a flag: a CLI that predates it ignores the variable and opens
the stdin text exactly as before, while an unknown flag to `annotate-last` is
silently ignored (it would fall through to the transcript lookup) and a changed
`--stdin` payload would be shown as the message. Old mod + new CLI: no
variable, `--stdin` unchanged. With a picker the subject is "Claude's recent
messages" (status line, open text, the plugin turn's first line), since the
feedback may be about an older message; the feedback itself carries an excerpt
of each message it covers. What `$.session.messages()` returns is the engine's
live conversation: after `/rewind` that is the rewound conversation (inferred
from the API docs, not checked live), and after `/compact` only the
post-compaction messages, so the picker can be shorter there than on the
classic path, which falls back to the pre-compaction file.

**The `plannotator` tool (agent-initiated opens).** When the user tells Claude
"open this in plannotator", Claude used to run the CLI through Bash, which
blocks and gives Ask AI a separate AI. The mod registers a real tool instead:
`$.tool.register({ name: "plannotator", description, inputSchema })` at
`session.start`, right after the commands, and only when the mod is on (the
knob not turned off, any session but a headless one ("Every session, interactive or not"), a shell found) and the agent tool
switch is on (on by default here; `PLANNOTATOR_AGENT_TOOL=0` / `{ "agentTool": false }` turn it off; `resolveAgentToolEnabled`
in `hooks/mod/enabled.ts`, read with the mod switch at the first `session.start`
of the process, never re-read); with either switch off, in a headless session (`claude -p`, an SDK app) and
where no shell is found nothing is registered and Claude keeps the CLI through the `plannotator`
skill. With only the agent tool off, the rest of the mod runs: the slash
commands, non-blocking ExitPlanMode, Ask this session, and the Bash take-over
below, which stays because it adds nothing to Claude's context (it changes only
what a `plannotator` command Claude already chose to run does). The engine names it `mcp__plannotator__plannotator`
(the register call returns the full name, which `register.ts` keeps) and serves
it through a loopback MCP server; the mod's `tool.call` hook answers every call
itself (`{ result }` / `{ deny }`), so no other hook or permission prompt runs
for it. Input: `{ action: "annotate" | "review" | "last", target?, gate?
(annotate and review), options?: { base? (review --base), markdown? (annotate
--markdown) } }`, validated strictly (unknown keys, a target or base that would
read as a flag, control characters, a field the action does not take; a `false`
default is tolerated). The call becomes the words the slash command would carry
(`plannotatorToolArgs`, one argument per element, never re-split) and goes
through the SAME launch as the commands (`PlannotatorMod.open`: detached CLI,
result file, bridge token, session tag, cleanup), so Ask this session works and
the decision arrives later as a plugin turn. The tool result returns at once
("Opened <subject> in Plannotator: <url> … End your turn now and wait"); a bad
call or a CLI startup error is an error result. A gated tool session
(`gate: true`) is the one delivery difference: a bare Approve is submitted as a
turn (`deliverApproval` on the launch record), because Claude was told to wait
for the sign-off; the slash command's bare gated approval still only logs. This
holds for code review too (#1907, gate only, the owner's call: an ungated
review's LGTM still only logs): `{ action: "review", gate: true }` delivers a
bare Approve as `Plannotator: <subject> (pn-…) — Approved.` plus the configured
approved prompt (the host record of a review LGTM is still `noop` but now
carries that prompt as its `message`, as an annotate approval does), and a
gated review posted straight to the PR platform is a turn too,
`Plannotator: <subject> (pn-…) — Review posted.` plus the status line (an
ungated one still only logs and suggests the follow-up). A review's
gate is the HOST's alone: `plannotatorToolArgs` never passes it to the CLI (the
review page always has Approve, and a CLI older than `review --gate` would
refuse the flag), so it works against any CLI. Done
and Close send nothing, as for the commands. **`tailscale: true`** (annotate,
review, last; #2166) opens the review with the CLI's `--tailscale`
(`plannotatorToolArgs`; `last` runs `annotate-last --stdin --tailscale`), so
the reviewer reads it on their phone or another device of their tailnet while
"Ask this session" keeps answering for the Tailscale login that owns this
machine (see "Tailnet sessions"). The option is an opt-in of the shared
contract: the mod registers `PLANNOTATOR_TOOL_TAILSCALE_INPUT_SCHEMA` /
`_DESCRIPTION` and parses with `{ tailscale: true }`; Pi, OpenCode 2 and T3
keep the plain schema and description byte for byte (pinned by a sha256 in
`packages/shared/plannotator-tool-tailscale.test.ts`) and refuse the field as
unknown, as before. The opened text adds one line saying it is served over the
tailnet and who gets Ask this session (`plannotatorTailnetOpenedLine`). Version
skew: a tool call with `tailscale` whose ready line carries no `tailnet` field
(a CLI from before #2166, which drops the bridge, or one that ignored the flag)
is stopped (`STOP_SCRIPT`) and answered `PLANNOTATOR_TOOL_TAILSCALE_UNAVAILABLE_TEXT`
("update Plannotator"); an older CLI's refusal of the flag itself
(`isOlderCliTailscaleRefusal`: `File not found: … --tailscale`, "only supported
with", an unknown option) gets the same answer, while a current CLI's publish
failure (it starts with `--tailscale:`: Tailscale not running, signed out, the
port routed) is shown as it is. A launch that answered "starting" and came up
later without the field is reported to the session with a log line and toast
(`TAILSCALE_LATE_OLDER_CLI_TEXT`; the review stays open). The slash commands pass `--tailscale` through as before (now for
`/plannotator-last` too) and check nothing. A subagent may call the tool (its
decision lands in the main session as a plugin turn), except `action: "last"`,
which is refused there because it reads the main session's transcript. The contract (name, schema,
description, validation, argument mapping, result text) lives once in
`packages/shared/plannotator-tool.ts` for every host; the mod keeps a byte-for-byte
copy of its CONTRACT section in `hooks/mod/tool.ts` and `tool.test.ts` fails
when they differ (edit the shared file, then run `bun scripts/regen.ts`). The core `plannotator`
skill carries one host-neutral line: use a `plannotator` tool when the agent has
one. Plan review stays on ExitPlanMode. Checked live on 2.1.288: the tool is DEFERRED behind tool
search (no `alwaysLoad` is possible through `$.tool.register`), so Claude sees
only its name until it searches; with the updated skill it searched and called
the tool for "open notes.md in plannotator", while a profile still holding the
older installed skill text loaded that skill and ran the CLI instead.

**Contract v2: session ids, `list` and `close` (agent sessions, 0.29).** Every
review the mod opens has a session id, `pn-` + the six hex digits that end its
launch id (`sessionIdOf` in `controller.ts`; unique among the session's open
launches). The tool result's first line is `Session: pn-3f2a9c`, and every
decision turn's first line names it (`plannotatorDecisionHeading`:
`Plannotator: notes.md (pn-3f2a9c) — Feedback · 3 comments.`); slash-command
output is unchanged. `action: "list"` reports the reviews opened in THIS Claude
session, by the tool or by the user's `/plannotator-*` commands (the launch
store is already per session id; the global `sessions/` registry is never
read): id, kind, subject, url, age, state and `unsent: N` from the server's
`GET /api/host/status` (`unknown` for an older CLI). `unsent` counts only the
reviewer's own draft comments (`countUnsentDraftComments`: entries without a
`source`, so review-agent, WebMCP and linter findings are not counted, plus
code review's PR description and PR comment notes).
`action: "close"` takes `session: "pn-…"` or `"all"` and calls
`POST /api/host/close` (see "Host session control" under Server API): the
reviewer's Close, marked `closedBy: "agent"`, with the draft KEPT and the open
tab told over the external-annotation SSE (`session-closed`, which the editor
and review app show as "Closed by the Agent" with the unsent count). The result
reports how many unsent comments stay saved as a draft. The copy promises no
restore beyond each surface's own draft key (`agentClosedSubtitle`: annotate
drafts come back for the same unchanged document, code review drafts for the
same changes; path-keyed annotate drafts are #1710). Nothing is delivered for
that review afterwards (the launch is marked `closedByAgent` and settles with
one log line), except a decision record WITHOUT `closedBy`, which is the
reviewer's and is delivered. Plan reviews are listed but never closed (`close
all` skips them, a plan id is refused). An id this session did not open is "not
found". Against an older CLI the mod falls back to `TERM` under the checks
described in "Version skew" above (`stopArgv`), which ends the server without a
decision and never deletes a draft. The contract also
accepts `target` as a list for annotate (validated, duplicates dropped, a
one-item list is the plain call): a review of several files (a bundle, see
"Several files in one review" under the Annotate Flow). `plannotatorToolArgs`
passes the paths as the CLI's arguments, one each, in order (a bare list entry
such as `README` is passed as `./README`, so a missing one fails the whole list
instead of being read as prose), and the session is
named `plannotatorBundleSubject` ("3 files: spec.md, mock.html, notes.md"), in
the opened text, the session list and the decision heading. The tool
description says "Pass a list as `target` to review several files together, in
the order you want them read." Version skew: a CLI that predates bundles answers
several paths with its ambiguity error WITHOUT the bundle hint line
(`isOlderCliBundleRefusal`, which compares against `PLANNOTATOR_BUNDLE_HINT_LINE`,
a copy of `ANNOTATE_BUNDLE_HINT` pinned equal by `annotate-target.test.ts`); the
mod then answers `PLANNOTATOR_TOOL_BUNDLE_UNAVAILABLE_TEXT` ("update Plannotator
to open several files at once") for the tool, and for `/plannotator-annotate`
when every word reads as a file path (`isSeveralFilePaths`). There is no
`reply` action: it was reserved for live comments and always errored, so it
was taken out of the schema; it comes back with the comment loop. (The design
record is not in this repo; what matters is written here.)

**Agent-run CLI commands are taken over (Bash).** Because the tool is deferred
and the skill also documents the CLI, Claude sometimes runs
`plannotator annotate x.html --gate --json` in Bash anyway; that blocked the
session and started a server with no bridge token, so Ask AI offered separate
SDK agents instead of "Ask this session". With the mod on, the `tool.call` hook
on the MAIN LOOP's `Bash` parses the command with the host-neutral
`plannotatorCommandToToolInput` (CONTRACT section of
`packages/shared/plannotator-tool.ts`, so it is in the mod's copy too) and, when
it returns a tool input, answers the call itself through the SAME `runTool` →
`open` launch the tool uses (`hooks/mod/take-over.ts`): the command never runs,
the Bash result is the Bash tool's own record `{ stdout: <the tool's opened
text>, stderr: "", interrupted: false }` (a startup error is a `deny`), and a
gated take-over delivers its bare approval as a turn exactly like a gated tool
call. A subagent's Bash command always runs as written: a subagent may work in
its own cwd or worktree, while the mod launches in the session's cwd, so its
`review` or `annotate notes.md` would open the wrong diff or file. Taken over: ONE simple command (no
`; & | < > ( )`, line break, `$`, backtick, unquoted glob/brace, comment, `~user`, unterminated
quote; quoting follows `splitShellWords`, nothing is expanded) whose program is
exactly `plannotator` (the binary on PATH; a path such as `./plannotator` or
`/tmp/dev/plannotator` is a dev build and runs for real), subcommand
`annotate` (one target, or several that all read as file paths, `looksLikeFilePath`: a separator, a leading `~` `.` `@`, or a file extension; they become `target: [...]`, a review of several files; plus `--gate`, `--markdown`), `review` (at most one target, `--base <ref>`, `--gate`),
or `annotate-last` / `last` (no arguments); on any of the three `--tailscale` too (`tailscale: true`, the mod passes `{ tailscale: true }` to `plannotatorCommandToToolInput`; #2166); `--json` is accepted and dropped
(the decision arrives as a message), and the result must pass
`parsePlannotatorToolInput`. Everything else runs as written: other
subcommands, every other flag (`--require-approval`, `--result-file`, `--hook`,
`--static`, `--app`, `--no-jina`, `--render-html`,
`--diff-type`, `--local`, `--patch-file`, `--stdin`, `--help`, ...), repeated
flags, several targets that are not all file paths (prose, which the CLI's
tolerant resolution reads) or several review targets, environment prefixes, and any compound command
(`cd x && plannotator ...`, pipes, redirects, substitutions), so scripted
strict gates keep the real CLI and its exit codes. With the mod off, in a headless
session and where no shell is found nothing is taken over. The CLI the mod launches runs in the
session's cwd (`$.process.run`'s default), the same as for the tool. Pi and
OpenCode do not take over shell runs: there an agent-run `plannotator` command
still runs the CLI (Pi registers the tool itself; see "Pi: the `plannotator`
tool").

**Behind Claude Code's guard: opened at `tool.run` (`hooks/mod/early-run.ts`).**
Claude Code 2.1.326 added an "early run" rule to its built-in guard
(`cc-plugin-sec-default`, seated on Team/Enterprise logins and by managed
settings). The guard remembers each call the model makes until the call reaches
`tool.run` (allowed, about to run), or until the person's next message when a
hook answered or the session refused it. While it remembers a call, a
person-installed mod's `$.process.run` that repeats the call is refused. A
repeat is an argv that ends in a remembered Bash command, or an argv that hands
a shell an item equal to one of the call's texts (the tool's `annotate`, its
target). The guard checks each repeat as a Bash call with its own
`$.tool.check`, past the user tier, so Claude Code also prints "its tool.check
hook was skipped"; anything but `allow` is refused. The mod answers the tool and
the take-over at `tool.call`, before the permission check, and the launch hands
`/bin/sh` the call's words, so from 2.1.326 a guarded open could fail with
`Plannotator could not start: plannotator: $.process.run: this repeats a Bash
call that is not allowed; serve an allowed call at tool.run`:
- The tool: always. The checked "commands" are its bare words (`annotate`, the
  path), so a `Bash(plannotator:*)` rule cannot allow them.
- A taken-over Bash command: the guard re-checks the remembered command itself,
  so a rule that allows it passes. `plannotator annotate x.md --gate --json` on
  its own is not refused at all: the launch drops `--json`, so its argv does not
  end in the command. It fails without such a rule when the argv does end in the
  command (no `--json`), or when an earlier remembered call shares its words,
  such as a refused or answered tool call for the same file in the same turn.

The mod still answers at `tool.call`, so nothing changes where the guard does
not refuse: no guard, a call that repeats nothing, or
`list`/`close`, which start nothing. When the launch fails with the guard's
refusal (`isEarlyRunRefusal`), `launch()` removes the launch folder, and the
`tool.call` hook calls `next(e)` instead of answering (`heldUntilAllowed`). The
session then decides the call by its rules and mode: auto mode's classifier, or
a prompt for `mcp__plannotator__plannotator` or the Bash command. An allowed
call reaches the companion plugin's `tool.run` hook, where the guard has
forgotten it, which hands it to the mod, and it is answered there with the same
`runTool` launch (`answerModTool`,
`answerShellCall`). A `tool.run` hook's `{ result }` is the call's result and
the tool does not run (2.1.327: its core is the tool; a `$.tool.register` tool
that no hook answers fails with "no hook answered this call: add
on("tool.run", ...)"). A refused call never reaches `tool.run`, so it opens
nothing and Claude reads the refusal. If the guard refuses the start at
`tool.run` too, another call it still holds shares this one's words (one
refused, or answered by a hook); Claude then reads `HELD_AT_RUN_TEXT` (what to
do: the guard lets go when the person types in the session, an Inbox reply does
not count, and allowing the Inbox tool ends it), not the guard's advice to
serve at `tool.run`. The `tool.run` hook needs nothing from `tool.call` or
`tool.check`: it answers every call of the mod's own tool that reaches it, and
takes over a Bash command by the same rule as `tool.call`. It never answers
`tool.check` or `tool.judge`, and never loosens or bypasses the guard; nothing
hides the call's words from it (writing the arguments to a file would, and the
mod must not).

**The Inbox tool behind the guard.** `plannotator_inbox` starts nothing the
guard refuses, so answered at `tool.call` it went through, and the guard kept
the call, as one a hook answered, until the person's next prompt. The guard
counts only a prompt the person typed (`composer`, `bridge`, `sdk`,
`slack-ping`), never an Inbox reply's turn (`plugin`). So while the person
worked from the Inbox, every later open whose start handed the shell one of an
Inbox call's texts was refused at `tool.call` and again at `tool.run`
(`HELD_AT_RUN_TEXT`): a review of the folder an Inbox call named in
`project_path`, for one. Behind the guard the mod now passes an Inbox call on
at `tool.call`, as it passes the tool on, and answers it at `tool.run`
(`openForCompanion`, through `openAtRunOnce`, so a send handed over twice is
sent once), where the guard has forgotten it. It never costs the person a
question. Three checks decide it (`inboxCallWaitsForCheck`), so nothing changes
anywhere else:
- The guard is there. An Inbox call refuses nothing that would show it, so at
  the first Inbox call of a module load the mod runs the guard probe
  (`guardProbeArgv`): the probe script handed the call's `action` word, which
  the guard refuses as a repeat only while it holds that call. Refused, every
  Inbox call of that load is passed on; run, none is.
- The companion hears the Inbox tool. The companion adds its own named action
  in `engine.create`, `$.plannotatorRunCompanion.hears()`, which lists
  `plannotator_inbox` from the release that hears it. An older companion adds
  none, so its hook would never hear a passed-on Inbox call ("no hook answered
  this call"): there the mod answers at `tool.call` as before, and the probe
  does not run.
- The session's own rules allow the call (`$.tool.check`, which runs nothing
  and asks nobody): bypass mode, or a rule that covers
  `mcp__plannotator__plannotator_inbox`, which sessions the Inbox starts have. A call they would ask about is
  answered at `tool.call`, so there a review of a folder an Inbox call named
  still waits for the person's next prompt in the terminal.

**One hearer at `tool.run`, two plugins (#3915).** From Claude Code 2.1.329
the engine raises `tool.run` only for a hook registered by that name (`tool.*`,
`*` and a negation were tried in CI: on 2.1.330 none opened a held call, and on
2.1.327 `*` put the mod in other events' chains, where the guard reported its
hooks skipped). An engine before 2.1.326 has no `tool.run`, reads a module's
source (and every file it imports) before loading it, and refuses the whole
module that names it ("hooks module did not load: ... "tool.run" is not an
event"), whatever `try` is around the call; a plugin has one hooks module,
registration happens only during `register()`, and the manifest's `engines`
range is honoured only from 2.1.323. So no one module can load on 2.1.287 and
hear `tool.run` on 2.1.329. (#4222 named `tool.run` in the mod, which cut off
2.1.287-2.1.325; it was never released.) The split:
- The mod (register.ts) hooks no `tool.run` and no glob, so every engine with
  hooks modules loads it, and it hears `tool.run` on no engine.
- The companion plugin `plannotator-run` (`apps/hook-run`, the same
  marketplace) has one module with one hook, `on('tool.run', { tool: [...] },
  ...)` on the same tools, which calls `$.plannotatorRun.open({ e, sessionId })`
  and otherwise passes the call on untouched (no main plugin, the mod off, a
  call the mod does not serve). Before 2.1.326 only this module is refused.
- `$.plannotatorRun.open` is a named action the mod adds to `$` in an
  `engine.create` hook (`openForCompanion`). Each plugin's module has its own
  global, so a value on `globalThis` does not cross (seen in CI on 2.1.287-2.1.330);
  the engine's `$` does. It reports the call's run to the instance of the
  session the call is in (`onToolRan`, the Agents list's permission signal,
  "A prompt waiting in the terminal" above), then opens it with that instance
  (`tool.call` made it), else answers `undefined`.
- The open goes through `openAtRunOnce`, keyed by `tool_use_id`: one call
  handed over more than once (a second copy of the companion in the chain, a
  repeat while the first open runs) opens once, and every hand-over gets the
  first's answer. The check and the mark have no `await` between them. A
  review must never open twice.

In both modules the event is a string literal and the hook a function literal,
since the engine reads the source and refuses anything else in `on()` (a
constant such as `RUN_EVENT` there made 2.1.330 refuse the module), and `$`
goes only to functions declared at the top of the file. The companion matches
`Bash`, `mcp__<server>__plannotator` and `mcp__<server>__plannotator_inbox`
(`isServedAtRun` is the mod's copy of that list). The companion's `register` imports nothing (the engine harness
loads it as an inline plugin).

**No glob in the mod (#4752, owner, 2026-12-08).** Until #4752 the mod also
hooked `on('tool.*', RUN_MATCHER, ...)`, acting only when `next.event` was
`tool.run`, which heard `tool.run` on 2.1.326-2.1.328 only. Review M2 kept it
for that; the owner reversed that decision on 2026-12-08. A glob has a cost the
name does not: the engine picks a module's hooks for an event by pattern, so it
put the mod in the chain of every `tool.*` event, matcher or not, and where the
guard sends `tool.describe` or `tool.offer` past the user tier (an
organization's own tools, so every session on a Team or Enterprise login)
Claude Code printed "plannotator: its tool.offer hook was skipped" and
"plannotator: its tool.describe hook was skipped". The companion's by-name hook
is not in that chain. The cost accepted with the removal, only on Claude Code
2.1.326-2.1.328 (released 2026-11-16 to 2026-11-18) and only without the
companion: behind the guard a held `plannotator` tool call fails with "no hook
answered this call" and a taken-over Bash command runs as written, which is
what 2.1.329+ without the companion already gets; and, guard or not, the
Inbox's Agents list no longer shows "waiting on a permission" there (the glob
was what called `onToolRan`). Updating Claude Code, or having the companion
(installed silently, above), fixes both. `hooks/mod/register.test.ts` fails if
any glob, wildcard or negation comes back, and the engine harness's
"tool.describe" and "tool.offer" cases fail if the mod is reported skipped.
"its tool.check hook was skipped" can still print, from the Bash-matched
skip-rm-prompts hook. Costs on a
guarded machine: the first launch of each open is refused once, and the open
then goes through the session's permission decision, which is the guard's
requirement. At `tool.run` the guard excuses an allowed call's own words for
other remembered calls of the same tool, so several opens in one message do not
block each other there; what remains is the tool and Bash used with the same
words in one turn.

Before this fix, a guarded user can have the person type `/plannotator-annotate
<file>` (or `/plannotator-review`, `/plannotator-last`): a person's command is
not a model call, so the guard has nothing of its own to match. A refused model
call with the same words is still remembered until the person's next message,
so if the command is refused, send any message first. Or turn the mod off
(`PLANNOTATOR_CLAUDE_MOD=0`, or `{ "claudeCodeMod": false }` in config.json): the
classic CLI, skills and plan hook run as before mods, and Claude Code then also
has no `plannotator_inbox` tool and no Inbox reply wake. Tests:
`apps/hook/hooks/mod/early-run.test.ts` (the real hooks with a stand-in guard
that refuses every start while a call is held, and an engine whose `tool.check`
never reaches the mod; the chain at `tool.run`: the companion, one call handed
over twice at once, the mod alone (never opened), the run reported to the
session only through the companion, the companion without the main plugin or
with the mod off) and the engine harness's "Claude Code's
guard from 2.1.326" (`apps/hook/tests/register.test.ts`), which CI runs on
2.1.287, 2.1.325, 2.1.326, 2.1.327, 2.1.328, 2.1.329 and 2.1.330 (test.yml's
matrix; `scripts/test-claude-code-mod.sh` writes the version under test into
`tests/engine-under-test.ts`, so 2.1.326+ must raise `tool.run`, and stages
the companion's `register.ts` beside the tests). On every engine the mod's
module must load and the whole suite pass. From 2.1.326 the companion is loaded
beside it as an inline plugin (the kit fails a test whose inline plugin an
older engine refuses), and the kit raises a test's `$.tool.call` through the
permission check and the plugins' `tool.run` hooks; there a stand-in guard that
holds each call from `tool.call` to `tool.run` sees the tool and a taken-over
Bash command each refused once and then opened once, at `tool.run`, and a
second stand-in that refuses every launch while the tool's call is held sees
`annotate`, `review` and `last` each opened once there. The control, the mod
alone: never opened on any engine (so the opens above are the companion's).
A stand-in guard that sends an organization tool's `tool.describe` and
`tool.offer` past the user tier must report a probe's `tool.*` hook skipped and
never the mod or the companion (#4752). The script also runs `claude plugin
validate` on both plugins: the mod must validate everywhere, the companion must
be refused with `"tool.run" is not an event` before 2.1.326 and validate from
it. The harness cannot show the rest of the plugin (the kit runs no command hook
from hooks.json and no skill), nor installed plugins (`plugin test` loads none).
`hooks/mod/register.test.ts` holds the mod to no `tool.run` in its source and
the companion to its one literal `tool.run` hook; `tests/claude-code-plugins.test.ts`
holds the manifests (no `dependencies`, the companion's version the main one's,
the marketplace listing both).

**Plan review.** The `tool.call` hook on the main loop's ExitPlanMode resolves
the plan (the plan file when it is an absolute `.md` regular file within the
2 MB cap, else the inline `plan`: the #1667 rule), then:
1. no review open: starts `plannotator claude-mod-plan` (internal subcommand,
   `apps/hook/server/claude-mod-plan.ts`; stdin `{ plan, planFilePath,
   revisionFile, projectRoot? }`, `projectRoot` the session's `$.session.root()`
   read once per session, under whose project an existing plan history chain is also looked for (#2197, see
   "Plan Version History"); the plan server with `planRevisions: true`) and answers
   `{ deny }` with the waiting text (`waitingDenyText`). ExitPlanMode never runs,
   so plan mode stays on.
2. a review open: writes `revision.json` `{ seq, plan }`; the subcommand polls it
   every 500 ms, pushes it with `updatePlan` and acks; the deny text says
   "Plan vN replaced vN-1" (or, when a decision is already being recorded,
   to wait for it). Spec open question 2 resolved like Pi: revisions go into the
   same tab.
3. the plan's SHA-256 (trailing whitespace ignored) equals an approval's: the
   call passes (`next(e)`), and `classic.PermissionRequest` answers `allow`
   with `updatedInput.plan` = the approved text (#1670's "execute what was
   approved") and `setMode` to the reviewer's permission mode. Modules sit above
   the settings hooks in that chain, so the plugin's own PermissionRequest
   command hook never runs: no second review. The mod's
   `classic.PermissionRequest` hook is registered with the matcher
   `{ tool_name: "ExitPlanMode" }` (#2159), so without a guard the engine
   never runs it for another tool's permission prompt. Under a guard seated
   above (below) the matcher does NOT stop Claude Code printing "its
   classic.PermissionRequest hook was skipped" at the first permission prompt
   of a session, whatever the tool: the host trims only the plugins above the
   first one that matches, and the guard matches every event (checked with
   2.1.314's plugin test kit and in its host code; #2243). That line remains. A different plan opens a new
   review instead. **When a plugin seated above sends
   `classic.PermissionRequest` past the mod** (Claude Code's built-in guard
   `cc-plugin-sec-default` does on Team/Enterprise accounts, #2007; the
   transcript says "its classic.PermissionRequest hook was skipped"), the
   plugin's command hook IS reached. So while the approved call is in flight
   the mod also writes the approval (`{ v: 1, hash, plan, permissionMode?, at }`)
   to `<data dir>/claude-code-mod/<session>/plan-approvals/<tool use id>.json`
   (owner-only folder; plan.ts `PLAN_APPROVALS_DIR`, launch.ts
   `planApprovalPathOf`) and removes it when the call settles. The classic hook
   (`apps/hook/server/mod-plan-approval.ts`, `takeModPlanApproval`, before
   anything else in the Claude Code plan path) takes a record for this
   `session_id` whose hash matches the requested plan (the #1667 file rule,
   or the inline plan), at most 10 minutes old, never for a subagent, deletes
   it (answers once) and prints the same allow (`updatedInput.plan`, `setMode`)
   without starting a server. Without the guard the record is written and
   removed and nothing else changes. A CLI older than this ignores the record
   (the double approval remains until the binary is updated).
   `mod-plan-approval.test.ts` keeps the mod's copy of the names equal and
   runs the hook as a process.
Decisions: deny and answers-only submit the denied / answered prompt; approval
submits the approved (or approved-with-notes) prompt plus
`PLAN_APPROVAL_NEXT_STEP` ("Call ExitPlanMode once more …"), the two-hop
approval of spec open question 1 (the one-hop `$.tool.call` path is untested).
**"Decide in Claude Code instead"** (plan-review.md): not an approval. The
mod steps aside for that one plan, as with plan review off. Only a `terminal`
session the Inbox did not launch (register.ts `planHostDialog`: no
`PLANNOTATOR_LAUNCH`, which a `claude --bg` launch's settings file sets) sends
`hostDialog: true` on `claude-mod-plan`'s stdin. Whether `$.env.get` sees a
settings file's env is unproven, so `claude-mod-plan` checks again on the
environment it inherited from the session (the one the classic hook reads,
`claudeCodeDialogHere` in `apps/hook/server/claude-code-dialog.ts`: only
`CLAUDE_CODE_ENTRYPOINT=cli` with no `PLANNOTATOR_LAUNCH`); the plan server
advertises the row only when both say yes, so an older mod, an older binary,
or a session either check cannot place never shows it. A panel (VS Code:
unverified; Orca draws its own card) never sends it; T3, the desktop app and
headless sessions have no mod plan review, and the classic hook leaves the row
out there. Picking the row (`POST /api/host-dialog`) publishes
`decision: "dismissed"` with `hostDialog: true` and the reviewed plan in
`approvedPlan` (`planHostResult`); its message is `PLAN_HOST_DIALOG_MESSAGE`
(`host-result.ts`: the person decides in Claude Code's dialog; call
ExitPlanMode once more), under the heading "Left to Claude Code's dialog"
(`outcomeOf`), with no `PLAN_APPROVAL_NEXT_STEP`. `settle` keeps it in
`$.store` (so a reload keeps it) under its own key, `planHandovers`
(`STORE_HANDOVERS`), never `approvals`: an older mod in another process on
the same session (`claude --continue`) reads every `approvals` entry as an
approval and would allow the call. The next ExitPlanMode for that plan passes
`tool.call` and writes the record as version 2 with `hostDialog: true`
(`PLAN_HANDOVER_RECORD_VERSION`): an older command hook knows only version 1,
skips it and opens its own review, never an allow (proved against the
v0.29.37 reader, a verbatim copy in
`apps/hook/server/test-fixtures/mod-plan-approval-v0.29.37.ts`, by
`mod-plan-approval.test.ts`; the older mod's store read by `controller.test.ts`).
A decision from a second tab after the review settled gets `duplicate` with
`decision` (`approved`, `denied` or `handed-over`, both servers), so that tab
shows what happened; `onPlanPermission` answers null so `classic.PermissionRequest` calls
`next(e)` and marks a permission prompt up in the terminal
(`terminal-prompts.ts`, the Inbox's blocked state, until the call runs or
settles), and `takeModPlanApproval` answers `{ toHostDialog: true }`, so the
command hook exits 0 with no output (also under the guard above). Claude Code
then shows its own plan dialog. **Fails closed, never an allow:** where no one
sees that dialog (the session has no `planHostDialog`, e.g. resumed in an
Inbox-launched background session), `onPlanCall` opens a fresh review instead
of passing; and if the record still reaches the command hook in a session
where `claudeCodeDialogHere` is false, the hook opens its classic review. "No,
keep planning" in the dialog ends the call denied, and the next ExitPlanMode
opens a fresh review. A permission mode that allows ExitPlanMode without
asking raises no PermissionRequest (unverified on a real Claude Code). Tests:
`controller.test.ts`, `mod-plan-approval.test.ts`, `claude-mod-plan.test.ts`,
`plan-host-dialog.test.ts`, and the engine harness (`tests/register.test.ts`).
The claim the subcommand records (`currentPlan` after each accepted revision) is
what `approvedPlan` carries. If the plan server cannot start, the call falls
back to Claude Code's own flow (and the classic hook). A subagent's
ExitPlanMode keeps the classic flow. Not built: the edit guard (spec: deny
Edit/Write while a plan is in review after the user leaves plan mode), the
`AbovePrompt` band with Send now / Hold, the `/plannotator` sessions pane, the
`UserMessage` / `ToolUse` render hooks, and `tab-closed` detection; a decision
is always sent (an approval at idle, feedback into the running turn; draft
text in the composer is left alone).

**The skip-rm-prompts variable (`skip-rm-prompts.ts`).** Claude Code's
`CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS` waives, in bypass
permissions mode, the prompts for removals it cannot prove safe
(`rm -rf logs/*/*`), but only while no PermissionRequest hook is installed, so
the plugin's ExitPlanMode hook (and the mod's own) turned it off for every
session. The plan hook stays; the mod gives the person's setting back instead:
a `tool.check` hook on Bash only watches each call's verdict, and a
`classic.PermissionRequest` hook matched on Bash answers the prompt `allow`
when all of these hold: the variable is on (`1`/`true`/`yes`/`on`), the
session is not nested (`CLAUDE_CODE_CHILD_SESSION`), the call's loop (main or
subagent, from the prompt's `permission_mode`) is in bypass mode, the call's
verdict (kept 5 seconds, read once, by loop and command) is the removal
check's ask alone (its message `Dangerous rm operation…` or `Dangerous rmdir
operation…`, `This command passes a shell -c script that runs rm…`, or, for a
command Claude Code cannot parse, which may hold no removal at all, `Claude
Code can't be sure it read this command the way the shell will, so it can't
rule out a dangerous removal`, which the variable waives too: real 2.1.348
run with no hook at all; and no `rule`, `hook`, `setting` or
`plugin` on it, so any PreToolUse hook that asked, and any plugin beneath the
mod that made or joined the ask, keeps its prompt), `$.settings.read()`
(every source, managed included) holds no ask or deny rule at all (a rule on
any tool may guard what a removal reaches and does not show on the verdict:
an Edit rule on a folder, real 2.1.348 run, so an allow would delete what it
protects), no `blockReadsOutsideWorkingDirectories`, and no
PermissionRequest hook whose matcher could select Bash (absent, `*`, a
regex matching `Bash`, or one that does not compile), and no enabled plugin
holds such a hook either. A PreToolUse hook is no reason to step aside by
being there: it has run before the prompt whatever
the mod answers, Claude Code itself keeps the waiver on beside one (real
runs, 2.1.318 and 2.1.321: a no-op, allow or deny PreToolUse hook on Bash or
`*`, in settings or a plugin, leaves the removal unprompted with no
Plannotator), and its ask is on the verdict (`hook`). **A command of several
parts** (`cd /tmp/x && rm -rf logs/*/*`, two removals in one command, a
removal outside the working directories beside a `mkdir`) gets another
wording from Claude Code, `This Bash command contains multiple operations.
The following parts require approval: <part>, <part>`, which lists the parts
(allowed ones too) and never names the check that asked. The mod answers it
only when the verdict carries no `rule`, `hook`, `setting` or `plugin`, a
listed part runs `rm` or `rmdir`, and Claude Code's own verdict for each
listed part asked by itself (`$.tool.check`, which runs nothing and no classic
hook) is `allow` or a removal-check ask alone; a part that asks for any other
reason, or a query that fails, keeps the prompt, and so does a list holding a
quote, `$(`, a backtick or a line break (the list joins parts with `, `, so
such a part could split into pieces checked alone). A part whose own verdict is
the "can't be sure" ask keeps the prompt too: a part holding `, ` with none of
those characters (`echo {a, b}`) still splits, and a piece that does not parse
gets that wording, which says nothing of a removal there. And a command that
holds `, ` anywhere keeps the prompt: the list cannot show where its parts end,
so `mv evil, .git/hooks/pre-commit` would be checked as two pieces that may
each be allowed alone. The mod answers without the
PermissionRequest hooks beneath it, so it
reads every plugin the settings' `enabledPlugins` turn on (anything but
`false`) from Claude Code's registry
(`<CLAUDE_CONFIG_DIR or ~/.claude>/plugins/installed_plugins.json`, every
record's `installPath`): its `hooks/hooks.json` and the `hooks` of its
`.claude-plugin/plugin.json` (inline, or the files it names). Plannotator's
own hooks are on EnterPlanMode and ExitPlanMode and never count. Anything
else, or anything unreadable (a registry or hooks file that does not parse, an
enabled plugin not in the registry, a hooks file the manifest names that is
not there), steps aside and the dialog shows as before. Without the variable
nothing changes, and the debug log gets no line for Bash asks. With it and
`PLANNOTATOR_MOD_DEBUG=1`, `<data dir>/claude-code-mod/debug.log` gets a
`Bash ask (main|subagent): <reason>` line for every Bash ask and a `removal
prompt (…): allowed, as the variable asks` or `left to the dialog: <what kept
it>` line for every Bash prompt (the rule kind, the settings hook, the
plugin's id, the mode, a part that asked for another reason). Plannotator
judges no removal itself. Not covered: headless sessions and a mod turned off (the
mod does not take over a prompt there); hooks the mod cannot see: those in an agent's or skill's
frontmatter (Claude Code keeps them in the session's hooks registry, which no
mod API reads), plugins loaded with `--plugin-dir` or from a session-only
source rather than the registry, and another plugin's hooks module with a
`classic.PermissionRequest` hook beneath the mod (the mod sees what such a
plugin put on the call's verdict, not what it would answer at the prompt); the waiver's own timing conditions, which Claude Code
checks and the mod cannot: managed settings sources still loading or failed
to load, settings changes not yet applied, hook registration still in flight;
Bash ask/deny rules given as CLI flags (`--disallowedTools` and the like, not
in `$.settings.read()`); a several-parts ask whose parts are each allowed by
themselves and which a check other than the removal check raised from the
parts together (none known in bypass mode); a plugin the registry lists but
`enabledPlugins` does not name (Claude Code 2.1.321 did not load such a
plugin's hooks in a real run); a built-in plugin named in `enabledPlugins`
(`<name>@builtin` is never in the registry, so the mod steps aside); and the
Monitor and PowerShell tools. Under a guard
that sends `classic.*` past the mod (`cc-plugin-sec-default`) the hook never
runs and the prompt stays. Tests: `skip-rm-prompts.test.ts` (through the real
hooks, with plugin registries and hooks files in temp folders).


**Always allow, in every session (`remembered-permission.ts`).** A Bash prompt in any Claude Code session the mod runs in, a Terminal one included, for a command the person chose "Always allow" for in that repo on an Inbox card (`inbox-launch.md`, "Always allow, in this repo"): the mod answers it with allow when the Inbox says so (`POST /api/inbox/control/permission-covered` with the call's folder and command; the Inbox resolves the folder to a project it already knows and checks its rule lines with `permissionCovered`). Only after the removal answer above passed; never when the Inbox is not running, the person's settings hold an ask rule for Bash or a PermissionRequest hook that could run for Bash, or an enabled plugin holds one (in the Inbox's own launch its card hook is one, so the card hook answers there). A new user meets it only after picking Always allow on a card: with no such line nothing changes.
**The same switch in an agent the Inbox launched.** The variable never arrives
there: Claude Code ignores it in a settings file's `env` and starts background
sessions without it, a Rex tab's shell may not read the person's rc file, and
the launch drops it on purpose ("Envs" in `inbox-launch.md`). So the Inbox
keeps it on the launch's record (`skip_rm_prompts`, in its store): on when the
login shell of the computer the agent runs on has the variable on, set when the
launch's settings file is written at a start and again from the login shell at
every restart, before the session runs. Never in the settings file or the
session's env: the agent runs as the person and can write its own settings
file, and a repo's settings or an .envrc can set env. The mod reads the file Claude Code loaded from
`--settings` (`$.settings.read({ source: 'flag' })`, which no repo file or env
can write), takes the launch's id, key and data dir
(`PLANNOTATOR_LAUNCH_DATA_DIR`, there in every launch) from it
(`launchOfFlagSettings`), and asks the Inbox in that data dir
(`POST /api/inbox/launch/:id/skip-rm-prompts` with the key,
`askInboxForLaunch`), which checks the key against that file and answers
from the launch's record alone: on only for an agent started with full
permissions (`full_permissions`), asked by the very session the Inbox started
(the call carries the session's id, so a copied file turns nothing on). Accepted, not defended: a
process running as the person can point its own launch file at a server it runs,
as it can edit the Inbox's registry or this mod; a restart writes the file again. No such
file, no running Inbox, a key it refuses or any other answer: the switch is
off and the card comes. The Inbox is asked only when the variable is off, or
when a PermissionRequest hook would keep the prompt. Every condition above
holds in a launch too, the hooks one included, with one exception: the
Inbox's own card hook (`*`, `<plannotator> inbox permission-hook`) as the
launch's `--settings` file holds it is not counted. The mod's allow is
returned without the hooks beneath, so that card hook never runs and no card
is made. Any other PermissionRequest hook keeps the prompt, silent or not
(Orca's, a notifier). The card hook is set aside only when the record says
yes: the variable in a launched session's own env (a Terminal launch whose
shell exported it) turns nothing on by itself.
The switch is read when the prompt comes, from the record as the launch's
start or last restart left it: turning the export off in the shell takes effect
at the agent's next restart; nothing the session writes changes it. Checked
with the real Claude Code 2.1.348 against a scripted API and a stand-in Inbox,
with the launch's own settings file (the switch then still in that file; the
Inbox's side of the record is covered by `inbox-launch-host.test.ts` and
`inbox-launch-claude.test.ts`): terminal, background and subagent
removal prompts (every wording) are answered with no card; the launch's names
and switch in env without the file, the switch off, someone else's hook
(silent or denying), an ask rule on Bash, a deny rule on Edit or Write, and
another mode all keep the card.

**Plan review off (`PLANNOTATOR_PLAN_REVIEW=0` / `{ "planReview": false }`,
Claude Code only, #2299).** Read at the first `session.start` like the other
switches: the `tool.call` and `classic.PermissionRequest` hooks on
ExitPlanMode call `next(e)`, and the classic command hook exits 0 with no
decision, so Claude Code shows its own dialog ("Yes, clear context" only with
its `showClearContextOnPlanAccept` setting on). In a headless session there is no
dialog; the run's own permissions decide (see the env table row). Older Claude
Code: before 2.1.268 PermissionRequest hooks did not run in `-p` at all, and
before 2.1.287 (no mods) the command hook alone decides, with the same result.
Version skew: a binary older than the switch opens the blocking review from
the command hook, since the mod has already passed the call through.

**Delivery.** Each decision is one plugin turn, in arrival order, prefixed
`Plannotator: <subject> — <outcome>.`; a message over 12 KB is written in full
to the launch's `feedback.md` and Claude is told to Read it (the feedback
archive may be off, so the mod writes its own copy). Status line
(`$.ui.status`): `<subject> · waiting for you` / `N open · …`; toasts for a plan
waiting or replaced and for feedback received; `$.ui.log` for no-op decisions,
stopped servers and reattachment.

**Session tag.** `session.start` sets `PLANNOTATOR_SESSION_TAG=claude-code:<session id>`
with `$.env.set`, so every process the session starts (Bash calls, hooks, the
detached servers) inherits it; `registerCliSession` records it as
`hostSession` in the `sessions/` registry, and `plannotator inbox mcp` sends
as this session (the `plannotator_inbox` tool's author, so the reply wakes it).
The tag follows `/clear` and an in-process resume: `currentMod` sets it again
for the new id, at the latest on the next `turn.start`.
A branched conversation has a new session id, and the Inbox routes a reply by
session id, so the branch's link says which session it continues on every poll
(`continues`, `INBOX_CONTINUES_POLL_FIELD`): `TranscriptForkedFrom` reads it
once per session in a process from the branch's own transcript, where Claude
Code writes `"forkedFrom":{"sessionId":…,"messageUuid":…}` on every row it
copies (read in the 2.1.321 binary's branch code; one `/bin/sh` or PowerShell
call over the file's first 8 MB, the transcript found as the title's is, looked
for again after 2 s doubling to 60 s while it is not there). The Inbox then
hands the branch what waits for the old id once that id no longer polls
("A conversation that goes on under a new session id" in
`inbox-notifications-and-agents.md`). A `--resume` or `--continue` that keeps
its id, and `/clear` (a new conversation), name nothing. Not checked on a live
Claude Code: whether `--fork-session` writes the same rows.
A conversation handed over to a new session is the other case, and the one the
report was: the new transcript has no `forkedFrom`. Claude Code instead ends
the OLD transcript with
`{"type":"continued-in","sessionId":<old>,"continuedInSessionId":<new>}` (read
in the 2.1.321 binary, where it is written when a conversation is moved to a
background session, which starts in another process from the old transcript;
seen in a real transcript about 2.5 minutes after a manual `/compact`, among
`/model` and `/login`, and which of the person's actions led to it is not
known). So the new session looks for the transcript that names it:
`TranscriptContinuedIn` looks through the transcripts in its own project folder
(one `/bin/sh` or PowerShell call for the folder; only the records come back)
and follows the records back, nearest first, up to 8 sessions (A handed to B
handed to C: C says `[B, A]`); a session is named once, so records that point
at each other end the line. A record counts wherever it is and whatever follows
it (a report of 2026-11-10: a conversation still listed as two agents; before,
only a record in a transcript's last 8 KB with no `user` or `assistant` row
after it counted, as Claude Code itself reads it), and such a session is in
`continues`: one that still polls keeps its own. A record no `user` or
`assistant` row follows in its transcript is also a hand-over as Claude Code
itself reads it, and the poll says so: `handed_over`
(`INBOX_HANDED_OVER_POLL_FIELD`, `TranscriptContinuedIn.handedOver`, only ids
`continues` names), through a line of such records only (A → B → C with a turn
in B after its record: C says `[B, A]` and hands over neither). The Inbox then
gives this session that id's items even while the old id still polls (issue
#4208; "A conversation that goes on under a new session id" in
`inbox-notifications-and-agents.md`). For that, one `awk` pass reads each
transcript that holds a record and prints `turn-after` right BEFORE a record a
row follows (`TRANSCRIPT_TURN_AFTER`; the PowerShell twin the same), so the
400-line cap can drop a record but never keep one without its mark. Of one old
session's records only the last counts (`transcriptHandedOverOf`: handed to B
and then to C, it is C's). While the session has a hand-over, each poll looks
at the old transcript's size (`<old id>.jsonl` in the folder the look read; a
stat, at most every `TRANSCRIPT_HANDED_WATCH_MS`) and reads it again only when
the size changed (`TRANSCRIPT_HANDED_WATCH_SCRIPT`, PowerShell twin
`transcript-handed-watch`): the first time its last 64 MB, after that only the
bytes appended since the last read (`tail -c +N`). A real turn in the appended
bytes (the person went back to the old session) or a later record to another
session ends the hand-over at that poll, so within one poll's wait (about 20 s);
an old transcript no longer there ends it too (the safe side). Once ended it
stays ended in that process, and a session found with none is not looked at
again. A cut or broken record is nothing. What a look finds is what one read
of the last 64 MB (`TRANSCRIPT_CONTINUED_IN_READ_BYTES`) of each of the 200
most recently written transcripts of a folder
(`TRANSCRIPT_CONTINUED_IN_FILES_MAX`) would find: each file's last 4 records
there, 400 lines at most. But each file is read once (#4393: before, every look
read every file again, an idle session every 10 minutes, and a look that ran
out of time left its loop running): the module keeps, in memory only and per
instance, each file's identity (inode; creation time on Windows), size,
modified time, where its next read starts, a `cksum` of the 64 bytes before
that, and its last records as ids and byte offsets (`TranscriptScanFile`, never
a transcript's words), and passes that to the next look on stdin. An unchanged
file is not read; one that grew under the same identity is read only from
where the last read stopped (a file with no record yet from 4 KB before its
end, so a record written across the cut is read whole); anything else (a new
file, a cut, shrunk or replaced one, one written again past its old size, the
same size at another time) is read whole again, so a clock that went back only
costs a re-read. Lost state (a reload, `/clear`, another process) costs one
read of the folder, never a wrong answer. A look reads at most 256 MB
(`TRANSCRIPT_CONTINUED_IN_PASS_BYTES`), the newest files first, and starts no
file after 8 s (`TRANSCRIPT_CONTINUED_IN_PASS_SECONDS`); one that left files
answers what it found so far (in `continues`, never yet in `handed_over`) and
the next look goes on 2 s later; only a look that read every file counts
toward the waits below or settles the line. Each call is one `/bin/sh` that
reads one bounded byte range at a time with `dd` (macOS `tail -c` is about 25
times slower) and loops in the shell itself, so a call killed at its 20 s
(`TRANSCRIPT_CONTINUED_IN_TIMEOUT_MS`) leaves at most that one range behind;
a failed call, or a file whose read a tool in the script failed (no `next`),
keeps what was known and counts as a look, so it is tried again only after the
waits below. A symlinked transcript is read through its link (`stat -L`). A
last line with no newline is read as it stands (a finished record there
counts) and read again once the file grows. On a made-up folder of
200 transcripts (1.3 GB, eight of 64 MB) on an M-series Mac, one look used to
take 30 s and 39 s of CPU (past its 20 s, so it found nothing, twice at each
start, and every hour); now the first read of the folder takes six looks of
about 1.5 s CPU each, and every later look of an idle session about 20 ms.
Looked for at the session's first poll in a process and, while
nothing is found, 5 more times over about a minute (the record is written just
after the new session starts), then once every 10 minutes
(`TRANSCRIPT_CONTINUED_IN_LOOK_AGAIN_MS`); once found, kept for the session in
that process. One look at a time (a read while one runs answers what is
known), and never at delivery: the poll just before a delivery
(`pendingNow(0)`) reads `continues` with `cached`, which answers what is known
and of the watch only the stat and appended bytes. The acknowledgement
(`delivered`) names the last poll's `continues` again, so an item taken for an
old id is recorded for it even after the Inbox restarted or another session
stands in for it now. A session that was already running gets the
new read without a restart: after an update the Inbox reloads its module
("Plannotator reloads itself after an update"), and the new module looks at
its first poll. The poll
sends both cases' ids in the one `continues` list, and only the hand-over
case's standing ones in `handed_over`. Version skew: an older Inbox ignores
`handed_over` (the `continues` rule: the old id keeps its own while it polls);
an older mod never sends it, and a newer Inbox then keeps the `continues` rule.
Not checked: a hand-over whose new transcript is in another project folder (a
worktree move) is not found.
Beside it, `exportSessionProject` (`controller.ts`) sets
`PLANNOTATOR_SESSION_PROJECT=claude-code:<session id>:<folder>`, the folder
the session's `plannotator_inbox` tool files under (`InboxLink.projectFolder()`,
the session root; with the tool off, `sessionProjectFolder` over the root, else
the cwd), so `plannotator inbox call` and `plannotator card` run from a
`cd`'d shell file under the same project. Set in `currentMod` (not awaited:
every hook, ExitPlanMode included, waits on that switch), at each top-level
`turn.start` and before each shell tool call (a `/cd` or a worktree move
between turns; each waited for at most `SESSION_PROJECT_EXPORT_MS`, 250 ms,
then left to finish behind the hook), written only when the value changes; a
failed write is retried at the next call. Wiring proof:
`inbox-session-project.test.ts` drives the real hooks. See "A session's project" in `inbox-foundation.md`.

**Ask this session.** Every launched server gets a 32-byte hex token
(`PLANNOTATOR_SESSION_BRIDGE_TOKEN`, `_HOST=claude-code`, `_MODES=turn`). Once
the ready file names the port, the timer starts `createBridge` (`bridge.ts`, the
pull-bridge client over `$.http.fetch` to `http://127.0.0.1:<port>`, no Origin):
an `ask` is submitted as a real turn (`$.prompt.submit`), identified at
`turn.start` by its header and last line (Claude Code frames a plugin prompt as
"The plannotator plugin sent a message: …", seen live), streamed back from
`turn.step` text/tool chunks, and finished from `turn.complete`'s `answer`.
`busy` = a MAIN-LOOP turn is running (pushed on `turn.start` / `turn.complete`, not only
at the next poll; a subagent's `turn.start`, which every hook hears, is ignored by `onTurnStart`: its end is never counted, so counting it left the session busy for good after a background subagent started, and the Inbox wake never delivered); `interrupt` aborts the running turn (`$.turn.abort`), except a turn another plugin's prompt started (below), which it refuses with `ok: false` and `OTHER_PLUGIN_INTERRUPT_TEXT` ("The session is answering a message from another plugin, so Plannotator will not stop it. Ask when it finishes instead.", `bridge.ts`);
cancel aborts our own turn, or, while it is still queued, confirms at once and
aborts its turn the moment it starts. A question still queued when the process
moves to another session (`/clear` queued in the turn it waits behind, or an
in-process resume) is dropped the same way: a pending `$.prompt.submit` can't
be withdrawn, so `currentMod` calls `PlannotatorMod.carryQueued`, which hands
every question prompt that may still wait in the engine (a live question's not
started, one Stopped while queued, one carried from an earlier switch:
`TurnTracker.queuedPrompts` / `dropQueued`) to the new instance's tracker. That
tracker aborts the turn when it starts, so no answer runs in the new
conversation, but the aborted turn's user row (the framed question, with its
drafts and context) and an interrupted marker stay in the cleared conversation's
transcript, where the model sees them on the person's next prompt: nothing can
withdraw it (a question Stopped while queued leaves the same). Each carried
prompt follows its submit (`QueuedPrompt`): rejected, it is forgotten at once;
taken, at the next turn's end, so a prompt the engine never ran can't abort the
same words asked again. The window then sees `session_gone`, and Ask again sends
it once (`inbox-ask.test.ts` and `turns.test.ts`; `ClaudeSession.clear` calls
the same `carryQueued`). Claude Code never raises a plugin's own hooks
for a prompt its code submitted (the debug log says "skipped: re-entry"), so the
mod's `prompt.submit` hook sees every OTHER prompt (the user's Enter, a
notification, another plugin); a turn whose text is exactly one of those is
never claimed, so a prompt the user typed can neither be streamed to
Plannotator nor aborted by a cancel, whatever it says. Another plugin's prompt
reaches `turn.start` inside the engine's "The <name> plugin sent a message:"
frame while `prompt.submit` saw it bare, so the match also strips that frame.
**Another plugin's turns are left alone:** a turn whose prompt `prompt.submit` saw with `origin.kind` `plugin` (any plugin but this one: ours never reach our hook and `fromUs` drops them), or a running turn such a prompt was delivered into (`turnId`), is recorded per turn id (`TurnTracker.isOtherPluginTurn`, cleared at its `turn.complete`), because that plugin (a connector that delivers its own messages as turns, such as Workspaces' BYOA) may read the turn's answer as the answer to its message. The mod never aborts it ("Interrupt and ask now" answers `ok: false`; a reviewer's Stop on our own Ask question whose turn such a prompt joined closes the question only, like a take-over) and never puts an Inbox reply into it (`steerableTurn` is null, so the poll's `send_now` is false while it runs: the window shows that the reply cannot go in sooner and the Inbox does not start the 5-minute auto-send for it; a reply the person or the Inbox marked Send now just before the turn started still waits, and the window may briefly read "Sending … now" until the mod's next `state` report (its 1 s tick says `send_now: false`, and the line then reads queued), as it can with our own Ask turn; either way the reply goes in once, as a turn, when the session is idle). Attribution comes only from `prompt.submit`'s origin: a turn nothing attributes to another plugin (the frame alone is not read, since it could be our own) and every turn the person or the engine started (`composer`, `bridge`, `task-notification`, `scheduled-trigger`, `peer`, ...) behaves exactly as before.
**Take-over** (`turns.ts`): a prompt typed or delivered while a turn runs fires
`prompt.submit` at Enter with that turn's `turnId`, and the engine folds it
into the turn's next model request. When that turn is our question's and the
origin is on an ALLOWLIST of messages the model must now answer (`composer`,
`bridge`, `slack-ping`, `channel`; never `peer` (owner's call: a peer
session's reply streaming into the panel is better than losing the reviewer's
answer), `task-notification`, `peer-send-message`, `scheduled-trigger`,
`observer*`, `coordinator`,
`projects-relay`, `auto-continuation`, `unclassified` or a kind added later),
streaming stops the moment the prompt reaches the mod's `prompt.submit` hook,
BEFORE `next(e)` runs the hooks beneath (a slow one cannot let the next step
through); the take-over is confirmed when `next(e)` resolves with the prompt,
and a prompt a hook beneath drops releases the hold. The step in flight was
requested before their prompt, so its output is held and released when the
question settles: at the turn's next `turn.step` (that request carries their
prompt) as `done` when the response before it ended the answer (`stop` chunk
`end_turn`, no tool call) and some answer text was shown, else as `taken_over`
(a thinking-only final response would otherwise settle an empty answer); or at `turn.complete` when no
step followed, as `done` with the turn's answer (their prompt then runs as a
turn of its own). The note reads "You typed into this session…" for
`composer` / `bridge` and the neutral "Another message entered this session…"
otherwise. From the take-over on, a cancel closes only the question and an
interrupt answers `ok: false`; Plannotator never aborts that turn. An interrupt
that arrives once the launch is not live here (a poll stays open past `/clear`
or a lease move) also answers `ok: false` and aborts nothing, as a question
there is refused `gone`. Plan review does not block the session
under the mod, so the status is never `blocked` and plan review gets real turns
too (verified live). Polls ask for 15 s (750 ms while our question streams, so
deltas flush), and stop for good on 401/403/404/405/503 (`404` = an older CLI
without the bridge), `closing`, or once the review settles. A loop that stops
because the server stopped answering (six failures in a row; `$.http.fetch`
gives up after 30 s, so a sleeping laptop or a paused server gets there in
about three minutes) is not the end: `run()` reports why it ended
(`BridgeEnd`), the controller clears the handle, and the timer starts a new
loop with the same token after 5 s, doubling to 60 s while the server stays
silent (`BRIDGE_RETRY_MS`), so Ask AI comes back once the server answers again.
A poll answered `superseded: true` (another client polled the server after us)
waits 10-14 s before polling again, instead of taking the server back at once
and starting a busy loop with the other client. It stays under the 15 s poll
wait, so two clients cannot line up. The Inbox's Ask AI runs the same client
(`InboxLink.startAskClient`; "Ask AI" in `inbox-messages.md`), started by a poll
answer that says a question waits, so a session with no question has none.

**Feedback while Claude works (#6472; the owner, 2026-12-28: "At once").** Feedback, a plan's requested changes and answered questions (`goesInAtOnce`, `delivery.ts`) join the running turn: `$.prompt.submit` with `wait: false`, the same words under the same plugin frame as at idle, never `asUser` (a review can carry comments the person did not write). Claude reads them at its next step, after the command under way, and the call resolves then; when the turn ends first they are a turn of their own. The text first says the user sent it (`feedbackMidTurnText`): Claude Code's own frame there names only the plugin. When the turn they joined ends, the comments come again, whole and once (`feedbackAgainText`), for whatever Claude left; only then are they marked delivered, so a quit before that is reported with the saved file, as at idle.

- **Our lines never say what to do with the feedback**, only "as it asks": a code review ends by asking Claude to discuss its findings before it changes any code.
- The repeat goes out at the next turn end when the end of the turn it joined was never reported, or when Esc dropped it. Requested plan changes do not come again once a newer version of that plan (same title) is open: it took them in.
- Feedback that joins a turn the module never saw start (a reload mid-turn) arrives whole, once.

- **Only for models seen to act on it, by exact version** (`TAKES_FEEDBACK_MID_TURN`, `delivery.ts`): Opus 5.6 and Sonnet 5.6. Any other (Fable 5.2, a model that comes out later) gets it at idle, as before. Real Claude Code 2.1.358, 2026-12-28, sent while it made files one by one. A code review with its default ending, 3 runs each: a verdict on every finding, no reviewed code changed, the task finished. Comments on a document: Opus did all of them in 2 of 2 runs with today's text (in one, auto mode blocked an edit mid-turn and the repeat got it done), Sonnet in 6 of 6 and Opus in 6 of 6 whole runs with earlier texts. With a first text that did not say who sent them, Haiku 5.5 refused them in several runs ("not from you"), once even after the turn; with a text that did, it did them 3 of 3, too few to trust yet. At idle it did them 3 of 3. Try a new model both ways before adding it.
- Approvals, "Decide in Claude Code instead", and the status line of a review posted to GitHub or GitLab correct nothing and wait for the turn's end, in a queue of their own so they never hold feedback up.
- Feedback also waits for idle during this session's own Ask question, in a turn another plugin's prompt started, and before Claude Code 2.1.333 (`TURN_JOIN_MIN_ENGINE`), which keeps such a prompt for a turn of its own. Pi and OpenCode deliver feedback after the run.

**The Plannotator Inbox (`plannotator_inbox` and the reply wake, `inbox.ts`).** Where `PLANNOTATOR_INBOX_TOOL` / `inboxTool` allows it at the first `session.start` (on by default here) and the Inbox is on on this computer (the mark `inbox/turned-on`, read by `inbox-turned-on.ts`; see "Off until the person runs it" in `inbox-foundation.md`), `register.ts` reads the Inbox's tool list once (`discoverInboxTools`: `tools/list` on its `/mcp`; a stopped Inbox is described by the list it last answered with, kept in `$.store` as `inboxTools`; with neither, the list bundled with the mod, `INBOX_DEFAULT_TOOLS` in `inbox-default-tools.ts`, generated from a real Inbox by `bun run scripts/sync-mod-inbox-tools.ts` and pinned to one by `inbox-default-tools.test.ts`) and registers `plannotator_inbox` (`inboxAgentTool`), a SEPARATE tool, never actions on `plannotator`. So once the Inbox is on, Claude Code has the tool even with no Inbox running: the first call starts it. With no `inbox/inbox.json` the link stays silent: no HTTP request and no file (no lease, no claims folder) until a call starts the Inbox, and the wake polls from the next tick after. With the tool, `inbox/inbox.json` present at the first `session.start` (an Inbox has run here) and `inboxReminder` on (default), the conversation's first prompt carries the reminder (`inboxReminderFor`, the line naming the tool's registered full name) as `prompt.submit` `context`, once per conversation (see `inboxReminder` under Config-only settings): the first prompt that is not `isMeta` and not a slash command (`inboxFirstPromptContext`); it counts as reached only once the prompt entered (a dropped prompt does not). A session the Inbox launched (`claude --bg`, approval "inbox-launched-agent-note") starts with the Inbox's wake, a prompt the plugin submits, which never reaches this module's `prompt.submit`; so a wake whose command carries `launched` gets the same reminder appended to its text, after a blank line (`InboxLinkOptions.launchReminder`, `launchReminderFor` in `register.ts`): under the same gate, once per conversation (none when this conversation's first prompt had it, here or by the store's record), and once that turn was taken it counts as the first prompt's, recorded in `inboxReminderSessions`, so a prompt the person types later carries none (`inbox-launched-reminder.test.ts`). `prompt.submit` `context` exists on the mod's floor engine (checked in the 2.1.287 binary: it becomes a `hook_additional_context` row, `hookName: "prompt.submit"`). A **resumed** conversation (`--resume`, `--continue`, an in-process `/resume`, a fork: `$.session.messages()` already holds an assistant row when this process first sees the conversation, at its first `prompt.submit` or main-loop `turn.start` here, `conversationResumed`) gets the session's open Inbox threads on its first prompt here (`readSessionThreads`, bounded by 1.5 s, the Inbox never started; nothing when there is no open thread or no Inbox), and the Inbox is asked once per conversation, not on every prompt. The conversation is classed at that first sight whatever `session.start` has decided yet, so a first prompt that outwaits the gate below (and goes on with no context) still leaves it fresh, and the next prompt carries the reminder. Whether a resumed conversation also needs the reminder is the mod's record in `$.store` (`inboxReminderSessions`, `STORE_INBOX_REMINDER_SESSIONS`: session id to the time its first prompt entered with the reminder, the newest 500 kept), read when that first prompt is submitted: a session id in it gets only its threads; one without it (a conversation from an older mod, whose `prompt.context` block was never in the transcript, or from before the Inbox ran here, or with the reminder off then) gets the reminder too, once, and is recorded. A fork has a new id, so it gets the reminder again (a duplicate line, accepted). An in-process `/resume` back to a session id this process already saw gets its threads again. **Why not `prompt.context` or `classic.SessionStart` (#2243).** Before #2243 the reminder was a `prompt.context` block and the resume list a `classic.SessionStart` hook matched on `source: "resume"`. On Team/Enterprise accounts (and wherever managed settings seat it) Claude Code's built-in `cc-plugin-sec-default` runs in the `prepend` tier and sends events past every user-tier hook: in 2.1.314 `classic.*`, `prompt.context`, `prompt.section`, `prompt.attachment`, `prompt.compose`, `skill.prompt`, `attribution.text`, `session.compact` and `settings.read` (read from the binary). For every hook the engine passes by that way, Claude Code prints `plannotator: its <event> hook was skipped. "cc-plugin-sec-default" runs first and sent the event on past it.` once per session id (each startup and `/clear`), and queues the same line as a hidden note to the model. **A matcher does not prevent it:** the host trims only the plugins above the first one that matches the event, and the guard (outermost, unmatched) matches every one, so a hook of ours whose matcher does not match is still in the chain and still reported (the `{ source: "resume" }` hook printed at every startup). Registration cannot depend on what the machine learned either: `on()` runs only inside `register()`, which runs before `$` exists (an `engine.create` step runs after it, and `$.store` is refused there until the fold), and `on()` after `register()` returned throws. So neither hook is registered anywhere now, and the old learned store key `inboxReminderContextWorks` is no longer read or written (an older mod that finds it still works). **What the guard still makes Claude Code print:** "its classic.PermissionRequest hook was skipped" at the first permission prompt of a session (the hook is matched on ExitPlanMode, which does not stop it; see Plan review) and "its session.compact hook was skipped" at the first compaction, where guarded users also get the plain reminder without the thread list. Subagents: the old `prompt.context` block also reached subagents' first messages (the engine computes one context for both); `prompt.submit` runs only for the main conversation's prompts, so subagents no longer get the reminder, as on guarded machines before. **The engine may raise a conversation's first events before the mod's `session.start` finishes** (seen live on 2.1.310: the first `prompt.context` returned about 230 ms before `plannotator_inbox` was registered), so `session.start` settles a promise with its decision (`reminderGate` / `settleReminderGate`) once the switch, `inbox.json` and the tool's registered name are known, also on its early returns (`-p`, the mod off) and on a throw, before it goes on to the commands and the `plannotator` tool; the first prompt's context waits on it, at most 2.5 s (`REMINDER_GATE_WAIT_MS`, `reminderGateDecided`). (2) After compaction, for everyone: the mod sets `PLANNOTATOR_INBOX_REMINDER` (`INBOX_REMINDER_ENV`) to the text at its first `session.start` (unset when the gate is off; `env.set` is not guarded unless managed `env` names the variable), and `hooks.json` has one `SessionStart` command hook matched on `compact`, `set \' ; printf "%s\n" "$PLANNOTATOR_INBOX_REMINDER" ; : ' ; [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false ; [Console]::Out.Write($env:PLANNOTATOR_INBOX_REMINDER + [char]10) #'` (timeout 5 s). It never starts the `plannotator` binary; the engine trims hook stdout, so an unset variable (mod off, reminder off, `-p`) adds nothing, and a set one adds `SessionStart:compact hook success: <the reminder>` to the conversation after the compaction: the one copy the conversation holds after it (the summary replaced the first prompt's). The command is a sh / PowerShell polyglot, because Claude Code runs a command hook in Git Bash on Windows, else in PowerShell (`-NoProfile`), never cmd. sh runs `set \'` (sets `$1`, silent), then `printf "%s\n" "$X"`, which prints the value byte for byte (a custom text's backslashes, leading `-`, `%`, quotes and `$(...)` included; an expansion's result is never run), then `: '…'`, a no-op whose quoted argument holds the PowerShell half. PowerShell reads `\'` as `\` plus the start of a single-quoted string that ends at the `'` after `:`, so it runs `set` (Set-Variable) with that string as a name, silently, then switches its output to UTF-8 without a BOM and writes `$env:PLANNOTATOR_INBOX_REMINDER` and one newline with `[Console]::Out.Write`, byte for byte with nothing in it run; the closing `#'` is a comment. Both PowerShell 7 (`pwsh`, which Claude Code prefers) and Windows PowerShell 5.1 print it, exit 0 (Windows). Unset, sh prints only a newline, exactly as the earlier `echo "$X"` did, and with the built-in text the bytes are the same as `echo` printed. Proved under sh, bash and dash (and PowerShell when installed) by `inbox-reminder.test.ts`, with a hostile value whose command substitutions would leave marker files. The `plannotator` CLI removes the variable at startup (`scrubModSessionEnv`, `apps/hook/server/mod-session-env.ts`, beside the bridge token and the host result file), so nothing a CLI the mod started spawns inherits it (Claude agent jobs, `claude -p`, included). Before each compaction installs (`session.compact`, not `precompute` or a subagent's), the mod sets the variable again, to the reminder plus a blank line and the session's open Inbox threads (or the reminder alone when there are none or the Inbox did not answer within 1.5 s; never starting it), so the same command hook prints the list (its command unchanged; only `hooks.json`'s description mentions the list), and the variable goes back to the plain reminder at the next main-loop step or turn, keeping thread ids out of Bash children's environment (see "The session's open threads" in `inbox-notifications-and-agents.md`). Gaps: `disableAllHooks` / settings hooks off (no command hooks, so a guarded user has no reminder after compaction); a nested `claude` that Claude itself starts from Bash inherits the variable, and if that run is `-p` (mod inert, nothing set or cleared) and compacts, it prints the parent's line. Tests: `apps/hook/hooks/mod/inbox-reminder.test.ts` (the session record's bound; the hooks.json command run under `/bin/sh` and `/bin/bash`, and PowerShell when `pwsh` is installed) and the engine harness (`apps/hook/tests/register.test.ts`, with an inline `prepend`-tier stand-in for the guard that does `next.to(e, 'append')` on `classic.*`, `prompt.context` and `session.compact` and reports each link of ours the engine bypassed, the trace the transcript notice comes from). The session's `PlannotatorMod` owns an `InboxLink` (one per session id, so `/clear` and an in-process resume follow the new id: the old link is disposed at `session.end` and the next hook makes one for the new id). A call (`tool.call`, answered by the mod) re-reads the registry, checks health against its `serverSession`, starts a stopped Inbox with `plannotator inbox --background` (a one-shot that detaches the Inbox into its own session and waits for it; never a browser tab), and proxies to `/mcp` with `project_path` = `InboxLink.projectFolder()` (the session's start folder, its root, which a shell `cd` never moves; see "A session's project" in `inbox-foundation.md`), or the agent's optional `project_path`, resolved against `$.session.cwd()` to its physical path by `$.fs.stat` with `resolve` (`folderRealPath`, `folder-stat.ts`; never a shell, since Claude Code's guard refuses a `$.process.run` whose argv repeats the call's `project_path`, see `early-run.ts`) and refused before the Inbox is reached when it is not an existing folder, or with "could not check" (the engine's error, one line, at most 200 characters) when the engine would not look or failed any other way: only ENOENT/ENOTDIR (as the code of the error or its cause, or in its message, or "no such file or directory"/"not a directory") counts as missing (`isNotFound`). A folder goes to the Inbox as named, which makes every `project_path` a realpath itself (`inboxProjectFolder`), so it is the same project, when the engine does not know `resolve` (version skew: a plain stat) or the resolved stat is not usable and nothing said missing (a link whose resolve the engine refused, `{ kind: 'other', isLink: true }`, its refusal, no answer): then a plain `$.fs.stat` decides, a folder or a link it will not follow going as named, as main's `cd -P` entered a linked folder; and `agent_session` = the host's real session id. The wake: a 1 s `$.clock.every` tick long-polls `/api/inbox/bridge/poll` (20 s) with a 5 to 60 s backoff that never gives up; a reply waits in the mod (unless the person pressed Send now: see "Questions and Send"; the mod then puts it into the running turn with `$.session.append`, unless another plugin's prompt started that turn) until the session has been idle for two ticks (a pending `$.prompt.submit` cannot be withdrawn, so a prompt the person typed, or a `/clear`, queued during a turn goes first: after a turn ends the reply goes 1 to 2 s later, at the second idle tick, on purpose). A reply the held poll hands out to a session that is already idle for two ticks goes in the moment the poll answers, not at the next tick (`startDelivery`, the one routine the tick and `poll` both call: it re-reads `isBusy`, so a turn that started since the last tick stops it, and `delivering` is set before anything is awaited, so the two never both start a hand-over; measured on the real link and a sandboxed Inbox: reply to `$.prompt.submit` p50 15 ms, max 24 ms, instead of p50 593 ms, max 1,009 ms; `inbox-handover-on-arrival.test.ts`). Then it is checked once more with the Inbox (an agent may have read it meanwhile), claimed once across processes (`INBOX_CLAIM_SCRIPT`: mkdir of `claude-code-mod/<session>/inbox/claims/<reply id>`), submitted (`inboxWakeText`), and acknowledged (`delivered`, retried until the Inbox answers). A wake Claude Code drops is not delivered: `$.prompt.submit` does not reject a prompt it refuses, it resolves `{ drop: <reason> }` while it holds plugins' input until someone types (after the person stops the session, Esc or a remote interrupt: "the session was stopped and nobody has sent input since"; seen too after an idle compaction), and `register.ts` turns any `drop` (not `undefined`, `null` or `false`; only a string is kept as the reason) into `PromptDropped` (`submitOrThrow` in `host.ts`). The hold (`InboxLink.hold`, `inbox-wake-hold.ts`) is set first, then the claim is given back, so input that arrives during that release still clears it; the reply stays pending, with no `delivered` and no `reported`. What the hold waits for depends on the reason (Claude Code's documented reasons, `dropKind`): the person's stop ("the session was stopped and nobody has sent input since"), a reason a retry would get again ("the host has ended its input", `--max-turns`, `--max-budget-usd`) or an unknown reason waits for the person's next prompt or a main-loop turn start, so it goes in at the idle after their input. A prompt that left the queue ("was removed from the queue before it ran"), or an unknown reason while a compaction runs or within 60 s of its end (`session.compact`, raised as it installs; `session.start` with source `compact` too), ends by itself: it is tried again after 2 s, 5 s, 15 s, 30 s, 60 s, 120 s and 300 s, and at once when the compaction is installed; refused every time, it falls back to waiting for input and says so (debug line `… after every retry; it waits for the person's next input`, breadcrumb `wake_retry_gave_up`). A compaction's end also retries a hold for input from an unknown reason however old (a long idle summarisation refuses at its start and is raised only as it installs), never one from the stop's reason, a final reason or one that gave up. The end runs in a `finally`, so a failed compaction hook leaves no compaction open, and one open for 15 min stops counting (`COMPACTING_MAX_MS`). A retry run ends when no reply is pending and none is still with Claude Code (a hand-over in flight, or one the tick gave up on). Once the person stops a main turn (`turn.complete` with `isAborted`: Esc, or Stop in the Inbox; never a turn the mod aborted itself, a question cancelled in the Inbox or one whose prompt started after its cancel, `TurnTracker.abortedByMod`), every refusal until their input waits for it, whatever its reason, and a retry already waiting becomes a wait for input: no retry reaches a turn they stopped. An Esc with no turn running raises no such event; then a retry relies on Claude Code refusing it with the stop's reason, which then holds. Only a hold for input is `held` (the window's "Stopped"); a reply waiting on a retry reads as any reply waiting on an idle session (`inbox-wake-hold.test.ts`). `session.compact` also re-arms the self-heal timer once the compaction is installed. While held, the mod tells the Inbox with `held: true` (`INBOX_HELD_POLL_FIELD`) on every poll and a `state` event when the hold starts or lifts (`held: false`), so the window says "Stopped: goes in when you type in that session" for the waiting reply (approval "inbox-stopped-reply"; see `inbox-window.md`). A review decision, and the classic-plan retry, dropped the same way wait in `submitDecision` (`controller.ts`) for the next prompt or turn start and are tried again; a decision is marked `settled/delivered` only once it went in, so a session that ends while it waits leaves it for a restore to report. A dropped "Ask this session" question ends `failed` with the engine's reason (an empty one gets the server's own fallback, "The session could not answer.", `SESSION_COULD_NOT_ANSWER_TEXT` in `bridge.ts`). A prompt typed into the reply's own turn takes it over as Claude Code folds it in; the mod never aborts it and never delivers the reply again. Two processes on one session: the session's inbox lease (`claude-code-mod/<session>/inbox/watcher.json`, the rules of the review watcher lease: the person's last process wins, 20 s stale) picks the one that polls and delivers, and the claim makes a lease race harmless; a claimant writes `alive` while its turn waits, and a reply whose claimant stopped for 60 s without `delivered` is reported once with a toast (the only toast the connection raises); one marked `delivered` whose acknowledgement was lost is acknowledged by the other process. The Inbox server reads these claim files too (`inboxClaimAbandoned`, `packages/server/inbox-stuck-delivery.ts`): a claim with `reported` and no `delivered`, or, once the session is gone, one whose `alive` is `INBOX_UNDELIVERED_AFTER_MS` old (60 s, in the shared contract), is a stuck reply the person may move to another session. A change to the claim folder's path, its `alive`, `reported` or `delivered` markers, or that cadence changes the Inbox's reading too. Nothing touches the system prompt; the tool list is fixed per process. Version skew: an Inbox without the bridge route (404) just leaves the poll backing off; an action the running Inbox lost answers "update Plannotator"; a `plannotator` without the `inbox` subcommand answers that the binary has no Inbox. An older Inbox ignores `held` (the reply's line reads Sending or Queued as before); an older mod never sends it, and each of its polls clears it.

**The Inbox turned on after the session started (`linkLateInbox` in `register.ts`).** A session whose first `session.start` found every switch allowing the Inbox (`PLANNOTATOR_INBOX_TOOL` / `inboxTool`, a session kind with the wake: not `-p`, not an Ask AI child, the mod on) but no mark saying on (`inboxLater`) reads the mark once at each main-loop `turn.start` (`inboxMarkOnNow`: one read; nothing at all once linked, or while a switch keeps the Inbox off). Once it says on, the session links before that turn's first request as a start would have: `registerInboxTool` (the silent spec while a `PLANNOTATOR_INBOX=off` start lasts) and `PlannotatorMod.linkInbox`, which makes the instance's one `InboxLink` (the wake, Ask AI's `ask` on its polls, auto reload); one at a time, once per process, never a second link or lease, and `/clear` or a resume after it links at once (`inboxTools` is set). The new link takes the process's off state (`inboxOffState`, `setInboxOff`) as a start's link does, so a session started with `PLANNOTATOR_INBOX=off` (or turned off with `/plannotator-inbox off`) still polls `inbox_off: true` and delivers nothing until `on`. A refused registration links nothing and is not tried again, as at a start. The first prompt's reminder is not given (that prompt is past). The mid-session `$.tool.register` is the call `/plannotator-inbox on` makes in a silent start; what is and is not proven of it is in "Starting with the Inbox off" below. Before this, only a `/reload-plugins` (a fresh module's `session.start`) or a new session linked. Tests: `apps/hook/hooks/mod/inbox-late-link.test.ts`.

**A hand-over that never lands, and a reply that cannot be claimed (`inbox-handover-watch.ts`).** `$.prompt.submit` waits for the session to be idle and resolves the moment Claude Code took the prompt as a turn (or `{ drop }`); it does not wait for the turn to end. So at idle a healthy hand-over settles within about a second. The tick watches the one in flight (`InboxLink.watchHandover`): once it has been unsettled for `INBOX_HANDOVER_STUCK_MS` (60 s, the shared `INBOX_UNDELIVERED_AFTER_MS`) of idle time (busy time, a turn the person or another plugin runs, is never counted; idle is summed tick by tick, each step at most `INBOX_HANDOVER_IDLE_STEP_MAX_MS`, so a laptop's sleep or a clock jump never counts as a minute), the link frees the queue (`delivering`, guarded by a run number so the stale delivery's `finally` never clears a later one's) and says on the poll why that reply has not landed (`undeliverable` with reason `handover_unsettled`). It does NOT write `reported` and keeps renewing the claim's `alive`: the submit may still land, and a claim the Inbox read as abandoned (`inboxClaimAbandoned`) could be moved with Send to another session and delivered twice. So the window keeps reading Sending. A pending submit cannot be withdrawn, so the reply is never submitted again here; if it lands after all, `delivered` is written and acknowledged once; if Claude Code refuses it (`{ drop }`), the claim is given back and the reply is pending again, held as a refusal on time is (a retry run goes on counting). A later reply gets a fresh submit. The link's own scripts (the session folder, a claim, a release) run with `cwd` set to the data dir, never the session's working folder: a process cannot start in a folder that is gone (the agent `cd`'d into a worktree that was removed since), which made every claim fail until the person typed. Seen live (2026-12-10): one reply sat "Sending" at an idle session for 36 minutes with no claim folder at all, so it failed before its claim, tick after tick, silently. Now every reason a reply was not claimed is counted per reply (`RepeatedFailure`): the same reply failing with `claim_failed` or `fresh_null` for `INBOX_UNDELIVERABLE_AFTER_MS` (60 s) is said on every poll while it lasts (`undeliverable: { id, reason, since }`, `INBOX_UNDELIVERABLE_POLL_FIELD`), and the Inbox logs one line when it starts or its reason changes (`packages/server/inbox-undeliverable.ts`; the reply itself is untouched). `claim_failed` now carries the claim's exit and stderr, or the engine's rejection text (such as the guard's early-run refusal, see `early-run.ts`). Breadcrumbs, written whatever `PLANNOTATOR_MOD_DEBUG` says: one line per event in `claude-code-mod/<session>/inbox/handover.log`, the newest 50 kept (`handover_stuck`, `handover_answered_late`, `not_claimed` with its reason, `lease_lost` when this process stands down because another holds the session's lease); ids, reasons and times only, never a message's words. Version skew: an older Inbox ignores `undeliverable` and already reads `reported`; an Inbox older than `inboxClaimAbandoned` keeps reading Sending as before. An older mod never sends the field. Tests: `apps/hook/hooks/mod/inbox-handover-stuck.test.ts`, `packages/server/inbox-undeliverable.test.ts`.

**Slash commands from the Inbox (`inbox-commands.ts`).** With the switch on (off by default, see "The switch" below), a message or reply whose words start with `/name args` runs that command in the session as if typed in the terminal. So a skill with `disable-model-invocation: true` starts from the Inbox, with `$ARGUMENTS`, its `allowed-tools`, its hooks and `context: fork`, and the transcript shows `<command-name>`.
- **Which commands.** By exact name, a skill, plugin command or user command of the session (`$.command.list()`, source `plugin` or `user`). A short name never runs a plugin's command: `/grill-me` is words when the session has only `mattpocock-skills:grill-me`. A name Claude Code itself has never runs, whoever else has it (`/clear`, `/model`; its bundled skills list as built-ins too, so `/loop` and `/code-review`). The commands Claude Code ships as its own plugins (`cc-plugin-…`: `/diff`, `/stickers`, `/buddy`) list as `plugin` and count as built-ins. MCP prompts never run. Whatever does not run goes in as words.
- **The Inbox's own names win.** `/ship`, `/side` and `/btw`, in any case (`inboxSlashOf` in `packages/core/inbox-slash.ts`), and a skill the message's skills block lists as "a Plannotator Inbox skill" (`/swarm`, `/create-routine`; `listsInboxSkill`) never run a command of the person's that shares the name. The Inbox skill's instructions stay in the message.
- **`//name …`** at the head of the words goes in as `/name …`, as words, and runs nothing. Only a name after the slashes counts: `// TODO` keeps both. The Inbox takes the slash off (`withSlash`), only while the switch is on.
- **Only the person's own press.** The server's `personsWindow` (`inbox.ts`) says whether a request is one: this computer's window (its Origin and `serverSession`), a paired phone, or a linked computer's window. The same function gates `/create-routine`'s grant, a permission prompt's answer and Send later's OK. A Send route marks the message `pressed` in the same write that stores it, so the mark survives a restart; a body that says `pressed` changes nothing. A program's call to the same routes (an agent with a shell, here or on a linked computer) writes as the person but has no mark: its words go in as words.
- **Never what the Inbox writes or sends by itself.** A routine's run, Ship's notes and reminders, a coordinator's messages and what the assistant passes on have no mark. Nor does a Send later message, at its time or by its Send now: the Inbox makes that Send as the window would, with nobody pressing (`pressedNow`). A message its session already took that goes there again (after a usage limit resets, or by Try again on a turn that ended in an error; `sendAgain`) loses the mark, so a command that already ran never runs twice: to run it again, the person sends it again. One moved to another session (`POST messages/:id/to`) keeps the mark only when the person makes the move. A Send that also ships (`/ship`, `ship_it`) runs no command either: Ship's instruction follows the words there.
- **The server reads the command, from the person's words alone** (`withSlash` in `inbox-person-words.ts`, called from `replyCommandWorded` in `inbox.ts`). The words are the reply's `own_words`, or a New message's body without its skills block and, for a PR's thread, its details (the PR's title and branch are other people's text), without New review's walkthrough sentence or the list of threads they mention (`typedWords`). A message that gives a Board card is never a command. The wake then carries `slash: { name, args, body }` (`InboxSlash`, `packages/shared/inbox/connection.ts`): `args` is everything after the name, and `body` is what else goes to Claude (their answers, files, a quote, where they wrote it, a step notice, the other skills they picked). None of that ever lands in the arguments. A Re-ask, a hand-off and a reply for one of the session's subagents carry no `slash`. An older Inbox sends none, so nothing runs there; an older mod ignores it.
- **The mod decides whether to run it.** `InboxSlashCommands` holds all of it and `InboxLink` calls it: `forDelivery` in `deliverNext` (reads `$.command.list` once per delivery), `hold` as the wake goes in, `forget` when no turn went in, `turnStarted` and `turnEnded` from `onMainTurnStart` and `onMainTurnComplete`. Never in `prompt.submit`: Claude Code never raises this module's `prompt.submit` for the plugin's own prompts.
- **A note turn that never starts** (#5897, below): the message reads Not delivered and nothing runs; Try again (`sendNotRun`) sends the command again: it never ran, so it keeps the person's mark. A late start runs it, once, unless the message was sent again or left for another session meanwhile. When only the conversation shows that the turn ran, or the plugins reloaded before it started, the thread says the command did not run.
- **A turn of its own.** A message that runs a command leads its own turn; `deliverNext` stops a group before one. Plain messages before and after it go in their own turns, each once.
- **The flow.** The wake goes in with the person's command replaced by one line (`commandStartsNote`: the command runs right after this turn; reply with one line, no tool calls), then `body`. Its header keeps the `msg_…` id and subject, and the reply reads delivered as any wake. The held command is found by that id in the turn's text as its turn starts (`$.prompt.submit` does not return the turn's id) and runs at that turn's `turn.complete` on the main loop (`$.command.run({ command, args })`, not awaited: the command's turn must not wait on the hook). When the turn was stopped, or Claude Code refuses the command, nothing runs and a toast says so. A dropped wake (`PromptDropped`) forgets the command; the reply is delivered and decided again later.
- **The thread says what became of it.** The delivery line ends in "Started /name" or "/name did not run" (the note turn was stopped, Claude Code refused it, or it is not a command the Inbox may run there, so its words went in as words; with the switch off, nothing is said), on the newest message, on earlier ones and on a tagged agent's line (`withSlashOutcome` in `packages/core/inbox-delivery-line.ts`). "Started", because `$.command.run` resolves as the command starts, not when its turn ends. The mod sends it on the `delivered` event (`slash: { name, ran }`), a second one when the first has gone, retried like any; the store adds it once to the `delivery` it has (`InboxDelivery.slash`). For a linked computer's thread it goes on as a second `far-delivered`, under its own key (`…:slash`), and is kept on the wake (`FarWake.slash`), so a computer that is linked again is told it too. A session or a linked Inbox from before commands gets the words and says nothing of them: its report has no `commands: true`, so the thread's Inbox records "did not run" itself (`slashOutcomeOf`). A thread that lives on such a linked computer has no record at all: the window says it (`packages/inbox/thread/slashNotRun.ts`, by the missing mark `slash-commands`).
- **Send now** on a waiting command never puts it into a running turn, where it would be words: it waits for idle and is not tried again at every tick (`noSteer`).
- **The switch.** Settings → Capabilities, "Run /commands from the Inbox": `config.json` `inboxCommands`, off when unset. It is one of the capabilities linked computers share (`slash_commands`, "One set of capabilities" in `inbox-machines.md`), so it is on or off for every agent, wherever it runs. The thread's Inbox reads it as it hands a message over (`slashCommandsOn` in `inbox.ts`): off, the wake carries no `slash` and the words go in as words. So it counts at once, for sessions already running too; no session reads it. No `command.run` hook is added (#1740): the mod only calls `$.command.run`.
- **Known limits.** A Claude chat Orca runs, while Orca has it asleep, is woken by Orca itself (`inbox-orca-chat-wake.ts`), so a command goes in there as words (read in the code, not tested). A linked computer's command too long to say twice in one outbox entry goes in as words. A session that ends, or reloads its plugins, during the note turn runs nothing, and the thread says "/name did not run" (`stop`); one killed there cannot say so, and the thread says only that the message was delivered. The other agents a Send starts beside the recipient (`starts`, `inbox-reply-starts.ts`, `newAgents.begin`) get copies the Inbox writes, with no mark: a command goes in there as words. The phone's contract has `delivery.slash` and its words (`mobile.md`); the phone app does not draw them yet.
- Tests: `apps/hook/hooks/mod/inbox-commands-delivery.test.ts` (a real Inbox and a simulated session: the run, a stopped turn, a refused command, built-ins, `//`, Send now, what the thread says, linked computers both ways), `packages/server/inbox-person-words.test.ts` (who may run one, what is read, the Inbox's own names), `packages/server/inbox-far-tags.test.ts`, `enabled.test.ts`, `apps/hook/tests/register.test.ts` (the engine's own `$.command.list` and `$.command.run`), `packages/server/inbox-update-switches.test.ts` and `packages/inbox/aboutAutoReload.test.tsx` (the switch), `tests/e2e/inbox-slash-line.spec.ts` (the line). `commandStartsNote` was tested clean room: one line and no tool call, 3 of 3.

**A reply Claude Code takes and never runs (#5897, `inbox-taken-wake.ts`).** A resolved `$.prompt.submit` means Claude Code took the prompt, not that its turn started: Claude Code 2.1.353 was seen taking one and starting no turn, and the reply read as delivered for 15 hours. So each reply that goes in as a turn has a state of its own, kept in its claim (`claims/<id>/`), and one kind of proof: a turn, or a row of the conversation, that names it (`(msg_…)`, on the first line of every wake). Two replies that went in together are proved one by one.

| State | In the claim | Moves to | Who moves it, on what proof |
| --- | --- | --- | --- |
| Waiting | no claim | Taken | The session's process that wins the claim, when Claude Code takes the prompt |
| Taken | `by`, `alive` | Ran | That process: a main turn of the mod's own names the reply (`onMainTurnStart`), or, after `INBOX_TAKEN_NO_TURN_MS` (60 s) of idle or as the session ends, the conversation has a new row naming it. A conversation that cannot be read (`INBOX_CONVERSATION_TIMEOUT_MS`) also counts as ran, as before #5897: never a false "Not delivered" |
| Taken | | Not run | That process, at the same two moments: the conversation was read and has no new row naming it |
| Taken | | Waiting | That process, when Claude Code refuses the prompt (`{ drop }`): its claim is given back |
| Taken | `reported` | Not delivered, may move | The session's next process, when the one that took it died before it could say: whether it ran is not known, so it never goes in again by itself |
| Taken, by Send now | `in_turn` | Taken | The session's next process, when the conversation has the reply whole: it stands there unread, so Claude is pointed at it (`leftBehind`, `followUp`) |
| Taken, by Send now | `in_turn` (`<pid>`, then the person's words when they went in apart from the note; `0` once its own process left it unread: the session closed, `/clear`) | Waiting | The session's next process, only when nobody holds it (looked at once `alive` is 5 s old, not after the minute) and the conversation, read twice 3 s apart (a failed read is tried once more), has neither the reply nor those words (`leftBehind`) |
| Not run | `no_turn` (`<since> <before>`) | Ran | The process that took it, when a late turn names it; or the session's next process, when the conversation has a new row naming it (`adopt`) |
| Not run | | Waiting | Only the person: Try again (`store.sendNotRun` removes its claims), or a newer reply of theirs waiting in its thread, which it goes in with, first (`takeAlong`; never one of the Inbox's own notes) |
| Ran | `delivered` | | Final |

- **A new row** is one more than the conversation had before the hand-over (`before`): a reply sent again after a failed turn has an old one. When the conversation cannot be read at the hand-over, the count is 0 for a reply this session was never handed, and for one it was (`handedOver`, in memory) the first read that works gives it. A compaction keeps the old rows (seen on 2.1.357).
- **Whose turn.** `PlannotatorMod.onTurnStart` hands over every main turn's words and whether it is the mod's own (`TurnTracker.isOwnPlainTurn`: never one `prompt.submit` announced as someone else's, a question's, or one the mod aborts). Seen for real on 2026-12-23: `turn.start` carries the framed words and the conversation holds the row already, on 2.1.287 (panel mode), 2.1.353 (the VS Code extension's binary in panel mode) and 2.1.357 (terminal, `claude --bg`). `$.prompt.submit` resolves in the same millisecond as `turn.start`; an open menu, a running turn or a slow `UserPromptSubmit` hook keeps it pending (`handover_unsettled`), and a hook that blocks it resolves `{ drop }`. Busy time and a compaction never count toward the minute (`idleStepOf`).
- **Before a reply that did not run goes in again** with a newer one, the conversation is read again (`ranAfterAll`): it may show the reply only now. Not readable: it stays, and the newer one goes in alone. The next process that could not read it looks again every tick.
- **A process that only stopped keeps its reply.** `in_turn` names it: while it runs, however old `alive` is, the claim is not given up (`inboxClaimAbandoned`), and Send to another session is refused (`inboxHeldInTurn`): it still puts the reply in once it goes on. The Inbox keeps the start of that process in `holder` when it sees it run as the reply goes in (`into_turn` names its `pid`). Only such a process is known gone at once, also as a zombie or when another one has its pid; without that, the minute of any other claim counts.
- **Resumed twice at once,** both processes find the claim of the one that is gone. One takes it over (`INBOX_TAKE_OVER_SCRIPT`, only while `in_turn` still names the gone one); the other finds the claim is no longer that one's and leaves it.
- **A Send now no request carried is never Delivered.** Claude Code keeps it as a note for the next request, which `$.session.messages()` does not list; `leftBehind` reads the conversation as the next request carries it (`Host.requestTexts`, `as: 'api'`), where the note can stand inside a tool's result. A version that can't give that: not readable, so the person decides.
- **On a linked computer** the agent's Inbox tells the thread's when such a claim is given up (`far-delivered` with `stuck`), and the line there says Not delivered too, also after a restart (`inbox/far-in-turn.json`). The session is there again: its Inbox holds the reply back until the thread's computer answered `stuck: false` with `theirs` (`tellFarAbandoned`, `goesOn`), since the person may have moved it or taken it back while the two could not reach each other. The link is down: it waits, over a restart of either Inbox, and goes in by itself once the link is back. A computer too old to answer, or unlinked before it was told: it goes in at once. Unlinked after that: it does not go in, since the line there still says Not delivered and the person may move it (`stuck_told`).
- **The conversation goes on under a new session id** (`inbox-continuations.ts`): the claim of the session that answers for it now decides, else the nearest one's (`noTurn`, `familyOf`). A hand-over never moves a reply out of Not run: `pendingOf` leaves it out for the new session until the person acts, as above.
- **In the window** the reply's line, and the thread's row, say Not delivered with Try again, also when later messages are under it: it never folds (`no_turn` on the thread's messages, `lost` on the row, both from `store.lostReplies`). Try again sends every such reply of the thread. `handover.log` gets one `taken_no_turn` line and the poll's `undeliverable` says it for the Inbox's log only.
- **Known limit.** Which session goes on for which is kept in the Inbox's memory. After an Inbox restart, whichever of the two sessions polls first gets the reply.
- **Known limit.** A prompt cannot be withdrawn: if Claude Code runs the lost one after it was sent again, it runs twice.
- `delivered` carries `began_turn: true`, so an Inbox that heard `busy` first still ties the turn to its reply.

Version skew: an older Inbox ignores the file and keeps such a reply undelivered; an older mod never writes it. On boat there is no mod: a message is delivered when Claude Code's stream repeats it, which comes after that turn's `init` (seen on 2.1.357, on this kind of stream started locally). Tests: `apps/hook/hooks/mod/inbox-taken-no-turn.test.ts`, `packages/server/inbox-stuck-reply.test.ts`, `packages/server/inbox-session-off-linked.test.ts`, `packages/inbox/sendNow.test.tsx`.

**Inbox off for one session (`/plannotator-inbox off` / `on`).** The argument on the existing command; no argument or any other word opens the Inbox as before (`inboxOffArgument`, in the shared contract). The texts and the rule live in the contract (`INBOX_OFF_*`, `INBOX_ON_*` in `packages/shared/inbox/connection.ts`, copied into `inbox-contract.ts`). Off belongs to the running process and lives in memory only (the owner's design, 2026-11-28): it survives `/clear`, a compaction and an in-process switch to another session, and ends when the process exits, so `claude --resume` in a new terminal starts on. Nothing is written to disk or `$.store`. In the mod (`register.ts`): `command.run` handles `off` and `on` before the reviews gate, so the desktop app's Code tab (no review commands, the skill holds the name) turns it off too instead of opening the Inbox. `answerInboxOff` sets the process's off state (`inbox-off-state.ts`, on `globalThis`, so a plugin auto reload keeps it, and a still-owed sentence), the session's `InboxLink.setInboxOff`, and `PLANNOTATOR_INBOX_REMINDER` to the off sentence, and answers the notice with the off or on sentence as `context`; `on` clears it for the whole process. While off, `InboxLink` keeps polling with `inbox_off: true`, keeps every reply, message and Send now pending (the `held` gate, but the person typing does not lift it), and `callTool` refuses everything but `read_thread`, `search` and `get_guide_brief` with the one line (`INBOX_OFF_TOOL_TEXT`). A compaction prints the off sentence (the compact hook's variable), and the first prompt of a conversation not yet told carries it (after `/clear`; `inboxOffCarriesAcrossClear`, one function, so the rule can flip), whatever the reminder switch says. A conversation that starts while off is not counted as briefed, so after `on` its next prompt gets the reminder, rules and threads as a fresh one would. Typed while a turn runs, Claude Code may drop the answer's `context` (the `immediate` registration's mid-turn path), so the sentence is also owed: the next prompt carries it, and a held reply the link submits itself carries it first in its own turn (`owedSentence`), so the reply never reaches the agent before it. "Ask this session" keeps working while off: it is the person asking, not the agent sending, so the session bridge never reads the off state. Pi (`apps/pi-extension/inbox.ts`, `index.ts`; one session per process: `on` clears all, and off carries to the next session id in the process) and OpenCode 1 and 2 (`cli-bridge.ts`, `index.ts`, `server.ts`) and the DeepSeek Harness (`apps/dsh-plugin/tool.ts`), which hold many sessions per process, keep it per session id in memory (`packages/shared/inbox/session-off.ts`), read by the shared `InboxWake` and `InboxAgentConnection.callTool`. OpenCode 1 refuses a subagent's send, and gives it the off sentence instead of the reminder, when its parent chain reaches a session turned off (`openCodeRootInboxOff`, `openCode1ReminderLine`). The DeepSeek Harness has no Inbox reminder and its plugin API gives a command no hidden context (a `followup` starts a turn, a `steer` only reaches a running one), so its agent learns off from the refusal. Version skew: an older mod or skill ignores the argument, so `off` there opens the Inbox; an older Inbox ignores the field. Tests: `apps/hook/hooks/mod/inbox-off.test.ts`, `apps/hook/hooks/mod/inbox-off-state.test.ts` (a reload, a new process), `apps/hook/tests/register.test.ts` (compaction, `/clear`, `on` after `/clear`, the reminder switched off, mid-turn `on`, the desktop app), `packages/shared/inbox/agent-link-off.test.ts`, `apps/pi-extension/inbox-off.test.ts`, `apps/opencode-plugin/command-interception.test.ts`, `apps/opencode-plugin/inbox-off.test.ts`. The window's side: "A session with its Inbox turned off" in `inbox-window.md`.

**Starting with the Inbox off (`PLANNOTATOR_INBOX=off`).** The same off state, from the first moment, with nothing about the Inbox injected by Plannotator's runtime (the owner's request of 2026-11-29). The mod reads the variable once per process, at the first `session.start` where the mod runs, also before the Inbox was turned on here (then a bare `/plannotator-inbox` opens it without briefing, and the module a later reload loads finds the session silent; `/plannotator-inbox on` with no Inbox tool in the session ends the start and is then answered as without the variable) (`readInboxStartOff` in `inbox-start-off.ts`, on `globalThis` like the off state, so an auto reload neither reads it again nor forgets it), and sets the off state. While that start lasts (`inboxSilent`): `registerInboxTool` discovers the tools and builds the link (it polls with `inbox_off: true`, so the window shows the label and replies wait) but does not call `$.tool.register`; `PLANNOTATOR_INBOX_REMINDER` stays unset, so the compact hook prints nothing; no prompt carries the reminder, threads or the off sentence (they all need the registered tool name), also after `/clear`; a typed `off` answers the notice with no `context`; a bare `/plannotator-inbox` opens the Inbox and shows its address with no briefing (`openInbox(…, brief)`). `/plannotator-inbox on` registers the tool in the running session; only when the engine returns its name does the session leave the start (`registerSilentInboxTool`): then it is the typed `on` above (the on sentence as `context`, the reminder at the next prompt where the reminder applies, since the gate was settled with `reminderAfterOn`), and a later `off` is the typed off. A refused registration leaves it silent and off and answers `INBOX_OFF_NOTICE` (when the call throws, `$.ui.log` names why; a call that returns no name logs nothing). If Claude Code never offers a tool registered from inside a command, `on` cannot work in such a session, and the person sees only that notice, with no hint to start again without the variable (unproven either way). With the reminder switched off, or before any Inbox has run here, `on` brings the on sentence and the tool and nothing more, as a session that started on gets the tool and nothing more there. In the Claude desktop app's Code tab (`reviews: false`, `enabled.ts`) a bare `/plannotator-inbox` goes past the mod to the skill, whose "Using the Inbox" section briefs the agent; whether the variable even reaches the desktop app, or a value set in `settings.json` reaches `$.env.get`, is unproven. Still in the agent's context while off: the Inbox note in `~/.claude/rules/plannotator-inbox.md` when installed, and the `plannotator` skill's description. That Claude Code offers a tool registered mid-session to the model on its next request is plausible, not proven by a test here: the engine harness (`apps/hook/tests/register.test.ts`) answers `tool.register` with its own hook and never shows a request's tool list, and an auto reload, the one other mid-session registration, records only that the call succeeded. Pi keeps `plannotator_inbox` inactive until `on` (the `onInboxStartOffChange` listener in `apps/pi-extension/inbox.ts`); OpenCode 1 and 2 and the DeepSeek Harness keep it listed (see the `PLANNOTATOR_INBOX` row in `environment.md`). Tests: `apps/hook/hooks/mod/inbox-start-off.test.ts`.

**A `plannotator-inbox` MCP entry beside the tool.** The mod reads no MCP settings and is unchanged by one. The T3 Code setup (`plannotator t3 --help`) adds `claude mcp add -s user plannotator-inbox -- plannotator inbox mcp --t3`, which interactive Claude Code loads too: there, with no `T3CODE_THREAD_ID`, the shim answers with no tools (`inboxT3EntryIdle`), so `/mcp` lists a `plannotator-inbox` server with no tools and the session has only the mod's `plannotator_inbox`. An entry without `--t3` (one a person added by hand) lists the Inbox's tools as before, and its calls send as the session: the tag is not reliably in that server's environment (Claude Code starts it as it starts, beside or before `session.start`), so the shim reads the `CLAUDE_CODE_SESSION_ID` Claude Code gives its MCP servers ("Claude Code's own MCP client" in `inbox-foundation.md`, #3309). See "T3 Code" in `inbox-notifications-and-agents.md`.

**The session's name in the Inbox's To picker (`noteSessionName`, `sessionNamesAfterCommand`).** A session named with `/rename` shows that name; an unnamed one reads as it always did (owner's decision on #2450, 2026-11-01). The engine gives a plugin no way to read a session's name: no `$` call has it, no module event carries it, and `session_title` is only on the classic inputs, whose hooks cost a "hook was skipped" line every session on a guarded account (#2243), so **never add a classic hook for it**. A second `command.run` hook, matched on `rename` and `clear` (aliases resolved: `/name`, `/reset`, `/new`), writes `$.store`'s `inboxSessionNames` (session id → name, newest 500, each name cut to its first 200 characters, `INBOX_SESSION_LABEL_INPUT_MAX`, the most the server reads), and each poll reads it, `""` for none. `$.store` and not `$.state`: `$.state` is held for the session, and a `--resume` is another process that has to find the name. A `--resume` reuses the session id (`--fork-session` is what makes a new one), so the entry is found again; the engine restores the name for itself from the transcript and tells no one.

The hook calls `next(e)` first and returns its answer untouched: a command that threw names nothing, and `/clear` has moved the session id by then. A real session on 2.1.316 showed no credit line (`plannotator: …`) on `/rename` or `/clear` with this hook in place; that is the one version it was watched on. The command never pays for the label: `$` failing before `next` only skips the name, and the write after it is bounded (`SESSION_NAME_WRITE_MS`, 500 ms), so a store that never settles leaves the name unkept and the answer on time. It writes only a change, because the record is read and written back whole and a write of nothing new could only undo another session's. It writes once `session.start` has decided the mod is on, or before it has decided, since a first `/rename` can beat it; a `/rename` in that gap with the mod off leaves an entry nothing reads, and after the decision the knob-off hook passes straight through. Read from the 2.1.316 binary, same shape in 2.1.312:

- `/rename <name>`: `e.args` is the name. `/rename` is `local-jsx`, so on every interactive path `next(e)` resolves with no `text`: `args` is all there is. Its final name can differ: if another live session on the machine holds it, the engine picks another, and the label still shows what was typed.
- Bare `/rename`: the model makes the name up, and neither `args` nor the answer has it. The session then reads as unnamed, since the name it had is no longer its name.
- `/clear`: the engine writes the name onto the new session id (`clearConversation`, `T` → `saveCustomTitle`), so the name goes with it. `/clear <name>` names the session it left and the new one has none. A new instance starts with the next event (`currentMod`), so the label follows then.
- Not seen, and showing no label: `claude --name`, a rename from a phone or the bridge (`saveCustomTitle` with source `remote`), the resume picker's rename, a fork, a name given before this version. A plan approval's "clear context" reaches the same clear with no command, so the engine keeps the name and the new id has no label until the next `/rename`.

**The transcript's title first (`TranscriptTitle`, `claudeTranscriptPaths`, issue #2450).** Most of the misses above are names the engine wrote to the transcript as a `custom-title` line (`{"type":"custom-title","customTitle":…,"sessionId":…}`): a bare `/rename`, `claude --name`, a rename from a phone, the resume picker's. So each poll's `label` asks the transcript first and falls back to the `/rename` store only when the transcript has no say (`sessionTitleOf` in `register.ts`). The transcript is `<CLAUDE_CONFIG_DIR, else $HOME/.claude>/projects/<folder with every character but letters and digits turned into "-">/<session id>.jsonl`, tried for the first root, the root and the cwd; a folder whose slug passes 200 characters is skipped (the engine adds a hash there), and a session id outside `[A-Za-z0-9._-]` is never a path. It stays cheap on every poll: a `$.fs.stat` per poll and nothing more while the size is unchanged; when it grew, one `/bin/sh` (5 s timeout) reads only the new bytes (`tail -c +offset | head -c length | LC_ALL=C awk`, `TRANSCRIPT_TITLE_SCRIPT`) and prints the `custom-title` lines plus an `end:` line, so a half-written last line is read again whole next time. The first read is the last 4 MiB at most, and so is any read past 4 MiB of new bytes (read from the end). A last line with no newline yet is read again whole once the file grows, never on every poll. The latest title of this session wins (another session's line, a quoted mention in a message and a line that does not parse are skipped; 200 characters at most); `""` is a title cleared. A file that shrinks is read from its end as new; another inode under the path (the script prints `ls -di`'s) is a rewrite at any size, so the old title is dropped and the new file's end is read; a transcript not found is looked for again after 60 s. A failed or timed-out run keeps the last title and the offset, waits 5 s before the next try, doubling with every failure in a row (a skip does not start it over; only a read that works does) up to 5 min, and the third failure in a row of one region skips it (`TRANSCRIPT_TITLE_FAILURES_MAX`). A rewrite to exactly the same size is seen only when the file next grows. The server refuses a title that reads as "You", since the session's own model can append the line. Limits: Windows (no `/bin/sh`), an over-long project path, and a title older than the last 4 MiB at the first read fall back to the store. A model could write a `custom-title` line with a tool, but the label is display only and routes nothing. Tests: `apps/hook/hooks/mod/inbox-session-title.test.ts` (real temp transcripts and a real `/bin/sh`; `CLAUDE_CONFIG_DIR` in a scratch folder, never the real `~/.claude`).

**The model and effort on each poll (`INBOX_MODEL_POLL_FIELD`, `INBOX_EFFORT_POLL_FIELD`).** Every poll sends `model`, the main loop's model id from `$.session.model()` (`readModel` in `register.ts`), and `effort`, the level of the main loop's latest model request (`low` to `max`). The engine has no call that reads the effort, so the `turn.step` hook keeps it (`mainEffort`): it is unknown until the first request after the module loads, and a model without effort sends none. A failed read sends nothing, and the latest poll stands. The Inbox shows both on the Agents section's hover card (`inbox-window.md`).

**The context window's fill on each poll (`INBOX_CONTEXT_POLL_FIELD`).** On an engine at or after `SESSION_USAGE_MIN_ENGINE` (2.1.322, the first whose hooks-module types document `$.session.usage()`; decided from `$.session.version()` as Send now is, since `claude plugin validate` refuses testing the noun itself), every Inbox poll sends `context`: `$.session.usage()`'s `context.percent`, the status line's `used_percentage`, a whole number 0 to 100 (`readContextPercent` in `register.ts`). The plain call is free (no token count). An older engine, a session before its first response, or a failed read sends nothing, and the Inbox clears the figure: the latest poll stands. The Inbox shows it on the Agents section's hover card (`inbox-window.md`).

**The plan's windows on each poll (`INBOX_PLAN_LIMITS_POLL_FIELD`).** On the same engines, every poll sends `plan_limits` when the session runs on a plan: `$.session.usage()`'s `rateLimits`, the five-hour and the weekly one, as `{ window, used_percent, resets_at }` (`readPlanLimits` in `register.ts`). As Claude Code last heard them in an answer; nothing is asked of anyone. The Inbox says when one passes 80% and 95% ("A plan's limit" in `inbox-coordinator.md`).

**Plannotator reloads itself after an update (`auto-reload.ts`, owner approval "cc-auto-reload", 2026-11-07, with its 19:00Z addendum).** One judge: the Inbox. The mod's Inbox link sends `auto_reload: true` on every bridge poll (`INBOX_AUTO_RELOAD_POLL_FIELD`), and while `claudeSessionOutdated` (the rule Settings → Agents and the sidebar show, from the poll's `plugin` field and Claude Code's plugin registry) says the session is outdated with fix `restart`, each poll answer carries `reload: { installed }` (`INBOX_RELOAD_FIELD`, `reloadOfferFor` in `inbox-sessions.ts`). No running Inbox, no offer: the session keeps today's manual `/reload-plugins` path. Turned off (`PLANNOTATOR_AUTO_RELOAD=0`, config `autoReload: false`), the host has no `runReload`, so no `AutoReload`, no `auto_reload` on the polls, and the manual path; the Inbox tool is unchanged. It is read with the other switches at a loaded module's first `session.start` (a Claude Code start, or a `/reload-plugins` that loads the module again; a `/clear` keeps the decision), from `config.json` by the mod itself; an unreadable or broken file reads as on. Version skew: the Inbox is unchanged (it offers a reload only to a poll that carries `auto_reload`, old or new), and a plugin older than the switch ignores it, so its one auto reload loads a plugin that reads it. `fix: "update_plugin"` (the installed plugin is itself behind the Inbox) and a `--plugin-dir` or directory-marketplace session never get one. From the Inbox tick (a `$.clock` timer, never a hook a turn waits on; not awaited by the tick), `AutoReload` runs `$.command.run({ command: 'reload-plugins', args: 'plannotator' })` once per installed version per session, only when `reloadBusyReason()` is null (no main-loop turn or Ask question; no open review or decision waiting to go in; no Inbox reply handed out, being delivered or put into a turn, no Ask AI client: `InboxLink.hasWorkInFlight`), no prompt is on its way in (inside `prompt.submit` until the hooks beneath finish, with no time limit; then, for one that entered as a new turn, until its `turn.start`, or 30 ticks for one that starts none), and the prompt box is empty (`$.prompt.read()`, which never rejects and reads `''` where no box is mounted, such as under a full-screen panel). The record is `$.store` `autoReloads` (session id to `{ version, at, from, outcome, tried }`, newest 50; `tried` holds the session's last 10 versions, so an Inbox that names A, B, A, B runs twice, not four times), so it outlives the reload: a reload that loads nothing new is never tried again and the Inbox keeps the manual notice for that session (the fallback; no retry). Nothing runs until the store kept the `pending` record (written, then read back with the same `at`): a store that refuses (over 4 MiB in all) or fails means no reload, tried again 60 s later, never a loop. The module also keeps the versions it ran for in memory (shared by its instances, so a `/clear` does not run again), a backstop for a store that loses the record later. Background agents and subagents never hold it (follow-up approved 2026-11-07T21:09Z: the owner asked that it "never stop work", and a live `/reload-plugins` with a real module swap under a running two-step background agent left the agent finishing both steps on the new code): a turn with an agent id is not counted at all, neither as busy nor as the main turn, and `$.agent.list()` is not asked. After the store calls the box and every other gate are checked again, the last of them with no await before `run()`; when one fails then, the record is put back as it was (a put-back that fails leaves it `pending`: that version is not tried again in the session). Each reason a look stops is a debug line, once per change of reason. A run the engine refuses before it runs (after an Esc with no input since) is tried again only after the next main-loop turn starts, at most 3 times per version (a newer version is tried at once, so an idle session nobody writes to does not stay on an old one); the refusal is written only over that run's own `pending` record, never over what a newer module wrote. Never `--force`: Plannotator declares no MCP or LSP servers, so `/reload-plugins`' prompt-cache stop comes only from another plugin's pending change, and forcing would apply it and re-read the conversation uncached; the stop's text is shown and the fallback applies.

**Agents reload when written to (`inbox-reload-hold.ts`).** The offer above goes by itself only to the person's own sessions and to a coordinator's own chat. It is held for an agent a coordinator looks after (live or done entry here; on a linked computer, a thread that has another Inbox's coordinator note of kind `start`, `send` or `tell`), and for one whose threads are all archived. Such an agent is offered the reload only when something waits for it and it is idle: the poll answer carries `reload` and no `commands` for at most `INBOX_RELOAD_HOLD_MS` (15 s), and the reloaded module's first poll takes them. A reload that does not happen (typed text, one already tried) costs that wait once per version; then the items go to the old version. A busy agent gets its items at once. All of it is the Inbox's, so an already loaded mod follows it. A coordinator's next batch names its agents still on an older plugin (`old_plugin` on the thread reading, carried from linked computers), once each, and never wakes for it. Measured 2026-12-17 (Claude Code 2.1.352, a local stand-in for the API): a reload makes no model call and leaves the tools, system prompt and earlier messages sent next unchanged, a loaded Plannotator tool keeping its old definition; it adds the command's two rows, about 300 characters. So this is for quiet chats, not for the prompt cache.

What the chat shows: the engine's echo, `❯ /reload-plugins plannotator` (the command reads only `--force`/`force`, read in the 2.1.319 binary; Claude Code skips a plugin's `ui.render` hook on rows its own code raised, "ui.render skipped: re-entry", seen live, and the owner accepted that line). The output row is hidden by a `ui.render` hook on `CommandOutput` / `reload-plugins` only when `hidesReloadOutput` reads our argument and a plain `Reloaded: …` with no error, warning, "not applied", `--force` or "could not"; anything else draws as always. The row carries no origin, so a `/reload-plugins plannotator` the person types is hidden the same way; a plain `/reload-plugins` (or any other argument) the person types draws as always. The row is drawn by the module the reload loaded, often before its `session.start` decided, so it is hidden until a decision says the mod is off.

After the run: the new module's first instance checks in (`checkInAfterReload`: the record is `pending`, this module loaded after the run was queued, at most 30 min after, since the engine runs it once the session is idle, and checks in within 60 s of loading) and records its version (`did_not_take` when it is not the version asked for: the reload loaded old code), then whether its tools registered (`plannotator`, and `plannotator_inbox` where on) and its Inbox link's first answered poll; its poll reports the new `plugin`, which ends the offer and takes the session off Settings → Agents' list and the Inbox's `/reload-plugins` prompts (no Inbox change needed for that). An old module still running 30 s after its run resolved (`AUTO_RELOAD_CHECK_IN_MS`) records `did_not_take`. Every step is a debug-log line (`PLANNOTATOR_MOD_DEBUG=1`).

What `/reload-plugins` touches (2.1.319 binary, `refreshActivePlugins`): it clears the plugin caches and re-reads every enabled plugin's commands, skills, agent definitions, plugin MCP/LSP config (behind the cache stop above) and hooks, applies staged installs of every plugin, and reloads the hooks modules that changed (each loses its timers and in-memory state; `$.state` and `$.store` stay). It does not touch the task list: background Bash tasks, Monitors, running subagents, `/loop`, ScheduleWakeup and cron keep running. So the gate does not wait for any of them; it waits for the main turn, a prompt being typed or submitted, and Plannotator's own work, the one state a module reload would drop. A new module restores open reviews from the store as on any `session.start`, but the gate keeps a reload away from them anyway. Tests: `apps/hook/hooks/mod/auto-reload.test.ts`, `apps/hook/hooks/mod/auto-reload-register.test.ts` (the gates wired through the real registered hooks), `packages/server/inbox-auto-reload.test.ts`. A live check on a real cache install (plugin from GitHub into Claude's cache) is still owed.

**Tests.** Bun: `apps/hook/hooks/mod/*.test.ts` (controller flows over an
in-memory `Host`, delivery, shell words, and `bridge.test.ts` against the REAL
server half `createPullSessionBridge`), `apps/hook/server/host-result.test.ts`,
`apps/hook/server/claude-mod-plan.test.ts` (the subcommand as a process:
revision → tab → approval carries the revised text; answers-only),
`apps/hook/server/host-messages.test.ts` (`annotate-last --stdin` as a process:
the messages file yields the picker, a malformed one exits 1, plain `--stdin`
unchanged). Engine
harness: `apps/hook/tests/register.test.ts` via `scripts/test-claude-code-mod.sh`
(stages the plugin without the CLI, whose bun tests `claude plugin test` would
otherwise try to load; bun skips `apps/hook/tests/` through `pathIgnorePatterns`;
CI runs it in the `claude-code-mod` job of `.github/workflows/test.yml`, on each
Claude Code of its matrix, 2.1.287 to 2.1.330, with no login; the companion
plugin's module is staged beside the tests, see "Behind Claude Code's guard").
Typecheck: `apps/hook/hooks/mod/tsconfig.json` (no DOM, no Node; `globals.d.ts`
declares the few web APIs a hooks module has). `PLANNOTATOR_MOD_DEBUG=1` writes
`claude-code-mod/debug.log` in the data dir. The Inbox connection is proved against a REAL Inbox in `apps/hook/hooks/mod/inbox.test.ts`: `plannotator inbox --background` under a temp data dir (the compiled binary when `PLANNOTATOR_INBOX_TEST_BINARY` names one, as `.github/workflows/inbox-claude-code.yml` runs it; the CLI from source otherwise) and the mod's own code on a Host of real processes, HTTP and files (`testing/claude-session.ts`, which simulates the conversation the way `register.ts` feeds it): with no registry the tool comes from the bundled list, nothing polls or writes, and the first call starts the Inbox and lands its message, after which the wake polls; the tool carries what the Inbox's `/mcp` offers, `send_message` lands a thread, the window's Send arrives once as a turn with the stable header and the reply verbatim (delivered, then replied), a typed prompt goes first and takes the reply's turn over, `/clear` follows the new id, two processes deliver once, and a dead Inbox is started by the first call with no browser tab. `apps/hook/hooks/mod/inbox-session-end.test.ts` (a real Inbox in process) proves that another session's or a subagent's `session.end` leaves an idle session's wake running, and that the self-heal makes a disposed instance again and the waiting reply goes in once; `register-self-heal.test.ts` drives the real registered hooks on a fake `$` (the dispose rule, the self-heal armed, rebuilding and armed again, a healed link leaving another process's lease alone), and `self-heal.test.ts` pins the rule and the tick re-arm. `INBOX_PROOF_DIR=<dir>` keeps a transcript per proof. The engine harness (`apps/hook/tests/register.test.ts`) covers the wiring with the engine's own `$`.
