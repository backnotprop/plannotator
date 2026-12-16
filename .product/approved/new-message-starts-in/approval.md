# New message: "Starts in …" beside Send (approval)

- **Approved:** 2026-12-01 by the owner, in the Inbox, choosing option **B** of three drawings: "Beside Send: Starts in Herdr".
- **Owner's words on the whole effort:** the point is "selecting the runtimes and being able to select like the different tabs or panes or whatever is very particular and specific to each runtime"; and "the model selector needs to go back up top". Today's New message dialog is the base: the To line, the agent picker, the folder menu and the model selector stay exactly as they are.
- **Rejected:** option A, "its own button on the To line"; option C, "folded into the folder button"; and the earlier launcher redesign (V3) that moved the To line's controls, which the owner called a regression.

## The approved state (drawings in this folder)

- A new session selected in To: beside Send / "Trust and start", a control reading **"Starts in <runtime>"** with the runtime's own logo where the repo has one (words only when it has none). It defaults to Settings' "Start new agents in" for that computer and agent (`B-closed-background.png`, `B-closed-herdr.png`).
- Opening it shows two lists under the foot: **"Runs in"** (every runtime that can start this agent on this computer, the Settings default marked "default") and, on the right, the chosen runtime's place (`B-orca-open.png`, `B-rex-open.png`, `B-t3-open.png`). With "In the background" there is nothing to pick: the control is the quiet words "Starts in the background", still openable (`B-nothing-open.png`).
- A runtime the chosen computer does not have is shown as not available, never pickable (`B-laptop.png`).
- The choice is for this message only: it never writes the setting.
- A running session selected in To: no control; plain words where it runs, only when the Inbox knows (today Rex's place line): "Runs in Rex · <session> / <tab>" (`B-running.png`).
- Phone (390 wide): the same control in the composer's start area (`B-phone-390.png`).
- `B-overview.png` shows all five states side by side. `FACTS.md` is what each runtime can do today, with file:line, as read when the drawings were made.

## Step 1 builds

The control, the per-message override kept with the draft, the request field, and one fixed place per runtime as it really is today (Orca: a new chat in the folder's workspace; Rex: a new tab in the Inbox's session for the project; T3 Code: a new thread in the folder). Herdr is not on main and is left out; the list is built so adding it is one entry.

## Out of scope for step 1

- Listing the person's own Herdr spaces, Orca workspaces, Rex sessions or T3 worktrees, and the "New workspace / New session / New worktree / New space" rows the drawings show on the right. Each is new work named in `FACTS.md`.
- Knowing which runtimes a linked computer has (Studio cannot see Laptop's runtimes today).
