/**
 * Background work a launched agent started that outlives its turn: a background shell, a Monitor, a background agent.
 * Only from the agent's own record, never guessed from its words or from timing:
 * - Claude Code: its `Stop` event's `background_tasks` (the launch's Stop hook, `waitingRoute`), a whole list at each turn's end;
 * - Codex: a `commandExecution` item with a `processId`, from its `item/started` to its `item/completed`, which comes
 *   only when the process exits (after `turn/completed` for one left running);
 * - OpenCode: `shell.created` for the session to `shell.exited`.
 * Pi has no background work. The list row shows the oldest job while the agent is at rest (inbox-launch.ts `decorate`).
 * In memory only: a restarted Inbox knows of none until the agent says again.
 */
import { inboxWaitingWhat } from "@plannotator/core/inbox-waiting";
import type { InboxWaitingOn } from "@plannotator/core/inbox-types";

export interface WaitingJobs {
  /** A job started (or was heard of again: its first time stays). */
  start(launchId: string, id: string, what: unknown, at?: number): void;
  end(launchId: string, id: string): void;
  /** The agent's whole list now (Claude Code's at each turn's end): the jobs not in it ended. */
  replace(launchId: string, jobs: readonly { id: string; what: unknown }[]): void;
  /** The process ended, or the launch went: its jobs with it. */
  forget(launchId: string): void;
  of(launchId: string): InboxWaitingOn | null;
  /** Called with the launch whose list changed; `atRest` when the agent said it as its turn ended. */
  subscribe(listener: (launchId: string, atRest: boolean) => void): () => void;
}

export function createWaitingJobs(options: { now?: () => number } = {}): WaitingJobs {
  const now = options.now ?? Date.now;
  const launches = new Map<string, Map<string, { what: string; at: number }>>();
  const listeners = new Set<(launchId: string, atRest: boolean) => void>();
  const tell = (launchId: string, atRest = false) => {
    for (const listener of listeners) listener(launchId, atRest);
  };
  const jobsOf = (launchId: string) => {
    let jobs = launches.get(launchId);
    if (!jobs) launches.set(launchId, (jobs = new Map()));
    return jobs;
  };

  return {
    start(launchId, id, raw, at) {
      const what = inboxWaitingWhat(raw);
      if (!id || !what) return;
      const jobs = jobsOf(launchId);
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
    replace(launchId, list) {
      const was = launches.get(launchId) ?? new Map<string, { what: string; at: number }>();
      const next = new Map<string, { what: string; at: number }>();
      for (const job of list) {
        const what = inboxWaitingWhat(job.what);
        if (job.id && what) next.set(job.id, { what, at: was.get(job.id)?.at ?? now() });
      }
      const same = next.size === was.size && [...next].every(([id, job]) => was.get(id)?.what === job.what);
      if (next.size > 0) launches.set(launchId, next);
      else launches.delete(launchId);
      if (!same) tell(launchId, true);
    },
    forget(launchId) {
      if (launches.delete(launchId)) tell(launchId);
    },
    of(launchId) {
      const jobs = launches.get(launchId);
      if (!jobs || jobs.size === 0) return null;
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
