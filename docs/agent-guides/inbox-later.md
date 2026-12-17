## Send later

The person writes a message now and picks when it goes: a reply in a thread (a coordinator's chat is one) or a New message. Not a routine: no page, no switch, works with Routines off. Code: `packages/core/inbox-later.ts` (the record, the menu's times, the line's words), `packages/server/inbox-later.ts` (records, clock, routes), `apps/hook/server/inbox-later-command.ts`.

### What it reuses

- **The Send itself.** A record keeps the request body the window would have posted at Send (`/api/inbox/messages/:id/reply`, or `/api/inbox/messages` for New message), minus the fields of that moment (`serverSession`, `clear_draft`, `with_thread`, `seen_through_seq`, its key). At its time the server posts it to its own handler in-process, with the window's marks, so everything a Send does (routing, an ended session's choice, starting or resuming an agent, files, skills, a coordinator's chat) is the Send's own code, and a refusal is the Send's own words.
- **The store's idempotency key.** The send carries `later:<id>`. A second write with that key answers the message the first wrote, so a restart in the middle, two Inboxes, or a retry after a lost answer never makes a second message.
- **Snooze's moments** (`inboxSnoozeWhen`, the year cap) for the menu and the line; the routines' late threshold (`SCHEDULED_LATE_MS`, 2 minutes).
- **The pending-upload sweep's keep list** (`keepUploads`): a waiting one's files are kept until it is sent or cancelled.
- **The linked-machine forward** (`/api/inbox/m/<machine>/…`): on another computer's thread the window schedules there, so it waits on the computer that owns the thread. An older Inbox there answers `404 not_found`: the window says so before scheduling.

### Exactly once, never early

Records live in `<dataDir>/inbox/later.jsonl` (last line per id wins; cancel is a tombstone; each line fsynced). The clock: one timer to the nearest time and a check every 30 seconds (a computer that slept); the first check at start sends what came due while it was closed, and a record left `sending` by a stop mid-send is sent again under the same key. A record goes from `waiting` to `sending` in the same tick that found it due, before the request leaves: an edit or cancel after that answers `409 later_sending`, one before it is what goes. A time is an ISO instant (an offset given is kept as the same moment), shown in the reader's zone; a changed zone or daylight saving moves nothing. A clock set back only delays it.

### Nothing before its time

Until it is sent nothing is in the thread's messages, so no read, search, count, notification or delivery can see it. Once sent it is an ordinary person's reply (Take back as any).

### Couldn't be sent

A refusal of the Send (the folder is gone, sign-in, a session the Send names is not live) or a thread archived or deleted meanwhile leaves the record `failed` with the reason in words; Try again (`retry`) sends now, into an archived thread too. Cancel answers its words and files so the window puts them back in the box.

### Commands and agents

`plannotator inbox later list|reply|new|at|edit|send-now|cancel` (`--help`). A request without the window's mark (Origin and the page's `serverSession`, a paired phone, a linked computer's window) is a command's: it is kept with `needs_ok` and never sent until the person presses OK in the Inbox (`op: ok` answers `403` to anything else), and a command that rewords a person's scheduled message puts it back behind that OK. Time changes and cancel are free.

Tests: `packages/server/inbox-later.test.ts` (fake clock: due, late at start, restart mid-send and two Inboxes, edit and cancel at the due second, a command's OK, archived and Try again, time zones), `packages/server/inbox-later-route.test.ts` (a real Inbox: unseen by `read_thread` before, sent once through the reply route, a bare call held).
