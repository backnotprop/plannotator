# Coordinator labels

**Pick A.** The header always answers “who am I talking to?” The left edge and the right bubble answer “who spoke?” A keeps the width for prose and cards. B makes short exchanges easy to scan, but frames every answer and costs height. C helps compare times across turns, but spends 90 pixels of a phone screen on the clock.

## Compare

| Layout | Desktop | Phone |
| --- | --- | --- |
| Original | [Light](today/desktop-light.png) · [Dark](today/desktop-dark.png) | [Light](today/phone-light.png) · [Dark](today/phone-dark.png) |
| A · header and plain replies | [Light](A/desktop-light.png) · [Dark](A/desktop-dark.png) | [Light](A/phone-light.png) · [Dark](A/phone-dark.png) |
| B · paired bubbles | [Light](B/desktop-light.png) · [Dark](B/desktop-dark.png) | [Light](B/phone-light.png) · [Dark](B/phone-dark.png) |
| C · chronological log | [Light](C/desktop-light.png) · [Dark](C/desktop-dark.png) | [Light](C/phone-light.png) · [Dark](C/phone-dark.png) |

[Chat before](today/chat.webm) · [Chat A](A/chat.webm). Open Release desk, receive a series of checks, scroll up and down, send a question, receive two replies, open and dismiss Recap, send again, hold the turn, switch theme, finish and scroll again.

[Stream before](today/face-and-lines.webm) · [Stream A](A/face-and-lines.webm). Start a project, stream thinking and tool events, pause after four steps, resume through six and finish. The Inbox streams these steps and delivers the final reply together. These are separate runs of the same scenarios. Timings, clocks and the automatic portrait chosen from each new chat ID vary.

## What jumped on 856728d6f

Line numbers below refer to that revision under `packages/inbox/`. Measurements are CSS pixels in Chromium at 1440 × 900. The sidebar, head and message author were three separate renderings.

| Trigger | Observation and cause | Source |
| --- | --- | --- |
| Open | The sidebar gets a 22 px portrait and name. The pane gets a 32 px portrait and title. The ordinary subject is visually hidden. A launched chat also says “You started Claude Code in harbor” at the top of the scrollback. | `coordinator/CoordinatorParts.tsx` 80–88, 198–212 · `coordinator/CoordinatorPresence.tsx` 173–190 · `coordinator/coordinator.css` 153–164, 197–209 · `components/Thread.tsx` 4689 · `components/StartedBy.tsx` 41–49 |
| Identity resolves | A picked Tot wins. Otherwise the automatic Tot or the agent's picked face is used. Agent lookup can resolve after the chat record. Before that, the session map can be empty, so a host name can precede the coordinator name. This is a timing possibility in the code. I did not see a repeatable text flash in the header. | `coordinator/CoordinatorStillFace.tsx` 21–42 · `coordinator/CoordinatorPresence.tsx` 72–101 · `coordinator/CoordinatorParts.tsx` 129–146 |
| Scroll in either direction | The name itself stayed at (338, 14). There is no scroll threshold swapping the title. The left author head scrolls out with the message. Pausing over a different article reveals a different time and toolbar. On desktop consecutive agents have a hidden 24 px strip with time on the right, instead of a 30 px head plus 4 px gap with time next to the name. The selector checks adjacency alone, even for a guest. Touch shows every agent head. | `coordinator/coordinator.css` 661–683 · `parts/MessageHead.tsx` 95–155 |
| Arrival | The first reply after a person carries a Claude mark, “Release desk” and the time. The name is mapped from sessions, including former owners, but the mark comes from the author. A new badge and reply controls share that row. The next reply can lose the entire identity on desktop. Following the end moves that row vertically. | `coordinator/CoordinatorParts.tsx` 129–141 · `components/Thread.tsx` 4377, 4792–4796, 4890–4934 · `parts/MessageHead.tsx` 53–65, 103–117, 152–171 |
| Send | Opening Reply names the recipient in the placeholder. Send closes that field and the right bubble has no visible author. Its time and controls appear on hover or focus, below the bubble on touch. The next agent reply starts a new group. The floating composer changes the visible end of the feed. | `components/Thread.tsx` 595, 1205–1206, 4470 · `coordinator/coordinator.css` 616–626, 634–650, 678–682 |
| Start and work | A second animated portrait replaces the spinner. CSS hides the header portrait while retaining its box. The face at (296, 14) becomes invisible and a 26 px face appears at (256, 781.5) on the held Claude turn. The words below change from starting to “Claude Code is working”. Scrolling away can take the only visible chat face out of view. | `coordinator/CoordinatorScreen.tsx` 227 · `coordinator/CoordinatorParts.tsx` 76–78 · `coordinator/CoordinatorPresence.tsx` 85–92 · `components/Thread.tsx` 5092 · `components/RunLine.tsx` 193–216, 317–326, 498 · `coordinator/coordinator.css` 690–700 |
| Stream and finish | Pi's step count changes as the reel rolls under the run line. On a long chat following the end, added height moves the line and its face. On completion the run face goes away, the top face fades back over 160 ms, and the final reply can bring back the agent mark, project name and a “Pi worked for …” summary. | `components/RunLine.tsx` 56–60, 322, 539 · `parts/RunSteps.tsx` 103–129, 135–145 · `components/Thread.tsx` 5012, 5092 · `coordinator/coordinator.css` 696–700 |
| Recap | The modal adds another name and a 48 px face, potentially the animated host instead of the automatic Tot. Dismissing it removes both. The pass state and greeting can update as counts resolve. The clear buttons have their own space. | `coordinator/CoordinatorParts.tsx` 112–121 · `coordinator/CoordinatorPresence.tsx` 94–108, 135–169 · `coordinator/PresenceLines.tsx` 53–70 |
| Other marks | The status context suppresses the status badge on owner messages, leaving their host icon intact. A pass can add an arc to the top face. The small host marks under related threads identify workers. A coordinator note in a different thread has its own mark. | `coordinator/statusOnTop.ts` 9–16 · `coordinator/CoordinatorPresence.tsx` 102–107 · `coordinator/CoordinatorChat.tsx` 58, 108–130 · `coordinator/CoordinatorStillFace.tsx` 49–60 |

Ordinary threads keep their author heads. Their controls appear on hover and a folded message can change layout on expansion. I checked consecutive messages from one agent in Chromium. They have neither the coordinator's adjacent-agent suppression nor the header-to-foot face swap.

## A on this branch

The portrait stays at (296, 14), 32 × 32, and the title at (338, 14), 127.609375 × 26, across the recorded desktop checkpoints. Left text starts at x=256 throughout A, aligned with the feed instead of the old x=290 icon indent. The corner ring means working, its center dot indicates live steps and the check indicates a reply has landed. Existing agent status takes priority. Stop, step details, waiting and error recovery remain available. These controls and the transcript can grow as work arrives. The identity and status occupy a fixed box.

The active session and continuations omit the author head. Each article has an accessible author. Time, Reply, reactions and More float beside the text, revealed on desktop hover or keyboard focus. Touch keeps the time and actions visible. Guests, scripts, former agents and relayed notes keep attribution. Machine names are included when supplied on guest authors. Switch and system lines keep their own wording. Recap retains its accessible label, greeting and pass information. The reply field still names the intended recipient. The agent is available in Instructions and setup under How it runs. No change to sending, Back, shortcuts or server protocols.

B and C use the same speaker and status behavior. Their styles were applied to the live compiled window for the pictures. Apply one patch at a time from the repository root with `git apply boat-reports/coordinator-labels/B.patch` or `git apply boat-reports/coordinator-labels/C.patch`. Undo with the same command plus `-R`. Both pass `git apply --check` against A.

## Verification

I used a temporary HOME and PLANNOTATOR_DATA_DIR, loopback scratch Inboxes, the repository's fake Claude and Pi executables, MCP messages and Playwright's Chromium. The desktop recordings and phone emulation used a temporary capture version of the feed fixture. It added a long set of release checks and paused the fake agent for pictures. No real agent CLI, GitHub CLI, account or external machine was used.

```sh
export HOME="$(mktemp -d)"
export PLANNOTATOR_DATA_DIR="$HOME/data"
bun install --frozen-lockfile
bunx playwright install chromium
bun run --cwd apps/review build && bun run build:hook
bun build apps/hook/server/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --define '__CLI_VERSION__="0.0.0-dev"' --outfile .local/plannotator
bun run typecheck
bun run test:sandbox packages/inbox/coordinator/{coordinatorPresence,presenceClear,coordinatorLinked}.test.tsx
bunx playwright test -c tests/e2e/playwright.config.ts inbox-coordinator-feed.spec.ts inbox-coordinator-linked.spec.ts inbox-coordinator-switch.spec.ts
```

For UI iterations I rebuilt `apps/inbox`, copied its dist/index.html to apps/hook/dist/inbox.html and recompiled. Install, build, typecheck and all 20 targeted DOM tests passed. Both geometry cases failed against the original binary on the hidden face. The checks compare exact rectangles, visibility and distinct text edges through arrivals, scroll, Send, streamed steps and finish. A phone check catches a clipped clock. The final combined Chromium run passed all 12 cases in 1.3 minutes. During development a guest assertion selected the inner Markdown article and a linked list refresh timed out once. I scoped the assertion to the message article and reran the linked tests separately and together. The linked test pairs two real local Inboxes, reads Laptop from Studio on desktop and Studio from Laptop on an emulated phone.

Unverified areas include physical phones, WebKit and Firefox, spoken output in a screen reader, a live provider, an offline or older linked machine, and a guest posting from a third machine. Accessibility checks used browser accessible names. Only A went through the automated regression cases. B and C are visual prototypes. I did not run whole suites.
