# Conductor thread sync

The ask: an agent started in Conductor's cloud from the Inbox is an ordinary thread that stays in step both ways. What the person writes in the Inbox reaches the Conductor workspace, and what happens in Conductor (including messages the person types there) shows in the thread. Only the icon differs.

**Result:** built and tested against a fake Conductor that follows the published contract. A Conductor agent is one more launch host (`agent: "conductor"`), so its thread, run line, Stop, Try again and linked-computer routing are the engine's own code. Some of the goal is **not possible** with Conductor's public API (see "What Conductor can't do"). **One legal point needs the owner** before this ships: Conductor's terms ask for written approval before software that uses their API is distributed (section 2).

Everything below was read from public pages only, on 2026-12-15. I used no account, no key and no sign-in.

## 1. What Conductor's API can do today

Sources:
- API guide: https://www.conductor.build/docs/api
- OpenAPI contract: https://api.conductor.build/v0/openapi.json ("Roundhouse public API", version 0.0.1)
- MCP server: https://www.conductor.build/docs/api/mcp
- Changelog: https://www.conductor.build/changelog.md
- Cloud docs: https://www.conductor.build/docs/cloud/working-with-cloud-workspaces, https://www.conductor.build/docs/cloud/environment-variables, https://www.conductor.build/docs/cloud/faq, https://www.conductor.build/docs/cloud/cloud-computer
- Permissions: https://www.conductor.build/docs/reference/security-and-permissions

Status: the guide says "The API is in beta. Request and response shapes may change." Every operation in the contract is tagged `x-conductor-stability: experimental`. The API shipped as alpha in 0.77.0 (July 23, 2026), for Pro users. Auth is `Authorization: Bearer <API key>`. Conductor also says: "Send a `User-Agent` header from custom clients", because its proxy rejects some default clients with a 403.

| Need | What the API offers | Notes |
|---|---|---|
| Create a workspace with a first message | `POST /v0/workspaces` (`projectId` or `repositoryUrl`, `name`, `sessionName`, `agent` claude/codex/cursor/muse/antigravity, `model`, `effort`, `fastMode`, `env`, `message`) → `{ workspaceId, sessionId, deepLink, initialMessage? }` | The contract says: "Creation is not idempotent: retrying a request whose response was lost creates another workspace." The first `message` takes no message id. |
| Send | `POST /v0/sessions/{id}/messages` `{ messageId?, message, attachments? }` → `{ messageId, state: queued \| sent }` | "To retry a message whose response was lost, resend it with the same messageId, text, and attachments." A message sent while the agent works "is steered into the running turn" (cookbook). |
| Read the transcript | `GET /v0/sessions/{id}/messages?after=<id>` (pages with `limit`/`offset`; `after` is for polling); `GET /v0/messages/{id}` | Each message is `{ id, sessionId, sessionIndex, type, content, receivedAt }`. **`content` has no schema.** The only documented `type` is `userMessage` (named in the attachments endpoint's description). |
| States | `GET /v0/sessions/{id}/status` → `idle \| working \| error` (+ `lastError`, `lastErrorAt`); `GET /v0/workspaces/{id}/status` → `initializing \| ready \| sleeping \| archived \| deleted \| updating` | Docs warn: "Wait for `working` before trusting `idle`." A queued prompt reads `idle` until it starts, and a very fast turn can start and finish between polls. |
| List many at once | `GET /v0/workspaces?since=<ISO>&state=&name=&creator=&repo=&includeArchived=` with `lastActivityAt` on each | The only call that covers many workspaces. Its docs don't say what moves `lastActivityAt`. |
| Cancel | `POST /v0/sessions/{id}/cancel` | "Stop the agent's in-progress turn and drop any not-yet-delivered queued messages… Cancellation completes asynchronously." |
| Sleep | `POST /v0/workspaces/{id}/sleep`. Conductor also sleeps a workspace "after 20 minutes without agent or terminal activity", and every sandbox stops at "23 hours and 50 minutes, even if active". | **There is no wake endpoint.** The docs say "Opening the workspace wakes it automatically" (the app) and "resend an interrupted agent turn". Whether `POST …/messages` wakes a sleeping workspace is not documented. |
| Archive | `POST /v0/workspaces/{id}/archive` ("Stop the workspace and hide it… can be restored later"), `/unarchive`; session archive/unarchive | No delete endpoint. |
| Environment variables | `env` map at workspace creation ("for the setup script, agent, and terminals"); org-wide env/secrets live in Cloud Computer settings | A workspace gets `CONDUCTOR_API_URL`, and maybe a workspace-scoped `CONDUCTOR_API_TOKEN`, from Conductor itself. |
| Permission prompts | **None in the API.** `GET /me` has `requiresToolApprovals` ("Whether agents must ask the caller before running tools") | Nothing lists, reads or answers a pending approval. |
| Webhooks / streams | **None for events.** Routines (`POST /v0/routines`) have an *inbound* webhook that starts a run. The MCP server (`https://api.conductor.build/mcp`, Streamable HTTP) exposes the same request/response tools. | So the Inbox has to poll. |
| Attachments | `POST /v0/sessions/{id}/attachments` (`attachmentId?` for retries) → presigned PUT | "Files can be up to 100 MB… A message can include up to 10 attachments." Not on the first message. |
| Limits | No rate limits published. 429 is not mentioned. | Cloud is "available to users on Pro, Teams, or Enterprise plans". GitHub only. Up to 50 repositories on a Cloud Computer. Sandboxes: 4 vCPU, 8 GB, us-east-1. |

From the changelog: MCP shipped in 0.82.0 (Aug 20, 2026) and routines in 0.85.0 (Sep 9). 0.93.0 (Nov 4) announced "Conductor is joining Meta" and a Cloud shutdown; 0.94.2 (Nov 13) reversed it: "Conductor isn't shutting down." That history is worth weighing when deciding how much to depend on this API.

## 2. Conductor's terms on software that uses the API

From https://www.conductor.build/terms ("Customer Terms and Conditions", *Last Modified: November 3, 2026*), section 2.3 Restrictions. The customer shall not:

> (vi) access or use any Conductor IP for purposes of competitive analysis of Conductor or the Platform, the development, provision, or use of a competing software service or product, or any other purpose that is to Conductor's detriment or commercial disadvantage provided, however, that subject to the other terms and conditions of this Agreement, Customer shall be permitted to develop software that interfaces with any application programming interfaces ("**APIs**") Conductor makes available for Customer's use under this Agreement, provided further that Customer shall not attempt to, or encourage any third party to, sell, rent, lease, license, sublicense, distribute, transfer, or syndicate such software, without prior written approval from Conductor;

> (xi) access or collect data from the Platform using automated means (without our prior permission) …

What this means for us:
- Writing software that uses the API is allowed.
- **Distributing** it ("distribute… such software") needs Conductor's **prior written approval**. Plannotator is open source and distributed, so this integration falls under that clause.
- (xi) bars automated data collection "without our prior permission". The public API is that permission for its own endpoints.
- Section 2.2 says each user needs their own account and must not share credentials. The Inbox only ever uses the person's own key, so it is consistent with that.

**The owner should ask Conductor (humans@conductor.build) for written approval before this is released.** I have not merged, pushed or released anything.

## 3. What I built (branch `boat/conductor-threads`, on this commit)

| File | What |
|---|---|
| `packages/core/inbox-conductor.ts` | `INBOX_CONDUCTOR_HOST = "conductor"`, Conductor's agents, `<agent>:<model>` picks. `InboxLaunchAgent` gains `"conductor"`. |
| `packages/server/inbox-conductor-api.ts` | The client. The key is read from the vault for each call and goes only in the Authorization header. Errors are Conductor's `userMessage` with the key cut out. GETs, sends (with `messageId`), cancel and archive are retried on no answer, 429 (honouring Retry-After, no limit of ours) and 5xx. Create is never retried. `conductorMessageId(seed)` makes a deterministic UUID. |
| `packages/server/inbox-conductor-transcript.ts` | Reads one transcript message: `userMessage` means the person; Claude Agent SDK shapes are the agent's words, tool calls and tool results; any other shape is passed over and logged. |
| `packages/server/inbox-launch-conductor.ts` | The launch host: start, the one check, mirroring, deliver, Stop, resume/unarchive, Delete→archive, cleanup journal. |
| `packages/server/inbox-conductor-wake.ts` | Hands the person's items to the host as their plain words, in order, retrying with the same id. |
| `packages/server/inbox-launch.ts`, `inbox.ts` | The host is registered (`conductor` option) on the key from Settings → Cloud agents (`inbox-cloud-accounts.ts`), and the wake is wired in. |
| `packages/ui/.../icons.tsx`, `packages/inbox/cloud/accountMarks.tsx`, `INBOX_HOST_NAMES` | Conductor's mark (one copy, moved into ui) and the name "Conductor". |
| `tests/helpers/fake-conductor.ts` | The fake Conductor. |
| Docs | `docs/agent-guides/inbox-launch.md` ("Agents in Conductor's cloud"), one line in `inbox-notifications-and-agents.md`. |

How each part of the goal is met:
- **Start.** To offers "Conductor" while a key is linked on that computer. The model menu is the person's Conductor favourites; Default uses their default in Conductor. The workspace is made from the folder's GitHub `origin`, then the first message goes in with our own `messageId`.
- **Reply, and messages typed in Conductor.** The thread's items go in as the person's words. The transcript comes back into the thread: a message the person typed in Conductor becomes their reply in the thread (already delivered, never sent back), and the agent's last words of each turn become its reply. Tool calls show as run steps.
- **Turn states.** The run line shows working, idle, stopped and failed from Conductor's session status, using the "wait for working" rule.
- **Stop** uses Conductor's cancel. Text the agent writes after a Stop is not posted as a reply.
- **Try again** after a failed turn sends a *new* message (a new id). Retrying after a lost answer sends the *same* id.
- **A reply after the workspace slept** is sent as usual. Sleeping reads as idle.
- **Sent once.** Each item's id is written down before it is sent and comes from (launch, item, try), so a restart sends the same id. Conductor's own `messageId` dedupe means it is taken once.
- **One check for every Conductor agent.** It is a single `GET /v0/workspaces?since=…` (all pages), then reads only the workspaces of ours that moved. It runs every 2 s while something works or waits, every 60 s otherwise, and not at all with no Conductor agent. After a restart it lists from the last check (`inbox/conductor-check.json`). An agent seen working that the list leaves out is read on its own at most every 15 s. That is the safety net in case `lastActivityAt` doesn't move when a turn ends.
- **Never left running / never touched.**
  - The workspace's unique name is journaled before the create.
  - A failed start archives what it made.
  - A lost create answer finds the workspace by name, creator and time, and uses it.
  - An Inbox killed mid-start archives that start's workspace at its next start.
  - Workspaces the Inbox didn't make are never read, stopped or archived.
- **Linked computers.** This is an ordinary remote launch. The computer that has the Conductor account runs the agent and makes every call; the other computer offers Conductor only in that computer's group.
- **No new limits, confirmations or warnings.** None were added.
- **The key** never reaches a workspace: no `env` is sent. It never appears in a log, file, window or error. Tests check this.

**Cost of one check (measured against the fake, 1,000 agents):**
- Nothing new: **1 request**, 38 bytes of JSON body (`{"data":[],"offset":0,"hasMore":false}`), plus HTTP headers.
- Ten agents with news: 1 list request plus 2 reads each (transcript since the cursor, and status), so 21 requests. The list body grows by about 300 bytes per listed workspace (pages of 100).
- An Inbox restart with all 1,000 quiet: 1 request.
- A first-ever start with no watermark file: 2 reads per agent, once.

## 4. What Conductor can't do (so not built)

- **Permission prompts on the card.** The API can't see or answer an approval. If the person's Conductor org requires tool approvals (`requiresToolApprovals`), the agent waits in Conductor's own app, and the Inbox can only show it as working.
- **Question cards answered as picks.** An agent's text question works: it shows as its reply, and the person's answer goes back as a message. But a structured question tool can't be answered through the API.
- **The agent's own Inbox tools** (tagging other threads, cards, files back into the thread). Conductor's MCP settings are per org and its sandbox can't reach the person's Inbox. The agent's words come back only through the transcript.
- **A notice when a turn ends.** There is no webhook and no stream, hence the one shared check.
- **Waking a sleeping workspace on purpose.** There is no wake endpoint. The Inbox just sends; whether Conductor wakes for a message is undocumented (see 6).
- **Steps beyond the transcript's shape.** The run's steps exist only if the transcript carries tool blocks in the shape read here.

Allowed by the API but **not built yet:**
- Sending the person's attached files (`POST …/attachments`). For now the agent is told their names only.
- Settings → Agents' "Start new agents in Conductor" default, and "Starts in: Conductor" (see 5).
- Local branches that aren't pushed don't exist in the cloud. Conductor branches from the repository's default branch.

## 5. Where this meets the boat branches

I built on this commit, not on `boat/boat-start`, `boat/boat-claude`, `boat/boat-work` or `boat/boat-tools`.
- **`boat/boat-work`, `boat/boat-tools`:** merge cleanly (`git merge-tree`).
- **`boat/boat-claude`:** one conflict in `packages/server/inbox.ts`. It is adjacent additions; keep both.
- **`boat/boat-start`:** conflicts in three files, all adjacent additions to keep side by side:
  - `inbox-launch.ts`: its `boatLinked`/`boatSeating` options next to my `conductor` option.
  - `inbox.ts`: three spots next to my wiring.
  - `inbox-cloud-accounts.test.ts`: the `room()` lines. boat-start rewords boat's line; I reworded Conductor's to "linked; the Inbox starts agents there (agent "conductor")".

The real meeting point is design. boat-start puts boat in New message's **"Starts in"** (`start_in: "boat"`, Claude Code/Codex on a boat machine). Conductor here is an **agent in To** ("Conductor"), because Conductor runs its own agent and none of the Inbox's local hosts can drive it. If the owner wants Conductor under "Starts in" too, it can be a `start_in: "conductor"` that maps the picked agent to this host. That would go in `startsOnBoat`'s neighbour in `inbox-launch-start-in.ts`, which boat-start adds.

## 6. Commands and results

```
bun install --frozen-lockfile                                   # 2459 packages installed
bun run typecheck                                               # passes (all projects)
bun test packages/server/inbox-launch-conductor.test.ts \
         packages/server/inbox-launch-conductor-scale.test.ts \
         packages/server/inbox-launch-conductor-linked.test.ts \
         packages/server/inbox-conductor-api.test.ts            # 14 pass, 0 fail
bun test packages/server/inbox-launch-boat.test.ts packages/server/inbox-launch-choice-engine.test.ts \
         packages/server/inbox-launch-host.test.ts packages/server/inbox-launched-wake.test.ts \
         packages/server/inbox-cloud-accounts.test.ts           # with the above: 91 pass, 0 fail
bun test packages/shared/inbox/coordinator-agents.test.ts packages/server/inbox-coordinator-run.test.ts \
         packages/shared/inbox/connection-tags.test.ts tests/inbox-guidance-parity.test.ts   # pass (lists updated)
bun test packages/server/inbox-multi-agent-read.test.ts packages/server/inbox-sessionless-reply.test.ts \
         packages/ui/components/inbox-thread/vibeMark.test.ts packages/inbox/super/superMarks.test.tsx \
         packages/inbox/ask/side.test.tsx                       # 45 pass
bun test tests/agents-md-size.test.ts                           # 3 pass
bun scripts/mobile/all.ts && bun scripts/mobile/check.ts        # regenerated; "the mobile contract is in step with the product"
```

Every test ran with a temporary `HOME` and `PLANNOTATOR_DATA_DIR`. No real agent CLI ran: the local baseline is the repo's fake `codex`. Whole suites were not run.

What the tests cover, against `tests/helpers/fake-conductor.ts`:
- **A full conversation compared word for word with a local Codex thread:** first message, reply, a long turn the person stops, a reply after the Stop, a failed turn with its note. The threads and run-line states are equal; the only difference is the agents' host (the icon). On the local side, the agent's replies are posted the way Codex's own Inbox tool posts them; the harness does this when each turn ends, since the fake `codex` doesn't call the tool.
- A message typed in Conductor.
- Lost answers: a send that loses its answer 5 times is taken once; a lost create is found and used, with one workspace.
- A failed start archives its workspace, and Try again starts fresh.
- An Inbox killed mid-start: its workspace is archived and one it didn't make is untouched.
- Restart mid-turn: the reply arrives once.
- Sleep: covered both when Conductor wakes on a message and when it holds the message.
- Stop, then Try again.
- Transcript ids that differ from the sent ids.
- 1,000 agents.
- Two linked Inboxes: start, reply and Stop from A; every call is B's; the key is only in B's vault file.

Two bugs the tests caught and I fixed:
- A message whose answer was lost could come back as a second person message.
- The first message's words were forgotten when Conductor gives transcript messages ids of its own.

## 7. What only a real account can confirm

1. **The transcript's `content` shape and the `type` values for the agent's messages.** This is the big one. The reader handles `userMessage` plus Claude Agent SDK shapes (`assistant` with `text`/`tool_use` blocks, `user` with `tool_result`) and plain text. If Conductor's real shape differs, agent replies won't appear: they are logged once per session as "not read", never guessed at. Codex, Cursor, Muse and Antigravity sessions may use other shapes again.
2. Whether a transcript `userMessage` sent through the API carries our `messageId` as its `id`. Both cases are handled: by id, and else by the words.
3. Whether `lastActivityAt` moves when a turn ends, and how promptly. The 15 s per-agent fallback covers it if not.
4. Whether `POST …/messages` wakes a sleeping workspace. Both behaviours are handled and tested, but if it holds, the reply waits until the person opens the workspace.
5. Whether the `name` filter on `GET /v0/workspaces` is exact or a substring. The code compares exact names itself. Also what `creator` takes.
6. Real rate limits and 429 behaviour, and the size of real list pages.
7. That a GitHub `origin` maps to the person's Conductor project by `gitRemote` on their account. Org keys launch on the org's machine, "the machine must include the repository".
8. That `cancel` drops the turn's partial output the way the fake does, and that `archive` really stops billing compute.
9. The deep link opening the workspace from Open in Terminal (`open 'conductor://…'`).
10. That Conductor approves distributing this integration (section 2).

I did not push, open a PR, use the GitHub CLI or sign in anywhere.
