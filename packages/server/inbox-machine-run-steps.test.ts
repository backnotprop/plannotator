/**
 * Which linked machines' launches this Inbox's windows show, and what each machine is told (inbox-machine-run-steps.ts).
 * The two-Inbox proof is inbox-run-steps-linked.test.ts; this holds the bookkeeping it cannot reach cheaply.
 *
 * What regresses: one tab closing stops the lines in another tab showing the same launch; a machine told nothing when
 * the last window closed (it would keep sending); a machine that came back with no window showing its launches not
 * told so (it may hold a set from this Inbox's earlier run); a failed tell never made again; a machine asked while it
 * cannot be (offline, or older).
 */
import { describe, expect, test } from "bun:test";
import { createMachineRunSteps, createStepWatches, stepWatchLaunches, STEP_WATCH_MAX } from "./inbox-machine-run-steps";

const A = "lch_01JRSTEPS0001ABCDEFGHJKMNP";
const B = "lch_01JRSTEPS0002ABCDEFGHJKMNP";
const MINI = "ibx_mini";
const flush = () => new Promise((done) => setTimeout(done, 0));

function world() {
  const told: { machine: string; launches: string[] }[] = [];
  const ready = new Set<string>([MINI]);
  let refuse = false;
  const steps = createMachineRunSteps({
    ready: (machine) => ready.has(machine),
    tell: async (machine, launches) => {
      told.push({ machine, launches: [...launches] });
      return !refuse;
    },
  });
  return { steps, told, ready, refuse: (on: boolean) => (refuse = on) };
}

describe("a linked machine's launches the windows show", () => {
  test("the union of every window: one tab closing leaves the launch another tab shows; the last one going tells none", async () => {
    const { steps, told } = world();
    steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }]);
    await flush();
    steps.window("tab-two-0002", [
      { machine: MINI, launch_id: A },
      { machine: MINI, launch_id: B },
    ]);
    await flush();
    steps.leave("tab-two-0002");
    await flush();
    expect(told.map((t) => t.launches)).toEqual([[A], [A, B], [A]]);
    expect([steps.watching(MINI, A), steps.watching(MINI, B)]).toEqual([true, false]);
    steps.clear();
    await flush();
    expect(told.at(-1)!.launches).toEqual([]);
    expect(steps.watching(MINI, A)).toBe(false);
  });

  test("a machine that cannot be told is asked nothing; once it is online with the mark it is told, none included", async () => {
    const { steps, told, ready } = world();
    ready.delete(MINI);
    steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }]);
    await flush();
    expect(told).toEqual([]);
    ready.add(MINI);
    steps.online(MINI);
    await flush();
    expect(told).toEqual([{ machine: MINI, launches: [A] }]);
    // Back again with no window showing anything: told so, since it may still hold an earlier set.
    steps.window("tab-one-0001", []);
    await flush();
    steps.away(MINI);
    steps.online(MINI);
    await flush();
    expect(told.map((t) => t.launches)).toEqual([[A], [], []]);
  });

  test("a tell that failed is made again when the line comes back", async () => {
    const { steps, told, refuse } = world();
    refuse(true);
    steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }]);
    await flush();
    refuse(false);
    steps.online(MINI);
    await flush();
    expect(told.map((t) => t.launches)).toEqual([[A], [A]]);
    // Taken: the same set is not told again.
    steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }]);
    await flush();
    expect(told).toHaveLength(2);
  });

  test("the owning machine keeps each linked machine's set apart, and takes only launch ids, at most the cap", () => {
    const watches = createStepWatches();
    watches.set("dev_mini", stepWatchLaunches(`${A},not-a-launch,${A}`));
    expect([watches.wants("dev_mini", A), watches.wants("dev_mini", B), watches.wants("dev_other", A)]).toEqual([true, false, false]);
    watches.set("dev_mini", []);
    expect(watches.wants("dev_mini", A)).toBe(false);
    const many = Array.from({ length: STEP_WATCH_MAX + 5 }, (_, i) => `lch_01JRSTEPS${String(i).padStart(4, "0")}ABCDEFGHJKMNP`);
    expect(stepWatchLaunches(many.join(","))).toHaveLength(STEP_WATCH_MAX);
  });
});
