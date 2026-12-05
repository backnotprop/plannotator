# Where a new session runs: facts first

Read from origin/main at 8e5bc9b15b (released as v0.29.10, nothing in compose changed since but small fixes), the Herdr draft PR #4288 at cf0c54afe1, the public Orca CLI reference (stablyai/orca `docs/site/content/docs/cli/reference.mdx`), and the local clones of Herdr and T3 Code. Nothing was run.

## What New message does today

- The To line for a NEW session is: agent button (an editable name, "New Claude Code session"), "in", the folder button, the model button. `packages/inbox/compose/ComposeDialog.tsx:1266-1272` (`ib-cp-startin`: `folderButton` + `launchChoice.button`).
- For a RUNNING session the To line is only the agent button (agent + label/project). No "in", no model. `ComposeDialog.tsx:1242-1248`.
- New message never says where a new session will run. No compose file names Rex, Orca, T3 Code or Herdr (`git grep` over `packages/inbox/compose`: only a comment in `ToPicker.tsx:313`).
- There is no per-message choice of where. The send API has no field for it. The place is read from config at Send: `packages/server/inbox-launch.ts:2656-2662` (`config().startIn === "rex" | "t3" | "orca"`), PR #4288 adds `"herdr"` at its `inbox-launch.ts:2773`. The one exception is internal: a reply in an Orca chat whose chat is gone starts a new Orca chat (`inOrca`, `inbox-launch.ts:2495-2499`).
- A routine's run and Resume always start in the background, whatever the setting.

## "Start new agents in" in Settings today

- Settings → Agents, one segmented row: **In the background · Rex · T3 Code · Orca** (PR #4288 adds **Herdr**). `packages/inbox/components/AgentsSettings.tsx:726-800`; PR `packages/inbox/agents/herdrStartIn.tsx`.
- Shown only while "Start agents from New message" is on and at least one runtime is on this computer (or is already chosen).
- One value per computer: `inboxLaunch.startIn` in that computer's config.json, written by `POST /api/inbox/launch/settings { start_in }` (`inbox-launch.ts:2096-2100`).
- Whether a runtime is here (`rex_here`, `t3_here`, `orca_here`, PR `herdr_here`) is asked ONLY for this computer's own Settings read, never by New message, never through the device door, so the Studio window does not know what is installed on Laptop (`docs/agent-guides/inbox-launch.md:78`).
- The sentence under the row is the only place the runtimes' shapes are described: "each new agent runs in its own tab of a Rex session for its project", "as a thread of T3 Code for its project", "as a chat of Orca for its project", PR: "in its own tab of a Herdr space for its project".

## Per runtime

### In the background (the default; the owner's "plain terminal session")

| | |
|---|---|
| How it starts | Claude Code under Claude's own supervisor (`claude --bg`); Pi, Codex and OpenCode as a process the Inbox owns. `inbox-launch.md:7-36`. |
| Places it can address today | None. It has no window. Later, the run line's **Open in Terminal** attaches a Terminal window to it. |
| What the runtime has that we don't address | Nothing to address. There is no "start it in a plain Terminal window" today; that would be new work. |
| Can the Inbox list places | Nothing to list. |
| Agents | All four. |

### Rex (superlogical.com/rex)

| | |
|---|---|
| How it starts | Over Rex's own socket: `session.new_window` (a new tab, `focus: false`) in the ONE Rex session the Inbox made for the project, or `session.create` when there is none yet. Kept by id in `<data>/inbox/rex-sessions.json`. `packages/server/inbox-rex.ts:615-660`, `inbox-launch.md:78`. |
| Places it can address today | Only "a new tab in the Inbox's own Rex session for this project". Never a session the person made ("a session the person made is never given a tab, and one they renamed is theirs now"). |
| What the runtime has that we don't address | The person's own Rex sessions, their tabs (Rex "windows") and panes (Rex "blocks", splits). A new tab's `layout` is a block tree, so a split tab is possible in Rex's protocol; the Inbox always sends one block. |
| Can the Inbox list places | No. The Inbox calls only `target.resolve`, `client.list`, `session.attach(_all)`, `session.create`, `session.new_window`, `session.focus_block`, `block.method`, `client.perform`, `block.close`, and the guide says "never another session listed" (`docs/agent-guides/inbox-notifications-and-agents.md:244-246`). Listing the person's sessions is new work AND reverses that rule. A "new Rex session" each time is a small change (`session.create` is already called). |
| Agents | Claude Code, Pi, OpenCode. Codex always starts in the background. |

### T3 Code

| | |
|---|---|
| How it starts | `t3 project add <folder>`, then `t3 thread start . - --title … --provider … --model …` in that folder. `packages/server/inbox-launch-t3.ts:501-534`, `inbox-launch.md:80`. |
| Places it can address today | Only "a new thread in the project for this folder". Never `--worktree` (`inbox-launch-t3.ts:16`). |
| What the runtime has that we don't address | A new thread in a NEW git worktree (`t3 thread start --worktree <base-ref> [--branch <name>]`, T3's `apps/server/src/cli/thread.ts:554-562`). T3 has no tabs or panes; a thread is the unit. |
| Can the Inbox list places | It already calls `t3 thread list --json` (for models, `inbox-launch-t3.ts:396`). Projects are folders the person picks with "in <folder>". Offering "new worktree from main" is new work (a flag), no listing needed. |
| Agents | Claude Code, Pi, Codex, OpenCode. |

### Orca (orca.dev)

| | |
|---|---|
| How it starts | Orca's public CLI: `orca status`, `orca repo list`, `orca repo add` when needed, then `orca agent launch --agent claude --worktree path:<folder> --surface chat …`. `packages/server/inbox-launch-orca.ts:226-415`, `inbox-launch.md:82`. |
| Places it can address today | Only "a new chat in the Orca workspace at exactly this folder" (the project's own folder). |
| What the runtime has that we don't address | Orca's projects hold **workspaces** (git worktrees or folder workspaces); each has terminals, chats and splits. `agent launch --worktree` takes any selector (`id:`, `path:`, `branch:`, `active`); `orca worktree create --name … --agent claude` makes a new workspace with an agent in it; `orca terminal split` splits a terminal (Orca CLI reference, "Worktrees", "Terminals"). |
| Can the Inbox list places | Not today: only `repo list` is called. Orca documents `orca worktree list --repo id:<repoId> --json`, so listing workspaces is new work on a documented command. A new workspace is new work too. |
| Agents | Claude Code only (`INBOX_ORCA_AGENTS`, `packages/core/inbox-orca.ts`). |

### Herdr (draft PR #4288, not released)

| | |
|---|---|
| How it starts | One `terminal.run` to Herdr Core's socket with labels `herdr.space: plannotator-<12 hex of the project>` and `plannotator.launch`, no `herdr.tab`; the Herdr app adopts it as a new tab of that space. PR `packages/server/inbox-herdr.ts:183-190, 424`, PR `inbox-launch.md` "Start in Herdr". |
| Places it can address today | Only "a new tab in Plannotator's own Herdr space for this project". The PR says "Not supported yet: the agent's place in Herdr". |
| What the runtime has that we don't address | **Spaces → tabs → panes.** Herdr's own contract: "A terminal with those labels shows up there, even one you start yourself" (`herdr.space=<id>` and `herdr.tab=<id>`), so a new tab in ANY space, or a terminal in an existing tab, is addressable by labels (Herdr's `herdr-app/defaults/AGENTS.md:89-144`). Herdr "layouts" are window looks (main, terminals, win98), not places. |
| Can the Inbox list places | Not today: the PR calls `hello`, `terminal.run`, `terminal.get`, `terminal.kill`, `terminal.list` (filtered by its own launch label). Herdr Core has `doc.get` (an opaque document; the app keeps spaces, tabs and names in its `herdr-app` document) and `terminal.list` (space and tab ids from labels, no names). Listing spaces by name is new work on the app's document, which is the app's format, not a core contract. |
| Agents | Claude Code, Pi, OpenCode (Rex's rule). Codex always starts in the background. |

### Hex / "Herc"

- No runtime called Hex or Herc exists in the code. Hex (anomalyco/hex) is, local voice dictation ("Hold a key, speak, and it pastes"), not a place agents run. "Herc" most likely means Herdr (or its core command `hc`). Oh My Pi is an agent (a Pi fork started by hand), not a place.

## What a RUNNING session's row can say about its place today

- Only Rex: `InboxAgentPlace { kind: "rex", line: "Rex · <session> / <tab>" }` (`packages/core/inbox-types.ts:4161-4165`), confirmed by Rex in the last 2 s, from the `REX_SESSION`/`REX_BLOCK` env a connection sends. The To picker shows it in place of the start time: `· Rex · harbor / claude` (`ToPicker.tsx:313-316`). It covers sessions started by hand in Rex too.
- A session the Inbox started remembers `rex`, `t3` or `orca` on its launch (`inbox-types.ts:4207`), so the thread's meta line says "In T3 Code · <model>" or "In Orca", and the run line "Started in Rex · <session> / <tab>". Nothing reaches the To picker row for T3, Orca or Herdr.
- There is no `starts_in` field on main.

## Summary: today vs new work

| Runtime | Pick in New message today | Place today | Listing places | New work for a real place picker |
|---|---|---|---|---|
| Background | no | none | n/a | none |
| Rex | no (Settings only) | new tab, Inbox's session for the project | none | per-message override; "new session"; the person's sessions = list call + reversing "never another session listed" |
| T3 Code | no (Settings only) | new thread in the project folder | `thread list` already called | per-message override; `--worktree` flag |
| Orca | no (Settings only) | new chat in the workspace at the folder | `repo list` only | per-message override; `orca worktree list`; `worktree create` |
| Herdr (PR) | no (Settings only, unreleased) | new tab, Plannotator's space for the project | none | per-message override; space list via `doc.get` (app format) or `terminal.list` labels; tab target via `herdr.tab` |
| Laptop (linked) | no | its own Settings | Studio can't see Laptop's runtimes | carry `*_here` over the device door |

Every option in the drawings needs one shared piece of new work: a per-message `start_in` (and a place) on `to.launch` in `POST /api/inbox/messages`, falling back to Settings when absent.
