/**
 * The Inbox's watch over a coordinator's threads (inbox-coordinator-watch.ts), over a real record file in a temp data
 * dir, with the threads, run lines, clock and timers given by the test (never real time, never an agent). What
 * regresses if one fails: a coordinator woken twice for one change, or once per thread instead of once for changes that
 * came together; woken while the person has stopped its agent, or for a thread it let go of; an event told again after
 * an Inbox restart, or one lost across it; the three quiet hours not told, or told again; a timer that runs with
 * nothing to watch; a recap missing from its chat, or one in another thread.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAgent, InboxListRow, InboxRun, InboxThread } from "@plannotator/core/inbox-types";
import { isInboxNote } from "@plannotator/core/inbox-types";
import type { CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { COORDINATOR_WATCH_NOTICE } from "@plannotator/shared/inbox/coordinator-watch-words";
import { coordinatorWakeOf } from "@plannotator/shared/inbox/coordinator-words";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { createInboxCoordinators } from "./inbox-coordinators";
import { COORDINATOR_WATCH_GAP_MS, COORDINATOR_WATCH_MS, COORDINATOR_WATCH_SETTLE_MS, createCoordinatorWatch } from "./inbox-coordinator-watch";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-04T09:00:00Z");
const MIN = 60_000;
const H = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();

/** One thread as the test sets it: who wrote last and when, an open question, its agent, its run line. */
interface Shape {
  last: { by: "agent" | "person"; id: string; at: number };
  asks?: { since: number };
  agent: "idle" | "working" | "gone";
  run?: InboxRun["state"];
}

function world(dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-watch-"))) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const state = { on: true, now: T0, chatRun: null as InboxRun["state"] | null, saidAt: null as number | null, shapes: new Map<string, Shape>() };
  const notes: { to: string; body: string }[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const coordinators = createInboxCoordinators(dir);
  const runOf = (s: InboxRun["state"]) => ({ state: s, launch_id: "lch_1", agent: "codex", project: "ledger", folder: "/x", since: iso(T0), again: false, stopped_by_person: true, cause: s === "failed" ? "codex is not signed in" : null, untrusted: false, attach_command: null }) as InboxRun;
  const threadIn = (entry: CoordinatorThreadIn["entry"]): CoordinatorThreadIn => {
    const s = state.shapes.get(entry.thread_id)!;
    const author = s.last.by === "agent" ? { kind: "agent", host: "codex", session: `ses_${entry.thread_id}`, name: "Codex" } : { kind: "person" };
    const messages = [
      {
        id: s.last.id,
        thread_id: entry.thread_id,
        seq: 1,
        author,
        body: "…",
        created_at: iso(s.last.at),
        ...(s.asks ? { questions: [{ message_id: s.last.id, key: "q1", kind: "single", prompt: "Retry on 429?", state: "open", answer: null, revision: 0, sent_revision: 0, picked_at: null, sent_reply_id: null, superseded_by: null }] } : {}),
      },
    ];
    const thread = { thread_id: entry.thread_id, project: { name: "fern-api" }, subject: null, thread_name: `Thread ${entry.thread_id}`, messages } as unknown as InboxThread;
    const row = {
      thread_id: entry.thread_id,
      project: { id: "prj_f", name: "fern-api" },
      thread_name: `Thread ${entry.thread_id}`,
      subject: null,
      created_at: iso(T0 - 10 * H),
      last_at: iso(s.last.at),
      last_agent_at: s.last.by === "agent" ? iso(s.last.at) : null,
      section: "quiet",
      waiting_since: s.asks ? iso(s.asks.since) : null,
      questions: { open: s.asks ? 1 : 0, picked: 0, stopped: false, holds_up: [], prompt: s.asks ? "Retry on 429?" : null, actions: 0 },
      sent: null,
      session_ended: false,
      unseen: 0,
    } as unknown as InboxListRow;
    const agent = s.agent === "gone" ? null : ({ id: `agt_${entry.thread_id}`, session: `ses_${entry.thread_id}`, host: "codex", state: s.agent, live: true, waiting: 0, started_at: iso(T0 - 10 * H), last_seen_at: iso(state.now), project: null } as unknown as InboxAgent);
    return { entry, thread, row, owner: { host: "codex", session: `ses_${entry.thread_id}` }, agent, agentHere: true, steps: null, stopped: s.run === "stopped" };
  };
  const make = () =>
    createCoordinatorWatch({
      on: () => state.on,
      coordinators,
      threads: (c) => c.managed.filter(isLiveEntry).map(threadIn),
      run: (id) => (id === "msg_chat" ? (state.chatRun ? runOf(state.chatRun) : null) : state.shapes.get(id)?.run ? runOf(state.shapes.get(id)!.run!) : null),
      owner: (id) => (id === "msg_chat" ? { host: "claude-code", session: "ses_coord" } : null),
      lastSaid: () => (state.saidAt === null ? null : iso(state.saidAt)),
      note: (_c, to, body) => (notes.push({ to: to.session, body }), true),
      now: () => state.now,
      setTimer: (fn, ms) => {
        const timer = { fn, ms, live: true };
        timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => void ((handle as { live: boolean }).live = false),
    });
  return { dir, state, notes, timers, coordinators, make };
}

/** A coordinator over `threads`, all started at T0 and working. */
function setup(threads: string[] = ["msg_fern", "msg_quill"], how: "started" | "adopted" = "started", asking: string[] = []) {
  const w = world();
  const c = w.coordinators.make({ thread_id: "msg_chat", name: "Release desk" }, new Date(T0 - H));
  for (const id of threads) {
    w.coordinators.add(c.id, { thread_id: id, how, from_message_id: null }, new Date(T0));
    w.state.shapes.set(id, asking.includes(id) ? { last: { by: "agent", id: `${id}_q0`, at: T0 }, asks: { since: T0 }, agent: "idle" } : { last: { by: "person", id: `${id}_root`, at: T0 }, agent: "working" });
  }
  const watch = w.make();
  // Its first look, soon after it starts: nothing to tell yet.
  for (const timer of w.timers.filter((t) => t.live && t.ms === COORDINATOR_WATCH_SETTLE_MS)) fire(timer);
  return { ...w, id: c.id, watch };
}
function fire(timer: { fn: () => void; live: boolean }) {
  timer.live = false;
  timer.fn();
}
const finish = (w: ReturnType<typeof setup>, id: string, msg: string) => w.state.shapes.set(id, { last: { by: "agent", id: msg, at: w.state.now }, agent: "idle" });
const ask = (w: ReturnType<typeof setup>, id: string, msg: string) => w.state.shapes.set(id, { last: { by: "agent", id: msg, at: w.state.now }, asks: { since: w.state.now }, agent: "idle" });

describe("each change wakes the coordinator once", () => {
  test("a question for the person, then the same state again: one note; a new question: a note again", () => {
    const w = setup();
    expect(w.watch.check()).toBe(0);
    ask(w, "msg_fern", "msg_q1");
    expect(w.watch.check()).toBe(1);
    expect(w.notes[0]!.to).toBe("ses_coord");
    expect(w.notes[0]!.body).toContain("msg_fern");
    expect(w.notes[0]!.body).toContain("Retry on 429?");
    expect(w.notes[0]!.body).not.toContain("msg_quill");
    w.state.now += 5 * MIN;
    expect(w.watch.check()).toBe(0);
    // Answered, and its agent asks again: a new question.
    ask(w, "msg_fern", "msg_q2");
    expect(w.watch.check()).toBe(1);
    expect(w.notes).toHaveLength(2);
  });

  test("its agent failed; its agent finished: each told, once", () => {
    const w = setup();
    w.state.shapes.set("msg_fern", { last: { by: "person", id: "msg_fern_root", at: T0 }, agent: "gone", run: "failed" });
    expect(w.watch.check()).toBe(1);
    expect(w.notes[0]!.body).toContain("codex is not signed in");
    w.state.now += 2 * MIN;
    finish(w, "msg_quill", "msg_done");
    expect(w.watch.check()).toBe(1);
    expect(w.notes[1]!.body).toContain("msg_quill");
    expect(w.notes[1]!.body).not.toContain("msg_fern");
    w.state.now += 2 * MIN;
    expect(w.watch.check()).toBe(0);
  });

  test("changes that come together are one note naming each thread", () => {
    const w = setup();
    ask(w, "msg_fern", "msg_q1");
    finish(w, "msg_quill", "msg_done");
    expect(w.watch.check()).toBe(1);
    expect(w.notes[0]!.body).toContain("msg_fern");
    expect(w.notes[0]!.body).toContain("msg_quill");
  });

  test("at most one note a minute: a change soon after waits for the next note, which a timer brings", () => {
    const w = setup();
    ask(w, "msg_fern", "msg_q1");
    expect(w.watch.check()).toBe(1);
    w.state.now += 10_000;
    finish(w, "msg_quill", "msg_done");
    const before = w.timers.length;
    expect(w.watch.check()).toBe(0);
    const later = w.timers.slice(before).find((t) => t.live)!;
    expect(later.ms).toBe(COORDINATOR_WATCH_GAP_MS - 10_000);
    w.state.now += later.ms;
    later.fn();
    expect(w.notes).toHaveLength(2);
    expect(w.notes[1]!.body).toContain("msg_quill");
  });
});

describe("when it stays quiet", () => {
  test("nothing while the person has stopped the coordinator's own agent; the news comes once they start it again", () => {
    const w = setup();
    w.state.chatRun = "stopped";
    ask(w, "msg_fern", "msg_q1");
    expect(w.watch.check()).toBe(0);
    expect(w.coordinators.get(w.id)!.managed.find((m) => m.thread_id === "msg_fern")!.told ?? null).toBeNull();
    w.state.chatRun = null;
    w.state.now += 30 * MIN;
    expect(w.watch.check()).toBe(1);
    expect(w.notes[0]!.body).toContain("msg_fern");
  });

  test("nothing for a thread it let go of or marked done, once it has ended, or while the switch is off", () => {
    const w = setup(["msg_fern", "msg_quill", "msg_harbor"]);
    w.coordinators.release(w.id, "msg_fern");
    w.coordinators.done(w.id, "msg_quill");
    ask(w, "msg_fern", "msg_q1");
    finish(w, "msg_quill", "msg_done");
    expect(w.watch.check()).toBe(0);
    w.state.on = false;
    finish(w, "msg_harbor", "msg_h");
    expect(w.watch.check()).toBe(0);
    w.state.on = true;
    w.coordinators.end(w.id);
    expect(w.watch.check()).toBe(0);
    expect(w.notes).toEqual([]);
  });

  test("a thread it adopted is read silently first: only what changes after is told", () => {
    // Already asking the person when it was taken on: its first look (in setup) tells nothing.
    const w = setup(["msg_harbor"], "adopted", ["msg_harbor"]);
    expect(w.notes).toEqual([]);
    expect(w.coordinators.get(w.id)!.managed[0]!.told).toMatchObject({ state: "needs_person" });
    expect(w.watch.check()).toBe(0);
    w.state.now += 5 * MIN;
    finish(w, "msg_harbor", "msg_done");
    expect(w.watch.check()).toBe(1);
  });
});

describe("three quiet hours", () => {
  test("a working thread that has not moved for three hours is told once, on the given clock", () => {
    const w = setup(["msg_ledger"]);
    w.state.now = T0 + 3 * H - MIN;
    expect(w.watch.check()).toBe(0);
    w.state.now = T0 + 3 * H;
    expect(w.watch.check()).toBe(1);
    expect(w.notes[0]!.body).toContain("msg_ledger");
    w.state.now = T0 + 5 * H;
    expect(w.watch.check()).toBe(0);
    // It moves, then stops moving again: told again three hours later.
    w.state.shapes.set("msg_ledger", { last: { by: "agent", id: "msg_progress", at: w.state.now }, agent: "working" });
    expect(w.watch.check()).toBe(0);
    w.state.now += 3 * H;
    expect(w.watch.check()).toBe(1);
  });
});

describe("an Inbox restart", () => {
  test("what was told is not told again; what was not told yet is told after", () => {
    const w = setup();
    ask(w, "msg_fern", "msg_q1");
    expect(w.watch.check()).toBe(1);
    // Not told yet: the coordinator's agent is stopped while msg_quill finishes.
    w.state.chatRun = "stopped";
    w.state.now += 5 * MIN;
    finish(w, "msg_quill", "msg_done");
    expect(w.watch.check()).toBe(0);
    w.watch.close();

    // A new Inbox over the same data dir, the coordinator's agent running again.
    const again = world(w.dir);
    again.state.now = w.state.now + 10 * MIN;
    again.state.shapes = w.state.shapes;
    const watch = again.make();
    // It looks soon after it starts, by itself.
    const startup = again.timers.find((t) => t.live && t.ms === COORDINATOR_WATCH_SETTLE_MS)!;
    startup.fn();
    expect(again.notes).toHaveLength(1);
    expect(again.notes[0]!.body).toContain("msg_quill");
    expect(again.notes[0]!.body).not.toContain("msg_fern");
    again.state.now += 5 * MIN;
    expect(watch.check()).toBe(0);
  });
});

describe("its timer", () => {
  test("runs only while a coordinator holds a thread live", () => {
    const w = world();
    const watch = w.make();
    const ticks = () => w.timers.filter((t) => t.live && t.ms === COORDINATOR_WATCH_MS);
    expect(ticks()).toHaveLength(0);
    const c = w.coordinators.make({ thread_id: "msg_chat", name: null });
    expect(ticks()).toHaveLength(0);
    w.state.shapes.set("msg_fern", { last: { by: "person", id: "r", at: T0 }, agent: "working" });
    w.coordinators.add(c.id, { thread_id: "msg_fern", how: "started", from_message_id: null }, new Date(T0));
    expect(ticks()).toHaveLength(1);
    // A store change asks for one look, however many come together.
    watch.changed();
    watch.changed();
    expect(w.timers.filter((t) => t.live && t.ms === COORDINATOR_WATCH_SETTLE_MS)).toHaveLength(1);
    w.coordinators.release(c.id, "msg_fern");
    expect(ticks()).toHaveLength(0);
    watch.close();
  });
});

describe("the recap and the note's wake", () => {
  test("a coordinator's chat gets its threads counted and the ones that moved since its last message; any other thread none", () => {
    const w = setup();
    w.state.saidAt = T0 + 30 * MIN;
    w.state.now = T0 + H;
    ask(w, "msg_fern", "msg_q1");
    const recap = w.watch.recap("msg_chat")!;
    expect(recap).toContain("1 needs the person");
    expect(recap).toContain("2 of 4");
    expect(recap).toContain("msg_fern");
    // msg_quill has not moved since T0, before its last message.
    expect(recap).not.toContain("msg_quill");
    expect(w.watch.recap("msg_fern")).toBeNull();
    w.state.on = false;
    expect(w.watch.recap("msg_chat")).toBeNull();
  });

  test("the note wakes the coordinator's agent as a notice, and is an Inbox note, never the person's words", () => {
    const note = { author: { kind: "person" }, coordinator_note: { coordinator: "coo_x", name: "Release desk", host: "claude-code", kind: "watch" as const } };
    expect(coordinatorWakeOf(note, "Needs the person: …", "Claude Code")).toEqual({ moved: true, notice: COORDINATOR_WATCH_NOTICE, body: "Needs the person: …" });
    expect(isInboxNote(note)).toBe(true);
  });
});
