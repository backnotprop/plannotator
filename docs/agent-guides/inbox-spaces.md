## Inbox: local spaces (experimental switch `spaces`)

A space on this computer, on the same model as hosted Spaces, so a local space can sync to the cloud later. The model is the public package `@plannotator/contract` (pinned in `packages/shared/package.json`): its events, its reducer `apply`, `PlanState`, kinds and `stateVersion`. The Inbox stores the same events and folds them with the same `apply`; there is no second model. Bun only (the Inbox); no Pi mirror: the Pi server serves no Inbox.

This is the foundation only: a store, the agents' tools and the window's routes. The window draws nothing of it yet.

### The switch

Off by default and hidden: `PLANNOTATOR_EXPERIMENTAL=spaces`, or config.json `{ "experimental": { "spaces": true } }` (`EXPERIMENTAL_FEATURES.spaces` in `packages/shared/config.ts`). No Settings row, no settings save, no usage switch yet. Read on every request and every session's MCP server. Off:

- every `/api/inbox/spaces…` route answers `404 spaces_off` (`packages/server/inbox-spaces-routes.ts`);
- no session's MCP server registers a space tool (`packages/server/inbox-mcp-spaces.ts`), so no tool list shows one;
- `plannotator inbox call` refuses a space tool as an unknown action (it reads the switch here before it reaches the Inbox);
- no help text, skill, tool description or instruction every agent reads names spaces. The `plannotator_inbox` agent tool carries only its own actions, so the space tools are reached through the MCP server (`plannotator inbox mcp`) or `plannotator inbox call <tool> '<json>'`.

### On disk

`<dataDir>/inbox/spaces/` (`packages/shared/inbox/spaces/store.ts`):

| File | What |
|---|---|
| `<pln_id>/events.jsonl` | The truth: one contract `Recorded` per line, `{ seq, at, by: Actor, event }`, in the stored names (`plan.*`, `step.updated`, `stepId`). `seq` starts at 1 and goes up by exactly 1. |
| `<pln_id>/state.json` | A cache of the fold: `{ stateVersion, size, mtimeMs, last, state, damaged }`. Used only while its `stateVersion` is the contract's and the log's size, mtime and the sha256 of its last whole line (`last`, read from the end of the file) are the ones it was made from; otherwise the log is folded again and the cache rewritten. Never truth: deleting it loses nothing. |
| `<pln_id>/keys.jsonl` | Idempotency keys: `{ key, request, seq, line, result }`, `request` a hash of the request, `line` the sha256 of the event line it wrote. |
| `<pln_id>/links.jsonl` | The Inbox threads linked to this space: `{ space_id, thread_id, at }`. |
| `created.jsonl` | `create_space`'s keys: `{ key, request, id }`. |
| `actors.jsonl` | Who an Actor is here: `{ key, id }`. |

The file discipline is the Inbox store's: append-only JSON lines, and a file whose last line a crash cut short gets a newline before the next write (one byte is read to know; the cut line is never read); whole files are written to a temp name and renamed.

**The lock** (`withFolderLock` in `files.ts`). Every write to a space holds that space's `.lock` (a create, an actor or the `created.jsonl` key: the root's), so two writers, two processes included, take turns: each reads the log, `apply`s its event at the next `seq` and appends. The lock is `{ pid, started, host, token }`, written whole to a temp file and hard-linked into place (atomic; fails when a lock is there), so no one ever reads a half-written lock; on a disk with no hard links (the link fails with anything but `EEXIST`) it is an exclusive `wx` create, which a reader may see empty for a moment and so takes as live. A lock is dead when it is older than 60 s (`LOCK_STALE_MS`; a write holds it for milliseconds), or when it is this host's and its process is gone (or is an earlier process with this pid: another `started`); an empty, unreadable or other host's lock is live until it is that old. A dead lock is taken over only under `.lock.takeover` (itself such a lock) and re-judged there, then removed by renaming it aside and checking it is still the one judged (the update lock's `removeJudgedLock`), so two waiters never both take it. Release removes the lock only while its token is the holder's. A holder stalled past 60 s may have lost its lock to a takeover, so right before each line it appends (a key, an actor, the event, a link, a `created.jsonl` key) it reads the lock again (`held()`); not its token: `space_busy`, and that line and every one after it is never written (`files.test.ts`, `store.test.ts`: a second process takes over a stalled holder's lock). A busy lock is waited for in 10 ms sleeps (the Inbox's thread stays free), 5 s in all, then `space_busy`.

**A damaged log.** A line that is not JSON is a crash's cut line a later write ended: skipped, as the cut last line is. A whole line that is not a `Recorded`, or that `apply` refuses (a `seq` taken twice, a transition the state does not allow), damages the space there: reads return the state folded up to the line before, the events up to it, and `damaged: { seq, reason }` (`reason`: the reducer's, or `invalid_event`); every write is refused `space_damaged` and nothing is appended, since any next `seq` would fork the log at a line a sync could not pass. Nothing mends it yet (still open: a repair, or a fork of the space from the last good line); that is for the person (or a later tool) to decide.

**Known limits.** No `fsync`: a power cut can lose the last writes the disk had not kept (a crash of the process alone loses nothing written). A whole read (the window's `GET` of a space without `since` or with 0, `read_space` likewise) returns the most recent 200 events (`READ_SPACE_EVENTS`) and `earlier_events`, how many it left out; `since=<seq>` returns every event after it.

### The model, 1:1 with hosted

| Hosted (`plan`, `plan_event`) | Here |
|---|---|
| `plan_event` rows, pk `(plan_id, seq)` | `events.jsonl` lines |
| `plan.state` jsonb, `state_version` | `state.json`, rebuilt on another `stateVersion` |
| unique `(plan_id, idempotency_key)`, `request_hash` | `keys.jsonl` (per space); `created.jsonl` (create_space: per Inbox, where hosted keys per team) |
| one transaction: lock, key check, `apply`, insert | the space's lock, key check, `apply`, the key line then the event line |
| Server ids `pln_`, `agt_`, `usr_` + 32 hex | Minted here the same way: `prefix_` + a random UUID's 32 hex (`ids.ts`). Never derived from a team, install or account. |

- **Writes refused as hosted refuses them**: the reducer's reason (`wrong_version`, `wrong_stage`, `out_of_order`…) as `invalid_transition`; the same key with another request as `idempotency_conflict` ("That idempotency key was used for a different request."); the same key and request return the first result. A key line whose event a crash cut off (its `line` hash is not in the log) counts as no key, so the retry writes once.
- **create_space with a key**: hosted derives the id from the key so a retry finds it; here the key maps to a random id in `created.jsonl` (written before the space, so a crash in between keeps that id for the retry).
- **Actors**: every event's `by` is an Actor. An agent is one agent session: `agt_` minted once per host and session id (`actors.jsonl` key `agent:<host>:<session>`), named by the session's `agent_name` (else its host). A call with no session id is taken, as other Inbox tools take one (a message from no session), and is its own agent: a new `agt_` each call (key `agent:<host>:once:<id>`), never one shared by every sessionless agent of a host. It goes on record (so the person can start it) with that call's write, under the space's lock, just before the event line; a refusal, a replayed key or an unknown space records none. A read (`read_space`) mints no actor. The person is `usr_`, minted once and kept (key `person`), named by config.json `displayName`, else "You". A later sign-in maps these ids to hosted ones.
- **Outward names**: the tools answer in hosted's MCP names, as its `outward.ts` does: `space.*` for `plan.*`, `item.updated`, `itemId`, comment anchors `space`/`item`, and the reasons `duplicate_item`, `unknown_item`, `items_open`. The window's routes return the stored names the contract's types describe.

### One conversation per space; the thread link

A space's conversation is its own events (`message.posted`, `question.asked`/`answered`, `decision.added`), as hosted. An Inbox thread is a different object: its messages never enter a space's log. A thread that created or opened a space only links to it, in `links.jsonl`, outside every log (there is no such hosted event, and none is invented): `originOf(space)` is the first thread linked, `spacesOfThread(thread)` every space a thread links to. `create_space`'s `threadId` and the window's `POST /api/inbox/spaces` `thread_id` write it (a message id resolves to its thread; one that names nothing is refused `thread_not_found` "No thread <id>.", as `read_thread` refuses it: every caller of these can read every thread). The link is part of the write: it is in the request a key is compared by (the resolved thread, so a reply's id and its thread's are one request, over MCP as in the window), and a keyed retry (a replayed create or event) writes it again, so a crash between the event and the link loses nothing. `GET /api/inbox/spaces?thread_id=` takes a message id as its thread.

### Agent tools

Hosted's MCP tools, same names and inputs (its agents.md § 5), each `idempotencyKey` (≤100) on writes, plus the Inbox's identity fields the shim fills (`agent_session`, `agent_name`, `agent_host`): `create_space` (→ `{ id, seq, keep }`; also takes `threadId`, local only), `send_version` (`version` defaults to current + 1), `update_state`, `ask_question` (`questionId` defaults to `q-<8 hex>`, returned), `post_message`, `add_decision`, `put_reference`, `remove_reference`, `reply_to_comment`, `finish_space`, and `read_space` (`{ id, seq, keep, state, thread }`, `thread` the most recent 200 events (`READ_SPACE_EVENTS`) and `earlier_events` how many it left out; with `since`, `{ id, seq, events }`, every event after it, and the digest; `since: 0` is bounded as a whole read, `events` the most recent 200 with `earlier_events`; any with `damaged` when the log is). Only the reads are marked idempotent: each write records another event unless its `idempotencyKey` repeats. A write's first text block is its result as JSON (`{ seq, stage }`), the second the digest (`digest.ts`): stage, status, item counts, items doing and needing the person, open questions, and what others did since this agent's previous write (8 lines, then a pointer to `read_space` with `since`).

Not here yet, against hosted: `put_file`, `upload_link` and attachments (no local file store for spaces), `my_spaces`, `read_comments`, `search`, and the digest's `Nudge:` line. Liveliness (who is on what, the 35 s window, presence) will come from the contract's `/activity-rules` and `/presence`, fed by local events and read notices; it is not built here.

### Window routes

In the Inbox API table (`server-and-storage.md`): `GET`/`POST /api/inbox/spaces`, `GET /api/inbox/spaces/:id` (`?since=`), `POST /api/inbox/spaces/:id/events`. Writes are the person's: from this computer's Inbox window, a paired phone, or a press in a linked computer's window (`X-Plannotator-Window`); a bare call through the door or the forward is `403 window_only`. A write's `idempotency_key` is at most 100 characters, as MCP's (`400 invalid_request`).

**Across devices.** A space lives on the computer that made it. The device door (`inbox-devices.ts`) has its four routes, `GET spaces`, `GET spaces/:id`, `POST spaces` and `POST spaces/:id/events`, the window's own routes, so a phone and a linked computer's window read and write a space where it lives, with the same switch (`404 spaces_off` from a computer whose switch is off) and refusals. A door write takes only what the person's own write sends (`takes`: `title, summary, kind, repo, thread_id`; `event`; with `idempotency_key`), else `422`. Rule 8's table calls both writes `append` (`inbox-outbox.ts`): each is written once under its key, so a write held while that computer is away lands once when it is back. Proof: `inbox-spaces-linked.test.ts` (two Inboxes). Still open: the window's merged list of every linked computer's spaces (`machines=1`, as Routines' `farRoutines`), and a space linked to a thread on another computer (the thread link is local: `thread_id` must name a thread of the computer that keeps the space, else `404 thread_not_found`). The person sends only what this Inbox can honour and a later sync can push as it is (`PERSON_EVENT_TYPES`, `packages/server/inbox-spaces-person.ts`): `plan.started` (the agent is the space's author when an agent made it, else an agent already in it, and on record in `actors.jsonl`; recorded as on record, whatever name was sent), `plan.sent_back`, `question.answered`, `message.posted`, `comment.added`, `comment.replied`, `comment.resolved`, `comment.reopened`, `plan.done`. Every tag names someone already in the space; no attachments and no comment anchored on a file (no local file store). Anything else (`plan.created`, which is the POST that makes a space, `file.put`, `file.approved`, `plan.handed`, `comments.sent`, `guest.*`…) is refused `400 event_not_allowed`.

Not through the cloud agent door: a paired cloud agent's context drops the switch and the store (`contextFor` in `inbox-agent-door.ts`), so the door neither lists nor serves a space tool, and its refusals name none. An agent started for one thread reaches only its `STARTED_TOOLS`.

### What a later sync does

No sync code exists. It would push each space's events in `seq` order to the hosted `POST /v1/spaces/{id}/events` (or create it), each with its key, so a replayed push is a no-op. A conflict is a hosted `out_of_order`: the hosted log grew while this one did, which one writer per space avoids; merging two logs that both grew offline is a separate problem. Events are immutable and keep their local ids: the hosted side maps local `pln_`/`agt_`/`usr_` ids to hosted ones with an alias, and no local log is rewritten. Thread links stay local.
