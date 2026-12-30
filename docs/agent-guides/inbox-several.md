# Several Inboxes

Built in pieces and not offered yet (config.json `inboxMultipleInboxes`, off unless `true`). With one Inbox nothing here is written, and every read answers as before. With the switch off no answer names an Inbox (`store.inboxes.said()`), and where things are is kept all the same.

A computer has one store. Which Inbox a thread or an agent is in is kept beside it, in the Inbox's data folder, never in the event log:

| File | Holds | Code (`packages/shared/inbox/`) |
|-|-|-|
| `inboxes.json` | the Inboxes, the same set on every linked computer | `inbox-set.ts` (merge, no clocks), `inboxes.ts` |
| `thread-inboxes.json` | where this computer's threads, cards and routines are, each one's last move | `inboxes.ts` |
| `agent-inboxes.json` | the Inboxes each agent is in, by session | `agent-inboxes.ts` |
| `moved-tell.json` | agents still to be told their thread moved, and where | `inboxes.ts` |

The first three are kept in two copies (`two-copies.ts`). A file that could not be read is never taken for an empty one: changes are refused until it can be.

- **Reads.** `threadIds`, `listRows`, `listSections`, `threadsOf`, `unsentRows`, `openDecisions`, `streamMessages` and `activity` require an `InboxScope`: an Inbox's id or `"all"`. Say `"all"` only where every Inbox is meant (an agent's read, a count, an index).
- **A thread's Inbox** is `store.inboxes.inboxOf(threadId)`. A Swarm ghost thread's is its parent's.
- **A new thread's** is decided in `placeNewThread` (`placement.ts`) and nowhere else: with its agent; for an agent the Inbox has not met, where most of the project's open threads are. An agent in several starts it where the person last wrote to it, else in the first it joined. When none of its open threads is left there, it starts where its thread last moved or written in is (an open one before a done one), of the Inboxes it is in. So moving all its open threads takes its next ones along, moving one of several changes nothing, and Undo puts it back. A linked computer's agent is decided the same way on its own computer, from the threads there. All of it is decided as if no Inbox was deleted: a thread that starts in a deleted one shows in the first and goes back with its agent, and so do a card and a routine an agent makes; one put somewhere by name stays there. It is written before the thread's first line. A write that fails never holds the message back: the thread is then in `lost`.
- **An agent** joins an Inbox when it first writes, when the person writes to it or tags it in a thread there, or when it writes in one. Joining never takes it out of another. It is always in at least one: `leave` refuses its last. Only what really happened is kept: a deleted Inbox stays among an agent's own and reads as the first until it is back, as its threads do, and nothing it does meanwhile writes the first down for it (a linked computer hears of it as `inboxes_kept` on the agent). Taken out of the first, an agent leaves every deleted Inbox that reads as it too. A continued conversation is the same agent.
- **The person puts an agent in an Inbox or takes it out** with `POST /api/inbox/agents/inboxes` (`{ session, inbox, in }`, the window only; `inbox-agent-inboxes.ts`). Its last one is refused (`agent_last_inbox`), and so is one still starting (`agent_starting`). Its threads stay where they are; it joins again when one of them moves back there or the person writes to it there.
- **A move** is `POST /api/inbox/threads/inbox` (`inbox-move.ts`), for a thread, a card (`crd_`), a routine or a super thread (`sch_`), and for many at once: one write, all or nothing. Each item names its last move as the window saw it (`moved` on its row); one moved again since is left alone, and so is one that is not here (deleted, or never was): the answer's `skipped` says each with its `why`, `moved_again` or `not_here`, and a reader takes one it does not know. The answer's `threads` (the moved rows) may be missing: the window reads its list. Undo names the move, never the threads. The same move sent again finishes one cut short.
- **What must hold after a move** is written once, as data: `packages/shared/inbox/inbox-cases.json` (the state before, the action, the state after; the file explains its own words and names nothing about storage), so any implementation can run it. `inbox-cases.test.ts` runs it here. A changed rule changes its case there; the unit files keep only files, stops and linked computers.
- **What goes along** (`placement.ts` `move`), when it is in the same Inbox: a thread's only card and its routine; a swarm's hidden thread; a super thread's threads; the threads a coordinator runs or finished, with its chat.
- **Agents of a moved thread** join the new Inbox and stay in the old one. What they are in is written before the thread moves: an agent with no entry is in its threads' Inboxes, and would leave with them. Only a moved coordinator's own agent leaves the old Inbox, when nothing of its is left there. Undo puts back the agents nothing else changed since (`moved` on their entry).
- **A move taken back is never made again.** `thread-inboxes.json` keeps the last 1,000 of them (`undone`), so one told again, late, does nothing.
- **An agent is told** that the person moved its thread (`inbox-moved-line.ts`): one line, and the Inbox's name as `person_moved_thread_to_inbox` in the same answer's data, since some hosts show an agent only the data. It is on its next send there or its next `read_thread` of it, once, and only of the last move. A move taken back before that says nothing. A linked computer's agent is told by its own computer.
- **Started by a coordinator:** a new thread is in its chat's Inbox. A Combine's new thread is in its threads' Inbox when they share one, else with its agent.
- **A tag** is one Inbox's (`inbox` on its record; none: the first), and a thread shows only its own Inbox's tags. `store.initiatives(scope)` names one; `shownTags()` is every live tag of the Inboxes there are. When threads change Inbox (a move, a delete, its Undo, two Inboxes joined), `settleTags` puts them in the tags of the same names there, and makes those missing. One made so goes again with the last thread that leaves it. A change cut short is finished at the next start (`tags` on the thread's entry says where they were last settled).
- **A project's tags** are picked per Inbox and kept together in `project-tags.json`; one whose Inbox was deleted reads as the tag of its name where the threads went.
- **A card** is on one Board: the Inbox named when it was made, else its thread's, its tag's or its agent's. `cardWire` shows only links to threads of the same Inbox; the others stay on the record. Its tag follows it as a thread's do.
- **A routine** is where its thread is; before its first run, and for a super thread, where it was made. A thread either opens starts there.
- **Pages** take `?inbox=`: cards, scheduled, super, later, archived threads, decisions, decided, approvals, looks, artifacts and their pins, drafts, search, activity, projects (their counts), reviews and Tidy. None named: every Inbox. A read that names a thread answers for it whatever Inbox is shown.
- **What a page makes or changes** takes `inbox` in the body: `POST cards`, `messages`, `scheduled`, `super`, `later`'s `request`, `drafts`, `initiatives`, a project's tags, `board/columns`, `cards/seen`, Mark all as read, Archive all and their Undo, and Tidy. Empty trash names its files or its Inbox once there are several, and is refused when it names neither.
- **`inbox`, `moved` and `inboxes` in an answer are always the reader's own:** where the person who reads keeps that thread, card, routine or agent, and the last move they made of it. Never anybody else's.
- **The window filters one list.** `GET threads` is every Inbox's, each row with `inbox` and its last move (`moved`); `GET scheduled` and `super` rows carry `inbox` too; `GET sessions` and the list's `agents` say each agent's `inboxes`, and the cap on listed agents is then each Inbox's. These fields come only once there is a second Inbox (`inbox-several.ts`, `placement.ts` `seenIn`). An agent that wrote nothing yet is where its first thread would go.
- **A pull request with no thread**, and Reviews' work on this computer (`reviews/local`), shows in every Inbox that has threads of its project, else in the first (`projectsIn`). An agent's command reads every Inbox's.
- **A search of every Inbox** says each result's own (`inbox`; a project's is where most of its open threads are), a linked computer's too.
- **Board files.** Another Inbox's Board keeps `board-<id>.json` and `board-columns-<id>.json`.

## The window

Code: `packages/inbox/inboxes/`, routes `packages/server/inbox-inboxes.ts`. All of it draws only while the list read carries `inboxes` (switch on).

- **Which Inbox shows** is each window's own (`inboxes/current.ts`): sessionStorage, so a reload keeps it; a new window opens where the last one was. Opening a thread of another Inbox (a link, a notification) shows that Inbox.
- **One list, filtered** (`useInboxHere`): a switch reads nothing for the list. The tab badge, plan recovery, Accounts and deleting an agent read every Inbox.
- **Requests** name the Inbox in one place: `readHere` and `writeHere`, called by `get` and `post` (`api.ts`). A page's new read or write goes in their lists. A linked computer is told it too; one that keeps a single Inbox is told the first for what is made there, and refuses a bulk change for another. Cards, Reviews, Decide's queue and the Archived group are read again on a switch.
- **Routines and super threads** are read whole, since thread rows take their marks from them; their pages filter by `inbox`.
- **A change** answers the whole list of Inboxes and sends `event: tags`, on which every window reads its list again.
- **Move to Inbox** is in a thread's ⋯, a row's right-click menu, the picked rows' ⋯ and a coordinator's ⋯ (`inboxes/MoveToInbox.tsx`). The rows go at once: `current.ts` `place` draws the move over the lists until one names it. Each computer is asked for its own threads with one move id, and Undo goes to all of them (`moveThreads.ts`). A thread a coordinator runs, or one on a computer that keeps one Inbox, does not offer it.
- **Search** looks in the Inbox shown. Its first chip is that Inbox, with All Inboxes beside it, and the line under the results and "No matches" offers every Inbox in one press. A result from another names it, and opening one shows that Inbox (`inboxes/searchScope.ts`). Every open starts from the Inbox shown.
- **An agent's Inboxes** are ticked in its ⋯ in the sidebar (`AgentInboxes.tsx`, `agentHomes.ts`). Its last one stays ticked, and its row stays while the list is open.
- **With one Inbox** the header is as it always was, with a + on hover; with several, the name and an arrow take the wordmark's place. A phone, and a window with its sidebar closed, switch from the list's title.
- **The introduction** (`inboxes/Intro.tsx`; reveals.ts `inboxes`) is a one-time dialog in the line, only with one Inbox and three threads: a picture from the person's own threads (`introPicture.ts`) that goes once through making Work, three more empty Inboxes, switching and moving, then rests (at once with reduced motion). Closed without New Inbox while the sidebar is open, a tip says where the + is (`IntroTip.tsx`); it is not a reveal of its own. "Watch the video" opens `INBOXES_VIDEO_URL`.
- **Focus** is never left on the page when what had it goes (an Inbox made, switched, deleted or brought back, threads moved, an agent unticked from the Inbox shown): `inboxes/focus.ts` `keepFocus` is the one place that decides where it lands.
- **A phone's sheet closes on Delete**, since the Undo would be under it, and keeps what it held on its way out.

## What agents say of them

Only while there are several live Inboxes and the switch is on (`several` in `placement.ts`). Otherwise nothing of this is in a tool's schema or in `--help`, and `inbox join` is an unknown word. The words are `agent-inbox-words.ts`, the rules `inbox-agent-inboxes.ts`.

- **`send_message` takes `inbox`**, a name in any case, for a new thread only. With `reply_to`, or a `thread` name that is already an open thread, it is refused. A name no live Inbox has is refused with the names there are, and nothing is sent: the agent is told to send it in its own Inbox instead of waiting, and to say so. The agent joins that Inbox, as it does wherever it writes.
- **A card's `create` takes `inbox`** (`plannotator card create --inbox <name>`).
- **`plannotator inbox join [<name>]`** (`POST /api/inbox/join`, an agent's command only, never through a device's door): the agent joins one more Inbox and stays in the others, or reads which there are. The answer also says where its new threads start (`starts_in`). It cannot leave one, make one or move a thread. Without `--session` the agent is the one its shell names, which may have written nothing yet. An id typed after `--session` that no agent here has is refused (`session_unknown`), so an agent never joins as somebody else and hears that it worked. A linked computer's agent asks its own computer's Inbox. A paired cloud agent's goes through the agent door.
- **An agent links a thread to a card of the same Inbox only** (`card_other_inbox`). A link made before one of them moved stays.

## Linked computers

`inbox-several-linked.ts`. Both ends need the switch on; a list then has the mark `inboxes`.

- **The Inboxes are one set.** Each computer's list tells the others (`inbox_set`), and so does every write that names an Inbox. Two of one name made apart become one, whichever computer hears of the other first; the id that went stays readable.
- **The introduction is shown once for all of them:** a list says when it was shown (`inboxes_intro`), and a computer that hears it before its own takes it as its own.
- **One writer.** Where a thread, card, routine or agent is, only its own computer writes.
- **A move pressed here** of a thread there goes through the window's forward (`POST /api/inbox/m/<machine>/threads/inbox`); without the window's mark the forward and the door both refuse it. That computer away, the answer is 202, the row shows the move at once (drawn over its last list), and the outbox sends it when it is back. An Undo waits behind its move in the same queue. The same `idempotency_key` asked again gives the answer.
- **An agent's Inboxes** are changed the same way: `POST /api/inbox/m/<machine>/agents/inboxes`, for the window only, drawn on the agent at once while that computer is away.
- **What this computer's own move or message means there** goes as `POST inbox-follow` (a machine's token only, never through the window's forward): a coordinator's threads there move when they are still beside it, agents there join, and an Undo reaches every linked computer. It is held like any other write. A move keeps its id on every computer.
- **A start on a linked computer** by a coordinator names its chat's Inbox. The chat moved meanwhile, the thread follows it.
- **Pages** merge as before, each filtered to the Inbox shown. A linked Board's rows carry `inbox`, and `seen_in` says what was seen of each other Inbox's Board.
- **A computer without the mark** has one Inbox: all of it is in the first here. A move there, or a New message that names another Inbox, is refused with `machine_needs_update` before anything is held. One held while that computer's list was not read yet is checked again as it leaves, and refused then with the same words.
