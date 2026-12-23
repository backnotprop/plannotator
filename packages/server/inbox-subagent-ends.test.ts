/**
 * The log of ended subagents a coordinator's inbox is filled from (inbox-subagent-ends.ts). What regresses if one
 * fails: a linked computer told the same ends again and again, or never those after its Inbox or this one started
 * again; a burst that does not fit one answer lost; a log that grows for as long as the Inbox runs.
 */
import { expect, test } from "bun:test";
import { createSubagentEnds, SUBAGENT_ENDS_ANSWER, SUBAGENT_ENDS_KEEP_MS, SUBAGENT_ENDS_MAX, SUBAGENT_ENDS_PER_THREAD, type SubagentEndsCursor } from "./inbox-subagent-ends";

const T0 = 1_000_000;
const end = (thread: string, i: number, at = T0) => ({ thread, address: `s1.a${i}`, name: `Job ${i}`, state: "done" as const, report: null, at, end: 1 });

test("a linked computer gets what it does not have yet, all of it over several answers, and everything again from another log", () => {
  const ends = createSubagentEnds({ now: () => T0 });
  for (let i = 0; i < 150; i++) for (const thread of ["msg_a", "msg_b"]) ends.put(end(thread, i));
  const has = new Map<string, SubagentEndsCursor | null>([["msg_a", null], ["msg_b", null]]);
  const got: string[] = [];
  const asks: boolean[] = [];
  for (let more = true; more; ) {
    const answer = ends.after(has);
    for (const [thread, said] of Object.entries(answer.ends)) {
      got.push(...said.ends.map((one) => `${thread} ${one.address}`));
      has.set(thread, { log: said.log, n: said.n });
    }
    asks.push((more = answer.more));
  }
  expect(asks).toEqual([true, false]);
  expect([got.length, new Set(got).size]).toEqual([300, 300]);
  expect(300).toBeGreaterThan(SUBAGENT_ENDS_ANSWER);
  expect(ends.after(has)).toEqual({ ends: {}, more: false });
  ends.put(end("msg_a", 999));
  expect(ends.after(has).ends.msg_a!.ends.map((one) => one.address)).toEqual(["s1.a999"]);
  // This Inbox started again: its count is a new one, whatever the other computer had.
  const again = createSubagentEnds({ now: () => T0 });
  again.put(end("msg_a", 1));
  expect(again.after(has).ends.msg_a!.ends).toHaveLength(1);
});

test("it stays small: the newest of each thread, of all threads, and none older than it is kept for", () => {
  let now = T0;
  const ends = createSubagentEnds({ now: () => now });
  for (let i = 0; i < SUBAGENT_ENDS_PER_THREAD + 5; i++) ends.put(end("msg_a", i));
  expect(ends.of("msg_a")).toHaveLength(SUBAGENT_ENDS_PER_THREAD);
  expect(ends.of("msg_a")[0]!.address).toBe("s1.a5");
  for (let i = 0; i < SUBAGENT_ENDS_MAX; i++) ends.put(end(`msg_t${i}`, i));
  expect(ends.of("msg_a")).toEqual([]);
  expect(ends.of("msg_t0")).toHaveLength(1);
  now += SUBAGENT_ENDS_KEEP_MS + 1;
  ends.put(end("msg_new", 1, now));
  expect([ends.of("msg_t0").length, ends.of("msg_new").length]).toEqual([0, 1]);
});
