import { describe, expect, test } from "bun:test";
import { INBOX_RUN_STEPS_KEPT, inboxRunQuiet, type InboxRunSteps } from "@plannotator/core/inbox-run-steps";
import { createRunSteps, wordsDetail } from "./inbox-run-steps";

function clock() {
  let at = 1_000;
  return { now: () => at, tick: (ms: number) => void (at += ms) };
}

const labels = (s: InboxRunSteps | null) => s?.steps.map((step) => step.label) ?? [];

describe("a launch's steps", () => {
  test("every sign of the agent moves heard_at, and the turn goes quiet only outside a running tool", () => {
    const c = clock();
    const steps = createRunSteps({ now: c.now, frameMs: 0 });
    steps.turnStart("L");
    steps.words("L", "Thinking", "Hm");
    c.tick(3 * 60_000);
    expect(inboxRunQuiet(steps.read("L")!, c.now())).toBe(true);
    steps.words("L", "Thinking", " then.");
    expect(steps.read("L")!.heard_at).toBe(c.now());
    expect(inboxRunQuiet(steps.read("L")!, c.now())).toBe(false);
    steps.begin("L", { key: "t", label: "Ran bun test" });
    c.tick(10 * 60_000);
    expect(inboxRunQuiet(steps.read("L")!, c.now())).toBe(false);
    steps.finish("L", "t");
    c.tick(3 * 60_000);
    expect(inboxRunQuiet(steps.read("L")!, c.now())).toBe(true);
    steps.turnEnd("L");
    expect(inboxRunQuiet(steps.read("L")!, c.now() + 60 * 60_000)).toBe(false);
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

  test("it keeps a bounded number of launches, dropping the oldest", () => {
    const steps = createRunSteps({ frameMs: 0, maxLaunches: 2 });
    for (const id of ["A", "B", "C"]) steps.begin(id, { label: "Read a.ts" });
    expect(steps.read("A")).toBeNull();
    expect(steps.read("C")).not.toBeNull();
    steps.forget("C");
    expect(steps.read("C")).toBeNull();
  });
});

test("the words' detail: the last whole sentence, else their start", () => {
  expect(wordsDetail("Check the lock. Then the ")).toBe("Check the lock.");
  expect(wordsDetail("no stop yet")).toBe("no stop yet");
  expect(wordsDetail("  ")).toBe("");
});
