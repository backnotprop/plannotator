/**
 * Fallen behind: every rule the owner marked up, and every never-list case, as a table of made-up threads.
 */
import { describe, expect, test } from "bun:test";
import { BEHIND_DAY, BEHIND_HOUR, behindAge, behindCount, behindList, behindNudgeText, behindOf, behindPressable, type BehindThreadIn } from "./behind";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const h = (n: number) => NOW - n * BEHIND_HOUR;

/** A made-up thread. A PR given no `pushedAt` was last pushed when the thread last moved; `pushedAt: null` is not known. */
function thread(over: Partial<BehindThreadIn> = {}): BehindThreadIn {
  const t = threadOf(over);
  return { ...t, pulls: t.pulls.map((pull) => (pull.pushedAt === undefined ? { ...pull, pushedAt: t.movedAt } : pull)) };
}

function threadOf(over: Partial<BehindThreadIn>): BehindThreadIn {
  return {
    id: "msg_harbor",
    name: "Harbor deploy window",
    agent: { host: "claude-code", name: "Claude Code" },
    archived: false,
    snoozed: false,
    waitsOnPerson: false,
    running: false,
    session: "live",
    resumable: false,
    agentMovedAt: h(30),
    movedAt: h(30),
    steps: null,
    pulls: [],
    nudges: [],
    ...over,
  };
}

const draft = (over: Partial<BehindThreadIn["pulls"][number]> = {}) => ({ label: "#212", state: "draft" as const, known: true, checks: null, ...over });

describe("what counts as fallen behind", () => {
  // `names`: what the reason must name (the PR, or the checklist's counts), so the agent knows what is unfinished.
  const cases: { name: string; t: BehindThreadIn; signal: unknown; age: string; names: string[] }[] = [
    { name: "a draft PR with no movement for 4 days", t: thread({ pulls: [draft()], movedAt: h(96), agentMovedAt: h(96) }), signal: { kind: "pr", state: "draft", label: "#212", why: "quiet" }, age: "4d", names: ["#212", "4"] },
    { name: "an open PR quiet a day", t: thread({ pulls: [draft({ state: "open", label: "#57" })], movedAt: h(25), agentMovedAt: h(25) }), signal: { kind: "pr", state: "open", label: "#57", why: "quiet" }, age: "1d", names: ["#57"] },
    { name: "an open PR with failing checks, quiet 3 hours", t: thread({ pulls: [draft({ state: "open", checks: "failing" })], movedAt: h(3), agentMovedAt: h(3) }), signal: { kind: "pr", state: "open", label: "#212", why: "failing" }, age: "3h", names: ["#212"] },
    { name: "a checklist at 3 of 6, agent idle 2 hours", t: thread({ steps: { done: 3, total: 6 }, agentMovedAt: h(2), movedAt: h(2) }), signal: { kind: "steps", done: 3, total: 6 }, age: "2h", names: ["3", "6"] },
    { name: "a checklist at 0 of 5 quiet for a day", t: thread({ steps: { done: 0, total: 5 }, agentMovedAt: h(26), movedAt: h(26) }), signal: { kind: "steps", done: 0, total: 5 }, age: "1d", names: ["0", "5"] },
    { name: "every PR merged, every step done, open a day on", t: thread({ steps: { done: 4, total: 4 }, pulls: [draft({ state: "merged", label: "#88" })], movedAt: h(30), agentMovedAt: h(30) }), signal: { kind: "done", label: "#88", state: "merged", done: 4, total: 4 }, age: "1d", names: [] },
    { name: "a PR closed unmerged and no checklist, open a day on: its mark says closed, not merged", t: thread({ pulls: [draft({ state: "closed", label: "#91" })], movedAt: h(48), agentMovedAt: h(48) }), signal: { kind: "done", label: "#91", state: "closed", done: 0, total: 0 }, age: "2d", names: [] },
    { name: "a finished checklist with no PR, open a day on", t: thread({ steps: { done: 5, total: 5 }, movedAt: h(40), agentMovedAt: h(40) }), signal: { kind: "done", label: null, state: null, done: 5, total: 5 }, age: "1d", names: [] },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const v = behindOf(c.t, NOW);
      expect(v?.signal).toEqual(c.signal as never);
      expect(v?.age).toBe(c.age);
      for (const part of c.names) expect(v?.reason).toContain(part);
      expect(v?.action).toBe("nudge");
    });
  }

  test("the person writing does not hide work the agent left: an unfinished checklist still counts after the person wrote", () => {
    const v = behindOf(thread({ steps: { done: 2, total: 7 }, agentMovedAt: h(5), movedAt: h(0.2) }), NOW);
    expect(v?.signal).toEqual({ kind: "steps", done: 2, total: 7 });
  });

  test("a PR leads over an unfinished checklist (PRs carry the weight)", () => {
    expect(behindOf(thread({ pulls: [draft()], steps: { done: 2, total: 7 }, movedAt: h(50), agentMovedAt: h(50) }), NOW)?.signal.kind).toBe("pr");
  });

  // "How this decides": each part of the PR sentence, on what the reader knows.
  const open = (over: Partial<BehindThreadIn["pulls"][number]>) => draft({ state: "open", label: "#57", ...over });
  test("a conflict, agent idle 3 hours", () => {
    const v = behindOf(thread({ pulls: [open({ conflict: true, pushedAt: h(3) })], movedAt: h(3), agentMovedAt: h(3) }), NOW);
    expect(v?.signal).toEqual({ kind: "pr", state: "open", label: "#57", why: "conflict" });
    expect(v?.reason).toContain("#57");
    expect(v?.reason).toContain("conflict");
  });
  test("changes requested with no push since", () => {
    const v = behindOf(thread({ pulls: [open({ changesRequestedAt: h(5), pushedAt: h(10) })], movedAt: h(4), agentMovedAt: h(4) }), NOW);
    expect(v?.signal).toEqual({ kind: "pr", state: "open", label: "#57", why: "changes" });
    expect(v?.reason).toContain("#57");
  });
  test("changes requested, then pushed: no reason until it sits a day", () => {
    expect(behindOf(thread({ pulls: [open({ changesRequestedAt: h(10), pushedAt: h(5) })], movedAt: h(5), agentMovedAt: h(5) }), NOW)).toBeNull();
  });
  test("green and unmerged for a day: counted from the last push, though the agent wrote since", () => {
    const v = behindOf(thread({ pulls: [open({ checks: "passing", pushedAt: h(30) })], movedAt: h(3), agentMovedAt: h(3) }), NOW);
    expect(v?.signal).toEqual({ kind: "pr", state: "open", label: "#57", why: "green" });
    expect(v?.age).toBe("1d");
  });
  test("no push for two days though the thread talked since: its age and words count from the push", () => {
    const v = behindOf(thread({ pulls: [draft({ pushedAt: h(50) })], movedAt: h(2.5), agentMovedAt: h(3) }), NOW);
    expect(v?.signal).toEqual({ kind: "pr", state: "draft", label: "#212", why: "quiet" });
    expect(v?.age).toBe("2d");
    expect(v?.reason).toContain("2 days");
  });

  test("a merged PR with steps left open is the checklist, not done", () => {
    expect(behindOf(thread({ pulls: [draft({ state: "merged" })], steps: { done: 3, total: 5 }, movedAt: h(30), agentMovedAt: h(30) }), NOW)?.signal).toEqual({ kind: "steps", done: 3, total: 5 });
  });
});

// The owner, 2026-11-30: listed is what the agent owes (an unmerged PR, checklist steps not done, done but never
// closed); never a thread only because the person has not read or answered it, nor one paused on the person. Each row
// is a line of the PR's table. The agent's newest message, 30 hours old, unless the row says the person read it.
describe("what the agent owes, not what the person has not read", () => {
  const unread = { unreadAgentLast: true, movedAt: h(30), agentMovedAt: h(30) } satisfies Partial<BehindThreadIn>;
  const open = (over: Partial<BehindThreadIn["pulls"][number]> = {}) => draft({ state: "open", label: "#57", ...over });
  const cases: { name: string; t: BehindThreadIn; listed: string | null }[] = [
    { name: "unread agent message; checklist at 2 of 7", t: thread({ ...unread, steps: { done: 2, total: 7 } }), listed: "steps" },
    { name: "unread agent message; open PR with failing checks", t: thread({ ...unread, pulls: [open({ checks: "failing" })] }), listed: "failing" },
    { name: "unread agent message; open PR with a conflict", t: thread({ ...unread, pulls: [open({ conflict: true })] }), listed: "conflict" },
    { name: "unread agent message; open PR green and unmerged, no push for a day", t: thread({ ...unread, pulls: [open({ checks: "passing" })] }), listed: "green" },
    { name: "unread agent message; draft PR with no checks, no push for a day", t: thread({ ...unread, pulls: [draft()] }), listed: "quiet" },
    { name: "unread agent message; every PR merged and every step done, a day on", t: thread({ ...unread, steps: { done: 4, total: 4 }, pulls: [draft({ state: "merged" })] }), listed: null },
    { name: "unread agent message; a finished checklist and no PR, a day on", t: thread({ ...unread, steps: { done: 5, total: 5 } }), listed: null },
    { name: "unread agent message; no PR and no checklist", t: thread({ ...unread }), listed: null },
    { name: "unread agent message asks the person (an open question or action item); green PR", t: thread({ ...unread, waitsOnPerson: true, pulls: [open({ checks: "passing" })] }), listed: null },
    { name: "unread agent message; checklist at 2 of 7 with a step waiting on the person", t: thread({ ...unread, waitsOnPerson: true, steps: { done: 2, total: 7 } }), listed: null },
    { name: "the person read the agent's last message; every PR merged and every step done, a day on", t: thread({ ...unread, unreadAgentLast: false, steps: { done: 4, total: 4 }, pulls: [draft({ state: "merged" })] }), listed: "done" },
    { name: "the person wrote last; every PR merged and every step done, a day on", t: thread({ ...unread, unreadAgentLast: false, agentMovedAt: h(40), steps: { done: 4, total: 4 }, pulls: [draft({ state: "merged" })] }), listed: "done" },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const s = behindOf(c.t, NOW)?.signal;
      expect(s ? (s.kind === "pr" ? s.why : s.kind) : null).toBe(c.listed);
    });
  }
});

// "Nudged 3×" is reachable: nudges count from when the stuck thing last moved, not from each reply of the agent's.
describe("nudges count from when the stuck thing last moved", () => {
  // Nudged at 30, 20 and 5 hours; the agent answered each, last 4 hours ago, and moved nothing.
  const answered = { nudges: [h(30), h(20), h(5)], movedAt: h(4), agentMovedAt: h(4) } satisfies Partial<BehindThreadIn>;
  const open = (over: Partial<BehindThreadIn["pulls"][number]> = {}) => draft({ state: "open", label: "#57", ...over });
  const cases: { name: string; t: BehindThreadIn; action: string; nudged: number }[] = [
    { name: "no push for 4 days", t: thread({ ...answered, pulls: [draft({ pushedAt: h(96) })] }), action: "stuck", nudged: 3 },
    { name: "green and unmerged, no push for 4 days", t: thread({ ...answered, pulls: [open({ checks: "passing", pushedAt: h(96) })] }), action: "stuck", nudged: 3 },
    { name: "failing checks, last push 2 days ago", t: thread({ ...answered, pulls: [open({ checks: "failing", pushedAt: h(48) })] }), action: "stuck", nudged: 3 },
    { name: "changes requested 2 days ago, no push since", t: thread({ ...answered, pulls: [open({ changesRequestedAt: h(48), pushedAt: h(60) })] }), action: "stuck", nudged: 3 },
    { name: "a checklist at 2 of 7 last changed 2 days ago", t: thread({ ...answered, steps: { done: 2, total: 7, at: h(48) } }), action: "stuck", nudged: 3 },
    { name: "failing checks, but pushed 10 hours ago: only the nudge since counts", t: thread({ ...answered, pulls: [open({ checks: "failing", pushedAt: h(10) })] }), action: "nudge", nudged: 1 },
    { name: "a checklist that changed 10 hours ago: only the nudge since counts", t: thread({ ...answered, steps: { done: 2, total: 7, at: h(10) } }), action: "nudge", nudged: 1 },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const v = behindOf(c.t, NOW);
      expect([v?.action, v?.nudged]).toEqual([c.action, c.nudged]);
    });
  }
});

describe("never listed", () => {
  const behind ={ pulls: [draft()], steps: { done: 2, total: 7 }, movedAt: h(96), agentMovedAt: h(96) } satisfies Partial<BehindThreadIn>;
  const cases: { name: string; t: BehindThreadIn }[] = [
    { name: "archived", t: thread({ ...behind, archived: true }) },
    { name: "snoozed", t: thread({ ...behind, snoozed: true }) },
    { name: "waiting on the person (question, action item or waiting step)", t: thread({ ...behind, waitsOnPerson: true }) },
    { name: "checks running on its PR", t: thread({ ...behind, pulls: [draft({ checks: "running" })] }) },
    { name: "the agent moved in the last 2 hours", t: thread({ ...behind, agentMovedAt: h(1) }) },
    { name: "a session that is working now (mid-turn)", t: thread({ ...behind, running: true }) },
    { name: "an open PR the reader has no current answer for (no read yet, gh signed out): its checks may be running", t: thread({ ...behind, pulls: [draft({ known: false })] }) },
    { name: "failing checks the reader no longer knows are failing", t: thread({ pulls: [draft({ known: false, checks: "failing" })], movedAt: h(5), agentMovedAt: h(5) }) },
    { name: "no agent owns it", t: thread({ ...behind, agent: null, session: "none" }) },
    { name: "an unfinished checklist, agent idle under 2 hours", t: thread({ steps: { done: 1, total: 4 }, agentMovedAt: h(1.5), movedAt: h(1.5) }) },
    { name: "an open PR quiet under a day, checks green", t: thread({ pulls: [draft({ checks: "passing" })], movedAt: h(20), agentMovedAt: h(20) }) },
    { name: "done but closed out less than a day ago", t: thread({ steps: { done: 3, total: 3 }, pulls: [draft({ state: "merged" })], movedAt: h(10), agentMovedAt: h(10) }) },
    // Nothing unfinished: no PR, no checklist. The person wrote last two days ago and nothing answered. Fails the day
    // "the person wrote last" becomes a reason.
    { name: "the person wrote last, days ago, and nothing else is unfinished", t: thread({ movedAt: h(48), agentMovedAt: h(60) }) },
    { name: "the person wrote last, days ago, on a thread whose work is all running fine", t: thread({ steps: { done: 1, total: 4 }, movedAt: h(48), agentMovedAt: h(60), running: true }) },
    { name: "a PR whose state is not known yet and no checklist", t: thread({ pulls: [draft({ state: "unknown" })], movedAt: h(50), agentMovedAt: h(50) }) },
    // gh signed out since the PR was added: it may be open with checks running, so the checklist rule may not list it.
    // Unknown stays unknown: no push time (GitLab, Bitbucket), no conflict answer yet.
    { name: "a PR with no push time known, quiet 4 days", t: thread({ pulls: [draft({ pushedAt: null })], movedAt: h(96), agentMovedAt: h(96) }) },
    { name: "changes requested with no push time known", t: thread({ pulls: [draft({ pushedAt: null, changesRequestedAt: h(10) })], movedAt: h(5), agentMovedAt: h(5) }) },
    { name: "a conflict not known yet, pushed 5 hours ago", t: thread({ pulls: [draft({ conflict: null, pushedAt: h(5) })], movedAt: h(5), agentMovedAt: h(5) }) },
    { name: "a PR whose state is unknown beside an unfinished checklist", t: thread({ pulls: [draft({ state: "unknown", known: false })], steps: { done: 2, total: 7 }, movedAt: h(5), agentMovedAt: h(5) }) },
    { name: "a PR whose state is unknown beside a merged one and a done checklist", t: thread({ pulls: [draft({ state: "merged" }), draft({ state: "unknown", label: "#9" })], steps: { done: 3, total: 3 }, movedAt: h(40), agentMovedAt: h(40) }) },
  ];
  for (const c of cases) test(c.name, () => expect(behindOf(c.t, NOW)).toBeNull());
});

describe("the offered action", () => {
  const stuck = { pulls: [draft()], movedAt: h(96), agentMovedAt: h(96) } satisfies Partial<BehindThreadIn>;
  test("a live session is nudged", () => expect(behindOf(thread(stuck), NOW)?.action).toBe("nudge"));
  test("just nudged: shows Nudged, and leaves the count", () => {
    const v = behindOf(thread({ ...stuck, nudges: [h(0.5)] }), NOW)!;
    expect(v.action).toBe("nudged");
    expect(behindCount([v])).toBe(0);
  });
  test("nudged over 2 hours ago with nothing moved: nudgeable again", () => expect(behindOf(thread({ ...stuck, nudges: [h(3)] }), NOW)?.action).toBe("nudge"));
  test("nudged 3 times with no change: no longer nudged, stays listed for the person", () => {
    const v = behindOf(thread({ ...stuck, nudges: [h(30), h(20), h(5)] }), NOW)!;
    expect(v.action).toBe("stuck");
    expect(v.nudged).toBe(3);
    expect(behindCount([v])).toBe(1);
  });
  test("nudges before the last movement do not count", () => expect(behindOf(thread({ ...stuck, nudges: [h(120), h(110), h(100)] }), NOW)?.action).toBe("nudge"));
  test("an ended session the Inbox can bring back offers Resume", () => {
    const v = behindOf(thread({ ...stuck, session: "ended", resumable: true }), NOW)!;
    expect(v.action).toBe("resume");
    expect(v.ended).toBe(true);
    // Only its own Resume press reaches it: a Nudge (or Nudge all) never starts an ended session.
    expect(behindPressable(v.action, "resume")).toBe(true);
    expect(behindPressable(v.action, "nudge")).toBe(false);
  });
  test("a Resume press never reaches a live session's row", () => {
    const v = behindOf(thread(stuck), NOW)!;
    expect(v.action).toBe("nudge");
    expect(behindPressable(v.action, "nudge")).toBe(true);
    expect(behindPressable(v.action, "resume")).toBe(false);
  });
  test("an ended session it cannot bring back offers nothing, is never nudged, and does not hold the pill up", () => {
    const v = behindOf(thread({ ...stuck, session: "ended", nudges: [] }), NOW)!;
    expect(v.action).toBe("none");
    expect(behindPressable(v.action, "nudge")).toBe(false);
    expect(behindPressable(v.action, "resume")).toBe(false);
    expect(behindCount([v])).toBe(0);
  });
  test("resumed a moment ago: Nudged, never a second Resume while it starts", () => {
    const v = behindOf(thread({ ...stuck, session: "ended", resumable: true, nudges: [h(0.1)] }), NOW)!;
    expect(v.action).toBe("nudged");
    expect(behindPressable(v.action, "resume")).toBe(false);
  });
  test("nudged 3 times: the person's own press still nudges (the stop is for nudging on its own)", () => {
    const v = behindOf(thread({ ...stuck, nudges: [h(30), h(20), h(5)] }), NOW)!;
    expect(behindPressable(v.action, "nudge")).toBe(true);
    // Pressed a 4th time: Nudged, then Nudged 3× again once the hold is over.
    expect(behindOf(thread({ ...stuck, nudges: [h(30), h(20), h(5), h(0.5)] }), NOW)?.action).toBe("nudged");
  });
});

test("the list: longest quiet first, ended sessions last", () => {
  const list = behindList(
    [
      thread({ id: "a", steps: { done: 3, total: 6 }, agentMovedAt: h(48), movedAt: h(48) }),
      thread({ id: "b", session: "ended", resumable: true, steps: { done: 2, total: 7 }, agentMovedAt: h(100), movedAt: h(100) }),
      thread({ id: "c", pulls: [draft()], movedAt: h(96), agentMovedAt: h(96) }),
      thread({ id: "d", archived: true, pulls: [draft()], movedAt: h(96), agentMovedAt: h(96) }),
    ],
    NOW,
  );
  expect(list.map((v) => v.id)).toEqual(["c", "a", "b"]);
});

test("ages, and the nudge carries its thread's reason", () => {
  expect([behindAge(2 * BEHIND_HOUR), behindAge(23.9 * BEHIND_HOUR), behindAge(BEHIND_DAY), behindAge(4.5 * BEHIND_DAY)]).toEqual(["2h", "23h", "1d", "4d"]);
  const reason = behindOf(thread({ steps: { done: 3, total: 6 }, agentMovedAt: h(3), movedAt: h(3) }), NOW)!.reason;
  expect(behindNudgeText(reason)).toContain(reason);
});
