import { describe, expect, test } from "bun:test";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { createGoalReleases, GOAL_RELEASE_RECHECK_MS, goalThreadFact, type GoalReleaseRead } from "./inbox-coordinator-goal-facts";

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

describe("createGoalReleases", () => {
  const settle = async () => { for (let n = 0; n < 6; n++) await Promise.resolve(); };

  test("reads a Plannotator PR's release once in the background, keeps a stable one, and reads a pending one again only after a while", async () => {
    let t = 0;
    const reads: string[] = [];
    const answers: Record<number, GoalReleaseRead> = { 5531: { release: "v0.29.36" }, 5600: { since: 1000 } };
    const releases = createGoalReleases(async (_root, n) => (reads.push(`${n}`), answers[n] ?? null), () => t);
    // Being read: it waits, with no time yet.
    expect(releases("/repo", "backnotprop/plannotator#5531")).toEqual({ since: null });
    expect(releases("/repo", "backnotprop/plannotator#5600")).toEqual({ since: null });
    await settle();
    expect(releases("/repo", "backnotprop/plannotator#5531")).toBe("v0.29.36");
    // Merged, in no release yet: since its merge.
    expect(releases("/repo", "backnotprop/plannotator#5600")).toEqual({ since: 1000 });
    expect(reads).toEqual(["5531", "5600"]);
    t = GOAL_RELEASE_RECHECK_MS;
    answers[5600] = { release: "v0.29.37" };
    releases("/repo", "backnotprop/plannotator#5600");
    await settle();
    expect(releases("/repo", "backnotprop/plannotator#5600")).toBe("v0.29.37");
    expect(releases("/repo", "someone/else#1")).toBeUndefined();
    expect(reads).toEqual(["5531", "5600", "5600"]);
  });

  test("a read that fails or finds no merge is not known: the goal goes by the merge instead of waiting for ever", async () => {
    const releases = createGoalReleases(async (_root, n) => {
      if (n === 1) throw new Error("History unavailable");
      return null;
    });
    releases("/repo", "backnotprop/plannotator#1");
    releases("/repo", "backnotprop/plannotator#2");
    await settle();
    expect(releases("/repo", "backnotprop/plannotator#1")).toBeUndefined();
    expect(releases("/repo", "backnotprop/plannotator#2")).toBeUndefined();
  });

  test("a thread on a linked computer reads from a Plannotator checkout here, as one here does; with none here, not known", async () => {
    const roots: string[] = [];
    const releases = createGoalReleases(async (root) => (roots.push(root), { release: "v0.29.36" }), Date.now, async () => "/here/plannotator");
    expect(releases(null, "backnotprop/plannotator#5531")).toEqual({ since: null });
    await settle();
    releases(null, "backnotprop/plannotator#5531");
    await settle();
    expect(releases(null, "backnotprop/plannotator#5531")).toBe("v0.29.36");
    expect(roots).toEqual(["/here/plannotator"]);
    const none = createGoalReleases(async () => ({ release: "v0.29.36" }), Date.now, async () => null);
    none(null, "backnotprop/plannotator#5531");
    await settle();
    expect(none(null, "backnotprop/plannotator#5531")).toBeUndefined();
  });

  test("a merged thread whose every merged PR shipped carries the newest release; one waiting carries when it merged", () => {
    const two = { count: 2, headline: { key: "backnotprop/plannotator#9", state: "merged" }, items: ["#9", "#36"].map((n) => ({ key: `backnotprop/plannotator${n}`, state: "merged", added_at: "2026-12-11T00:00:00Z", read_at: null, checks: null, review: null })) };
    const shipped = { "backnotprop/plannotator#9": "v0.29.9", "backnotprop/plannotator#36": "v0.29.36" } as Record<string, string>;
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, (pr) => shipped[pr] ?? { since: null })).toMatchObject({ end: "merged", shipped: "v0.29.36" });
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, (pr) => (pr.endsWith("#9") ? "v0.29.9" : { since: 5000 }))).toMatchObject({ end: "merged", shipped: null, since: 5000 });
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, () => ({ since: null }))).toMatchObject({ shipped: null, since: null });
    // Releases not known for a PR's repository (undefined): its shipping is not known, so the merge stands alone.
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, (pr) => (pr.endsWith("#9") ? "v0.29.9" : undefined)).shipped).toBeUndefined();
    expect(goalThreadFact("msg_A", entry(), row({ pulls: two } as never), true, () => undefined).shipped).toBeUndefined();
  });
});
