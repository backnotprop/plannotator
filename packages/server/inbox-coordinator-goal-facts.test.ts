import { describe, expect, test } from "bun:test";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { goalThreadFact } from "./inbox-coordinator-goal-facts";

const entry = (over: Partial<InboxCoordinatorThread> = {}): InboxCoordinatorThread => ({ thread_id: "msg_A", how: "started", from_message_id: null, added_at: "2026-12-10T00:00:00Z", ...over });
const row = (over: Partial<InboxListRow> = {}) => ({ thread_id: "msg_A", created_at: "2026-12-10T00:00:00Z", last_agent_at: "2026-12-12T00:00:00Z", resolved_at: null, sent: null, ...over }) as unknown as InboxListRow;
const pulls = (state: string) => ({ count: 1, headline: { key: "backnotprop/plannotator#5531", state }, items: [{ key: "backnotprop/plannotator#5531", state, added_at: "2026-12-11T00:00:00Z", read_at: null, checks: null, review: null, checks_at: "2026-12-13T00:00:00Z" }] });

describe("goalThreadFact", () => {
  test("marked done, merged, or let go after a merge: finished, naming the merged PR by number", () => {
    expect(goalThreadFact("msg_A", entry({ done_at: "2026-12-14T00:00:00Z" }), null, false)).toMatchObject({ end: "done" });
    expect(goalThreadFact("msg_A", entry(), row({ pulls: pulls("merged") } as never), true)).toMatchObject({ end: "merged", prs: ["#5531"] });
    expect(goalThreadFact("msg_A", entry({ released_at: "2026-12-14T00:00:00Z" }), row({ pulls: pulls("merged") } as never), false)).toMatchObject({ end: "merged" });
  });

  test("released or archived with nothing merged is let go", () => {
    expect(goalThreadFact("msg_A", entry({ released_at: "2026-12-14T00:00:00Z" }), null, false)).toMatchObject({ end: "let_go" });
    expect(goalThreadFact("msg_A", entry(), row({ resolved_at: "2026-12-14T00:00:00Z" }), false)).toMatchObject({ end: "let_go" });
  });

  test("at work: moved at its newest movement, a check run on its PR included; unknown when no row says how it stands", () => {
    expect(goalThreadFact("msg_A", entry(), row({ pulls: pulls("open") } as never), false)).toEqual({ id: "msg_A", end: null, prs: [], moved: Date.parse("2026-12-13T00:00:00Z") });
    expect(goalThreadFact("msg_A", entry(), null, false)).toBeNull();
    expect(goalThreadFact("msg_A", null, null, false)).toBeNull();
  });
});
