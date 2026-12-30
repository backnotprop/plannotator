/**
 * Background work a launched agent started that outlives its turn: a background shell, a Monitor, a background agent.
 * Only from the agent's own record, never guessed from its words or from timing:
 * - Claude Code: its `Stop` event's `background_tasks` (the launch's Stop hook, `waitingRoute`), a whole list at each turn's end;
 * - Codex: a `commandExecution` item with a `processId`, from its `item/started` to its `item/completed`, which comes
 *   only when the process exits (after `turn/completed` for one left running);
 * - OpenCode: `shell.created` for the session to `shell.exited`.
 * Pi has no background work. The list row shows the oldest job while the agent is at rest (inbox-launch.ts `decorate`).
 * In memory only: a restarted Inbox knows of none until the agent says again.
 *
 * A job never outlives what it belongs to, and a wrong "Waiting on" is worse than none. A process that ends, a session
 * let go and a lost event stream take their jobs with them (`forget`). A list said at a turn's end (`replace`) holds
 * only until something newer: a turn that starts or a session gone quiet hides it (`doubt`) until the agent says again,
 * and a report from before either, or from before the last report, is dropped.
 */
import { inboxWaitingWhat } from "@plannotator/core/inbox-waiting";
import type { InboxWaitingOn } from "@plannotator/core/inbox-types";

export interface WaitingJobs {
  /** A job started (or was heard of again: its first time stays). */
  start(launchId: string, id: string, what: unknown, at?: number): void;
  end(launchId: string, id: string): void;
  /** The agent's whole list as it was at `at` (Claude Code's at each turn's end): the jobs not in it ended. Dropped when something newer is known. */
  replace(launchId: string, jobs: readonly { id: string; what: unknown }[], at?: number): void;
  /** A list said by `replace` may be out of date now: not shown until the agent says again (the jobs' first times stay). */
  doubt(launchId: string): void;
  /** The process ended, its events stopped coming, or it starts again: its jobs go, and so does a late report of them. */
  forget(launchId: string): void;
  /** The launch is deleted: nothing of it stays. */
  drop(launchId: string): void;
  of(launchId: string): InboxWaitingOn | null;
  /** Called with the launch whose list changed; `atRest` when the agent said it as its turn ended. */
  subscribe(listener: (launchId: string, atRest: boolean) => void): () => void;
}

type Jobs = Map<string, { what: string; at: number }>;

export function createWaitingJobs(options: { now?: () => number } = {}): WaitingJobs {
  const now = options.now ?? Date.now;
  const launches = new Map<string, Jobs>();
  /** When something was last known of a launch (an older list is dropped), and whether a list it said still holds. */
  const known = new Map<string, { at: number; list: "none" | "holds" | "doubted" }>();
  const listeners = new Set<(launchId: string, atRest: boolean) => void>();
  const tell = (launchId: string, atRest = false) => {
    for (const listener of listeners) listener(launchId, atRest);
  };

  return {
    start(launchId, id, raw, at) {
      const what = inboxWaitingWhat(raw);
      if (!id || !what) return;
      let jobs = launches.get(launchId);
      if (!jobs) launches.set(launchId, (jobs = new Map()));
      const was = jobs.get(id);
      if (was && was.what === what) return;
      jobs.set(id, { what, at: was?.at ?? at ?? now() });
      tell(launchId);
    },
    end(launchId, id) {
      const jobs = launches.get(launchId);
      if (!jobs?.delete(id)) return;
      if (jobs.size === 0) launches.delete(launchId);
      tell(launchId);
    },
    replace(launchId, list, at = now()) {
      const before = known.get(launchId);
      if (before && at < before.at) return;
      known.set(launchId, { at: Math.min(at, now()), list: "holds" });
      const was: Jobs = launches.get(launchId) ?? new Map();
      const next: Jobs = new Map();
      for (const job of list) {
        const what = inboxWaitingWhat(job.what);
        if (job.id && what) next.set(job.id, { what, at: was.get(job.id)?.at ?? now() });
      }
      const same = before?.list !== "doubted" && next.size === was.size && [...next].every(([id, job]) => was.get(id)?.what === job.what);
      if (next.size > 0) launches.set(launchId, next);
      else launches.delete(launchId);
      if (!same) tell(launchId, true);
    },
    doubt(launchId) {
      known.set(launchId, { at: now(), list: (known.get(launchId)?.list ?? "none") === "none" ? "none" : "doubted" });
    },
    forget(launchId) {
      known.set(launchId, { at: now(), list: "none" });
      if (launches.delete(launchId)) tell(launchId);
    },
    drop(launchId) {
      known.delete(launchId);
      launches.delete(launchId);
    },
    of(launchId) {
      const jobs = launches.get(launchId);
      if (!jobs || jobs.size === 0 || known.get(launchId)?.list === "doubted") return null;
      let oldest: { what: string; at: number } | null = null;
      for (const job of jobs.values()) if (!oldest || job.at < oldest.at) oldest = job;
      return { what: oldest!.what, since: new Date(oldest!.at).toISOString(), more: jobs.size - 1 };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
