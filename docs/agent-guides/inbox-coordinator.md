## Inbox: the `coordinator` experimental switch

An experimental switch and its local record. Off by default, with no Settings row: `PLANNOTATOR_EXPERIMENTAL=coordinator`, or config.json `{ "experimental": { "coordinator": true } }` (`POST /api/inbox/settings` `{ experimental: { coordinator } }` saves it; the environment variable decides when it names it, `409 experimental_env_decides`). While it is off, `experimental.coordinator` is absent from every settings answer and frame; while on, it is `{ on: true, env }`. With the switch on, a person sees nothing new and nothing agents read changes: there is no tool, no words to agents and no window piece. Bun only (the Inbox); no Pi mirror.

**This computer only.** The switch is not one of the capabilities shared with linked computers (`INBOX_CAPABILITY_SET_KEYS` does not name it), the record is not a store record kind (nothing of it streams to a linked computer), and its routes answer a device door (a phone, a linked computer) the plain 404. Listed as a known gap in `inbox-machines.md`.

**Files.**
- `packages/shared/inbox/coordinator-types.ts` (private: not in the published `@plannotator/core`): `InboxCoordinator`, `InboxCoordinatorThread`, `InboxCoordinatorThreadState`, `InboxCoordinatorsWire`.
- `packages/shared/inbox/coordinator.ts`: the rules, pure.
- `packages/server/inbox-coordinators.ts`: the file store.
- `packages/server/inbox-coordinator-routes.ts`: the routes.

**The record.** `inbox/coordinators.json` under the data dir, `{ v: 1, coordinators: InboxCoordinator[] }`: written whole to a temp file then renamed, mode 0600, and only when a coordinator is made or changes (a switch that stays off writes nothing). A file that cannot be read counts as empty and is moved aside (`coordinators.json.unreadable-<ms>`), never written over. A coordinator is `{ id: "coo_<ulid>", thread_id, name, managed, created_at, ended_at? }`; `thread_id` is its chat; `name` is the person's, null reading as the chat's thread name. Each `managed` entry is `{ thread_id, how: "started" | "adopted", from_message_id, added_at, done_at?, released_at?, told? }`. No session id is kept: the chat's agent is the thread's owner (`store.threadOwner`). The store makes, gets, lists, adds, releases, marks done and ends, and calls its listeners after each change.

**The rules** (`coordinator.ts`):
- A chat is a thread on this computer whose root is the person's (`started_by_person`) and carries `launch` (an agent the Inbox launched); not a routine's run (`scheduled_run`) and not a Swarm ghost thread (`ghost_of`).
- One coordinator per thread at a time. A chat has at most one coordinator that has not ended (`already_coordinator`). A thread is held live (an entry with neither `done_at` nor `released_at`, its coordinator not ended) by at most one coordinator (`thread_held`). A live chat is never held, and a held thread is never made a chat. Adding a thread its coordinator already holds changes nothing. Ending a coordinator lets go of what it held (`released_at`), so another may hold it.
- A held thread's state is computed, never stored: `coordinatorStateOf(row, agent, now)` is `released`, `done`, `failed`, `ended` (its agent gone), `needs_you` (a question waits), then by how long nothing moved, on Grid's thresholds (`GRID_STALE_MS`, `GRID_QUIET_MS` in `grid.ts`): `stale`, `quiet`, `moving`.

**Routes** (rows in the Inbox table of `server-and-storage.md`): `GET /api/inbox/coordinators`, `POST /api/inbox/coordinators` `{ thread_id, name? }`, `POST /api/inbox/coordinators/:id/end`. While the switch is off, and to a device door, each answers the plain `404 not_found`, the same body and headers as a route the Inbox does not have. Every answer uses the Inbox's JSON headers (`no-store`, `nosniff`). The read is the window's own (`Sec-Fetch-Site: same-origin`); a write is a window's press (`isWindowRequest`: the page's Origin and this run's `serverSession`). Anything else is `403 window_only`, so an agent's call is refused.

**Event.** A window's stream (`/api/inbox/events?window=…`) gets `event: coordinators` (`data: {}`) after each change to the record, only while the switch is on, and only for a stream this computer serves directly: a stream through a device door (a phone, a linked computer) never gets it, whatever its query.

**Tests.** `packages/shared/inbox/coordinator.test.ts` (the rules), `packages/server/inbox-coordinators.test.ts` (the file: 0600, kept across a new store, a corrupt file read as empty), `packages/server/inbox-coordinator-routes.test.ts` (off and the door: 404; window only; make, list, end), `packages/server/inbox-coordinator-off.test.ts` (a running Inbox: off adds no route, file or settings key).
