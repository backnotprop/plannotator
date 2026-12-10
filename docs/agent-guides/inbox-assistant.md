## Inbox: the Inbox assistant (experimental switch `assistant`)

The person writes a New message to "Inbox assistant" and an agent of their choice picks where it goes: a running session, a new agent in a project, or an existing thread. The agent only decides. The Inbox, never the agent, writes the person's words into the place it picked, as the window sent them, so the assistant has no way to change them. Bun only (the Inbox); no Pi mirror.

### The switch

`PLANNOTATOR_EXPERIMENTAL=assistant`, or config.json `{ "experimental": { "assistant": true } }` (`EXPERIMENTAL_FEATURES.assistant` in `packages/shared/config.ts`). Off by default, and it has no row in Settings → Capabilities → Experimental (hidden: env or config.json only; `saveExperimental` does not take it). The settings answer's `experimental` carries `assistant: { on: true, env }` only while it is on, so an Inbox with it off says nothing of it. Off:

- every `/api/inbox/assistant` route answers `404 assistant_off`;
- `plannotator inbox assistant …` refuses before it starts or reaches the Inbox (`apps/hook/server/inbox-assistant-command.ts`), and it is in no help text, tool or skill;
- the window draws nothing of it (`packages/inbox/assistant/assistantStore.ts` reads nothing while off).

### Settings → Inbox assistant

`packages/inbox/assistant/AssistantSettings.tsx`, after Experimental, only while the switch is on: one switch, and "Runs as" (agent, model, effort), the same `RunsAs` picker a routine's editor uses (`scheduled/EditorParts.tsx`). Saved in `<dataDir>/inbox/assistant.json` (`{ on, agent, model?, effort?, looked_at }`) through `POST /api/inbox/assistant` (window only); `GET /api/inbox/assistant` reads it, with `looking` while its first run is out.

### The workspace and the look around

`<dataDir>/inbox/router-workspace/` holds the assistant's notes: `AGENTS.md`, and `CLAUDE.md` a symbolic link to it. Made when it is turned on; notes already there are never overwritten. Turning it on (or changing who it runs as while on) starts one look around: the chosen agent is given what the Inbox sees (running sessions, agents it can start, projects, the 30 most recent open threads with their agents) and writes its notes, then runs `plannotator inbox assistant <ticket> --done` (stopped after 15 minutes otherwise). Every routing run is told to read the notes and may add to them. Claude Code's run may edit that folder without a prompt (`claudeAssistantNotesRule` in `inbox-launch-claude.ts`, beside the reader's allowed commands, which include `plannotator inbox assistant`).

### Sending to it

New message's To list (`compose/ToPicker.tsx`) shows "Inbox assistant" first while it is on and has an agent; picked, To reads "Inbox assistant" and Send posts the words, as the window would send them to an agent, to `POST /api/inbox/assistant/send` `{ body }` (`assistantSend`). The answer is a ticket at once; the dialog closes and its draft goes.

The server (`packages/server/inbox-assistant-router.ts`, wired in `inbox-assistant-wire.ts`):

1. Keeps the words in `<dataDir>/inbox/assistant-pending.json` until they are placed.
2. Starts the agent as a Super Thread reader starts (`launch.startEphemeral`: a background launch in a scratch folder with the person's own settings, no thread of its own) and wakes it with its prompt through the readers' wake queue (`superThreads.curateWakes`, served on the bridge poll while `super` or `assistant` is on).
3. Waits for its one decision: `plannotator inbox assistant <ticket> (--thread <id> | --session <id> | --agent <agent> --project <id or name>) --why "<line>"` → `POST /api/inbox/assistant/decide` (this computer only: refused through the phone's door and from another site). A second decision on the same ticket is refused. Then the run is stopped and removed.
4. Places the words: a session → New message's own Send to it (`compose.startRouted`); an agent and project → New message's Send that starts it; a thread → a reply to the thread's latest agent message (`store.sendReply`). The message carries `routed_by: { why, placed: true }`.

### When it cannot place it

The assistant could not start, did not answer in 5 minutes, picked a session, project, agent or thread that is not there, the place refused it, or the Inbox restarted while it was out (`recover` at start): the words become a thread of their own in the most recently active project, addressed to `{ host: "inbox-assistant", session: "assistant:<ticket>" }`, a session that never takes it, so it reads as not delivered and the person can use Send to another session on it. It carries `routed_by: { why, placed: false }`.

### The line on the thread

`packages/inbox/assistant/RoutedLine.tsx` in the thread's meta lines (`parts/ThreadMeta.tsx`): "Sent here by Inbox assistant: <why>", or "Inbox assistant could not place this. <why>", from the latest message of the thread that has `routed_by`.

### The assistant's words

All in `packages/server/inbox-assistant-words.ts` (the look around and the routing prompt). The person's text goes last, fenced with more `~` than it holds.

### Not built

No debug page, no hourly check of old threads, no keyboard shortcut, and no linked-computer routing (the assistant sees and places only on this computer). The To row (ToPicker on a computer, PhoneToSheet on a phone) is reached with the list's own arrows and Enter like any other row; picked, New message hides the Thread row (the assistant picks the thread).

A could-not-place thread (addressed to `INBOX_ASSISTANT_WAITING_HOST`, core `inbox-types.ts`) reads "to Inbox assistant" (`inboxHostName`), never "Session ended", and its line is "Not sent to an agent yet. Send it to a session." with Send to another session (Thread.tsx treats it as undelivered from the start).

### Tests

`packages/server/inbox-assistant-router.test.ts` (the words reach every kind of place byte for byte, including odd whitespace and markdown; every failure leaves the message waiting; off answers 404) and `packages/inbox/assistant/assistantWindow.test.tsx` (off draws and reads nothing; on, To offers it; the line).
