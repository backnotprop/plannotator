# The thread's tick rail, and 4 px strips between the panes

Decided by the owner, 2026-11-29, over several rounds of a throwaway prototype (from a user's feedback asking for a way "to jump straight to each instruction I typed" in a long thread): only the items under "What the owner said" below. Everything under "Built, words awaiting the owner's yes" is the builder's, not the owner's.

## What the owner said
- One bar per entry, one card per bar, no table of contents: "the one bar, you hover over one bar and you just see one insight about the one message. So I don't want it to be an actual table of contents. Each bar hovered on shows one little pop-out panel for each message individually. That's it."
- Small ticks at rest that grow inward on hover: "The tick needs to be smaller when I'm not hovering over it. Hovering over it … the ticks … grow inward a bit bigger."
- Every strip between and around the Inbox panes from 8 px to 4 px (option "B · Every strip").
- The rail centred in the white band between the thread's text and the pane's edge, without narrowing the thread: "the content rail now deserves a little bit more padding, it should be centered between the thread gap and the edge gap … This doesn't mean reduce the width of the thread. I'm not asking for that".
- On a 200-entry thread drawn with 94 ticks the pane's full height: "That's way too long." (The cap that answers it is under "Built" below: the owner was told "about 24 ticks" and has not yet said yes to the number.)
- The owner has seen the resting and hover pictures (light and dark) of the built rail.
- On the full-screen hover picture, where the rail was a strip pressed against the right edge of the centred text column: "No, I think when it's full screen it should be more right. There's no reason for it to be all pressed up against it like that."
- On the card's words: "Ideally for the agent messages you would show like the question / action item icons and only use words when absolutely necessary."

## Built, words awaiting the owner's yes
- The entry rule: each message the person sent and each agent message with a question or an action item, only where the thread draws it as a message (no routine runs, no hidden permission answers, nothing Reviews leaves out).
- The card's words: the person's first typed line (else the pick, else the files' names, else "Your message"); "You picked: …", "Your pick for “…”" (with ": <pick>" after it when words lead); one state word only where a muted mark leaves it unclear: "Replaced", "Set aside", "Skipped", "Answered in your reply" (a question with no pick to show), "Can't do it"; "+N" on a merged card; on the person's card the start of the agent's next reply (at most 180 characters).
- The marks (answering the owner's words below): an agent's question or action item card leads with the Inbox's own row-badge icon (question bubble, action box; the checklist's ticked box when done), in the waiting colour while open and muted once settled, at the text's size; no "Open", "Done" or "Closed" words. The last line's counts are those icons each with its number (as the row badges read), then the files; on the person's card every question and action item the agent's next reply carried. A reader hears full words ("Open question", "Action item, done", "2 questions", "7 more messages").
- The cap: never more than 24 ticks, 12 px apart, placed as on a short thread; past 24 entries neighbours merge evenly; a merged card shows the first entry and "+N" (N more) at the end of its last line, its jump goes to that entry, and the accent tick is the merged tick holding the current entry.
- The 80 px reading line for "you are here".
- The exact sizes: 6 px at rest; 16, 12, 9, 7 px grown; 2 px from the strip's inner edge; a 30 px strip at the right band's outer edge (in the normal view the band is 30 px, so the strip is at the text's edge); 120 ms ease-out; 12 px between ticks, down to 8 px only when the view is too short for 24.
- The keys: plain Up and Down between ticks while one has focus, Escape hides the card; a focus ring on the focused tick.
- Where it lives: inside the thread's scroller, pinned to its top, so scrolling over it works and the scrollbar keeps its grab.
- In full screen (answering the owner's words above): the rail at the window's right edge, as far from it as from the pane's edge in the normal view (left of a classic scrollbar's track), its card opening to its left toward the text; only the ticks take the pointer, so the margin between stays plain margin and the wheel scrolls everywhere; a narrow window with no margin looks as the normal view.
- A message's reaction face, where it reaches over the ticks' inner end, wins while it shows; hidden, the tick under it takes the pointer.
- Computers only; not while a file is open beside or over the thread, not in Artifacts, not in print, not for fewer than two entries.

## Out of scope
- The phone layout (no rail there).
- Any new keyboard shortcut.
