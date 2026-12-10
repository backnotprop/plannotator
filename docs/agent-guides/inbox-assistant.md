## Inbox: the Inbox assistant (experimental switch `assistant`)

The person writes a New message to "Inbox assistant" and an agent of their choice picks where it goes: a running session, a new agent in a project, or an existing thread. The agent only decides. The Inbox, never the agent, writes the person's words into the place it picked, as the window sent them, so the assistant has no way to change them. Bun only (the Inbox); no Pi mirror.

### The switch

`PLANNOTATOR_EXPERIMENTAL=assistant`, or config.json `{ "experimental": { "assistant": true } }` (`EXPERIMENTAL_FEATURES.assistant` in `packages/shared/config.ts`). Off by default, and it has no row in Settings → Capabilities → Experimental (hidden: env or config.json only; `saveExperimental` does not take it). The settings answer's `experimental` carries `assistant: { on: true, env }` only while it is on, so an Inbox with it off says nothing of it. Off:

- every `/api/inbox/assistant` route answers `404 assistant_off`;
- `plannotator inbox assistant …` refuses before it starts or reaches the Inbox (`apps/hook/server/inbox-assistant-command.ts`), and it is in no help text, tool or skill;
- the window draws nothing of it and makes no request for it (`packages/inbox/assistant/assistantStore.ts`; `AssistantSettings` mounts its section, and the agents' read it makes, only while on).

### Settings → Inbox assistant

`packages/inbox/assistant/AssistantSettings.tsx`, after Experimental, only while the switch is on: one switch, and "Runs as" (agent, model, effort), the same `RunsAs` picker a routine's editor uses (`scheduled/EditorParts.tsx`). Saved in `<dataDir>/inbox/assistant.json` (`{ on, agent, model?, effort? }`) through `POST /api/inbox/assistant` (window only); `GET /api/inbox/assistant` reads it.

### The workspace and its notes (the agent's own initiation)

`<dataDir>/inbox/router-workspace/` holds the assistant's notes: `AGENTS.md` (it starts as `ASSISTANT_NOTES_START`, "Nothing yet."), and `CLAUDE.md` a symbolic link to it. Made when it is turned on; notes already there are never overwritten.

The agent manages its own initiation; the server tracks none of it (the owner: "The agent itself needs to manage the lifecycle since there is no determinism here"):
- **One kind of run.** Every run gets the same words (`assistantWords`): what the Inbox is and its role (it picks where a message goes, never answers it); how to learn the Inbox with its Inbox tool (`read_thread` with a project's `project_path` and `asked_by: "anyone"` to list every open thread of a project; `read_thread` by `thread_id`; `search` with `all_projects`; the shell form `plannotator inbox call <action> '<json>'`); where the notes are; if they hold nothing yet it has not looked around, so it looks around first and writes them (which agents, which projects, what kinds of threads); it keeps them current; then, when there is a message, it picks where it goes. It is given what the Inbox sees (running sessions, agents it can start, projects, the 30 most recent open threads with their agents).
- **Turning it on** (off to on, or the first agent while on) starts one run with no message, so the notes get written early. Nothing waits on it or records how it went; a start that fails is only logged. Only one is out at a time (`notesOut`, process bookkeeping only): turning it on again while one is out, or still starting, starts none. It is stopped after 15 minutes from its start (`ASSISTANT_NOTES_RUN_MS`, so a start or a run that hangs is stopped too), or when the switch is turned off (once its start answers, if it is still starting). Another agent, model or effort while on starts none.
- **A message always gets its own run**, at any time, right after turning it on included; with no notes yet, that run looks around first. Its 5 minutes run from the Send, and what happens when it does not place the message is below.
- Nothing re-runs a look around on a schedule, and there is no button or setting for it. Claude Code's run (`startEphemeral({ assistant: true })` → the host's `superReader: "assistant"`) may use the Inbox tool, run `plannotator inbox assistant`, the two read-only lookups its words name in their shell form (`plannotator inbox call read_thread` and `plannotator inbox call search`, no other action), and read and edit that folder without a prompt (`claudeAssistantAllow` in `inbox-launch-claude.ts`); a Super Thread reader gets none of these, only its two verdicts. Codex declines a permission ask from a run with no thread at once, so the agent sees a refusal. OpenCode answers no permission ask from such a run (`inbox-launch-opencode-permission.ts`): if the person's OpenCode config asks before bash or an MCP call, the run can stall until its stop (5 minutes for a message run, which then goes to the person; 15 for the run with no message).
- **Its reads change nothing.** A `read_thread` by one of its runs' sessions (`launch.ephemeralSessions("assistant")`, `quietReaders` in `inbox-mcp.ts`) is a quiet read: no reply is marked read or settled, no 👍 reads "saw it", no row moves, and the session notes no read. `search` writes nothing for anyone.

A background run has no window to press Trust in: its new, empty scratch folder is trusted as Create a folder's is (`trustMadeFolder` in `startEphemeral`), so every run starts on a fresh install (Super Thread readers too, which had the same failure). Its session is never a To in New message, a row in the sidebar's Agents (`launch.ephemeralSessions("assistant")`, kept after it ends), nor a place the assistant is shown (no background run is). Its launch file (`super-reader.json`) marks it `assistant` with its session, so a run an Inbox restart left going is hidden and stopped at the next start (`launch.stopKeptAssistantRuns`); a Super Thread reader's is left to Super Threads.

### Sending to it

New message's To list (`compose/ToPicker.tsx`, and `PhoneToSheet.tsx` in a phone's browser) shows "Inbox assistant" first while it is on and has an agent, only for a plain New message (`assistant` prop: never New review, a PR hand-off, a Board card, a coordinator, the tour, another computer's compose, the Board's or swarm's pickers) and only on this computer's chip; picked, To reads "Inbox assistant" and New message's own Send runs (its checks: dictation and uploads finished, words or files; its busy state, its key, its skills block), then posts to `POST /api/inbox/assistant/send` `{ body, uploads, idempotency_key, draft_id, project_id }` (`assistantSend`; `project_id`: the project the window shows) instead of starting a thread. The answer is a ticket at once (the same key again: the same ticket, nothing started twice; a pending file that could not be written fails the Send, and the same key then tries again); the dialog closes, and the server drops the draft once the message is on disk. A draft saved with it in To keeps `to.host: "inbox-assistant"` and opens with it picked.

The server (`packages/server/inbox-assistant-router.ts`, wired in `inbox-assistant-wire.ts`):

1. Keeps the words and upload ids in `<dataDir>/inbox/assistant-pending.json` until they are written somewhere (a file that is not a list is renamed `….unread-<ms>` and logged, never dropped). The 5 minutes run from the Send.
2. Starts the agent as a Super Thread reader starts (`launch.startEphemeral`: a background launch in a scratch folder with the person's own settings, no thread of its own) and wakes it with its prompt through the readers' wake queue (`superThreads.curateWakes`, served on the bridge poll while `super` or `assistant` is on).
3. Waits for its one decision: `plannotator inbox assistant <ticket> (--thread <id> | --session <id> | --agent <agent> --project <id or name>) --why "<line>"` → `POST /api/inbox/assistant/decide` (this computer only: refused through the phone's door and from another site). A decision takes the message before anything waits: a second one meanwhile is refused (`conflict`), and one after hears where it went; the timeout cannot fire under it. `--project` by a name two projects share is refused naming both ids, and the message waits on. Then the run is stopped and removed. The command exits 1 when the pick did not work.
4. Places the words and files: a session → New message's own Send to it (`compose.startRouted`); an agent and project → New message's Send that starts it; a thread → a reply to the thread's latest agent message (`store.sendReply`), only while a normal reply there would reach an agent (`thereInThread`: running, or a launched agent a reply starts again; the context marks each thread "its agent is running" or "has ended"; an ended one falls back). The message carries `routed_by: { why, placed: true }`. Every write uses the key `assistant:<ticket>`, and the message leaves the pending file only once written.

### When it cannot place it

The assistant could not start, did not answer in 5 minutes, picked a session, project, agent or thread that is not there, the place refused it, or the Inbox restarted while it was out (`recover` at start): the words become a thread of their own in the project the window showed at Send (else the most recently active project whose thread is no scratch launch), addressed to `{ host: "inbox-assistant", session: "assistant:<ticket>" }`, a session that never takes it, so it reads as not delivered and the person can use Send to another session on it. It carries `routed_by: { why, placed: false }`, and its row is under Waiting on you (core `inboxSectionOf`'s `unplaced`) until something follows the person's message, with no agent of theirs counted for it. The words always land: the upload sweep keeps a waiting message's files (`pendingUploads` in `keepUploads`; `recover` runs before the start's sweep), and a file gone anyway is left out with "A file sent with it could not be attached." added to its line. A pick that did not work is said in its first sentence only ("Its pick did not work: …").

### The line on the thread

`packages/inbox/assistant/RoutedLine.tsx` in the thread's meta lines (`parts/ThreadMeta.tsx`): "Sent here by Inbox assistant: <why>", or "Inbox assistant could not place this. <why>", from the latest message of the thread that has `routed_by`.

### The assistant's words

All in `packages/server/inbox-assistant-words.ts` (`assistantWords`, one text for every run, with the message part only when there is a message). The person's text goes last, fenced with more `~` than it holds.

### Not built

No debug page, no hourly check of old threads, no keyboard shortcut, and no linked-computer routing (the assistant sees and places only on this computer). The To row (ToPicker on a computer, PhoneToSheet on a phone) is reached with the list's own arrows and Enter like any other row; picked, New message hides the Thread row (the assistant picks the thread). A phone's browser (the owner's page over the tailnet or Cloudflare Access) sends to it as the window does; the device door has no assistant route, and a phone app offers no such row.

A could-not-place thread (addressed to `INBOX_ASSISTANT_WAITING_HOST`, core `inbox-types.ts`) reads "to Inbox assistant" (`inboxHostName`), never "Session ended", and its line is "Not sent to an agent yet. Send it to a session." with Send to another session (Thread.tsx treats it as undelivered from the start).

### Tests

`packages/server/inbox-assistant-router.test.ts` (the words and files reach every kind of place, including odd whitespace and markdown; a double Send, two decisions, the timeout under a decision deliver once; every failure leaves the message waiting, under Waiting on you; a message right after turning it on gets its own run; nothing tracks the initiation; toggling starts one run with no message, and off stops it; off answers 404), `inbox-assistant-quiet-read.test.ts` (its reads move nothing in the person's Inbox), `inbox-super-reader.test.ts` (the reader's and the assistant's allowed rules), `inbox-launch-folder.test.ts` (a background run on a fresh install) and `packages/inbox/assistant/assistantWindow.test.tsx` (off draws and reads nothing; on, To offers it; a draft restores it; the line).
