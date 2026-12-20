import { describe, expect, test } from "bun:test";
import { INBOX_RUN_DIFF_MAX, INBOX_RUN_OUTPUT_MAX, INBOX_RUN_STEPS_KEPT, INBOX_RUN_TURN_DETAIL_MAX, readInboxRunSteps, type InboxRunSteps } from "@plannotator/core/inbox-run-steps";
import { createRunSteps, wordsDetail } from "./inbox-run-steps";

function clock() {
  let at = 1_000;
  return { now: () => at, tick: (ms: number) => void (at += ms) };
}

const labels = (s: InboxRunSteps | null) => s?.steps.map((step) => step.label) ?? [];

describe("a launch's steps", () => {
  test("every sign of the agent moves heard_at (the window's clock reads the Inbox's time from it)", () => {
    const c = clock();
    const steps = createRunSteps({ now: c.now, frameMs: 0 });
    steps.turnStart("L");
    steps.words("L", "Thinking", "Hm");
    c.tick(3 * 60_000);
    steps.words("L", "Thinking", " then.");
    expect(steps.read("L")!.heard_at).toBe(c.now());
    c.tick(1_000);
    steps.begin("L", { key: "t", label: "Ran bun test" });
    expect(steps.read("L")!.heard_at).toBe(c.now());
    c.tick(10 * 60_000);
    steps.finish("L", "t");
    expect(steps.read("L")!.heard_at).toBe(c.now());
  });

  test("every change is heard later than the last, within one millisecond too: of two snapshots the newer is known", () => {
    const steps = createRunSteps({ now: clock().now, frameMs: 0 });
    steps.turnStart("L");
    steps.begin("L", { key: "t", label: "Ran bun test" });
    const before = steps.read("L")!;
    steps.finish("L", "t", { failed: true });
    expect(steps.read("L")!.heard_at).toBeGreaterThan(before.heard_at);
  });

  test("a step ends when the next begins; the count keeps climbing past what is kept", () => {
    const c = clock();
    const steps = createRunSteps({ now: c.now, frameMs: 0 });
    steps.turnStart("L");
    for (let i = 1; i <= INBOX_RUN_STEPS_KEPT + 5; i++) {
      steps.begin("L", { label: `Read f${i}.ts` });
      c.tick(10);
    }
    const read = steps.read("L")!;
    expect(read.count).toBe(INBOX_RUN_STEPS_KEPT + 5);
    expect(read.steps).toHaveLength(INBOX_RUN_STEPS_KEPT);
    expect(read.steps[0]!.label).toBe("Read f6.ts");
    expect(read.steps.at(-2)!.end).toBeDefined();
    expect(read.steps.at(-1)!.end).toBeUndefined();
  });

  test("tools the host names by id stay open until they finish, even while others begin", () => {
    const c = clock();
    const steps = createRunSteps({ now: c.now, frameMs: 0 });
    steps.turnStart("L");
    steps.begin("L", { key: "a", label: "Ran bun test" });
    c.tick(5);
    steps.begin("L", { key: "b", label: "Read a.ts" });
    c.tick(5);
    steps.finish("L", "b", { detail: "214 lines" });
    expect(steps.read("L")!.steps.map((s) => [s.label, s.end !== undefined])).toEqual([["Ran bun test", false], ["Read a.ts", true]]);
    steps.finish("L", "a", { detail: "3 failed", failed: true });
    const ran = steps.read("L")!.steps[0]!;
    expect(ran).toMatchObject({ detail: "3 failed", failed: true });
    expect(ran.end).toBeDefined();
    // A key it never began is ignored, and so is a second end.
    steps.finish("L", "zzz", { detail: "x" });
    steps.finish("L", "a", { detail: "again" });
    expect(steps.read("L")!.steps[0]!.detail).toBe("3 failed");
  });

  test("a stretch of thinking is one step, its detail the last whole sentence; writing after it is the next", () => {
    const steps = createRunSteps({ frameMs: 0 });
    steps.turnStart("L");
    steps.words("L", "Thinking", "The tick has to survive ");
    steps.words("L", "Thinking", "a rename. Two windows can ");
    expect(steps.read("L")!.steps).toHaveLength(1);
    expect(steps.read("L")!.steps[0]!.detail).toBe("The tick has to survive a rename.");
    steps.words("L", "Thinking", "tick at once.");
    expect(steps.read("L")!.steps[0]!.detail).toBe("Two windows can tick at once.");
    steps.words("L", "Writing", "Done: both fixed.");
    expect(labels(steps.read("L"))).toEqual(["Thinking", "Writing"]);
    expect(steps.read("L")!.steps[0]!.end).toBeDefined();
    // Thinking again after a tool is a new step.
    steps.begin("L", { label: "Read a.ts" });
    steps.words("L", "Thinking", "Hm.");
    expect(labels(steps.read("L"))).toEqual(["Thinking", "Writing", "Read a.ts", "Thinking"]);
  });

  test("the whole text so far replaces the words instead of adding to them", () => {
    const steps = createRunSteps({ frameMs: 0 });
    steps.turnStart("L");
    steps.words("L", "Thinking", "One.", true);
    steps.words("L", "Thinking", "One. Two.", true);
    expect(steps.read("L")!.steps[0]!.detail).toBe("Two.");
  });

  test("the turn's end closes every step; the next turn starts again from 1", () => {
    const c = clock();
    const steps = createRunSteps({ now: c.now, frameMs: 0 });
    steps.turnStart("L");
    steps.begin("L", { key: "a", label: "Ran bun test" });
    c.tick(100);
    steps.turnEnd("L");
    const ended = steps.read("L")!;
    expect(ended.ended_at).toBe(1_100);
    expect(ended.steps[0]!.end).toBe(1_100);
    // Late events of the ended turn start a new one rather than reopening it.
    steps.turnStart("L");
    steps.begin("L", { label: "Read b.ts" });
    expect(steps.read("L")).toMatchObject({ count: 1, steps: [{ n: 1, label: "Read b.ts" }] });
    expect(steps.read("L")!.ended_at).toBeUndefined();
  });

  test("a turn start heard twice before any step keeps the same turn", () => {
    const c = clock();
    const steps = createRunSteps({ now: c.now, frameMs: 0 });
    steps.turnStart("L");
    c.tick(50);
    steps.turnStart("L");
    expect(steps.read("L")!.turn_at).toBe(1_000);
  });

  test("labels and details are one line and bounded; an empty label adds no step", () => {
    const steps = createRunSteps({ frameMs: 0 });
    steps.turnStart("L");
    steps.begin("L", { label: "Ran\n  echo hi\u0007", detail: "x".repeat(500) });
    steps.begin("L", { label: "   " });
    const read = steps.read("L")!;
    expect(read.count).toBe(1);
    expect(read.steps[0]!.label).toBe("Ran echo hi");
    expect(read.steps[0]!.detail!.length).toBeLessThanOrEqual(160);
    expect(read.steps[0]!.detail!.endsWith("…")).toBe(true);
  });

  test("the stream hears a launch at most once per frame, and a turn's end at once", async () => {
    const steps = createRunSteps({ frameMs: 40 });
    const heard: InboxRunSteps[] = [];
    steps.subscribe((s) => heard.push(s));
    steps.turnStart("L");
    expect(heard).toHaveLength(1);
    for (let i = 0; i < 20; i++) steps.begin("L", { label: `Read f${i}.ts` });
    expect(heard).toHaveLength(1);
    await Bun.sleep(80);
    expect(heard).toHaveLength(2);
    expect(heard[1]!.count).toBe(20);
    steps.begin("L", { label: "Edited a.ts" });
    steps.turnEnd("L");
    expect(heard.at(-1)!.ended_at).toBeDefined();
    expect(heard.at(-1)!.count).toBe(21);
    await Bun.sleep(80);
    // The pending frame went out with the end: nothing older comes after it.
    expect(heard.at(-1)!.ended_at).toBeDefined();
  });

  test("a launch's steps are kept until it is forgotten (its launch deleted), and only its own go", () => {
    const steps = createRunSteps({ frameMs: 0 });
    for (const id of ["A", "B"]) {
      steps.turnStart(id);
      steps.begin(id, { label: "Read a.ts" });
    }
    steps.forget("A");
    expect(steps.read("A")).toBeNull();
    expect(steps.read("B")).not.toBeNull();
  });

  test("a step after the turn ended (output buffered past the process's exit) starts no turn", () => {
    const steps = createRunSteps({ frameMs: 0 });
    steps.turnStart("L");
    steps.begin("L", { label: "Read a.ts" });
    steps.turnEnd("L");
    steps.words("L", "Writing", "Done.");
    steps.begin("L", { label: "Read b.ts" });
    expect(steps.read("L")!.ended_at).toBeDefined();
    expect(labels(steps.read("L"))).toEqual(["Read a.ts"]);
    steps.begin("gone", { label: "Read c.ts" });
    expect(steps.read("gone")).toBeNull();
  });

  test("a frame carries every step changed since the last, however many: a burst of parallel calls and a long call's failure all arrive", async () => {
    const steps = createRunSteps({ frameMs: 100 });
    const seen = new Map<number, InboxRunSteps["steps"][number]>();
    steps.subscribe((frame) => {
      for (const step of frame.steps) seen.set(step.n, step);
    });
    steps.turnStart("L");
    steps.begin("L", { key: "test", label: "Ran bun test" });
    await Bun.sleep(150);
    for (let i = 0; i < 10; i++) steps.begin("L", { key: `r${i}`, label: `Read f${i}.ts` });
    steps.finish("L", "test", { failed: true, detail: "1 fail" });
    await Bun.sleep(150);
    expect([...seen.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(seen.get(1)).toMatchObject({ label: "Ran bun test", failed: true, detail: "1 fail" });
    expect(seen.get(1)!.end).toBeDefined();
  });
});

describe("what the agent did with its own hands", () => {
  const MIN = 60_000;
  test("a command it sat in for minutes and a file it changed are kept over its turns, and neither path nor wait is in a frame", () => {
    const c = clock();
    const steps = createRunSteps({ now: c.now, frameMs: 0 });
    const frames: string[] = [];
    steps.subscribe((frame) => frames.push(JSON.stringify(frame)));
    steps.turnStart("L");
    steps.begin("L", { key: "t", label: "Ran bun test" });
    c.tick(9 * MIN);
    steps.finish("L", "t");
    steps.begin("L", { key: "e", label: "Edited total.ts", file: "/work/shop/src/total.ts" });
    steps.turnEnd("L");
    steps.turnStart("L");
    expect(steps.work("L")).toEqual([{ at: c.now(), waited: 9 * MIN }, { at: c.now(), file: "/work/shop/src/total.ts" }]);
    expect(frames.join()).not.toContain("/work/shop");
    steps.forget("L");
    expect(steps.work("L")).toEqual([]);
  });

  test("a command left running while it went on, a short one, and minutes of thinking are no wait", () => {
    const c = clock();
    const steps = createRunSteps({ now: c.now, frameMs: 0 });
    steps.turnStart("L");
    steps.words("L", "Thinking", "Hm");
    c.tick(5 * MIN);
    steps.begin("L", { key: "bg", label: "Ran ./checks.sh" });
    for (let i = 0; i < 6; i++) {
      c.tick(MIN);
      steps.begin("L", { key: `r${i}`, label: "Read a.ts" });
      steps.finish("L", `r${i}`);
    }
    steps.finish("L", "bg");
    expect(steps.work("L")).toEqual([]);
  });
});

test("the words' detail: the last whole sentence, else their start", () => {
  expect(wordsDetail("Check the lock. Then the ")).toBe("Check the lock.");
  expect(wordsDetail("no stop yet")).toBe("no stop yet");
  expect(wordsDetail("  ")).toBe("");
});

test("a live line keeps the last complete sentence through punctuation runs, paths and partial words", () => {
  expect(wordsDetail("First.\nNext?!  still typing")).toBe("Next?!");
  expect(wordsDetail("Open app.ts... Then")).toBe("ts...");
  expect(wordsDetail("What?!Yes! and")).toBe("Yes!");
  expect(wordsDetail("...")).toBe("...");
  expect(wordsDetail("Ready. " + "字".repeat(3900))).toBe("Ready.");
});

test("eight streaming writers without sentence breaks stay within the server CPU budget", () => {
  // A delta must cost a few linear passes over the kept words, never a rescan of the unfinished sentence (hundreds of
  // passes). Timed on this thread against such a pass, so other threads and a busy machine move both sides alike; the
  // fastest of three runs each, as anything else on the machine only adds time.
  const cpu = (run: () => void) => {
    const start = process.threadCpuUsage();
    run();
    const { user, system } = process.threadCpuUsage(start);
    return user + system;
  };
  const launches = Array.from({ length: 8 }, (_, i) => String(i));
  const opening = "word ".repeat(800);
  const stream = () => {
    const steps = createRunSteps();
    for (const id of launches) {
      steps.turnStart(id);
      steps.words(id, "Writing", opening);
    }
    const used = cpu(() => {
      for (let i = 0; i < 20; i++) {
        for (const id of launches) {
          steps.words(id, "Writing", "more ");
          steps.read(id); // exercise the formatter even if every delta is read immediately
        }
      }
    });
    for (const id of launches) {
      expect(steps.read(id)?.steps[0]?.detail).toStartWith("word ");
      steps.forget(id);
    }
    return used;
  };
  const onePass = () =>
    cpu(() => {
      for (let i = 0; i < 20; i++) for (const id of launches) (opening + "more ".repeat(i + 1) + id).replace(/\s+/g, " ");
    });
  const streamed: number[] = [];
  const passes: number[] = [];
  for (let k = 0; k < 3; k++) {
    passes.push(onePass());
    streamed.push(stream());
  }
  expect(Math.min(...streamed)).toBeLessThan(30 * Math.min(...passes));
});

test("an unseen update stays readable before the next frame, across a blank update and after the turn ends", () => {
  const steps = createRunSteps({ frameMs: 10_000 });
  steps.turnStart("L");
  steps.words("L", "Thinking", "First.");
  const first = steps.read("L")!;
  steps.words("L", "Thinking", " Second. Still");
  steps.words("L", "Thinking", "  \n", true);
  steps.words("L", "Writing", "Answer");
  steps.words("L", "Writing", " complete.");
  steps.turnEnd("L");
  expect(first.steps[0]!.detail).toBe("First.");
  expect(steps.read("L")!.steps.map((step) => step.detail)).toEqual(["Second.", "Answer complete."]);
});

test("a linked watch can move between launches without losing the unwatched words", () => {
  const steps = createRunSteps({ frameMs: 0 });
  const heard: string[] = [];
  let watching = "A";
  const leave = steps.subscribe((frame) => {
    for (const step of frame.steps) heard.push(step.detail!);
  }, (id) => id === watching);
  steps.turnStart("A");
  steps.turnStart("B");
  steps.words("A", "Thinking", "A here.");
  steps.words("B", "Writing", "B here.");
  watching = "B";
  expect(steps.read("B")!.steps[0]!.detail).toBe("B here.");
  steps.words("B", "Writing", " B again.");
  steps.words("A", "Thinking", " A again.");
  leave();
  steps.words("B", "Writing", " Last.");
  expect(heard).toEqual(["A here.", "B again."]);
  expect(steps.read("A")!.steps[0]!.detail).toBe("A again.");
  expect(steps.read("B")!.steps[0]!.detail).toBe("Last.");
});

test("a step's detail is bounded: output keeps its end, a patch its start, a turn's whole detail drops its oldest steps' first", () => {
  const steps = createRunSteps({ frameMs: 0 });
  steps.turnStart("lch_b");
  steps.begin("lch_b", { key: "a", label: "Ran a" });
  steps.finish("lch_b", "a", { output: "x".repeat(INBOX_RUN_OUTPUT_MAX) + "END", diff: "START" + "y".repeat(INBOX_RUN_DIFF_MAX) });
  const first = steps.read("lch_b", true)!.steps[0]!;
  expect(first.output!.length).toBe(INBOX_RUN_OUTPUT_MAX);
  expect(first.output!.endsWith("END")).toBe(true);
  expect(first.diff!.length).toBe(INBOX_RUN_DIFF_MAX);
  expect(first.diff!.startsWith("START")).toBe(true);
  for (let i = 0; i < 12; i++) {
    steps.begin("lch_b", { key: `k${i}`, label: `Ran ${i}` });
    steps.finish("lch_b", `k${i}`, { output: "z".repeat(INBOX_RUN_OUTPUT_MAX), diff: "w".repeat(INBOX_RUN_DIFF_MAX) });
  }
  const all = steps.read("lch_b", true)!.steps;
  const total = all.reduce((sum, step) => sum + (step.output?.length ?? 0) + (step.diff?.length ?? 0), 0);
  expect(total).toBeLessThanOrEqual(INBOX_RUN_TURN_DETAIL_MAX);
  expect(all[0]!.output).toBeUndefined();
  expect(all.at(-1)!.output!.length).toBe(INBOX_RUN_OUTPUT_MAX);
  // The plan is cut too.
  steps.plan("lch_b", Array.from({ length: 80 }, (_, i) => ({ content: `${i} ${"p".repeat(400)}`, status: "pending" })));
  const plan = steps.read("lch_b")!.plan!;
  expect(plan.length).toBe(50);
  expect(plan[0]!.content.length).toBeLessThanOrEqual(300);
});

test("a window reads the checklist off a frame, malformed entries dropped; a frame without one has none", () => {
  const frame = { launch_id: "lch_x", turn_at: 1, count: 1, heard_at: 2, plan: [{ content: "Cap it", status: "in_progress" }, { content: 4 }, { content: "Gone", status: "cancelled" }], steps: [{ n: 1, label: "Thinking", at: 1, title: "Capping" }] };
  expect(readInboxRunSteps(frame)!.plan).toEqual([{ content: "Cap it", status: "in_progress" }]);
  expect(readInboxRunSteps({ ...frame, plan: undefined })).not.toHaveProperty("plan");
});
