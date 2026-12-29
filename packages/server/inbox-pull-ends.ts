/**
 * When merged and closed pull requests ended, for records an Inbox before 0.29.61 stored without it (`ended_at`): the
 * Done list tells an agent's closing words from news by it. Only for finished threads with something unread, a few a
 * minute, never in the first minutes of a start and never as part of a list read. Each is asked once per run, whatever
 * the answer, and a rate limit ends it until the next start.
 */
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { syncSection } from "./inbox-perf";
import type { ThreadPullStates } from "./inbox-thread-pulls";

const TICK_MS = 60_000;
export const PULL_ENDS_AFTER_START_MS = 5 * 60_000;
export const PULL_ENDS_AT_ONCE = 6;

export function createInboxPullEnds(deps: { store: Pick<InboxStore, "allThreadPulls" | "listRows">; states: Pick<ThreadPullStates, "refresh" | "live">; now?: () => number }) {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const asked = new Set<string>();
  let over = false;
  let busy = false;

  const tick = async (): Promise<void> => {
    if (over || busy || now() - startedAt < PULL_ENDS_AFTER_START_MS) return;
    const without = deps.store.allThreadPulls().filter((pull) => pull.ended_at === undefined && (pull.state === "merged" || pull.state === "closed") && !asked.has(pull.pull));
    if (without.length === 0) return;
    const unread = new Set(deps.store.listRows().flatMap((row) => (row.unread && row.resolved_at === null ? [row.thread_id] : [])));
    const next = [...new Map(without.filter((pull) => unread.has(pull.thread_id)).map((pull) => [pull.pull, pull])).values()].slice(0, PULL_ENDS_AT_ONCE);
    if (next.length === 0) return;
    for (const pull of next) asked.add(pull.pull);
    busy = true;
    try {
      await deps.states.refresh(next, { ends: true });
      over = next.some((pull) => deps.states.live(pull.pull)?.problem?.code === "tool.rate_limited");
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => syncSection("timer:pull-ends", () => void tick()), TICK_MS);
  (timer as { unref?: () => void }).unref?.();
  return { tick, close: () => clearInterval(timer) };
}
