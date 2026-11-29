# The thread's tick rail, and 4 px strips between the panes

Approved: 2026-11-29 (owner, over several rounds of a throwaway prototype, from a user's feedback asking for a way "to jump straight to each instruction I typed" in a long thread).

## What was approved
- One bar per entry, one card per bar, no table of contents. The owner's words: "the one bar, you hover over one bar and you just see one insight about the one message. So I don't want it to be an actual table of contents. Each bar hovered on shows one little pop-out panel for each message individually. That's it."
- Small ticks at rest that grow inward on hover: "The tick needs to be smaller when I'm not hovering over it. Hovering over it … the ticks … grow inward a bit bigger."
- Every strip between and around the Inbox panes from 8 px to 4 px (option "B · Every strip").
- The rail centred in the white band between the thread's text and the pane's edge, without narrowing the thread: "the content rail now deserves a little bit more padding, it should be centered between the thread gap and the edge gap … This doesn't mean reduce the width of the thread. I'm not asking for that".

## As built
- Entries: each message the person sent, and each agent message that carries a question or an action item.
- At rest 6 px, muted; the "you are here" tick in the accent colour. Pointer on the rail or focus on a tick: 16 px on it, 12, 9 and 7 for its neighbours, growing from the resting right end toward the text, never closer than 2 px to it; 120 ms ease-out on the width, none with reduced motion.
- The card: what was said; up to three muted lines (how the agent's next reply starts, a question's state or pick, which question a pick answered, an action item's state); a last line only for what the message carried.
- Click, Enter or Space jumps to the message, unfolding the middle fold first.
- Long threads: ticks 12 px apart, down to 8 px, then neighbours merge; a merged card shows the first and "First of N messages here".
- Computers only; not while a file is open beside or over the thread, not in Artifacts, not for fewer than two entries.

## Out of scope
- The phone layout (no rail there).
- Any new keyboard shortcut.
