/**
 * The subagents that ended, kept a while for the coordinators (docs/agent-guides/inbox-coordinator.md, "Subagents"):
 * `inbox-subagents.ts` tells each end once, and a coordinator's own inbox takes them when its watch next looks. A
 * coordinator on a linked computer asks for those of its threads here with its reading, from the last one it has.
 *
 * In memory only, as the subagents are. Bounded in all and per thread: a session may start hundreds.
 */
import { randomUUID } from "node:crypto";
import type { InboxSubagentEnd } from "./inbox-subagents";

/** Shorter than a handled item is kept (14 days), so none comes back after it was dropped. */
export const SUBAGENT_ENDS_KEEP_MS = 7 * 86_400_000;
export const SUBAGENT_ENDS_MAX = 2_000;
export const SUBAGENT_ENDS_PER_THREAD = 200;
/** One answer to a linked computer carries at most this many; the rest is asked for again. */
export const SUBAGENT_ENDS_ANSWER = 200;

/** What a linked computer is told of one thread: those after the ones it has. `log`: whose count `n` is. */
export interface SubagentEndsAnswer {
  log: string;
  n: number;
  ends: InboxSubagentEnd[];
}
/** The last one it has of a thread. */
export type SubagentEndsCursor = Pick<SubagentEndsAnswer, "log" | "n">;

const STATES: readonly unknown[] = ["done", "failed", "stopped"];
/** An end as a linked computer said it; null when it is not one. */
export const subagentEndOf = (value: unknown): InboxSubagentEnd | null => {
  const one = value as InboxSubagentEnd | null;
  return one && typeof one === "object" && [one.thread, one.address, one.name].every((text) => typeof text === "string") && STATES.includes(one.state) && Number.isFinite(one.at) && (one.report === null || typeof one.report === "string")
    ? one
    : null;
};

export function createSubagentEnds(options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  // A count starts again with the Inbox, so it is this log's alone.
  const log = randomUUID();
  let last = 0;
  let all: { n: number; end: InboxSubagentEnd }[] = [];
  const byThread = new Map<string, { n: number; end: InboxSubagentEnd }[]>();

  const drop = (one: { n: number; end: InboxSubagentEnd }) => {
    const left = (byThread.get(one.end.thread) ?? []).filter((other) => other !== one);
    if (left.length) byThread.set(one.end.thread, left);
    else byThread.delete(one.end.thread);
  };

  return {
    put(end: InboxSubagentEnd): void {
      const one = { n: ++last, end };
      all.push(one);
      const mine = [...(byThread.get(end.thread) ?? []), one];
      byThread.set(end.thread, mine);
      const over = new Set(mine.slice(0, -SUBAGENT_ENDS_PER_THREAD));
      const since = now() - SUBAGENT_ENDS_KEEP_MS;
      const first = all.length - SUBAGENT_ENDS_MAX;
      const gone = all.filter((other, i) => i < first || other.end.at < since || over.has(other));
      if (gone.length === 0) return;
      const left = new Set(gone);
      all = all.filter((other) => !left.has(other));
      gone.forEach(drop);
    },

    of: (thread: string): InboxSubagentEnd[] => (byThread.get(thread) ?? []).map((one) => one.end),

    /** For a linked computer: each asked thread's ends after the one it has, oldest first. `more`: not all fitted. */
    after(asked: ReadonlyMap<string, SubagentEndsCursor | null>): { ends: Record<string, SubagentEndsAnswer>; more: boolean } {
      const ends: Record<string, SubagentEndsAnswer> = {};
      let room = SUBAGENT_ENDS_ANSWER;
      let more = false;
      for (const [thread, has] of asked) {
        const from = has?.log === log ? has.n : 0;
        const fresh = (byThread.get(thread) ?? []).filter((one) => one.n > from);
        const told = fresh.slice(0, room);
        if (told.length < fresh.length) more = true;
        if (told.length === 0) continue;
        room -= told.length;
        ends[thread] = { log, n: told.at(-1)!.n, ends: told.map((one) => one.end) };
      }
      return { ends, more };
    },
  };
}
export type SubagentEnds = ReturnType<typeof createSubagentEnds>;
