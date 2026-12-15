## Subagents as workers

Experimental switch `subagents` (`PLANNOTATOR_EXPERIMENTAL=subagents`, or config.json `{ "experimental": { "subagents": true } }`), off by default and hidden: no Settings row. This computer's own.

The person, 2026-12-15: a Claude Code agent's subagents "can be opus, they can be fable, they could be long-running … They're masterminds. We should treat them like full-blown agents." The goal is full worker threads: a subagent with its own name, steps, checklist, questions, files and PRs, that can be told things and stopped, for hours. It ships in steps, and the switch stays until it is whole.

**Built so far (step 1): who each one is, and what it does now.**

- **How they are started does not matter**: by a coordinator or by the person, in any Claude Code session whose plugin is connected to the Inbox.
- **The session says (`apps/hook/hooks/mod/subagents.ts`).** While the switch is on, every poll answer to a Claude Code session carries `subagents_wanted` (`INBOX_SUBAGENTS_WANTED_FIELD`), a word that is new each time the Inbox starts. Only then does the plugin read `$.agent.list()` and keep the subagents' steps. It sends `{ type: "subagents", agents?, steps? }` on `bridge/event`, at most one a second per session however many work: `agents` is the whole list when it changed (at most 300, the ones at work first), `steps` each one's steps since the last event. Streamed words are cut to their last 300 characters. The list is read again every 10 s while one is at work, so an end no hook told of still lands. Another word than before sends the list again.
- **Who wrote it.** A subagent's `plannotator_inbox` call carries `_meta` `ai.plannotator/subagent` `{ id, name }`, and its message is stored with `author.subagent`. The thread names it after its session's name (`thread/speaker.ts`). `author.session` stays the session's, so the person's reply reaches the session as before.
- **The Inbox keeps them in memory only (`packages/server/inbox-subagents.ts`).** No record, list row, unread mark or notification. Each belongs to the thread its session wrote in last when it was first heard of, and stays there. Per session the newest 50 finished are kept; the rest are only counted (`more_finished`). Its address is `<session>.<subagent id>`.
- **Paused, never lost or "done" by guess.** An unfinished one reads `paused` while its session is away, and when the session comes back without it (Claude Code's list no longer has it and its turn was not heard to end).
- **To the window.** `event: subagents` `{ thread_id }`, at most one a second per thread, on this computer's windows' stream; a window showing that thread reads `GET /api/inbox/threads/:id/subagents` (`?open=<address>` adds that one's steps). Their steps never go on the `run-steps` stream. `parts/Subagents.tsx` draws one line ("3 subagents working · 12 finished") that opens to a row each, under the thread, and in a coordinator's Threads panel for its own.

**Not yet.** Its own checklist and questions (a subagent's `steps` call still writes its session's list), telling or stopping one, picking up paused ones by itself, a linked computer's window (it shows none), and the coordinator's `start`. Paused ones are forgotten when the Inbox itself restarts. A `plannotator` command a subagent runs in a shell still signs as its session: Claude Code gives both the same environment.

Tests: `apps/hook/hooks/mod/inbox-subagents.test.ts`, `packages/server/inbox-subagents.test.ts`, `packages/inbox/subagents.test.tsx`.
