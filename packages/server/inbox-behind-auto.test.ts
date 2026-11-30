/**
 * "Nudge on its own": the switch, its clock, and the schedule (after 2 hours, 8 hours and a day; then it waits for the
 * person), all through Fallen behind's one nudge path. A stand-in store and a hand-turned clock; no Inbox runs and no
 * timer sleeps.
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow, InboxMessage, InboxSteps } from "@plannotator/core/inbox-types";
import { behindNudgeText } from "@plannotator/shared/inbox/behind";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createInboxBehind } from "./inbox-behind";
import { BEHIND_AUTO_TICK_MS, createBehindAuto, type BehindAutoTimers } from "./inbox-behind-auto";

const H = 3_600_000;
const T0 = Date.parse("2026-11-30T12:00:00Z");
const id = (n: number) => `msg_01JZ${String(n).padStart(22, "0")}`;

function row(n: number, over: Partial<InboxListRow> = {}): InboxListRow {
  const at = new Date(T0 - 100 * H).toISOString();
  return {
    thread_id: id(n),
    subject: `Thread ${n}`,
    thread_name: null,
    created_at: new Date(T0 - 200 * H).toISOString(),
    last_at: at,
    last_agent_at: at,
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: 0, holds_up: [], prompt: null },
    section: "quiet",
    ...over,
  } as unknown as InboxListRow;
}

/** An unfinished checklist, last changed 100 hours before T0: listed, its agent idle. */
const steps = (thread: string): InboxSteps =>
  ({
    id: `stp_${thread}`,
    project_id: "prj_x",
    thread_id: thread,
    agent: { kind: "agent", host: "pi", session: `s-${thread}` },
    updated_at: new Date(T0 - 100 * H).toISOString(),
    steps: [
      { step: "One", status: "done", note: null, at: null },
      { step: "Two", status: "todo", note: null, at: null },
    ],
  }) as unknown as InboxSteps;

/** A world whose clock the test turns. `notes` is the record and outlives a "restart" (a new `behind` over it). */
function world(rows: InboxListRow[], opts: { ended?: Set<string>; session?: (thread: string) => string; notes?: InboxMessage[] } = {}) {
  const clock = { now: T0 };
  const notes: InboxMessage[] = opts.notes ?? [];
  const sends: { to: string; thread: string; key: string; body: string; run: string }[] = [];
  const sessionOf = opts.session ?? ((thread: string) => `s-${thread}`);
  const make = () =>
    createInboxBehind({
      store: {
        allSteps: () => rows.map((r) => steps(r.thread_id)),
        allThreadPulls: () => [],
        tidyNotes: () => notes,
        threadOwner: (thread: string) => ({ host: "pi", session: sessionOf(thread) }),
        sendTidy: (input) => {
          const note = { id: `msg_note${notes.length}`, thread_id: input.threadIds[0]!, body: input.body, to: input.to, idempotency_key: input.idempotency_key, created_at: new Date(clock.now).toISOString(), tidy: { id: input.run, wake: true } } as unknown as InboxMessage;
          notes.push(note);
          sends.push({ to: input.to.session, thread: input.threadIds[0]!, key: input.idempotency_key, body: input.body, run: input.run });
          return { notes: [note], replayed: false };
        },
      },
      rows: () => rows,
      stepsWaiting: () => false,
      stepsOn: () => true,
      pullLive: () => undefined,
      isSessionLive: () => true,
      busy: () => false,
      idleSince: () => null,
      reachFor: () => (session) => (opts.ended?.has(session) ? null : "wakes"),
      resumes: () => true,
      serverSession: "srv",
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status = 200) => Response.json(body, { status }),
      now: () => clock.now,
      auto: () => true,
    });
  let behind = make();
  return {
    clock,
    notes,
    sends,
    get behind() {
      return behind;
    },
    restart: () => {
      behind = make();
    },
    tick: () => behind.autoNudge(false, `auto-tick-${clock.now}`),
  };
}

/** A clock the test fires by hand. */
function handTimers() {
  const live = new Map<number, () => void>();
  let next = 0;
  const timers: BehindAutoTimers = {
    set: (run, ms) => {
      expect(ms).toBe(BEHIND_AUTO_TICK_MS);
      live.set(++next, run);
      return next;
    },
    clear: (handle) => void live.delete(handle as number),
  };
  return { timers, live, fire: () => [...live.values()].forEach((run) => run()) };
}

describe("the schedule", () => {
  test("a thread is nudged when listed, then 8 hours later, then a day after that, and then it waits for the person", () => {
    const w = world([row(1)]);
    const at = (hours: number) => {
      w.clock.now = T0 + hours * H;
      return w.tick().nudged.length;
    };
    expect(at(0)).toBe(1);
    expect(at(1)).toBe(0);
    expect(at(7.9)).toBe(0);
    expect(at(8)).toBe(1);
    expect(at(8 + 23.9)).toBe(0);
    expect(at(8 + 24)).toBe(1);
    // Three with no change: the fourth never goes on its own, and the row says so.
    expect(at(8 + 24 + 200)).toBe(0);
    expect(w.notes).toHaveLength(3);
    expect(w.behind.answer().rows[0]!.action).toBe("stuck");
    // The person's own press still nudges it.
    expect(w.behind.nudge({ threads: [id(1)], idempotency_key: "press-1" }).nudged).toEqual([id(1)]);
  });

  test("an agent that only answers a nudge is left alone for 2 hours, and its next nudge still waits for its 8 hours", () => {
    const rows = [row(1)];
    const w = world(rows);
    w.tick();
    w.clock.now = T0 + 3 * H;
    // The agent wrote an hour ago: on the never-list for 2 hours. The checklist did not move, so its nudges still count
    // from the checklist's last change: the second goes 8 hours after the first, no sooner.
    rows[0] = row(1, { last_agent_at: new Date(T0 + 2 * H).toISOString() });
    expect(w.tick().nudged).toEqual([]);
    w.clock.now = T0 + 8 * H;
    expect(w.tick().nudged).toEqual([id(1)]);
  });
});

describe("what it never touches", () => {
  test("the never-list: snoozed, a question for the person, a thread in Waiting", () => {
    const rows = [
      row(1, { snoozed: { until: new Date(T0 + 24 * H).toISOString(), at: new Date(T0 - H).toISOString() } } as never),
      row(2, { questions: { open: 1, picked: 0, stopped: 0, holds_up: [], prompt: "Ship it?" } } as never),
      row(3, { section: "waiting" }),
    ];
    const w = world(rows);
    expect(w.behind.autoNudge(true, "auto-on").nudged).toEqual([]);
    expect(w.tick().nudged).toEqual([]);
    expect(w.notes).toEqual([]);
  });

  test("an ended session is never nudged nor started again, not when it turns on and not on any tick", () => {
    const w = world([row(1), row(2)], { ended: new Set([`s-${id(1)}`]) });
    expect(w.behind.answer().rows.find((r) => r.id === id(1))!.action).toBe("resume");
    expect(w.behind.autoNudge(true, "auto-on").nudged).toEqual([id(2)]);
    for (const hours of [1, 9, 40, 400]) {
      w.clock.now = T0 + hours * H;
      w.tick();
    }
    expect(w.sends.some((s) => s.thread === id(1))).toBe(false);
    // Only the person's Resume reaches it.
    expect(w.behind.nudge({ threads: [id(1)], idempotency_key: "resume-1", resume: true }).nudged).toEqual([id(1)]);
  });

  test("one note per agent: two threads of one session go on two ticks", () => {
    const w = world([row(1), row(2)], { session: () => "s-shared" });
    expect(w.tick().nudged).toHaveLength(1);
    w.clock.now = T0 + BEHIND_AUTO_TICK_MS;
    expect(w.tick().nudged).toHaveLength(1);
    expect(new Set(w.sends.map((s) => s.thread))).toEqual(new Set([id(1), id(2)]));
  });
});

describe("one path with a press", () => {
  test("a nudge on its own is the note a press sends, and a press counts in the schedule", () => {
    const w = world([row(1), row(2)]);
    // Pressed now: the clock's tick an hour later leaves it, and sends the other.
    expect(w.behind.nudge({ threads: [id(1)], idempotency_key: "press" }).nudged).toEqual([id(1)]);
    w.clock.now = T0 + H;
    expect(w.tick().nudged).toEqual([id(2)]);
    const [pressed, auto] = w.sends;
    expect(auto!.run.slice(0, 4)).toBe(pressed!.run.slice(0, 4));
    expect(auto!.body).toBe(behindNudgeText(w.behind.answer().rows.find((r) => r.id === id(2))!.reason));
    expect(w.behind.answer().rows.map((r) => [r.id, r.action, r.nudged])).toEqual([
      [id(1), "nudged", 1],
      [id(2), "nudged", 1],
    ]);
    // The press's 8 hours run from the press.
    w.clock.now = T0 + 8 * H;
    expect(w.tick().nudged).toEqual([id(1)]);
  });

  test("turning it on nudges what Nudge all would press, and nothing a press could not", () => {
    const w = world([row(1), row(2), row(3)]);
    w.behind.nudge({ threads: [id(3)], idempotency_key: "press" });
    expect(w.behind.autoNudge(true, "auto-on").nudged.sort()).toEqual([id(1), id(2)]);
    // On: only what still needs the person counts.
    expect(w.behind.answer()).toMatchObject({ auto: true, count: 0 });
  });
});

describe("restart and sleep", () => {
  test("a restart sends nothing twice: the notes are the record", () => {
    const w = world([row(1)]);
    expect(w.tick().nudged).toEqual([id(1)]);
    w.restart();
    w.clock.now = T0 + H;
    expect(w.tick().nudged).toEqual([]);
    w.clock.now = T0 + 8 * H;
    w.restart();
    expect(w.tick().nudged).toEqual([id(1)]);
    expect(w.notes).toHaveLength(2);
  });

  test("a computer that slept for days sends each thread one catch-up nudge, not a burst", () => {
    const w = world([row(1), row(2)]);
    w.tick();
    w.clock.now = T0 + 5 * 24 * H;
    expect(w.tick().nudged.sort()).toEqual([id(1), id(2)]);
    expect(w.tick().nudged).toEqual([]);
    w.clock.now += BEHIND_AUTO_TICK_MS;
    expect(w.tick().nudged).toEqual([]);
    expect(w.notes).toHaveLength(4);
  });
});

describe("the switch and its clock", () => {
  function setup(start: boolean, opts: { saves?: boolean; timers?: BehindAutoTimers | null; reviewOnly?: { on: boolean } } = {}) {
    let saved: boolean | undefined = start;
    const passes: boolean[] = [];
    const hand = handTimers();
    const auto = createBehindAuto({
      saved: () => saved,
      save: (on) => {
        if (opts.saves !== false) saved = on;
      },
      nudge: (all) => void passes.push(all),
      ...(opts.reviewOnly ? { paused: () => opts.reviewOnly!.on } : {}),
      timers: opts.timers === undefined ? hand.timers : opts.timers,
    });
    return { auto, passes, hand };
  }

  test("code review only: on at start, turned on or ticking, nothing is nudged; back to the full Inbox, the next tick nudges", () => {
    const reviewOnly = { on: true };
    const started = setup(true, { reviewOnly });
    started.auto.sync();
    started.hand.fire();
    expect(started.passes).toEqual([]);
    const flipped = setup(false, { reviewOnly });
    flipped.auto.answer({ behind_nudge: { on: true } });
    flipped.hand.fire();
    expect(flipped.passes).toEqual([]);
    reviewOnly.on = false;
    started.hand.fire();
    expect(started.passes).toEqual([false]);
  });

  test("off (the default): no clock, nothing sends", () => {
    const { auto, passes, hand } = setup(false);
    auto.sync();
    hand.fire();
    expect(hand.live.size).toBe(0);
    expect(passes).toEqual([]);
    expect(auto.wire()).toEqual({ behind_nudge: { on: false } });
  });

  test("turning it on saves, nudges at once and starts the clock; off stops it", () => {
    const { auto, passes, hand } = setup(false);
    expect(auto.answer({ behind_nudge: { on: true } })).toEqual({ behind_nudge: { on: true } });
    expect(passes).toEqual([true, false]);
    expect(hand.live.size).toBe(1);
    hand.fire();
    expect(passes).toEqual([true, false, false]);
    expect(auto.answer({ behind_nudge: { on: false } })).toEqual({ behind_nudge: { on: false } });
    expect(hand.live.size).toBe(0);
    hand.fire();
    expect(passes).toHaveLength(3);
  });

  test("a save that does not stick throws and changes nothing", () => {
    const { auto, passes, hand } = setup(false, { saves: false });
    expect(() => auto.answer({ behind_nudge: { on: true } })).toThrow(InboxError);
    expect(passes).toEqual([]);
    expect(hand.live.size).toBe(0);
    expect(() => auto.check({ behind_nudge: { on: "yes" } })).toThrow(InboxError);
  });

  test("on at start: one check now, then the clock; with no clock (a test, the sandbox) nothing runs", () => {
    const on = setup(true);
    on.auto.sync();
    expect(on.passes).toEqual([false]);
    expect(on.hand.live.size).toBe(1);
    const sandbox = setup(true, { timers: null });
    sandbox.auto.sync();
    expect(sandbox.passes).toEqual([]);
  });
});
