/**
 * Review of the coordinator `close` (boat-reports/review-5139.md): cases where another agent than the finished one
 * would be ended. Fakes only: nothing is started, signalled or asked of a real host.
 */
import { expect, test } from "bun:test";
import type { InboxAgent } from "@plannotator/core/inbox-types";
import type { InboxSessionPlace } from "@plannotator/shared/inbox/connection";
import { createInboxAgentClose, TYPED_WITHIN_MS, type InboxAgentCloseDeps } from "./inbox-agent-close";
import type { InboxPaneNow } from "./inbox-herdr";

const NOW = Date.parse("2026-12-14T12:00:00.000Z");
const S1 = "0b6c2c9e-7c53-4f57-9d0a-aaaaaaaaaaaa";
const S2 = "0b6c2c9e-7c53-4f57-9d0a-bbbbbbbbbbbb";
const PANE: InboxSessionPlace = { kind: "herdr", pane: "w1:p1" };

test("a finished Codex that just quit (still live for INBOX_SESSION_LIVE_MS) never takes down the new Codex the person started in the same pane", async () => {
  const did: string[] = [];
  // S1 finished its thread and the person quit it; it still reads live for up to 30 s after its last poll. In the same
  // Herdr pane they started a fresh `codex` (S2), which polls and says that same pane.
  const s1 = { session: S1, host: "codex", live: true, state: "idle" } as unknown as InboxAgent;
  const s2 = { session: S2, host: "codex", live: true, state: "idle" } as unknown as InboxAgent;
  const pane: InboxPaneNow = { inFront: false, status: "idle", pids: [100, 102], root: 100 };
  const deps: InboxAgentCloseDeps = {
    agents: () => [s1, s2],
    runsIn: () => ({ in: "herdr" }),
    launched: () => null,
    busy: () => null,
    stop: async () => void did.push("stop"),
    said: () => PANE,
    pending: () => false,
    coordinates: () => false,
    owes: () => null,
    owesElsewhere: async () => null,
    rex: { paneNow: async () => null, closePane: async () => "no_answer" },
    herdr: { paneNow: async () => pane, closePane: async (place) => (did.push(`herdr close ${place.pane}`), "closed") },
    t3: { ended: async () => true, settle: async () => "settled" },
    hostPids: async () => [],
    claudeDirs: () => [],
    saysBusy: () => null,
    listing: async () => "  100   1 -zsh\n  102 100 codex",
    endProcess: (pid) => (did.push(`end ${pid}`), true),
    typedAt: async () => NOW - TYPED_WITHIN_MS - 1,
    now: () => NOW,
  };
  let outcome = "closed";
  try {
    await createInboxAgentClose(deps).close(S1);
  } catch (error) {
    outcome = (error as { code: string }).code;
  }
  // Expected: refused, since the only Codex in the pane is another live session's. Today S2's pane is closed.
  expect({ outcome, did }).toEqual({ outcome: "close_unsure", did: [] });
});
