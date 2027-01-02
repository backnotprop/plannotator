## Plannotator Inbox

The Inbox details are split by topic. Read the foundation guide for command, server, storage, and list behavior, then follow the links for the window, messages, files, notifications, or phone behavior relevant to your change.

- [`inbox-foundation.md`](inbox-foundation.md) — command (with `plannotator inbox call`, the scripting command, and who a script is per host), local and tailnet reach, registry, store, threads, and list.
- [`inbox-window.md`](inbox-window.md) — main window, questions, and send behavior.
- [`inbox-motion.md`](inbox-motion.md) — adding, measuring and testing looping motion.
- [`inbox-messages.md`](inbox-messages.md) — drafts, replies, thread actions, and project menu.
- [`inbox-run-and-secrets.md`](inbox-run-and-secrets.md) — `:::run` (a command the person runs with one press, on the computer that owns the thread, the result sent to the agent) and `:::secret` (a value kept in the keychain, given only to a run that names it); who may press, storage per OS.
- [`inbox-plan-card.md`](inbox-plan-card.md) — the plan card: an agent's `:::plan` block, Start and Send back (the reply's `plan`), versions, the checklist hand-off, folding a long plan, "Plan waiting on you".
- [`inbox-compose.md`](inbox-compose.md) — composing messages and routing them to agents.
- [`inbox-launch.md`](inbox-launch.md) — starting Claude Code, Pi or Codex from New thread (on by default; Settings → Agents' switch, `inboxLaunch.enabled`), the run line, Stop, Open and Delete.
- [`inbox-routines.md`](inbox-routines.md) — routines: a saved prompt an agent runs on a schedule, every run in one thread (Settings → Capabilities, `inboxScheduledThreads`, off by default); the clock, missed runs, the agents' `routine` tool, the login session, linked machines.
- [`inbox-later.md`](inbox-later.md) — Send later: a reply or New thread the person schedules for a moment; held off the thread until then, sent once through the Send's own route; `plannotator inbox later`.
- [`inbox-super-threads.md`](inbox-super-threads.md) — Super Threads: event-driven threads from external sources (Step 1: GitHub, every event, no AI; experimental switch `super`, off by default); shared clock, per-thread sidecar ledger, 2s/10s pacer firewall, and `/api/inbox/super*` routes.
- [Several Inboxes](inbox-several.md): the files, the reads that name an Inbox, and where a new thread starts.
- [`inbox-files-and-guides.md`](inbox-files-and-guides.md) — attachments, annotations, images, and guided reviews.
- [`inbox-notifications-and-agents.md`](inbox-notifications-and-agents.md) — search, event streams, notifications, Board, and agent connections.
- [`inbox-hooks.md`](inbox-hooks.md) — Inbox hooks: a command or URL the person names in `~/.plannotator/hooks.json`, run on thread, message, answer, action, archive and session events; the event's shape, signing, retries, linked machines.
- [`inbox-phones-and-security.md`](inbox-phones-and-security.md) — phone pairing and surface, security boundaries, and proofs.
- [`inbox-cloudflare-access.md`](inbox-cloudflare-access.md) — reach through the person's own Cloudflare Tunnel and Access: the door's checks, session routing, setup and teardown.
- [`inbox-ship.md`](inbox-ship.md) — Ship in Reviews: a pull request handed to an agent until it is merged; the menu and agent picker, the watch and its notes, the `thread_pulls` `ship` log, ship mode on the row ("Glint"), the ship log and Stop, linked machines.
- [`inbox-machines.md`](inbox-machines.md) — linked machines: one Inbox across machines, the link, the merged view, the forward and the outbox.
- [`inbox-accounts.md`](inbox-accounts.md) — Settings → Accounts: the Claude accounts and usage of this computer and its linked machines, read by Claude Code itself, and adding and removing them.
- [`inbox-subagents.md`](inbox-subagents.md) — a Claude Code session's subagents: what each does, in the foot of the thread it works for (on as installed); as workers that can be written to and stopped (experimental switch `subagents`, off by default, hidden).
- [`inbox-swarm.md`](inbox-swarm.md) — Swarm: several agents on one thread as one team (a regular capability, off by default; its row in Settings → Capabilities, shared by linked computers; `experimental.swarm` is a historical key name); the swarm record, the ghost thread and `isGhost`, delivery inside it, the plan card (`swarm propose`), `plannotator inbox swarm`, linked computers; and why no other thread has a ghost thread.
- [`inbox-grid.md`](inbox-grid.md) — Grid: one page of every agent's work, from this computer and every linked one (experimental, off by default, deprecated: Settings → Capabilities → Deprecated, `PLANNOTATOR_EXPERIMENTAL=grid`; its removal notice prepared and held back by `GRID_REMOVAL_NOTICE_ON`); its groups and decay rules, its data, and what it reads.
- [`inbox-coordinator.md`](inbox-coordinator.md) — Coordinators: the experimental switch `coordinator` and its local record (off by default, this computer only, its row in Settings → Capabilities → Experimental): the file, the rules, the window-only routes and their frame.
- [`inbox-review.md`](inbox-review.md) — Review: what agents made, as items the person looks at one by one; what counts as an item, its states, Looks good, linked computers.
- [`inbox-approvals.md`](inbox-approvals.md) — the approval record: what the person said yes to, `plannotator inbox approvals`, and the check that catches an approved screen being taken back.
- [`inbox-assistant.md`](inbox-assistant.md) — the Inbox assistant (experimental switch `assistant`, off by default, hidden): New thread to "Inbox assistant", an agent picks the session, new agent or thread, and the server delivers the person's words as written; its workspace notes, the decision command, the fallback thread.
- [`inbox-review-only.md`](inbox-review-only.md) — the Inbox for code review only (config.json `inboxReviewOnly`, with Code review on; `plannotator inbox --review`): what agents are told, the notes, the window, the welcome, linked computers.
- [`inbox-system.md`](inbox-system.md) — System: a drawing of each project's code (config.json `inboxSystem`, hidden in 0.29; Settings → Capabilities → System, only with Code review on); the switch, the Reviews System button and a project's drawing, the project setup dialog and its `setup.json`.
- [`inbox-spaces.md`](inbox-spaces.md) — local spaces (experimental switch `spaces`, off by default, hidden): hosted Spaces' event log and reducer (@plannotator/contract) on this computer; the store on disk, ids, actors, idempotency, the agent tools and window routes, the thread link, and what a later sync does.
- [`inbox-canvas.md`](inbox-canvas.md) — a thread's canvas (a capability, off by default): the Excalidraw editor in the thread, sketch as input, the agent's `plannotator inbox canvas` command, storage and revisions.
