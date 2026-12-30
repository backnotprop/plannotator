# Several Inboxes

Built in pieces and not offered yet: with one Inbox nothing here is written, and every read answers as before.

A computer has one store. Which Inbox a thread or an agent is in is kept beside it, in the Inbox's data folder, never in the event log:

| File | Holds | Code (`packages/shared/inbox/`) |
|-|-|-|
| `inboxes.json` | the Inboxes, the same set on every linked computer | `inbox-set.ts` (merge, no clocks), `inboxes.ts` |
| `thread-inboxes.json` | where this computer's threads, cards and routines are, each one's last move | `inboxes.ts` |
| `agent-inboxes.json` | the Inboxes each agent is in, by session | `agent-inboxes.ts` |
| `moved-tell.json` | agents still to be told their thread moved | `inboxes.ts` |

The first three are kept in two copies (`two-copies.ts`). A file that could not be read is never taken for an empty one: changes are refused until it can be.

- **Reads.** `threadIds`, `listRows`, `listSections`, `threadsOf`, `unsentRows`, `openDecisions`, `streamMessages` and `activity` require an `InboxScope`: an Inbox's id or `"all"`. Say `"all"` only where every Inbox is meant (an agent's read, a count, an index). `NOT_YET_SCOPED` marks a page that still has to pass the Inbox it shows; do not add more.
- **A thread's Inbox** is `store.inboxes.inboxOf(threadId)`. A Swarm ghost thread's is its parent's.
- **A new thread's** is decided in `placeNewThread` (`placement.ts`) and nowhere else: with its agent; for an agent the Inbox has not met, where most of the project's open threads are. It is written before the thread's first line. A write that fails never holds the message back: the thread is then in `lost`.
- **An agent** joins an Inbox when it first writes, when the person writes to it or tags it in a thread there, or when it writes in one. Joining never takes it out of another. It is always in at least one: `leave` refuses its last. A deleted Inbox's agents who are in no other are in the first until it is back. A continued conversation is the same agent.
- **A tag** is one Inbox's (`inbox` on its record; none: the first), and a thread shows only its own Inbox's tags. `store.initiatives(scope)` names one; `shownTags()` is every live tag of the Inboxes there are. When threads change Inbox (a move, a delete, its Undo, two Inboxes joined), `settleTags` puts them in the tags of the same names there, and makes those missing. One made so goes again with the last thread that leaves it. A change cut short is finished at the next start (`tags` on the thread's entry says where they were last settled).
- **A project's tags** are picked per Inbox and kept together in `project-tags.json`; one whose Inbox was deleted reads as the tag of its name where the threads went.
- **A card** is on one Board: the Inbox named when it was made, else its thread's, its tag's or its agent's. `cardWire` shows only links to threads of the same Inbox; the others stay on the record. Its tag follows it as a thread's do.
- **A routine** is where its thread is; before its first run, and for a super thread, where it was made. A thread either opens starts there.
- **Pages** take `?inbox=`: `GET cards`, `scheduled`, `super` and `later`. What they make takes `inbox` in the body (`POST cards`, `threads`, `scheduled`, `super`, `later`'s `request`, `initiatives`, a project's tags, `board/columns`, `cards/seen`). None named: every Inbox for a read, and for a write the rules above. Another Inbox's Board keeps `board-<id>.json` and `board-columns-<id>.json`.
