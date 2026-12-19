/**
 * The working line of a session that also works in another open thread (inbox-outside-steps.ts): it leaves the thread
 * while that lasts and comes back, with its turn's own start, once it no longer does in the same busy run (#5748 left
 * it gone for good: going quiet counted as the turn's end).
 */
import { expect, test } from "bun:test";
import { createOutsideSteps, type OutsideState } from "./inbox-outside-steps";
import type { RunSteps } from "./inbox-run-steps";

function world() {
  const said: string[] = [];
  const steps = {
    turnStart: (thread: string, at?: number) => said.push(`start ${thread} ${at}`),
    turnEnd: (thread: string) => said.push(`end ${thread}`),
    waiting: () => {},
    forget: () => {},
  } as unknown as RunSteps;
  const w = { said, clock: 5_000, quiet: false, state: { busy: true, busySince: 1_000, idleSince: null } as OutsideState, belongs: true };
  const outside = createOutsideSteps({
    steps,
    feeds: { claude: () => {} },
    watched: () => ["msg_a"],
    agentOf: () => "ses-1",
    state: () => w.state,
    belongs: () => w.belongs,
    quiet: () => w.quiet,
    now: () => w.clock,
  });
  return { w, sync: () => outside.sync() };
}

test("the line comes back with its own start once the session works only in this thread again, still busy", () => {
  const { w, sync } = world();
  sync();
  expect(w.said).toEqual(["start msg_a 1000"]);
  // It writes in a second thread, then that one is archived; its turn did not end and was another thread's by now.
  w.quiet = true;
  w.clock = 6_000;
  sync();
  w.belongs = false;
  w.quiet = false;
  w.clock = 9_000;
  sync();
  expect(w.said).toEqual(["start msg_a 1000", "end msg_a", "start msg_a 1000"]);
});

test("a busy run that ended while it was quiet does not come back; the next one opens from its own start", () => {
  const { w, sync } = world();
  sync();
  w.quiet = true;
  sync();
  w.state = { busy: false, busySince: null, idleSince: 7_000 };
  sync();
  w.quiet = false;
  sync();
  expect(w.said).toEqual(["start msg_a 1000", "end msg_a"]);
  w.state = { busy: true, busySince: 8_000, idleSince: null };
  sync();
  expect(w.said).toEqual(["start msg_a 1000", "end msg_a", "start msg_a 8000"]);
});
