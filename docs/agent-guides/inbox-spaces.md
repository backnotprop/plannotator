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
| `<pln_id>/state.json` | A cache of the fold: `{ stateVersion, size, state }`. Used only while its `stateVersion` is the contract's and its `size` is the log's; otherwise the log is folded again and the cache rewritten. Never truth: deleting it loses nothing. |
| `<pln_id>/keys.jsonl` | Idempotency keys: `{ key, request, seq, line, result }`, `request` a hash of the request, `line` the sha256 of the event line it wrote. |
| `created.jsonl` | `create_space`'s keys: `{ key, request, id }`. |
| `actors.jsonl` | Who an Actor is here: `{ key, id }`. |
| `links.jsonl` | Inbox thread ↔ space links: `{ space_id, thread_id, at }`. |

The file discipline is the Inbox store's: append-only JSON lines, and a file whose last line a crash cut short gets a newline before the next write (the cut line is never read); whole files are written to a temp name and renamed. Every write to a space holds that space's lock (`.lock`, created exclusively; a lock whose process is gone is taken over), so two writers, two processes included, take turns: each reads the log, `apply`s its event at the next `seq` and appends. A line the reducer refuses on load (a damaged line, a `seq` taken twice) is never folded and never returned.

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
- **Actors**: every event's `by` is an Actor. An agent is one agent session: `agt_` minted once per host and session id (`actors.jsonl` key `agent:<host>:<session>`), named by the session's `agent_name` (else its host). The person is `usr_`, minted once and kept (key `person`), named by config.json `displayName`, else "You". A later sign-in maps these ids to hosted ones.
- **Outward names**: the tools answer in hosted's MCP names, as its `outward.ts` does: `space.*` for `plan.*`, `item.updated`, `itemId`, comment anchors `space`/`item`, and the reasons `duplicate_item`, `unknown_item`, `items_open`. The window's routes return the stored names the contract's types describe.

### One conversation per space; the thread link

A space's conversation is its own events (`message.posted`, `question.asked`/`answered`, `decision.added`), as hosted. An Inbox thread is a different object: its messages never enter a space's log. A thread that created or opened a space only links to it, in `links.jsonl`, outside every log (there is no such hosted event, and none is invented): `originOf(space)` is the first thread linked, `spacesOfThread(thread)` every space a thread links to. `create_space`'s `threadId` and the window's `POST /api/inbox/spaces` `thread_id` write it (a message id resolves to its thread).

### Agent tools

Hosted's MCP tools, same names and inputs (its agents.md § 5), each `idempotencyKey` (≤100) on writes, plus the Inbox's identity fields the shim fills (`agent_session`, `agent_name`, `agent_host`): `create_space` (→ `{ id, seq, keep }`; also takes `threadId`, local only), `send_version` (`version` defaults to current + 1), `update_state`, `ask_question` (`questionId` defaults to `q-<8 hex>`, returned), `post_message`, `add_decision`, `put_reference`, `remove_reference`, `reply_to_comment`, `finish_space`, and `read_space` (`{ id, seq, keep, state, thread }`; with `since`, `{ id, seq, events }` and the digest). A write's first text block is its result as JSON (`{ seq, stage }`), the second the digest (`digest.ts`): stage, status, item counts, items doing and needing the person, open questions, and what others did since this agent's previous write (8 lines, then a pointer to `read_space` with `since`).

Not here yet, against hosted: `put_file`, `upload_link` and attachments (no local file store for spaces), `my_spaces`, `read_comments`, `search`, and the digest's `Nudge:` line.

### Window routes

In the Inbox API table (`server-and-storage.md`): `GET`/`POST /api/inbox/spaces`, `GET /api/inbox/spaces/:id` (`?since=`), `POST /api/inbox/spaces/:id/events`. Writes are the person's, from the Inbox window only (or a linked computer's window through the door). The person may send any contract `Event` but `plan.created` (that is the POST that makes a space); access events (`guest.*`) are not taken.

### What a later sync does

No sync code exists. It would push each space's events in `seq` order to the hosted `POST /v1/spaces/{id}/events` (or create it), each with its key, so a replayed push is a no-op. A conflict is a hosted `out_of_order`: the hosted log grew while this one did, which one writer per space avoids; merging two logs that both grew offline is a separate problem. Events are immutable and keep their local ids: the hosted side maps local `pln_`/`agt_`/`usr_` ids to hosted ones with an alias, and no local log is rewritten. Thread links stay local.
