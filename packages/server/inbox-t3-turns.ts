/**
 * Whether a turn runs in a T3 Code thread, from T3's own state: for the agents T3 runs that say nothing of their turns
 * themselves (a T3 thread whose Claude has no Claude Code mod, a launch that runs in T3 Code). Where its Claude's mod
 * polls, the poll's word wins (inbox-sessions.ts asks this only when the connection says nothing).
 *
 * The source is T3's runs projection in the state database the T3 wake already opens read only
 * (`<home>/userdata/statev2.sqlite`, `orchestration_v2_projection_runs`: `thread_id`, `ordinal`, `status`; T3's
 * Migrations/055_OrchestrationV2.ts). T3's own keep-awake reads it the same way (background/KeepAwake.ts): a run
 * `preparing`, `starting` or `running` is at work, one `waiting` waits on a person. No process runs: one query reads
 * every thread asked about in the last minute, at most every T3_TURNS_READ_MS, and none while the database's files
 * are as they were at the last read.
 *
 * Per thread: a run waiting on the person in T3 → null (not working, and not idle: the person is asked there); a run at
 * work → true; its newest run over (completed, failed, cancelled, interrupted, rolled back) → false; anything else (no
 * run, a status this build does not know, no T3 server running here, another schema, a read that fails) → null, which
 * is what such an agent shows without this.
 */

import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { join } from "node:path";
import { agentHomeAllowed, type AgentEnvironment } from "./inbox-agents";
import { t3HomeOf, t3ServerRunning } from "./inbox-t3-local";

/** How long one read of T3's runs stands. */
export const T3_TURNS_READ_MS = 2_000;
/** A thread not asked about for this long is no longer read. */
const ASKED_MS = 60_000;
const RUNS = "orchestration_v2_projection_runs";
const RUN_COLUMNS = ["thread_id", "ordinal", "status"];
const AT_WORK = new Set(["preparing", "starting", "running"]);
const OVER = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);

/** Each thread's turn as T3's runs say (true, false, or null); a thread T3 has no run of is absent. Null: not read. */
export function t3TurnsOf(dbPath: string, threads: readonly string[]): Map<string, boolean | null> | null {
  if (threads.length === 0) return new Map();
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      // Read on the Inbox's own thread: a lock is not waited out (WAL readers rarely meet one); the next read tries again.
      db.run("PRAGMA busy_timeout = 50");
      const columns = new Set((db.query(`PRAGMA table_info(${RUNS})`).all() as { name: unknown }[]).map((column) => column.name));
      if (!RUN_COLUMNS.every((name) => columns.has(name))) return null;
      const newest = `(SELECT MAX(o.ordinal) FROM ${RUNS} AS o WHERE o.thread_id = r.thread_id)`;
      const rows = db
        .query(
          `SELECT r.thread_id AS thread, r.status AS status, r.ordinal = ${newest} AS newest FROM ${RUNS} AS r
           WHERE r.thread_id IN (${threads.map(() => "?").join(", ")})
             AND (r.status IN ('waiting', 'preparing', 'starting', 'running') OR r.ordinal = ${newest})`,
        )
        .all(...threads) as { thread: unknown; status: unknown; newest: unknown }[];
      const seen = new Map<string, { waiting: boolean; working: boolean; over: boolean }>();
      for (const row of rows) {
        if (typeof row.thread !== "string" || typeof row.status !== "string") continue;
        const one = seen.get(row.thread) ?? { waiting: false, working: false, over: false };
        if (row.status === "waiting") one.waiting = true;
        if (AT_WORK.has(row.status)) one.working = true;
        if (row.newest === 1 && OVER.has(row.status)) one.over = true;
        seen.set(row.thread, one);
      }
      return new Map([...seen].map(([thread, one]) => [thread, one.waiting ? null : one.working ? true : one.over ? false : null]));
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export interface T3Turns {
  /** Whether a turn runs in this T3 thread now; null when T3 here does not say (see above). */
  busyOf(thread: string): boolean | null;
}

/** T3's home on this computer as the T3 wake finds it; null when it may not be read (a test run's real one). */
export const t3TurnsHomeOf = (environment: AgentEnvironment): string | null => (agentHomeAllowed(environment) ? t3HomeOf(environment) : null);

/** `home`: `t3TurnsHomeOf`. */
export function createT3Turns(options: { home: () => string | null; now?: () => number; read?: typeof t3TurnsOf; readMs?: number }): T3Turns {
  const now = options.now ?? Date.now;
  const read = options.read ?? t3TurnsOf;
  const readMs = options.readMs ?? T3_TURNS_READ_MS;
  const asked = new Map<string, number>();
  let last: { at: number; stamp: string | null; threads: Set<string>; turns: Map<string, boolean | null> } | null = null;
  /** The database and its write-ahead log as they are: unchanged, T3 wrote nothing since. */
  const stampOf = (db: string) =>
    [db, `${db}-wal`]
      .map((file) => {
        try {
          const s = statSync(file);
          return `${s.mtimeMs}:${s.size}`;
        } catch {
          return "-";
        }
      })
      .join("|");
  return {
    busyOf(thread) {
      const at = now();
      asked.set(thread, at);
      if (last && at - last.at < readMs && last.threads.has(thread)) return last.turns.get(thread) ?? null;
      for (const [one, when] of asked) if (at - when > ASKED_MS) asked.delete(one);
      const threads = new Set(asked.keys());
      const home = options.home();
      // A T3 that is not running here leaves its runs as they were: they say nothing now.
      if (home === null || !t3ServerRunning(home)) {
        last = { at, stamp: null, threads, turns: new Map() };
        return null;
      }
      const db = join(home, "userdata", "statev2.sqlite");
      const stamp = stampOf(db);
      const before = last;
      if (before && before.stamp === stamp && [...threads].every((one) => before.threads.has(one))) {
        last = { ...before, at };
      } else {
        const turns = read(db, [...threads]);
        // A read that failed is tried again on the next look, whatever the files say.
        last = { at, stamp: turns ? stamp : null, threads, turns: turns ?? new Map() };
      }
      return last.turns.get(thread) ?? null;
    },
  };
}
