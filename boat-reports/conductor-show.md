# Conductor on agent icons

The Inbox now shows the official black Conductor tile with its white glyph in both themes. A session with `runs_in.in === "conductor"` gets **In Conductor**. The computer name stays visible on linked coordinator rows. An agent on boat gets **On boat** even if its old session was in Conductor. If a linked computer sends no place information, the icon stays plain.

## How it works

- Core resolves one badge per agent in `inboxAgentBadge`. The future launch record plugs into `inboxAgentLaunchCloud` in `packages/core/inbox-types.ts` alongside boat. Returning `conductor` there selects **On Conductor** throughout the UI, including past the sidebar cap. This change does not launch agents in Conductor's cloud.
- The owner Inbox uses its existing session and launch evidence before picking the first 40 agents. A change into or out of Conductor changes the existing deliveries signature. No new polling, timer or request was added.
- The list carries the other sessions' IDs via `places["conductor-app"]` or `places.conductor`, preserving `boats` for older readers. Window reads with `apart=1&same=1` reuse unchanged fields via `delta.same`. Linked and phone reads also get the IDs without requiring a coordinator. The phone schema is regenerated.
- `agents/places.ts` indexes IDs, sessions, continuations and launch placeholders. `agents/placeMark.tsx` shares a quiet subscription across list rows and uses the existing PlaceBadge for both services. The same place supplies the accessible name. Status and place still alternate every five seconds, or show together with reduced motion. The first pictures exposed a badge hidden under the next session tile. Isolating the pile lets the badge paint above adjacent tiles.

## Where the badge appears

| Surface | Path through the UI |
| --- | --- |
| Inbox list, including phone tiles | RowAgents, RowAgentTiles and the shared list scope |
| Thread header | ThreadSessions pile and expanded line, TagStack |
| Messages and folded messages | HeadMark and AuthorMark, plus the folded button's spoken label |
| Sidebar | AgentsSection and AgentMark, including the icon picker button |
| Coordinator | Threads, Asks, chat lines, presence, header, recap and note faces, including Tot marks |
| Chat | Ask menu, chat and side-chat launcher |
| Peek and search | InitiativePeek, SearchPalette message results and message actions |
| New message | ToPicker, session choices and agent pills |
| Reply target | Desktop recipient chip and list, phone pill and sheet |
| Agents view | AgentHead and thread rows, including held and unlisted agents |
| Grid | GridLine |

Other callers inherit the same behavior when they identify a session. These include the icon dialog, pinned and archived rows, the Board and card panel, canvas, cloud cards, artifacts, Combine, decision and permission cards, reply quotes and routes, row settings, starred pills, tag and thread pickers, Tidy, compose notes, drafts, Send to another session, reply floaters, coordinator handoffs, message bodies, switch and move lines, review and Ship rows and menus, Super Threads, Swarm and ghost panels, pane tabs and thread pull actions. A generic host icon with no agent identity stays plain.

## Pictures

[Desktop light](conductor-show/desktop-light.png) · [Desktop dark](conductor-show/desktop-dark.png) · [Phone light](conductor-show/phone-light.png) · [Phone dark](conductor-show/phone-dark.png)

Each sheet compares this computer, a linked Conductor session and boat across 17 surfaces. I inspected all four. For all 19 badge positions per service, the browser measured matching widths, heights and right and bottom offsets within 0.01 CSS px. The plain column had no place badges.

A temporary Vite harness rendered Inbox components with fixture data in headless Chrome via Playwright. Commands were `cd apps/inbox && node node_modules/vite/bin/vite.js --config cc-pics.config.ts` and, from the repository root, `node /tmp/cc-fast.cjs`. Desktop used 1452 × 844 and phone used 390 × 844 with touch, both at 2× and reduced motion. The full-page captures include all three columns. The harness isolated menu items and the side-chat corner, kept that corner visible outside its pane, and printed the folded place text beside the message. A DOM test checks the actual folded button's accessible name.

## Response sizes

A temporary sandbox test started one scratch Inbox, registered 1,000 simulated Conductor bridge sessions (`ses-0` through `ses-999`, zero wait, no threads, coordinator off), and counted UTF-8 bytes of the HTTP response body. It ran as `bun run test:sandbox packages/server/tmp-conductor-measure.test.ts` before and after the change. The first GET used `/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1&same=1&apart=1&since=`. Each following read supplied the preceding list version.

| Build | First read | Unchanged | Unchanged again |
| --- | ---: | ---: | ---: |
| Before | 11,052 B | 809 B | 809 B |
| After | 21,731 B | 818 B | 818 B |

The first response now includes 40 annotated records and 960 additional session IDs. The repeated response grew by 9 bytes. The committed mixed-provider delta test also checks the 1,000-agent case with held records.

## Checks

All commands used scratch HOME and PLANNOTATOR_DATA_DIR. `bun install --frozen-lockfile`, `bun run typecheck`, `bun scripts/mobile/all.ts`, `bun scripts/mobile/check.ts` and `git diff --check` passed. The mobile generator changed only the wire schema.

Each file below ran separately with `bun run test:sandbox <file>`. The final runs passed 227 tests.

| File under packages/ | Passed |
| --- | ---: |
| server/inbox-agents-list.test.ts | 44 |
| server/inbox-list-delta.test.ts | 9 |
| server/inbox-coordinator-many-agents.test.ts | 3 |
| server/inbox-coordinator-linked-past-cap.test.ts | 1 |
| inbox/agents/agentFacesEverywhere.test.tsx | 13 |
| inbox/threadFolding.test.tsx | 36 |
| inbox/threadSessionsHeader.test.tsx | 14 |
| inbox/listSame.test.ts | 7 |
| inbox/agentsList.test.ts | 3 |
| inbox/agentsView/agentsList.test.tsx | 15 |
| inbox/agentsView/model.test.ts | 19 |
| inbox/coordinator/coordinatorLines.test.ts | 9 |
| inbox/coordinator/coordinatorPeek.test.tsx | 15 |
| inbox/coordinator/coordinatorPresence.test.tsx | 11 |
| inbox/grid/gridPage.test.tsx | 26 |
| ui/components/inbox-thread/PlaceBadge.dom.test.tsx | 2 |

Two linked scratch Inboxes each returned both machines' listed Conductor sessions, overflow Conductor IDs and boat IDs. Both paired test clients also read them through the device route. Relay access was disabled. Some DOM cases emitted React act warnings. The quiet-subscription test isolates the place hooks because the full HostMark also subscribes to existing status updates.

## What remains unverified

No physical phone, native Expo client, external relay, real agent CLI, live cloud account, older binary or screen reader was exercised. Missing fields and future cloud labels were tested with fixtures. The sheets compare components, not complete live windows. I did not capture every secondary caller of the shared icon separately or run whole suites. The temporary measurement and capture harnesses were removed from the working tree.
