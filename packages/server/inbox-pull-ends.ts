/**
 * When merged and closed pull requests ended, for records an Inbox before 0.29.61 stored without it (`ended_at`): until
 * it is known, anything unread keeps the thread out of the Done list (core inbox-done.ts). The threads with something
 * unread, the newest first, a few a minute, never in the first minutes of a start and never as part of a list read. One
 * whose read failed is asked again an hour later, and a rate limit stops all of it for that hour.
 */
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { syncSection } from "./inbox-perf";
import type { ThreadPullStates } from "./inbox-thread-pulls";

const TICK_MS = 60_000;
export const PULL_ENDS_AFTER_START_MS = 5 * 60_000;
export const PULL_ENDS_AT_ONCE = 6;
export const PULL_ENDS_RETRY_MS = 60 * 60_000;

export function createInboxPullEnds(deps: { store: Pick<InboxStore, "allThreadPulls" | "listRows">; states: Pick<ThreadPullStates, "refresh" | "live">; now?: () => number }) {
  const now = deps.now ?? Date.now;
  /** No read before this. */
  let from = now() + PULL_ENDS_AFTER_START_MS;
  /** When each PR was asked, by key: one still without its end failed. */
  const askedAt = new Map<string, number>();
  let busy = false;

  const tick = async (): Promise<void> => {
    if (busy || now() < from) return;
    const due = deps.store.allThreadPulls().filter((pull) => pull.ended_at === undefined && (pull.state === "merged" || pull.state === "closed") && now() - (askedAt.get(pull.pull) ?? -Infinity) >= PULL_ENDS_RETRY_MS);
    if (due.length === 0) return;
    const newest = new Map(deps.store.listRows({ inbox: "all" }).flatMap((row) => (row.unread && row.resolved_at === null ? [[row.thread_id, row.last_at] as const] : [])));
    const inOrder = due.filter((pull) => newest.has(pull.thread_id)).sort((a, b) => newest.get(b.thread_id)!.localeCompare(newest.get(a.thread_id)!));
    const next = [...new Map(inOrder.map((pull) => [pull.pull, pull])).values()].slice(0, PULL_ENDS_AT_ONCE);
    if (next.length === 0) return;
    for (const pull of next) askedAt.set(pull.pull, now());
    busy = true;
    try {
      await deps.states.refresh(next, { ends: true });
      if (next.some((pull) => deps.states.live(pull.pull)?.problem?.code === "tool.rate_limited")) from = now() + PULL_ENDS_RETRY_MS;
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => syncSection("timer:pull-ends", () => void tick()), TICK_MS);
  (timer as { unref?: () => void }).unref?.();
  return { tick, close: () => clearInterval(timer) };
}
