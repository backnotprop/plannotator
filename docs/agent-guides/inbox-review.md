## Review

What agents made, as items the person looks at one by one, so a picture does not get buried in a chat. Questions stay decisions (Decide's queue); Review shows them first, then these items. The window has no panel of its own: the chat's background, and a question card in one column up to 1440 px (its text lines kept short) (`coordinator/reviewWindow.css`; the owner, 2026-12-17). The types and the pure rules are in `packages/core/inbox-looks.ts`.

**An item** is one thing in one thread, with its versions. It is read from the messages (`packages/shared/inbox/looks.ts`), kept per thread until the thread changes; nothing is written to make one.

- A marked message (`InboxMessage.look`, a word and a name) starts an item, or is the next version of the item with that name; `redone` under a new name is the next version of what they last sent back.
- A message nobody marked counts when it shows a picture from before and one from after, by their alt text or file names. In a thread whose pull requests are all merged, the last message with pictures counts too. A marked message takes the place of unmarked ones before it.
- A question's pictures (its choices, its Before and After) never count, and neither does a coordinator's own chat: it repeats its agents' pictures.
- The person's words on an item are, in order: what they said about the version before, the thread's first message when they wrote it, their message behind the coordinator's goal. A coordinator's briefing is never shown as theirs.

**Its state**

| State | When |
| --- | --- |
| `waiting` | A new version of something they sent back (`redone`, or their reply to the version before). Shown one at a time, and counted. |
| `finished` | Everything else they have not looked at. Never holds anything up. |
| `picked` | They chose it before it was built. |
| `sent_back` | They replied to the newest version. |
| `good` | Looks good, or 👍 on the message. |

**What they do.** Words are an ordinary reply to the item's message, so they reach the agent who made it. Looks good is a mark on that message (`InboxMessage.looked`, store `markLook`). With a pull request on the thread that is not merged or closed, the agent gets one reply to merge it after the Undo window (`settleLooks`), said once until the agent writes again; a newer version or the person's own words inside the window call it off, and while another item of the thread is sent back nothing is said, since one merge takes both. Otherwise nothing is sent and nobody is woken. Words after Looks good send the item back. "All look good" never includes one that would merge.

**Seen** (mark `looks-seen`). A version the person had on their screen carries `InboxMessage.look_seen` (store `markLooksSeen`), and an item answers it as `seen_at`: the first time they saw its newest version, or wrote about it, or said it looks good. The window sends it once the item was readable and its picture loaded for a full second in a window in front, in Review or on the goal's page; a thumbnail or a picture in the chat does not count. It is about that one message: a newer version starts unseen, and a mark that arrives late stays with the version it names. It sends nothing, approves nothing, answers nothing and leaves the thread's unread state alone. It is written by itself, so one that cannot land is dropped without a line to the person (an `auto` write, inbox-outbox.ts `passive`). One held for a computer that was away gets the time it lands. An older linked computer answers no `seen_at` at all; its items are neither new nor seen.

**Linked computers** (mark `looks`): the item and its mark live with the thread, on the computer that has it. `GET /api/inbox/looks?machines=1` joins every computer's items, and takes a goal from whichever one the coordinator is on. Looks good goes through the forward to the thread's computer and is kept while that one is away. An older computer is not asked.

**The coordinator's list.** Review shows what the person's coordinator put on it, not everything that was finished. Its choice about an item is on its record (`InboxCoordinator.review`, at most 200; what was left out falls off first). It belongs to the item with the version it was said about, or the one that took that version's place (`reviewHomes`): `show` or `skip`, with one line why. It counts while the coordinator holds the thread, and `skip` only for the version it was said about. An item answers it as `list`; with `of=` only that coordinator's choices count, without it the newest one. A new version of a listed item stays listed and is unseen again. `holds` (`review add --hold`) says it is not merged until the person says yes, which seeing it is not: the window shows Ship it only there. Nothing lands on the list by itself. What is merged, was never seen or picked, and nobody chose about (`lookUnchosen`, `packages/shared/inbox/coordinator-review.ts`) is named to the coordinator, never counted for the person.

**By command**: `plannotator inbox coordinator review` reads the list: seen or not, what they said, and what is merged and not chosen yet. A thread whose merged pull requests are all in a release is left out of that: each computer reads its own from the checkout's tags (`pullReleases`, Plannotator's repository only, at most eight seconds), asked with `GET looks?releases=<thread ids>`; one that does not answer leaves its items there, their release unknown. Under the list stands what the person said about things made in the last 30 days (`lookWords`); the coordinator tells what is a correction, and shows that kind again. That is all the learning there is here: a look teaches nothing, and a lasting preference is an ordinary rule (`add_rule`, Settings → Prompts). `--all` adds the rest. `review add|skip <message>... --why` and `review remove <message>...` change it. With `--of "<name>"` any agent reads a coordinator's list; only the coordinator changes it. `--json` has the item shape of the window's read.

Tests: `packages/core/inbox-looks.test.ts` (the rules), `packages/server/inbox-looks.test.ts` (two linked Inboxes both ways, Undo, merge once).
