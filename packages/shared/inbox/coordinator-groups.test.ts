/**
 * The coordinator list's groups (coordinator-groups.ts), on Grid's own reading of a thread. What regresses if one
 * fails: a thread waiting on the person not listed as needing them, a PR waiting on reviewers shown as stuck, quiet or
 * ended work that only waits counted as stuck (what is stuck: coordinator-stuck.test.ts), a merged thread called shipped with no release fact, or an old merged
 * thread dropped from the list because Grid would no longer draw it.
 */
import { describe, expect, test } from "bun:test";
import { coordinatorGroupsOf, coordinatorPlaceOf, type CoordinatorPlace } from "./coordinator-groups";
import { GRID_DAY, GRID_HOUR, GRID_MIN, GRID_QUIET_MS, GRID_STALE_MS, type GridPullIn, type GridThreadIn } from "./grid";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const iso = (ago: number) => new Date(NOW - ago).toISOString();

function thread(over: Partial<GridThreadIn> = {}): GridThreadIn {
  return {
    id: "msg_t",
    name: "Retry policy",
    machine: null,
    agent: { key: "a1", name: "Claude Code", host: "claude-code" },
    agentState: "working",
    agentHere: true,
    agentEndedAt: null,
    terminal: null,
    running: false,
    created_at: iso(2 * GRID_HOUR),
    last_agent_at: iso(2 * GRID_MIN),
    section: "quiet",
    waiting_since: null,
    prompt: null,
    open: 0,
    actions: 0,
    sent: null,
    session_ended: false,
    pulls: [],
    rowPull: null,
    steps: null,
    seen: null,
    nudge: null,
    hidden: false,
    ...over,
  };
}

const pull = (over: Partial<GridPullIn> = {}): GridPullIn => ({ key: "gh:o/r#12", label: "#12", state: "open", added_at: iso(GRID_HOUR), read_at: null, checks: null, review: null, ...over });
const place = (over: Partial<GridThreadIn> = {}, extra = {}) => coordinatorPlaceOf(thread(over), NOW, extra);
const quietFor = (ms: number): Partial<GridThreadIn> => ({ agentState: "idle", last_agent_at: iso(ms), created_at: iso(ms + GRID_HOUR) });

describe("one group per thread", () => {
  test("needs you: an open question, an action item, a held stop, or the agent asking in its terminal; it wins over everything", () => {
    expect(place({ open: 1, prompt: "Retry on 429?", waiting_since: iso(2 * GRID_HOUR) })).toMatchObject({ group: "needs_you", mark: "question", why: "Retry on 429?" });
    expect(place({ open: 2, actions: 2 })).toMatchObject({ mark: "action", why: "2 action items" });
    expect(place({ open: 2, actions: 1, prompt: "Retry on 429?" }).mark).toBe("question");
    expect(place({ terminal: "question" }).mark).toBe("question");
    expect(place({ section: "holding" }).group).toBe("needs_you");
    // A plan waiting for Start, its question words still said first.
    expect(place({ plan: true, section: "waiting" })).toMatchObject({ group: "needs_you", mark: "question", why: "Approval needed" });
    expect(place({ plan: true, open: 1, prompt: "Retry on 429?" }).why).toBe("Retry on 429?");
    expect(place({ terminal: "permission" })).toMatchObject({ group: "needs_you", why: "Asks for permission in its terminal" });
    // Its terminal asks only while it is this thread's agent now.
    expect(place({ terminal: "permission", agentHere: false }).group).not.toBe("needs_you");
    expect(place({ open: 1, pulls: [pull({ state: "merged", read_at: iso(GRID_MIN) })] }).group).toBe("needs_you");
  });

  test("merged, not shipped: the Inbox has no release fact, so merged reads as merged; a release fact makes it shipped", () => {
    const merged = { pulls: [pull({ state: "merged", read_at: iso(GRID_HOUR) })], agentState: "ended" as const };
    expect(place(merged)).toMatchObject({ group: "merged", mark: "merged", pr: "#12" });
    expect(place(merged, { release: "0.29.18" }).mark).toBe("shipped");
    // Grid stops drawing a merged thread unseen for a week; the coordinator's list still has it.
    expect(place({ ...merged, pulls: [pull({ state: "merged", added_at: iso(40 * GRID_DAY), read_at: iso(30 * GRID_DAY) })] }).group).toBe("merged");
    // A merged PR beside one still open is not merged yet.
    expect(place({ pulls: [pull({ state: "merged", read_at: iso(GRID_MIN) }), pull({ key: "gh:o/r#13", label: "#13" })] }).group).toBe("in_review");
  });

  test("done by the coordinator with nothing merged sits under Done, never under Merged", () => {
    expect(place({ agentState: "ended", session_ended: true }, { done: true })).toMatchObject({ group: "done", mark: "done" });
  });

  test("in review: an open PR (not a draft) with tests not failing, however quiet or gone its agent", () => {
    expect(place({ pulls: [pull({ checks: "running" })] })).toMatchObject({ group: "in_review", mark: "review" });
    expect(place({ ...quietFor(GRID_STALE_MS + GRID_HOUR), pulls: [pull({ checks: "passing" })] }).group).toBe("in_review");
    expect(place({ agentState: "ended", session_ended: true, pulls: [pull()] }).group).toBe("in_review");
    expect(place({ pulls: [pull({ state: "draft" })] }).group).toBe("working");
  });

  test("work that only waits is never stuck by itself: failing tests, a closed PR, an ended agent, hours or days of quiet", () => {
    expect(place({ pulls: [pull({ checks: "failing" })] })).toMatchObject({ group: "in_review", mark: "review" });
    expect(place({ ...quietFor(GRID_MIN), pulls: [pull({ state: "draft", checks: "failing" })] })).toMatchObject({ group: "working", mark: "idle" });
    expect(place({ ...quietFor(GRID_MIN), pulls: [pull({ state: "closed", read_at: iso(GRID_MIN) })] })).toMatchObject({ group: "working", mark: "idle" });
    expect(place({ agentState: "ended", session_ended: true })).toMatchObject({ group: "working", mark: "idle" });
    for (const quiet of [GRID_STALE_MS, 3 * GRID_DAY + GRID_HOUR]) expect(place(quietFor(quiet))).toMatchObject({ group: "working", mark: "idle", why: null });
  });

  test("a stuck agent is in Stuck with its reason, an open PR or not; a question for the person, a merge and a done thread come first", () => {
    const stuck = { stuck: { why: "Failed" } };
    expect(place(quietFor(GRID_MIN), stuck)).toMatchObject({ group: "stuck", mark: "stuck", why: "Failed" });
    expect(place({ pulls: [pull({ checks: "passing" })] }, stuck).group).toBe("stuck");
    expect(place({ open: 1, prompt: "Half up or half even?", waiting_since: iso(GRID_MIN) }, stuck).group).toBe("needs_you");
    expect(place({ pulls: [pull({ state: "merged", read_at: iso(GRID_MIN) })] }, stuck).group).toBe("merged");
    expect(place(quietFor(GRID_MIN), { ...stuck, done: true }).group).toBe("done");
  });

  test("a stopped agent never reads as working now", () => {
    expect(place({ running: true }, { stopped: true })).toMatchObject({ group: "working", mark: "idle" });
  });

  test("working: working now draws the live ring; open and quiet under three hours draws idle", () => {
    expect(place({ running: true })).toMatchObject({ group: "working", mark: "working" });
    expect(place({ agentState: "working", agentHere: true }).mark).toBe("working");
    expect(place(quietFor(GRID_QUIET_MS)).mark).toBe("idle");
    expect(place(quietFor(GRID_STALE_MS - GRID_MIN))).toMatchObject({ group: "working", mark: "idle" });
    // Another thread's agent working elsewhere is not this one working.
    expect(place({ agentState: "working", agentHere: false, last_agent_at: iso(GRID_QUIET_MS) }).mark).toBe("idle");
  });

  test("a thread with no agent known is still placed", () => {
    expect(place({ agent: null, open: 1 }).group).toBe("needs_you");
    expect(place({ agent: null, agentState: null }).group).toBe("working");
  });

  test("marked done and its agent working on it again: under Working until it stops; a question still comes first", () => {
    for (const again of [{ running: true }, { agentState: "working" as const, agentHere: false }]) {
      expect(place(again, { done: true, current: true })).toMatchObject({ group: "working", mark: "working" });
      // Busy with another thread: this one is still done.
      expect(place(again, { done: true, current: false })).toMatchObject({ group: "done", mark: "done" });
    }
    expect(place({ agentState: "idle" }, { done: true, current: true })).toMatchObject({ group: "done", mark: "done" });
    expect(place({ running: true, section: "stopped", open: 1, prompt: "Which?" }, { done: true, current: true }).group).toBe("needs_you");
  });

  test("steps: done of total, never past the total; none without a checklist", () => {
    expect(place({ steps: { done: 3, total: 5, doing: "Write tests", at: iso(GRID_MIN) } }).steps).toEqual({ done: 3, total: 5 });
    expect(place({ steps: { done: 7, total: 5, doing: null, at: iso(GRID_MIN) } }).steps).toEqual({ done: 5, total: 5 });
    expect(place({ steps: { done: 0, total: 0, doing: null, at: iso(GRID_MIN) } }).steps).toBeNull();
    expect(place().steps).toBeNull();
  });
});

describe("the list's groups", () => {
  test("in order, empty ones left out; needs you and stuck longest waiting first, the rest newest first", () => {
    const line = (id: string, group: CoordinatorPlace["group"], at: number) => ({ id, place: { group, mark: "idle", why: null, steps: null, pr: null, at } as CoordinatorPlace });
    const groups = coordinatorGroupsOf([line("w1", "working", 1), line("n1", "needs_you", 5), line("m1", "merged", 2), line("n2", "needs_you", 3), line("w2", "working", 9)]);
    expect(groups.map((g) => [g.group, g.lines.map((l) => l.id)])).toEqual([
      ["needs_you", ["n2", "n1"]],
      ["working", ["w2", "w1"]],
      ["merged", ["m1"]],
    ]);
  });
});
