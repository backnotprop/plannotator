/**
 * Which thread an orchestrator's subagent is on (inbox-subagent-place.ts): the ten cases of the study, one session that
 * writes in three threads. "today" is where the old rule put each (the thread written last when it was first heard of):
 * seven of them wrong. A subagent is shown where it should be, or nowhere; never in a wrong thread.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxSubagents } from "./inbox-subagents";

const undo: (() => unknown)[] = [];
afterEach(() => {
  for (const one of undo.splice(0).reverse()) one();
});

const A = "msg_01MA2K4QKNS95YFMDKKV1C8TQF";
const B = "msg_01MA2K4QKZ3TM792G1QEQHQT4M";
const C = "msg_01MA2K4QM7H8MWCTDR87SBAKX4";
const NAME: Record<string, string> = { [A]: "A", [B]: "B", [C]: "C" };

function orchestrator(file?: string) {
  const w = { now: 1_000, turn: null as { since: number; thread: string | null } | null, last: null as string | null, crew: [] as { id: string; name: string; state: string; threads?: string[] }[], today: new Map<string, string | null>() };
  const make = () => {
    const made = createInboxSubagents({
      on: () => true,
      threadOf: () => w.last,
      turn: () => w.turn,
      open: () => [A, B, C],
      threadOfId: (id) => (NAME[id] ? id : null),
      isLive: () => true,
      now: () => w.now,
      frameMs: 1,
      ...(file ? { file } : {}),
    });
    undo.push(() => made.close());
    return made;
  };
  let subs = make();
  const o = {
    turn(thread: string | null = null) {
      w.turn = { since: ++w.now, thread };
    },
    end() {
      w.turn = null;
      w.now++;
      subs.take("ses", { steps: [] });
    },
    write(thread: string, by: string | null = null) {
      w.now++;
      if (!by) w.last = thread;
      subs.wrote("ses", thread, by);
    },
    start(...ids: string[]) {
      for (const id of ids) {
        w.today.set(id, w.last);
        w.crew.push({ id, name: `Job ${id}`, state: "working" });
      }
      w.now++;
      subs.take("ses", { agents: w.crew });
    },
    /** Started with the ids its prompt named (a newer plugin). */
    startNamed(id: string, ...threads: string[]) {
      w.today.set(id, w.last);
      w.crew.push({ id, name: `Job ${id}`, state: "working", threads });
      subs.take("ses", { agents: w.crew });
    },
    where(id: string): string {
      const at = [A, B, C].filter((thread) => subs.read(thread, null, true).subagents.some((one) => one.id === id));
      return at.map((thread) => NAME[thread]).join(",") || "nothing";
    },
    today: (id: string) => NAME[w.today.get(id) ?? ""] ?? "nothing",
    restart() {
      subs.close();
      subs = make();
      // A new Inbox hears the turn that goes on as one that began when it first heard of it.
      if (w.turn) w.turn = { ...w.turn, since: ++w.now };
    },
  };
  o.write(A);
  o.write(B);
  o.write(C);
  return o;
}

/** The study's timeline, case by case: each its own turn. */
function study(o: ReturnType<typeof orchestrator>) {
  o.turn(A); o.start("a1"); o.write(A); o.end(); // a person's reply in A begins the turn; it starts one before it writes
  o.turn(); o.write(A); o.start("a2"); o.end(); // writes in A, then starts one for A
  o.turn(B); o.start("a3", "a4", "a5"); o.write(B); o.end(); // three at once, one for each thread
  o.turn(A); o.write(A); o.start("a6"); o.write(B); o.end(); // the coordinator's case: answers in A, starts one for B
  o.turn(); o.start("a7"); o.end(); // typed in its terminal, no message: one for C
  o.turn(); o.start("a8"); o.end(); // work of no thread
  o.turn(); o.start("a9"); o.write(C, "a9"); o.end(); // started for C, writes its own message there
  o.turn(); o.write(C); o.start("a10"); o.end(); // writes in C, then starts one for C
}

const CASES: [id: string, should: string, today: string, now: string][] = [
  ["a1", "A", "C", "A"],
  ["a2", "A", "A", "A"],
  ["a3", "A", "A", "nothing"],
  ["a4", "B", "A", "nothing"],
  ["a5", "C", "A", "nothing"],
  ["a6", "B", "A", "nothing"],
  ["a7", "C", "B", "nothing"],
  ["a8", "nothing", "B", "nothing"],
  ["a9", "C", "B", "C"],
  ["a10", "C", "C", "C"],
];

test("the study's ten cases: right or nothing, never wrong, where the old rule was wrong in seven", () => {
  const o = orchestrator();
  study(o);
  expect(CASES.map(([id]) => [id, o.where(id)])).toEqual(CASES.map(([id, , , now]) => [id, now]));
  expect(CASES.map(([id]) => [id, o.today(id)])).toEqual(CASES.map(([id, , today]) => [id, today]));
  const wrongToday = CASES.filter(([id, should]) => o.today(id) !== should).map(([id]) => id);
  expect(wrongToday).toEqual(["a1", "a4", "a5", "a6", "a7", "a8", "a9"]);
  expect(CASES.filter(([id, should]) => o.where(id) !== "nothing" && o.where(id) !== should)).toEqual([]);
});

test("with the thread id in each prompt, all ten are right, and a prompt naming two threads places nothing by itself", () => {
  const o = orchestrator();
  for (const [id, should] of CASES) {
    o.turn(A);
    if (should === "nothing") o.start(id);
    else o.startNamed(id, { A, B, C }[should as "A" | "B" | "C"]);
    o.write(B);
    o.end();
  }
  expect(CASES.map(([id]) => [id, o.where(id)])).toEqual(CASES.map(([id, should]) => [id, should]));
  o.turn(); o.startNamed("two", A, C); o.write(A); o.write(C); o.end();
  expect(o.where("two")).toBe("nothing");
});

test("nowhere while its turn goes on; a sure place stays; later sure evidence moves a likely one and places an unplaced one", () => {
  const o = orchestrator();
  o.turn(); o.write(A); o.start("likely");
  expect(o.where("likely")).toBe("nothing");
  o.end();
  expect(o.where("likely")).toBe("A");
  o.turn(); o.start("sure"); o.write(C, "sure"); o.end();
  o.turn(B); o.start("x", "y"); o.end();
  expect([o.where("x"), o.where("y")]).toEqual(["nothing", "nothing"]);
  // Long-running: the session writes everywhere later; the sure one stays put.
  for (const thread of [A, B, C]) { o.turn(); o.write(thread); o.end(); }
  expect(o.where("sure")).toBe("C");
  o.write(A, "sure");
  expect(o.where("sure")).toBe("C");
  // Its own message is sure evidence that comes later.
  o.write(B, "likely");
  o.write(C, "x");
  expect([o.where("likely"), o.where("x"), o.where("y")]).toEqual(["B", "C", "nothing"]);
});

test("an Inbox restarted in the middle of a turn keeps that turn's evidence and decides at its end", () => {
  const file = join(mkdtempSync(join(tmpdir(), "inbox-subagent-place-")), "inbox", "subagents.json");
  const o = orchestrator(file);
  o.turn(); o.start("held"); o.write(B, "held"); o.end();
  o.turn(); o.write(A); o.start("kept");
  o.restart();
  o.end();
  o.turn(A); o.write(A); o.start("cut");
  o.restart();
  o.write(B);
  o.end();
  expect([o.where("held"), o.where("kept"), o.where("cut")]).toEqual(["B", "A", "nothing"]);
  o.restart();
  expect([o.where("held"), o.where("kept"), o.where("cut")]).toEqual(["B", "A", "nothing"]);
});

test("switched off: still placed and shown, but none can be written to or stopped", () => {
  const subs = createInboxSubagents({ on: () => false, threadOf: () => B, turn: () => null, open: () => [A, B], threadOfId: (id) => id, isLive: () => true });
  undo.push(() => subs.close());
  subs.polled("ses", true);
  subs.take("ses", { agents: [{ id: "a1", name: "Job", state: "working", threads: [A] }] });
  expect(subs.read(A)).toMatchObject({ subagents: [{ name: "Job" }], placed: true });
  expect(subs.read(B).subagents).toEqual([]);
  expect(subs.read(A).subagents[0]!.can).toBeUndefined();
  expect(subs.stop(A, "ses.a1")).toBe(false);
  expect(subs.ordersFor("ses")).toEqual([]);
});
