/**
 * "Nudge on its own" holds "At most 3" for every thread, and acts only on PR reads that are current. A stand-in store
 * and a hand-turned clock, ticking every 30 minutes over simulated days; no Inbox runs and no timer sleeps.
 *
 * - A thread whose stuck thing has no time of its own (a GitLab merge request: no push time; finished work left open)
 *   is not started over by the agent merely writing: an agent that answers each nudge in words reaches 3× and stays
 *   there for good. Only the person writing in the thread starts it over; the person's press still goes.
 * - Where the stuck thing has a time (a GitHub push), only it moving starts the count over.
 * - A PR read older than BEHIND_AUTO_READ_MS is not known to it: an open PR read that long ago bars the whole thread.
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow, InboxMessage, InboxSteps, InboxThreadPull } from "@plannotator/core/inbox-types";
import { BEHIND_AUTO_READ_MS, isBehindAutoNote, type BehindPullIn } from "@plannotator/shared/inbox/behind";
import { createInboxBehind } from "./inbox-behind";
import { BEHIND_AUTO_TICK_MS } from "./inbox-behind-auto";

const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;
const T0 = Date.parse("2026-11-30T12:00:00Z");
const THREAD = "msg_01JZ0000000000000000000001";
const iso = (ms: number) => new Date(ms).toISOString();

interface Read {
  checks: BehindPullIn["checks"];
  review?: string | null;
  signals?: { conflict: boolean | null; pushedAt: string | null; changesRequestedAt: string | null } | null;
  at?: number;
}

function world(opts: { pull?: { key: string; state: InboxThreadPull["state"] }; read?: (now: number) => Read | undefined; checklist?: boolean; quietSince?: number }) {
  const clock = { now: T0 };
  const since = opts.quietSince ?? T0 - 3 * D;
  const thread = { last_at: iso(since), last_agent_at: iso(since), last_author: "agent" as const, unseen: 0 };
  const notes: InboxMessage[] = [];
  const messages: InboxMessage[] = [];
  const pulls: InboxThreadPull[] = opts.pull
    ? [{ id: "tpl_1", thread_id: THREAD, project_id: "prj_x", pull: opts.pull.key, url: `https://${opts.pull.key}`, state: opts.pull.state, added_at: iso(T0 - 10 * D), read_at: iso(T0 - 10 * D), removed_at: null } as unknown as InboxThreadPull]
    : [];
  // The checklist as the store keeps it: each step's `at` is when it took its status, `updated_at` any change at all.
  const list = {
    id: "stp_1",
    project_id: "prj_x",
    thread_id: THREAD,
    agent: { kind: "agent", host: "pi", session: "s-1" },
    updated_at: iso(T0 - 3 * D),
    steps: [
      { step: "One", status: "done", note: null, at: iso(T0 - 3 * D) },
      { step: "Two", status: "todo", note: null, at: iso(T0 - 4 * D) },
    ],
  } as unknown as InboxSteps;
  const steps = (): InboxSteps[] => (opts.checklist ? [list] : []);
  const row = (): InboxListRow =>
    ({
      thread_id: THREAD,
      subject: "Ship the fern-api client",
      thread_name: null,
      created_at: iso(T0 - 20 * D),
      resolved_at: null,
      questions: { open: 0, picked: 0, stopped: 0, holds_up: [], prompt: null },
      section: "quiet",
      ...thread,
    }) as unknown as InboxListRow;
  const behind = createInboxBehind({
    store: {
      allSteps: steps,
      allThreadPulls: () => pulls,
      tidyNotes: () => notes,
      threadOwner: () => ({ host: "pi", session: "s-1" }),
      sendTidy: (input) => {
        const note = { id: `msg_note${notes.length}`, thread_id: THREAD, body: input.body, idempotency_key: input.idempotency_key, created_at: iso(clock.now), tidy: { id: input.run, wake: true } } as unknown as InboxMessage;
        notes.push(note);
        return { notes: [note], replayed: false };
      },
      thread: () => ({ messages }),
    },
    rows: () => [row()],
    stepsWaiting: () => false,
    stepsOn: () => opts.checklist === true,
    pullLive: () => opts.read?.(clock.now),
    isSessionLive: () => true,
    busy: () => false,
    idleSince: () => null,
    reachFor: () => () => "wakes",
    resumes: () => true,
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    now: () => clock.now,
    auto: () => true,
  });
  /** The agent answers in words (nothing of the stuck thing moves); the person has read it. */
  const agentReplies = (at: number) => {
    thread.last_at = iso(at);
    thread.last_agent_at = iso(at);
  };
  /**
   * Tick every 30 minutes for `days`; the agent answers each nudge in words 5 minutes later. Returns the nudges sent;
   * `sentAt` gets each one's day (from T0), and `check` runs after the tick at each whole day in it.
   */
  const run = (days: number, sentAt: number[] = [], check?: (day: number) => void): number => {
    const before = notes.length;
    const end = clock.now + days * D;
    for (; clock.now <= end; clock.now += BEHIND_AUTO_TICK_MS) {
      const sent = behind.autoNudge(false, `auto-tick-${clock.now}`).nudged.length;
      if (sent > 0) {
        sentAt.push(Math.round(((clock.now - T0) / D) * 100) / 100);
        agentReplies(clock.now + 5 * MIN);
      }
      if ((clock.now - T0) % D === 0) check?.((clock.now - T0) / D);
    }
    return notes.length - before;
  };
  const person = (at: number) => messages.push({ id: `msg_p${messages.length}`, author: { kind: "person" }, created_at: iso(at) } as unknown as InboxMessage);
  /** The agent sends its checklist again with only a step's note changed: the store writes `updated_at`, each step keeps its `at`. */
  const rewriteNote = (at: number, note: string) => {
    list.steps = list.steps.map((s) => (s.step === "Two" ? { ...s, note } : s));
    list.updated_at = iso(at);
  };
  /**
   * The agent reworks its checklist without finishing anything: rewords a step, adds one and sets another's status to
   * doing or back to todo. Each of those steps takes a new `at`, as the store gives it.
   */
  const fidget = (at: number, n: number) => {
    const when = iso(at);
    list.steps = list.steps.map((s) => (s.status === "done" ? s : { ...s, status: s.status === "todo" ? "doing" : "todo", at: when }));
    const last = list.steps.length - 1;
    list.steps[last] = { ...list.steps[last]!, step: `${list.steps[last]!.step} (take ${n})`, at: when };
    list.steps.push({ step: `Extra ${n}`, status: "todo", note: null, at: when });
    list.updated_at = when;
  };
  /** A step takes a new status: it, and the list, take the time. */
  const finishStep = (at: number) => {
    const open = list.steps.findIndex((s) => s.status !== "done");
    list.steps = list.steps.map((s, i) => (i === open ? { ...s, status: "done", at: iso(at) } : s));
    list.steps.push({ step: "Three", status: "todo", note: null, at: iso(at) });
    list.updated_at = iso(at);
  };
  return { clock, notes, messages, behind, run, agentReplies, person, rewriteNote, fidget, finishStep, thread };
}

const GITLAB_MR = { key: "gitlab.com/harbor/fern-api#12:pull", state: "open" as const };
/** GitLab gives no push time, conflict or review time: only the checks. Read just now. */
const gitlabFailing = (now: number): Read => ({ checks: "failing", review: null, signals: null, at: now });

/** The row as the window and the pill read it: its button, "Nudged N×", and whether the pill (switch on) counts it. */
const held = (w: ReturnType<typeof world>) => {
  const answer = w.behind.answer();
  return { action: answer.rows[0]?.action, nudged: answer.rows[0]?.nudged, count: answer.count };
};
const STUCK = { action: "stuck", nudged: 3, count: 1 };

describe("at most 3 for every thread, for good", () => {
  test("a GitLab merge request with failing checks, its agent answering each nudge in words: 3 in 30 days, Nudged 3× at day 7, 14 and 30", () => {
    const w = world({ pull: GITLAB_MR, read: gitlabFailing });
    const sentAt: number[] = [];
    const seen: Record<number, ReturnType<typeof held>> = {};
    expect(w.run(30, sentAt, (day) => void (seen[day] = held(w)))).toBe(3);
    expect(sentAt).toEqual([0, 0.33, 1.33]);
    for (const day of [7, 14, 30]) expect(seen[day]).toEqual(STUCK);
  });

  test("finished work left open, the agent saying it is done after each nudge and the person reading it: 3 in 30 days, Nudged 3× at day 7, 14 and 30", () => {
    const w = world({ pull: { key: "github.com/harbor/fern-api#212", state: "merged" }, read: () => undefined });
    const sentAt: number[] = [];
    const seen: Record<number, ReturnType<typeof held>> = {};
    expect(w.run(30, sentAt, (day) => void (seen[day] = held(w)))).toBe(3);
    expect(sentAt).toEqual([0, 1.02, 2.04]);
    for (const day of [7, 14, 30]) expect(seen[day]).toEqual(STUCK);
  });

  test("the person writing in the thread starts the count over (the agent writing never does); a 3× row still takes the person's press", () => {
    const w = world({ pull: GITLAB_MR, read: gitlabFailing });
    expect(w.run(10)).toBe(3);
    expect(held(w)).toEqual(STUCK);
    // The person's own press still goes to a 3× row.
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "press-1" }).nudged).toEqual([THREAD]);
    w.clock.now += 3 * H;
    w.person(w.clock.now - 10 * MIN);
    expect(held(w)).toMatchObject({ action: "nudge", nudged: 0 });
    // Counted again from that message: 3 more, then it waits for the person again.
    expect(w.run(10)).toBe(3);
    expect(held(w)).toEqual(STUCK);
  });

  test("a GitHub PR with a push time: 3, then Nudged 3× until a push; a push starts the count over", () => {
    let pushedAt = T0 - 3 * D;
    const w = world({
      pull: { key: "github.com/harbor/fern-api#212", state: "open" },
      read: (now) => ({ checks: "failing", review: null, signals: { conflict: false, pushedAt: iso(pushedAt), changesRequestedAt: null }, at: now }),
    });
    const sentAt: number[] = [];
    expect(w.run(30, sentAt)).toBe(3);
    expect(sentAt).toEqual([0, 0.33, 1.33]);
    expect(held(w)).toEqual(STUCK);
    // The agent pushes (the stuck thing moves) and goes quiet again with the checks still failing.
    pushedAt = w.clock.now;
    expect(held(w).action).toBeUndefined();
    w.clock.now += 2 * H;
    expect(held(w)).toMatchObject({ action: "nudge", nudged: 0 });
    expect(w.run(10)).toBe(3);
    expect(held(w)).toEqual(STUCK);
  });
});

describe("a checklist counts from a step's status changing, not from any edit of the list", () => {
  test("an agent that only rewrites a step's note after each nudge: 3 in 30 days, then Nudged 3×; a step done starts the count over", () => {
    const w = world({ checklist: true });
    let sent = 0;
    const end = w.clock.now + 30 * D;
    for (; w.clock.now <= end; w.clock.now += BEHIND_AUTO_TICK_MS) {
      if (w.behind.autoNudge(false, `auto-tick-${w.clock.now}`).nudged.length === 0) continue;
      sent++;
      // It answers, and sends its checklist again with a new note: no step changes its status.
      w.agentReplies(w.clock.now + 5 * MIN);
      w.rewriteNote(w.clock.now + 5 * MIN, `still waiting on CI (${sent})`);
    }
    expect(sent).toBe(3);
    expect(held(w)).toEqual(STUCK);
    // A step done is the checklist moving: counted again from it.
    w.finishStep(w.clock.now);
    w.clock.now += 2 * H;
    expect(held(w)).toMatchObject({ action: "nudge", nudged: 0 });
  });
});

describe("only a step done is the checklist moving", () => {
  test("an agent that rewords a step, adds one and flips a status (never to done) after each nudge: 3, then Nudged 3×; a step done starts the count over", () => {
    const w = world({ checklist: true });
    let sent = 0;
    const end = w.clock.now + 30 * D;
    for (; w.clock.now <= end; w.clock.now += BEHIND_AUTO_TICK_MS) {
      if (w.behind.autoNudge(false, `auto-tick-${w.clock.now}`).nudged.length === 0) continue;
      sent++;
      w.agentReplies(w.clock.now + 5 * MIN);
      w.fidget(w.clock.now + 5 * MIN, sent);
    }
    expect(sent).toBe(3);
    expect(held(w)).toEqual(STUCK);
    w.finishStep(w.clock.now);
    w.clock.now += 2 * H;
    expect(held(w)).toMatchObject({ action: "nudge", nudged: 0 });
  });
});

describe("the switch turning on presses only what Nudge on its own may send", () => {
  test("a press marked auto (the dialog's press of a linked computer's rows) never sends a 4th to a 3× thread; the person's press still does", () => {
    const w = world({ pull: GITLAB_MR, read: gitlabFailing });
    expect(w.run(10)).toBe(3);
    expect(held(w)).toEqual(STUCK);
    // The dialog's copy of the rows is older than the 3×: it still shows Nudge, and presses it as the switch turns on.
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "behind-auto-1", auto: true })).toEqual({ nudged: [], skipped: [THREAD] });
    expect(w.notes).toHaveLength(3);
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "behind-one-1" }).nudged).toEqual([THREAD]);
  });

  test("its note is an automatic one (it never starts a stopped session), and the same press again writes nothing", () => {
    const w = world({ pull: GITLAB_MR, read: gitlabFailing });
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "behind-auto-1", auto: true }).nudged).toEqual([THREAD]);
    expect(w.notes.map(isBehindAutoNote)).toEqual([true]);
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "behind-auto-1", auto: true }).nudged).toEqual([THREAD]);
    expect(w.notes).toHaveLength(1);
    // A person's press is not an automatic note.
    w.clock.now += 3 * H;
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "behind-one-1" }).nudged).toEqual([THREAD]);
    expect(w.notes.map(isBehindAutoNote)).toEqual([true, false]);
  });
});

describe("never on its own while the agent's newest message waits for the person to read it", () => {
  test("the clock, the switch turning on and the switch's press all pass it over; the dialog lists it and the person's press goes", () => {
    const w = world({ pull: GITLAB_MR, read: gitlabFailing });
    // The agent asked in prose ("Should I use approach A or B?") and stopped; the person has not opened it.
    w.thread.unseen = 1;
    expect(w.behind.autoNudge(false, "auto-tick-1").nudged).toEqual([]);
    expect(w.behind.autoNudge(true, "auto-on-1").nudged).toEqual([]);
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "behind-auto-1", auto: true }).nudged).toEqual([]);
    expect(w.notes).toHaveLength(0);
    expect(held(w)).toMatchObject({ action: "nudge", nudged: 0 });
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "behind-one-1" }).nudged).toEqual([THREAD]);
    // Read: the clock nudges it again on its schedule.
    w.thread.unseen = 0;
    w.clock.now += 9 * H;
    expect(w.behind.autoNudge(false, "auto-tick-2").nudged).toEqual([THREAD]);
  });
});

describe("only current PR reads", () => {
  const githubFailing = (age: number) => (now: number): Read => ({ checks: "failing", review: null, signals: { conflict: false, pushedAt: iso(T0 - 3 * D), changesRequestedAt: null }, at: now - age });

  test("a read older than the bound is not known to it: nothing is sent, and a current read is acted on", () => {
    const old = world({ pull: { key: "github.com/harbor/fern-api#212", state: "open" }, read: githubFailing(BEHIND_AUTO_READ_MS + MIN) });
    expect(old.behind.autoNudge(false, "auto-tick-1").nudged).toEqual([]);
    expect(old.behind.autoNudge(true, "auto-on-1").nudged).toEqual([]);
    // The person's press reads the same list the window shows: unchanged.
    expect(old.behind.answer().rows[0]?.signal).toMatchObject({ kind: "pr", why: "failing" });
    const fresh = world({ pull: { key: "github.com/harbor/fern-api#212", state: "open" }, read: githubFailing(BEHIND_AUTO_READ_MS - MIN) });
    expect(fresh.behind.autoNudge(false, "auto-tick-1").nudged).toEqual([THREAD]);
  });

  test("an old read whose checks were running bars the thread's checklist too; a current read with the checks done lets the checklist nudge go", () => {
    // The computer slept with CI running: the first tick after waking still has the read from before.
    let read: Read & { at: number } = { checks: "running", signals: null, at: T0 - 3 * H };
    const w = world({ pull: { key: "github.com/harbor/fern-api#212", state: "open" }, read: () => read, checklist: true });
    expect(w.behind.autoNudge(false, "auto-tick-1").nudged).toEqual([]);
    expect(w.behind.autoNudge(true, "auto-on-1").nudged).toEqual([]);
    read = { checks: "passing", signals: null, at: T0 };
    expect(w.behind.autoNudge(false, "auto-tick-2").nudged).toEqual([THREAD]);
    expect(w.notes[0]!.body).toContain("its checklist is at 1 of 2");
  });
});
