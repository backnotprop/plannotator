# boat-start: starting an agent on boat

## What I built

- **New message's "Starts in"** lists boat, with boat's own mark (`BoatPlaceMark`), beside today's places, only while the computer the agent starts on has boat linked, and only for `INBOX_BOAT_AGENTS`. Picking it sends `to.launch.start_in: "boat"`; `prepare` makes the launch with `boat: true`, and everything after Send is as for any start.
- **Settings → Agents' "Start new agents in"** offers boat the same way (`boat_here`, `boat_agents`; config.json `inboxLaunch.startIn: "boat"`). As a setting it applies to the agents boat runs; the others start in the background, as with T3 Code or Orca.
- **Nothing of the agent's own is needed on this computer.** `prepare` skips the install, sign-in and trust checks for a boat start. While boat is linked, an agent that can't start here (Codex not installed or signed out) is still offered in To. It can start on boat only: the launch block's `start_in.boat.only`, New message's default for it, and what a Send with nothing picked does.
- **Keeping the place:** Try again, a respawn and a coordinator's restart reuse the record, so they stay on boat. A reply that starts a new session in place of one on boat asks for boat again.
- **`plannotator inbox coordinator start --in boat`** starts one there. Without `--in`, it starts where it does today; a coordinator whose own session is on boat starts its agents there while boat is linked. A kind boat can't run, or boat not linked, is refused with why and how to link it.
- **inbox.ts** has one `LaunchBoat` (`packages/server/inbox-launch-boat-linked.ts`). It is made at the first start there and made again when the linked key changes. The fleet's journal is `<data>/inbox/boat-fleet-<sha256(key)[:16]>.json`, one per key. A journal still owing something is settled at Inbox start. The `work` and `tools` options are there and may be absent.
- **Unlinked:** a start on boat is refused before anything is written ("boat isn't linked on <computer>. Link your boat account in Settings → Cloud agents…"). A restart whose account is gone fails its line in the same words and never hangs. A running agent keeps the `LaunchBoat` that opened it.
- **A start boat makes wait** (429, its limits) reads as "starting" for as long as boat holds it. The minute a start has to connect counts from when its machine was ready (`boatSeating`).
- A boat launch's line never reads "missing" because the agent's CLI isn't installed here (`cliAvailable: null` for boat). The test exposed this.

## How it works

- `inbox-launch-start-in.ts`: `startInTakes("boat")`, `startsOnBoat`, `boatNotLinked`, and `composeStartIn(..., boat)`, which adds `start_in.boat: { agents, only? }`.
- `inbox-launch.ts`:
  - `prepare`: `onBoat` comes from the message's pick or the setting. When nothing was picked and the agent can't start here, it falls to boat.
  - Other changes: the launch block, the settings save and state, `startsIn("boat")`, `boatLinked()`, and `startedFor` (grace from the seat).
- Engine options: `boatLinked` and `boatSeating`.
- `inbox-launch-boat-linked.ts`: a `LaunchBoat` that reads the key at each new start, keeps one inner `createLaunchBoat` per key, and maps each launch to the one that opened it. `seating()` comes from an in-memory map, one entry per launch. No timer and no request.
- Window: `compose/startIn.ts` (rows, default, usable), `StartsIn.tsx` (mark), `useStartsIn.tsx` (no Trust and start for boat), `AgentsSettings.tsx` (the segment).

## Commands run

- `bun install --frozen-lockfile`: 2477 packages installed.
- `npx tsc --noEmit -p` for packages/core, packages/shared, packages/server, packages/inbox, apps/hook/tsconfig.server.json, apps/inbox: no errors.
- `bun test packages/server/inbox-launch-start-boat.test.ts`: 8 pass. With `boat: true` removed from `prepare`, 5 fail, which confirms the test checks it.
- `bun test packages/server/inbox-launch-boat-linked.test.ts`: 3 pass. With the seating grace removed, the hold-back test reads `failed`, which confirms it checks that.
- One run of 14 files (start-boat, boat-linked, launch-boat, start-in, places, settings, coordinator-run, reply-launch, reply-launch-route, cloud-accounts, shared/config, coordinator-agents, coordinator-command, compose/startInBoat): 350 pass, 0 fail.
- `bun test` inbox-launch-codex, inbox-launch-coordinator, inbox-launch-trust-send: 112 pass.
- `DOM_TESTS=1 bun test` compose/startsInOwn.test.tsx and agentsSettings.test.tsx: 34 pass.
- `bun test tests/agents-md-size.test.ts`: passes.
- `bun scripts/mobile/all.ts`: wrote nothing new. The phone's wire schema has a draft's `start_in` only as a plain string, and the launch block's `start_in` isn't in it. `bun scripts/mobile/check.ts`: "the mobile contract is in step with the product".
- **Help, clean room** (`/tmp/cleanroom-boat`: only the help text and a stub `plannotator` that logs its argv; a fresh agent; a real task):
  - With `usage` listing boat and "run that one on boat", it ran `start --agent codex --project shop --in boat …`. For the second ask it also used `--in boat`, citing "cloud agents first" and a busy computer.
  - With `usage` not listing boat, it ran `start` without `--in`.

## The test (Done means)

`packages/server/inbox-launch-start-boat.test.ts` runs a real in-process Inbox ("Studio") in a sandbox. The fake boat is linked through Settings → Cloud agents' own route with a made-up key, and there is no Codex on Studio (the fake `codex` is only on the boat machines' PATH). A second Inbox ("Laptop") is linked to it, and a phone is paired. Codex starts on boat from:

- Studio's window, with boat picked, and also with nothing picked;
- the phone's door (`/api/inbox/device/messages`);
- Laptop's window (`/api/inbox/m/<studio>/messages`);
- a coordinator's `start` with `in: "boat"`.

Each thread gets its turn on a machine, goes idle, and has `launch.boat`. No Codex ever starts outside a machine's home. The test also checks Try again after a failed start, and the unlinked refusal with nothing written.

## Not checked

- The window in a browser: the menu row, the mark's size and alignment, Settings' segment. Only the row logic is tested.
- Claude Code on boat: boat-claude's host. `prepare` sets `boat: true` for it, and until that host lands it would run here.
- The real `createLaunchBoatWork` and `createLaunchBoatTools`: not merged. The fake boat test has neither.
- The phone app's own UI: only its door is tested. The phone contract doesn't carry `start_in` yet, so a phone build that reads the launch block needs its own row for boat.
- A coordinator whose own chat runs on boat starting its agents there with no `--in`: written, not tested.
- apps/pi-extension typecheck: not run. Pi doesn't use these types or routes.

## Only a real boat machine can confirm

- Real 429 timings, and a start held for minutes.
- Real machine create and wake times.
- The default environment's sign-ins for Codex and Claude Code.
- Relinking a different account while agents run on the old one: the old streams keep the old key.
- Deleting a machine made under a key that is no longer linked. It is logged and left; its journal is settled only if that key is linked again.

## Gaps against "like this computer"

- A launch on boat has no "Open in Terminal" (as in the existing boat test). The right column says "Nothing to pick. It runs with no window." This is the background's sentence without its terminal half.
- An agent that isn't on this computer shows "In the background · Not on <computer>" (off) in Starts in, using the same words as a place that isn't there.

## Interface change I'd want (not made)

None needed for starting. `LaunchBoat` has no way to say "still seating", so my wrapper exposes `seating()` beside it and the engine takes it as an option (`boatSeating`). If `LaunchBoat` gained `seating(launchId)`, the engine could read it from `context.boat` directly.

## Files touched outside my own

- `packages/shared/config.ts`: `inboxLaunch.startIn` takes `"boat"` (type plus the one line in `resolveInboxLaunch`, 4 lines).
- `packages/server/inbox-reply-launch.ts`: 2 lines. The launch `Pick` gains `launchOfThread`/`startsIn`; a reply replacing a boat session asks for boat.
- `packages/server/inbox-cloud-accounts.ts` (+ its test, 2 expected strings): `coordinator usage`'s boat line said "the Inbox can't start new agents there yet". It now says "start agents there with coordinator start --in boat". 3 lines.
- `packages/inbox/components/AgentsSettings.tsx` and `packages/inbox/data/actions/launchStartIn.ts`: the boat segment in "Start new agents in" (about 10 lines).
- `docs/agent-guides/inbox-launch.md`: one paragraph "Starting one there", and the stale "Nothing starts one yet" sentence.
- New files of mine: `packages/server/inbox-launch-boat-linked.ts` (+ test), `packages/server/inbox-launch-start-boat.test.ts`, `packages/inbox/compose/startInBoat.test.ts`.

## For boat-work and boat-tools

In `packages/server/inbox.ts`, `linkedLaunchBoat({...})` takes `work?: (calls: BoatCalls) => LaunchBoatWork` and `tools?: (calls: BoatCalls) => LaunchBoatTools`. Each is called once per key, since a part that reaches boat needs that key's calls. Add `work: (calls) => createLaunchBoatWork(...)` and the import; if your constructor takes something else, wrap it there.
