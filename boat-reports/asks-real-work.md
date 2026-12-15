# Coordinator asks: only real work

Branch `boat/asks-real-work`. The owner said the coordinator's asks list "should only be real work... These should be real units of work." The coordinator was logging questions and chat ("How many run on boat right now", "Why this came up"), because its instructions told it to log everything the person says.

## What I built

1. **New words everywhere a coordinator learns what to log**: the Asks section of `plannotator inbox coordinator --help` (`apps/hook/server/inbox-coordinator-help.ts`), `COORDINATOR_MADE_NOTE` and the asks line in `packages/shared/inbox/coordinator-watch-words.ts`, and `docs/agent-guides/inbox-coordinator.md`. An ask is one unit of work that someone has to do and that can be finished (build, fix, design, look into it and report back). None of these is an ask: a question answered in the chat, an answer to a question card, a comment, a correction, or a "where are we". A message that adds to existing work goes to the agent already doing it, with no new ask. One piece of work gets one ask. Each place has one example that is an ask and one that isn't.
2. **The reminder about messages with no ask** no longer says "Log each request". It says to log a message only if it gives new work, and that "do nothing" is the answer for questions, answers, comments or more on logged work. It also says the messages are not named again. That is now true across restarts: before, the end of the window was kept only in memory, so after an Inbox restart a reminder could name the same message a second time. The watch now saves it in the coordinator record as `watched.asks_to` (`packages/server/inbox-coordinator-watch.ts`, `inbox-coordinators.ts`, `coordinator-types.ts`). The line about open asks now also offers `ask <key> --remove` for an entry that never was work.
3. **`plannotator inbox coordinator ask <key> --remove`**:
   - **CLI** (`inbox-coordinator-command.ts`): takes the key alone; any other ask flag is a usage error.
   - **Route** (`inbox-coordinator-agent.ts`): `remove: true`. It answers `{ removed }`, a key that isn't there gives `404 ask_not_found`, and it refuses other fields or other verbs with `422`.
   - **Store** (`removeAsk` in `inbox-coordinators.ts`): it saves like any other write, so the window stream and the linked computers' streams update at once.
   - **Usage and help**: `ASK_USAGE` and the help both list it, and the help says when to use it: "only for one that was never work, such as a question that got logged. Finished work stays: mark it complete."
   - **Linked computers**: a coordinator on a linked computer runs `--remove` on its own Inbox, the same as `ask`. That Inbox's change reaches the other computer's window through the existing coordinators mark. The e2e picture shows it.
4. **"Getting it done fast"**, in the help and the note, now follows the no-limits rule: every separate piece of work gets its own agent right away, all at the same time, on cloud agents first. Agents that touch the same code still all start at once, their changes merge one after another and conflicts get resolved then. PRs don't wait on CI. "Don't swarm a small job" and the advice to queue or stack work are gone.

## Commands run and results

- `bun install --frozen-lockfile`: 2477 packages installed.
- `bun test` on the changed and related test files (`packages/server/inbox-coordinator-watch.test.ts`, `inbox-coordinator-agent.test.ts`, `apps/hook/server/inbox-coordinator-command.test.ts`, `packages/shared/inbox/coordinator-watch.test.ts`, `packages/server/inbox-coordinator-made.test.ts`, `inbox-coordinator-routes.test.ts`, `inbox-coordinators.test.ts`, `packages/shared/inbox/coordinator-agents.test.ts`, `tests/agents-md-size.test.ts`): 218 pass, 1 fail. The failure is `coordinator-watch.test.ts` "a reminder's line … local form": it expects 09:00 and gets 23:00. It fails the same way on main with my changes stashed and passes when its file runs alone (8/8), so another file in the same run is changing the timezone. It was already there, and I didn't touch it.
- New tests, all passing. Each uses a temp data dir and no agent CLI:
  - watch: "a message named once is never named again, an Inbox restart between included, whether a reminder or a digest named it". **It fails on the old watch code**: I put the old file back and saw it fail, then restored the new one.
  - watch: "the asks line never pushes a question onto the list: doing nothing is a plain answer …"
  - route: "ask --remove takes an entry that was never work off the list, tells the window at once, and keeps the others". It checks one store notification, the 404 on a second remove, 422 for mixed fields, other verbs and a non-boolean, and the owner check.
  - CLI parse: `--remove` alone, and refusal of every mix.
- `tsc --noEmit` for `packages/shared`, `packages/server`, `apps/hook/tsconfig.server.json` and `packages/inbox`: all exit 0.
- `bun scripts/mobile/all.ts` and then `bun scripts/mobile/check.ts`: "the mobile contract is in step with the product". The ask route isn't a device-door route, so nothing about asks is in the phone contract. The generator did rewrite `apps/mobile/contract/schema/wire.schema.json` (`runs_in`) and `packages/core/contract/door.json` (`agent-close`, `agent-look`). With those rewrites stashed, `check.ts` says "Main is ahead of the mobile contract". That drift came from earlier work on main, so I left it out of this branch for a mobile PR.
- Build: `bun run --cwd apps/review build && bun run build:hook && bun build apps/hook/server/index.ts --compile … --outfile .local/plannotator` exited 0. Then `npx playwright install chromium`, and the two-linked-Inbox spec `tests/e2e/inbox-coordinator-linked.spec.ts` with `PLANNOTATOR_COORDINATOR_LINKED_SHOTS=boat-reports/asks-real-work`: 3 passed. The new step runs the real `plannotator inbox coordinator ask count --remove` on Laptop. Studio's window and Laptop's own window each drop the row without a reload, and the real ask stays.

## Pictures

- `boat-reports/asks-real-work/02b-laptop-asks-linked-in-studio.png`: Laptop's real ask, seen in Studio.
- `boat-reports/asks-real-work/02c-question-logged-as-ask-in-studio.png`: a question that got logged ("How many agents run right now"), shown in Studio's Threads panel (Asks 2).
- `boat-reports/asks-real-work/02d-question-removed-in-studio.png`: after `ask count --remove` on Laptop, Studio shows Asks 1 with no reload.
- `boat-reports/asks-real-work/02e-question-removed-in-laptop.png`: the same in Laptop's own window.

## Clean-room read of the words

As far as I could without a real agent CLI: I gave a fresh subagent only the new texts (the made note, the help's "Getting it done fast" and Asks parts, and two rendered asks lines) in `/tmp/cleanroom`. It was told to read nothing else and given ten messages, five of them questions. It wasn't told what I expected.

**First read.** It logged nothing for the five questions (1, 2, 4, 7, 9). It logged one ask each for "Fix the flaky upload test", "Design a settings page" and "Look into why startup got slow … tell me". It added no new ask for "Also make the changelog mention the Windows fix" or for the repeat of the flaky test. Shown the reminder naming two questions, it did nothing. On agents, it started one per piece of work, each right away and all at the same time. It found one gap: "update it" (for words that add to existing work) pointed at no command. I changed that to "pass it on to the agent doing that work, and add no new ask" and added "one ask and one agent".

**Second read** (a fresh agent, `/tmp/cleanroom2`, the same ten messages):

| # | Message | What it would log |
|---|---|---|
| 1 | How many agents are on boat right now? | nothing (answers it) |
| 2 | Why did this come up? | nothing |
| 3 | Fix the flaky upload test in CI. | `ask flaky-upload --from msg_01D --name "Fix flaky upload test in CI" --state in-progress`, starts an agent, links its thread |
| 4 | Where are we on the changelog? | nothing (checks the thread, reports) |
| 5 | Design a settings page for notifications. | `ask notif-settings …`, its own agent at once |
| 6 | Also make the changelog mention the Windows fix. | nothing, tells the changelog agent |
| 7 | Is the signing branch merged yet? | nothing |
| 8 | Look into why startup got slow on Linux and tell me what you find. | `ask linux-startup …`, agent at once |
| 9 | Which of those two do you think is riskier? | nothing |
| 10 | Please get that flaky upload test fixed, it failed twice more today. | nothing new, tells the flaky-upload agent |

Reminder naming msg_01B and msg_01E: "I do nothing." It reported that nothing pushed it toward logging the questions. It noticed a slight pull to log a follow-up of its own on #7 ("merge the signing branch") and didn't, because the person hadn't asked for it. The `--remove` hint made it check its list once and then leave it alone.

## What I did not check

- No real agent CLI read the words (the rules forbid it here). The clean-room reads used a subagent given only the texts, and only the excerpts above, not the whole `--help`.
- The binary for the e2e run was built before the last wording change (message 6: "update it" became "pass it on…"). The e2e covers `--remove` and the panels, not the words. The unit tests ran on the final words.
- No phone or WebKit run, and no Pi server change. The coordinator route is Inbox-only (Bun).
- Asks the coordinator logged before this change stay on the list until it removes them. Nothing cleans them up automatically.
- A message whose ask is removed before any check has named it gets named once, at the next check. It is never named twice.
- I didn't run whole suites, per the rules.

## Exact words, before and after

### Before

#### --help: "Getting it done fast"

```text
**Getting it done fast.** Your job is to get everything the person asks for done as quickly as it can be done well. Spread out: start a new agent for each separate piece of work and run them in parallel, and when the person has cloud agents turned on, use them too. Keep work together only when it's the same change, or when splitting it would make agents collide in the same code. Then stack the PRs, or queue one behind the other. Don't let parallel work clog CI: each PR runs only the checks it needs. Don't swarm a small job.
```

#### --help: Asks

```text
**Asks**

Every time the person asks for something in this chat, log it with `ask` in that same turn, one ask per request, even when one message holds several. Then move each along: in-progress when its work starts, complete when it is done. They can select it under Threads to jump to their original message. Give each request a short key of your own.

- `ask <key> --from <message> --name "<request>" --state <open|in-progress|complete>` adds a request. Use the ID of the person's message in this chat. Keep the name short enough to fit on one line, about 40 characters, such as "Test a clean Mac install".
- `ask <key> --state <open|in-progress|complete>` updates it. Open means waiting, in-progress means work is underway, and complete means the request is fulfilled.
- `ask <key> --thread <thread>` links it to the threads working on it, so the person sees which thread carries which request. Repeat `--thread` for each one; the list you give replaces the last. Link a thread as soon as you start or adopt it for the request. A request you answer in this chat has no thread; `--no-thread` clears its links.
- `asks` lists the keys, states, message IDs, requests and linked threads. Check it after a restart and reuse the same key for updates.

`plannotator inbox coordinator ask mac-install --from msg_01FERN --name "Test a clean Mac install" --state in-progress`
`plannotator inbox coordinator ask mac-install --thread msg_01QUILL`
`plannotator inbox coordinator ask mac-install --state complete`
```

#### COORDINATOR_MADE_NOTE

```text
The person made this chat a coordinator in their Plannotator Inbox: you start and look after other threads for them from here. Run `plannotator inbox coordinator --help` now to read how, then wait for their words. Every time the person asks for something in this chat, log it with `plannotator inbox coordinator ask` in that same turn, one ask per request, even when one message holds several. Then move each along: in-progress when its work starts, complete when it is done.

**Getting it done fast.** Your job is to get everything the person asks for done as quickly as it can be done well. Spread out: start a new agent for each separate piece of work and run them in parallel, and when the person has cloud agents turned on, use them too. Keep work together only when it's the same change, or when splitting it would make agents collide in the same code. Then stack the PRs, or queue one behind the other. Don't let parallel work clog CI: each PR runs only the checks it needs. Don't swarm a small job.
```

#### The asks line (reminder about messages with no ask), one message, then two messages and 2 open asks

```text
Asks: The person wrote a message here since the last check that no ask points at: msg_01S. Log each request in it with `plannotator inbox coordinator ask`.

Asks: The person wrote 2 messages here since the last check that no ask points at: msg_01Q, msg_01R. Log each request in them with `plannotator inbox coordinator ask`. 2 asks are still open or in progress, the oldest asked 2 h ago: move each along with `ask <key> --state` as its work starts and ends.
```

### After

#### --help: "Getting it done fast"

```text
**Getting it done fast.** Your job is to get everything the person asks for done as quickly as it can be done well. No limits and no friction: give every separate piece of work its own agent right away and start them all at the same time, on cloud agents first when the person has them turned on. Never queue work or hold it back to wait for another agent. Agents that touch the same code still all start at once; their changes merge one after another, and conflicts get resolved then. PRs don't wait on CI.
```

#### --help: Asks

```text
**Asks**

The Threads panel lists the person's asks: the work they gave you, and nothing else. An ask is one unit of work that someone has to do and that can be finished: build it, fix it, design it, look into it and report back. Log each one with `ask` in the turn they give it to you; one message can hold several.

These are not asks, so log nothing for them: a question you answer in the chat, an answer to a question card, a comment, a correction, or "where are we?". A message that adds to work already on the list belongs to that ask: pass it on to the agent doing that work, and add no new ask. One piece of work gets one ask and one agent, however many times they bring it up.

- An ask: "Fix the login redirect on Safari." Log it and start the work.
- Not an ask: "How many agents are running right now?" Answer it in the chat.

Move each ask along: in-progress when its work starts, complete when it is done. They can select it under Threads to jump to their original message. Give each ask a short key of your own.

- `ask <key> --from <message> --name "<work>" --state <open|in-progress|complete>` adds an ask. Use the ID of the person's message in this chat. Keep the name short enough to fit on one line, about 40 characters, such as "Test a clean Mac install".
- `ask <key> --state <open|in-progress|complete>` updates it. Open means waiting, in-progress means work is underway, and complete means the work is done.
- `ask <key> --thread <thread>` links it to the threads working on it, so the person sees which thread carries which ask. Repeat `--thread` for each one; the list you give replaces the last. Link a thread as soon as you start or adopt it for the ask. Work you do yourself in this chat has no thread; `--no-thread` clears its links.
- `ask <key> --remove` takes an entry off the list. Use it only for one that was never work, such as a question that got logged. Finished work stays: mark it complete.
- `asks` lists the keys, states, message IDs, names and linked threads. Check it after a restart and reuse the same key for updates.

`plannotator inbox coordinator ask mac-install --from msg_01FERN --name "Test a clean Mac install" --state in-progress`
`plannotator inbox coordinator ask mac-install --thread msg_01QUILL`
`plannotator inbox coordinator ask mac-install --state complete`
```

#### COORDINATOR_MADE_NOTE

```text
The person made this chat a coordinator in their Plannotator Inbox: you start and look after other threads for them from here. Run `plannotator inbox coordinator --help` now to read how, then wait for their words. When the person gives you a piece of work in this chat, log it with `plannotator inbox coordinator ask` in that same turn: one ask per unit of work that someone has to do and that can be finished (build, fix, design, look into it and report back). A question you answer in the chat, an answer to a question card, a comment, a correction or "where are we?" is not an ask: log nothing. Words that add to work already logged go to the agent doing it, not into a new ask, and one piece of work keeps one ask however often it comes up. "Fix the login redirect on Safari" is an ask; "How many agents are running right now?" is not. Move each ask along: in-progress when its work starts, complete when it is done.

**Getting it done fast.** Your job is to get everything the person asks for done as quickly as it can be done well. No limits and no friction: give every separate piece of work its own agent right away and start them all at the same time, on cloud agents first when the person has them turned on. Never queue work or hold it back to wait for another agent. Agents that touch the same code still all start at once; their changes merge one after another, and conflicts get resolved then. PRs don't wait on CI.
```

#### The asks line (reminder about messages with no ask), one message, then two messages and 2 open asks

```text
Asks: The person wrote a message here since the last check that no ask points at: msg_01S. If it gives you a new piece of work, log it with `plannotator inbox coordinator ask`. If it is a question, an answer, a comment or more on work already logged, do nothing. It is not named again.

Asks: The person wrote 2 messages here since the last check that no ask points at: msg_01Q, msg_01R. If any of them gives you a new piece of work, log it with `plannotator inbox coordinator ask`. If they are questions, answers, comments or more on work already logged, do nothing. They are not named again. 2 asks are still open or in progress, the oldest asked 2 h ago: move each along with `ask <key> --state` as its work starts and ends, or take one that was never work off the list with `ask <key> --remove`.
```

### Docs

`docs/agent-guides/inbox-coordinator.md`: "Requests in the chat" (definition of an ask, `--remove`), "The asks line" (wording, `watched.asks_to`), "When it is made" (the made note and the new "Getting it done fast"). See `git show` for the exact diff.
