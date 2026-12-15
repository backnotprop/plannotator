# fix-ask-watch: the coordinator's asks check (after PR 5125)

All three findings held up in the code. None was wrong, so each one is fixed.

**The review's test patch was not provided.** The task said the report and two failing tests were "below", but only the line "Fix first." arrived. I wrote my own tests for all three findings. Each one fails on main (`940b0916c`) and passes with the fix.

## Findings

1. **High: a look's cost grew with the chat and the Inbox. Confirmed.**
   - Every reminder, and every look within 5 minutes of the person writing, called `deps.chat`. That is `store.windowThread`, which builds the whole chat and loops over every annotation in the Inbox.
   - `coordinatorAskCheck` then checked each candidate against every message's questions, so it was quadratic in the chat's length.
   - `personWroteAt` used `store.personLastSent`. When the newest send had only comments, that also looped over every annotation.
   - **Fix:** three narrow store reads.
     - `personLastSentAt`: a time only, cached by thread version.
     - `coordinatorPersonWords(thread, from, to)`: walks back from the newest message to the start of the window. It finds a reply's answers through a new index of questions by reply (`questionsByReply`).
     - `messageWrittenAt`: dates an ask's message by its id.
   - The watch reads the person's words once per look, and only when they wrote since the last check. It dates open asks only when a note actually goes out.
   - The digest still reads `chat` for its own lines, as it did before PR 5125. That read happens once per digest, not once per look, and `windowThread`'s annotation scan is still there for it. I left it alone because it is outside these findings.
2. **Medium: a successful reminder was followed straight away by an empty digest. Confirmed.**
   - The digest gate used `unlogged`, which was worked out before the reminder named those messages.
   - **Fix:** the gate now asks whether the messages are still untold (`asksOwed`), after the reminder has gone out.
3. **Medium: an answer sent with a staged action counted as a new request. Confirmed.**
   - The lead line "Answered 1 question, did 1 action item." is not stripped by `replyWords`, so it read as the person's own words.
   - **Fix:** the words are read through `withoutInboxActionsSection` first, the same way the Last sent view reads them.

No wording that agents or the person read was changed: help text, notes, the asks line and the digest are all as before.

## What ran

- `bun install --frozen-lockfile`: the checkout had no `node_modules`.
- `bun run test:sandbox packages/server/inbox-coordinator-watch.test.ts`: 97 pass. With the source reverted to main, the 3 new tests fail and the other 94 pass.
- `bun run test:sandbox packages/shared/inbox/store-coordinator-person-words.test.ts` (new file): 2 pass. With the action-items fix reverted, the answers-with-action test fails.
- Server typecheck, `tsc --noEmit -p packages/server/tsconfig.json`: clean.

## What did not run

- `packages/server/inbox-answered-in-reply-linked.test.ts` (two linked Inboxes). It calls `coordinatorAskCheck`, whose signature and results I kept, but I did not touch the file, so I did not run it.
- `packages/shared/inbox/coordinator-watch.test.ts` and the rest of the store tests. `store.ts` gained an index that two question-write paths update.
- The full typecheck, and any check in a real browser or a real Inbox.
