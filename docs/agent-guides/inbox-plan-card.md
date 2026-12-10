## Plan card: an agent proposes a plan, the person starts it or sends it back

An agent writes a `:::plan` block in a message; the Inbox draws it as a card in the Swarm plan's look (`packages/inbox/plan/`), and the person presses Start, or comments on it and presses Send back. The owner's go-ahead: 2026-12-10, "Yes, build it" (PR #4844). Bun only: the Pi server has no Inbox. No switch: the card draws whenever an agent message holds a plan.

### When agents send one (words approved by the owner, 2026-12-10)

Only when the person asks to plan first or to get their go-ahead before the agent builds; otherwise an agent does the work or asks, with no plan. Two texts, each from one place:

- `INBOX_PLAN_GUIDE` (the connection contract, `packages/shared/inbox/connection.ts`, byte-copied into the mod's `inbox-contract.ts` as every contract text is): its own paragraph, after the action item's, on every copy of send_message's `body`: the MCP server's `SEND_BODY_DESCRIPTION` (raw MCP clients, the cloud agents' door, and the mod's bundled `INBOX_DEFAULT_TOOLS`) and the agent tool's short body (`INBOX_AGENT_FIELD_DESCRIPTIONS`, which the Claude Code mod, Pi and OpenCode carry). It ends by naming `plannotator inbox --help plan`. The tool's own description and `INBOX_MCP_INSTRUCTIONS` do not change.
- `INBOX_PLAN_HELP` (`packages/core/inbox-plan-words.ts`): the block's syntax, under "A plan to start" in `plannotator inbox --help` (after the action items) and alone as the `plan` topic (`apps/hook/server/inbox-help-before-after.ts`, also the `inbox_help` tool's `topic`).

`apps/hook/server/inbox-help-plan.test.ts` checks each body carries the sentence once as its own paragraph, and that its topic prints the syntax.

### The block

`parseInboxPlanBlock` (`packages/core/inbox-plan-block.ts`, re-exported by `./inbox-actions`). Found with core's directive scanner, so a `:::plan` inside a code fence is code. The first `:::plan` with at least one step counts; a block with no step reads as its text, and a second plan in the same message is text.

- The first line that is not a step is the summary (the plan in one sentence).
- `1.` or `1)` at the block's own level (one space of indent at most) starts a step; its words are the title (at most 300 characters; at most 12 steps, `INBOX_PLAN_STEPS_MAX`).
- Lines indented under a step are its detail: ordinary markdown (text, a fenced mermaid, html or code, a picture, a table). A numbered list indented under a step is detail. Inside a fence, a `1.` or `Full plan:` line is code.
- `Full plan: <file name>` names which of the message's attachments is the full plan (backticks or a markdown link around the name are dropped).
- Phase captions: an unindented heading (`### Groundwork`) after the summary or a step is a quiet caption above the next step: not a step, not numbered, never in the checklist. A caption with no step after it is dropped. A heading indented under a step stays that step's detail.
- `Needs you: <words>` as a detail line (outside a fence) is drawn as the checklist's waiting mark and an amber "Needs you", then the words (`INBOX_PLAN_NEEDS_YOU_RE`, `planDetailParts`). Display only: it changes no state and no count.

Nothing is stored at send. The card, the thread's state and the person's answer are read from the body and from the reply's `plan_result`.

### States and versions

`inboxPlanStates(messages, isNote)`: each plan message's version is its place among the plans that agent session (host and session) sent in the thread, from 1. A plan is `open`; `started` or `sent_back` once a person reply carries a `plan_result` naming it; `superseded` when the same session sent a newer plan after it and nobody answered this one. `inboxPlanWaiting`: the newest open plan with no person reply after it (a Mark read's note does not count). The list row reads it as `plan_waiting` (section Waiting on you; preview "Plan: <summary>" when the plan arrives as a reply; the thread's first message keeps the thread's own preview, as every root does).

The card's band says the state: "Waiting for you to start" (with "Version N · " from version 2), "Sent back with N comments", "Started <time>", and with a matching checklist " · step N of M" or " · done". A replaced version folds to one line in the band's look, "Plan · version 1 · sent back with 3 comments", which opens the whole card and folds back from its band (focus stays on the toggle). Version 2's band reads "Version 2 · Waiting for you to start".

### The person's answer

The card's foot: Start (primary) with no comments waiting; with comments on the card's message or its files, "Send back N comments" (primary) and "Start anyway". The foot lists where the comments are, in order: the full plan, steps, other files by name ("2 on the full plan · 1 on step 3 · 1 on architecture.svg"). On a narrow card (container under 520 px) that line sits on its own line above the buttons, and the tiles go two a row.

Each press is the ordinary reply (`POST /api/inbox/messages/:id/reply`) with `plan: { outcome: "start" | "send_back" | "start_anyway" }`, so it is delivered and wakes like any reply, through the window, a paired phone and a linked computer's forward (the forward sends the body whole with the window's mark: `packages/server/inbox-plan-linked.test.ts`). A phone sends `plan: { outcome, message_id }` in the contract's `DoorReplyBody`, and the door forwards it unchanged (`packages/server/inbox-plan-door.test.ts`). Its refusals and how it picks a session when the author has ended are in section 7.68 of `adr/implementation/inbox-mobile.md`. `planPlanReply` (`packages/shared/inbox/plan-reply.ts`) checks it against the stored message: refused with nothing written when the message holds no plan (`422 validation_error`, field `plan`), when the plan was already answered (`409 plan_settled`), when a newer version is in the thread (`409 plan_superseded`), and for a Send back with no comment and no words (`422`). Person-only: the reply route takes `plan` only from a window (the page's Origin and this run's `serverSession`) or a device door (a linked computer only for a press in a window there), never from an agent's call (`answeredFromWindow` in `packages/server/inbox.ts`).

A press belongs to one Send (`packages/inbox/plan/usePlanThread.ts`): the pane's Send carries it, or, when that Send stops to ask where an ended session's reply goes (the recipient list, or the route choice), the Send that follows the choice. While the press's own list or route choice is open, words typed or files brought back into the box go with that same Send; once the list closed by a pick, the box as it was then must be unchanged. While the box's Send is that next step it reads the press's own label ("Start", "Start anyway", "Send back 2 comments"); a pointerdown on it (or on that plan's own Start, Start anyway or Send back) that closes the list is that Send, not a close; one on Change something or another card's button is a close, and a pointer cancelled before its click (a touch scroll) drops the press. After a pick, the label is drawn against the box as it was then, words typed while the list was open included. Closing the choice without a pick, editing the box after the pick, a failed Send or any other Send drops it, so a later reply never starts the plan; the card stays "Waiting for you to start" and that Send is an ordinary reply. The same holds when the replaced-picks guard stops the press: its Send is an ordinary reply and the card keeps waiting. A second press after the choice closed asks again; a second press while it is open goes on, as a second Send does. The plan's own session counts: when it ended and another session is live, Start asks where the go-ahead goes even when a later agent wrote last (`endedOf`), and the reply to the plan goes to the session picked (`to`). A press made before that session was read waits for the read, as every Send waits for the sessions it reaches. An agent the Inbox launched that stopped is not ended (a reply starts it again, as for every Send): Start goes to it in one press. `packages/inbox/plan/planHeld.test.tsx`, `planHeldList.test.tsx`.

What the agent receives: the reply's lead line (`inboxPlanReplyLead`), then any comments as comments on a message or file always read.

- Start: "The person started your plan (message msg_…, version N): go ahead. Its K steps are now this thread's checklist: update them as you work."
- Start anyway: "…: go ahead, and take their N comments below into account. Its K steps are now …"
- Send back: "The person sent your plan (message msg_…, version N) back with N comments, below. Don't start: change the plan and send a new version as a :::plan block."
- Start (or Start anyway) sent to a session other than the plan's author, picked in the recipient list: "The person started the plan in message msg_… (version N) and picked you to carry it out: go ahead." (Start anyway with comments: "…: go ahead, and take their N comments below into account.") then the checklist sentence. The checklist is written for that session, so its step updates move the card's progress (`planCarrierOf`).

The reply keeps `plan_result: { message_id, outcome, version, comments, checklist?, at }` (additive: an older reader sees an ordinary reply). The person's side never shows the lead line: the row reads "You started the plan" / "You sent the plan back with 3 comments" (`inboxRowPreview`), the folded line and the message rail "Started the plan" / "Sent the plan back with 3 comments" (`inboxPlanDidWords`).

### The checklist hand-off

Start writes the plan's steps as the agent session's checklist in the thread, all todo, one line per step: the title with its backtick code marks dropped, cut to the checklist's length (`inboxPlanChecklistLine`). It does so only when that session has no checklist there or has exactly these lines; an agent's own other list is left alone (`checklist: false`, and the lead line says nothing of a checklist). After Start, the card marks each step from that checklist by order (done: a grey check and a dimmed title; doing: a half-filled mark; waiting and dropped their checklist marks; todo: none), only while the checklist is the plan's steps one to one (`planProgressOf`); once the agent changes the list, the card shows no marks.

### Folding a long plan

`planFoldOf` (`packages/inbox/plan/planModel.ts`). A plan folds when it has more than 6 steps (`PLAN_OPEN_STEPS_MAX`) or its detail weighs more than 30 (`PLAN_OPEN_WEIGHT_MAX`: each non-empty detail line 1; each mermaid, dot, graphviz, html or svg fence and each picture 10). A plan that does not fold is drawn fully open, with no chevrons and no Expand all. Folded, a step whose detail has more than one non-empty line, or opens on a fence, a table or a picture, shows its title and first line (none for a fence, table or picture) and a chevron; a step with one detail line, or none, never gets a chevron. The chevron, Enter or Space on it, or a click on the folded step's words opens it; focus stays on the toggle. A folded step holding a comment shows a comment mark by its chevron. "Expand all" / "Collapse all" sits quietly in the band after "N steps", hidden on a narrow card.

### Where the person finds it

- The thread's foot shows a "Plan waiting on you" chip (on a phone, "Plan") that scrolls to the card and focuses it; 👍 Looks good is hidden while a plan waits.
- Only questions lists the waiting plan as a row, "Plan waiting on you" and its summary, with Open; the thread counts as having questions.
- Decision mode is unchanged: it draws question cards only, so a plan is reached through the chip or the Only questions row.

### The card in the document

The card is the Viewer's `renderDirectiveBlock` for `:::plan`; `directiveBlockTextComments` keeps it out of `annotation-exclude`, so the person comments on a step's words as on any text, and the card marks its own chrome (band, tiles, buttons, captions) `annotation-exclude`. The tiles are the message's attachments, the full plan first ("Full plan", its comment count after " · "); a tile's comments read ", 1 comment" after its size, and only "3 comments" on a narrow card. An HTML file's tile shows its page, as the Artifacts page does.
