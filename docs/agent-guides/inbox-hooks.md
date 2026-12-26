## Inbox hooks

Run a command, or call a URL, when something happens in the Inbox: a thread starts, a message comes in, the person answers a question or marks an action item done, a thread is archived or unarchived, an agent's session ends. For a local script ("play a sound", "write it to my notes") or a webhook (Slack, a home server, a CI job).

### Setup

One file, `hooks.json`, in the Plannotator data folder (`~/.plannotator/hooks.json`, or under `PLANNOTATOR_DATA_DIR`). It is read from disk only: no route, setting or agent tool can write it. The Inbox reads it again when it changes (no restart), and logs a line to stderr for each entry it cannot take, skipping only that entry.

```json
{
  "hooks": [
    { "on": ["question.answered", "action.done"], "command": "~/bin/inbox-event.sh" },
    { "on": ["*"], "url": "https://example.com/plannotator", "secret_env": "PLANNOTATOR_HOOK_SECRET" }
  ]
}
```

- `on`: event names, or `"*"` for all of them. An unknown name is reported and left out.
- `command`: run through the shell (`sh -c`, `cmd /c` on Windows), in the home folder, with the Inbox's environment plus `PLANNOTATOR_EVENT` (the event name). The event is its stdin, as one JSON object. Its output is ignored. One that runs past 10 s is ended, with what it started (its own process group).
- `url`: http or https. The event is the body of a `POST` (`Content-Type: application/json`, `User-Agent: Plannotator-Inbox-Hooks`), with `X-Plannotator-Event` (the name) and `X-Plannotator-Delivery` (the event's `id`). `secret_env` names an environment variable of the Inbox's process holding a shared secret; when it is set, `X-Plannotator-Signature: sha256=<hex>` is the HMAC-SHA256 of the exact body with it. The secret itself never goes in the file. A redirect is not followed (the body goes only where the file says). A 5xx, 408, 429, a network error or a 10 s timeout is tried again after 1 s, 5 s and 25 s; any other answer is final.
- Each hook runs its events one after another, in the order they happened; hooks do not wait on each other. A hook that fails is logged and never holds up or undoes anything in the Inbox. Nothing is kept for a later retry once the Inbox stops.

### Events

Every event is one JSON object:

```json
{
  "v": 1,
  "id": "4182:question.answered:msg_…",
  "event": "question.answered",
  "seq": 4182,
  "at": "2026-12-26T10:15:02.114Z",
  "machine": { "id": "ibx_…", "name": "laptop" },
  "project": { "id": "prj_…", "name": "billing" },
  "thread_id": "msg_…",
  "url": "http://localhost:19432/#thread=msg_…",
  "message_id": "msg_…",
  "author": { "kind": "person" },
  "data": { }
}
```

- `id`: unique per event, and the same if one event is ever handed twice: a receiver can drop repeats by it.
- `seq`: the store line it came from, the cursor of the event stream, so a receiver that missed some can read what changed with `GET /api/inbox/events?cursor=<seq>`. For `session.ended`, the store's seq when the end was noticed.
- `machine`: the Inbox that holds the thread (its id is the one linked machines know it by).
- `url`: the thread in the Inbox window, when the Inbox knows its address.
- `author`: `{ "kind": "person" }` or `{ "kind": "agent", "host", "session", "name" }`.

| Event | When | `data` |
| --- | --- | --- |
| `thread.created` | A new thread, from an agent or the person (a swarm's hidden threads never). | `subject` |
| `message.received` | A message, from an agent or the person, once: on its first line, or for a held alert on the line that lets it go. `thread.created` comes first for a thread's first message. | `subject`, `body`, `reply_to`, `thread_subject` |
| `question.answered` | The person's answer to a question reached the agent, in the reply that carries it (a pick still in the draft does not count). | `question_id`, `key`, `prompt`, `answer`, `reply_id` |
| `action.done` | An action item was settled: the person's Done, Can't do it or Skip once the reply carrying it is written, or the agent seeing it done itself. | `question_id`, `key`, `prompt`, `outcome` (`done`, `cant`, `skip`), `note`, `by`, `reply_id` |
| `thread.archived` | The thread was archived, by the person or an agent (archiving it again, or another change while it is archived, does not fire). | `subject` |
| `thread.unarchived` | The thread came back from the archive. | `subject` |
| `session.ended` | An agent's session went away (as a row's "Session ended" reads it), one event per open thread it was the one to answer in. | `session`, `host`, `thread_subject` |

### Linked machines

A thread lives on one machine, and its events fire there, whichever machine's window acted on it: a reply or an Archive pressed on another linked computer is written on the machine that holds the thread, and that machine's `hooks.json` runs. So each machine keeps its own `hooks.json` for its own threads; the same file on every machine gives one stream of events for all of them, each once, with `machine` saying where.

### Code

- `packages/server/inbox-hooks.ts`: the file, the events (`inboxHookEventsOf`, from the store's lines), the command and URL sinks, the dispatcher (`createInboxHooks`, made in `inbox.ts`).
- The store hands a question line's record as it was before the line to its listeners (`InboxListener`'s `previous`), so a Send or a mark is told from any other rewrite of the record. Archive and Unarchive come from the seq the store keeps for each (`archiveSeq`, `unarchiveSeq`).
- `session.ended` reads the sessions there now (`presentSessions` in `inbox-sessions.ts`, what a row's "Session ended" reads) every 2 s, only while a hook listens for it.
- Tests: `packages/server/inbox-hooks.test.ts`, `packages/server/inbox-hooks-machines.test.ts` (two linked Inboxes).
