## Approvals

The record of what the person said about things they were shown, so an approved screen cannot quietly go back. Types and rules: `packages/core/inbox-approvals.ts`.

**Nothing is written to make an entry** (`packages/shared/inbox/approvals.ts`). It is read from:

- Review: a version they said Looks good to (or 👍), and one they sent back.
- A card that shows pictures (a choice's, a Before or After, `Shows:`): their answer. A picked choice is `picked`; only their own words is `said`. Skipped, unanswered and set aside are nothing.
- `approvals add`: a yes outside a card (`told`): their own message, or an agent's with their words quoted (`relayed`).

`looks_good`, `picked` and `told` are protected; `said` and `sent_back` are not. A later protected answer about the same subject overrides the older one, and so does an entry that names it (`replaces`). A later no about a newer version overrides nothing.

**What commands add** is a mark on the message (`InboxMessage.approvals`, keyed by the card's question key, `""` for the message): commits, pull requests, screens, what it replaces, `told`, and `out` (taken out for a fault). Nothing is sent and nobody is woken. Agents do not see the mark on messages.

**Linked computers** (mark `approvals`): each answers for its own threads, `?machines=1` joins them and settles over the joined list; a mark goes to the computer that has the message. One that is away or older is named in `missing`, and every command says so.

**`approvals check`** (`packages/server/inbox-approvals-check.ts`) reads git and `.product/screens.json` (screen → files; `shared` files count for every screen; a `watched` file no screen names is reported):

- the screens a change touches and what was said about them;
- screens it changes with no yes of its own;
- what it **takes back**: lines an approved commit added (its named commits, else the merged pull requests linked to it, else its thread's when the thread has only one) that a later change removed and that are not back, walked change by change, so a screen approved and taken out again inside one release still shows. Comments don't count. A line that only gained words (a condition, another selector) is listed but does not count, since what it gained may hide it. It prints the first lines gone: a few changed lines may be a later fix, which only a reader can tell. Exit 3.

It does not compare pictures. Only pull requests of this repository (its origin) count. A release check reads `approvals export` (no words, titles or names, and nothing of other projects) with `check --from <file>`; a missing or unreadable export never blocks.

`plannotator inbox approvals --help` lists the verbs. Tests: `packages/server/inbox-approvals.test.ts`.
