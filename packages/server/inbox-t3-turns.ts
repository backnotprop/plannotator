/**
 * Whether a turn runs in a T3 Code thread, from T3's own state: for the agents T3 runs that say nothing of their turns
 * themselves (a T3 thread whose Claude has no Claude Code mod, a launch that runs in T3 Code). Where its Claude's mod
 * polls, the poll's word wins (inbox-sessions.ts asks this only when the connection says nothing).
 *
 * The source is T3's runs projection in the state database the T3 wake already opens read only
 * (`<home>/userdata/statev2.sqlite`, `orchestration_v2_projection_runs`: `thread_id`, `ordinal`, `status`; T3's
 * Migrations/055_OrchestrationV2.ts). T3's own keep-awake reads it the same way (background/KeepAwake.ts): a run
 * `preparing`, `starting` or `running` is at work, one `waiting` waits on a person. A question or approval waiting on
 * the person may leave its run `running`: those are T3's runtime requests (`orchestration_v2_projection_runtime_requests`,
 * `status` "pending": what `t3 thread show` counts as `pendingRequestCount`), read in the same look. No process runs:
 * one look reads every thread asked about in the last minute, at most every T3_TURNS_READ_MS, and none while the
 * database's files are as they were at the last read.
 *
 * Per thread: a run or a request waiting on the person in T3 → null (not working, and not idle: the person is asked
 * there); a run at work → true; its newest run over (completed, failed, cancelled, interrupted, rolled back) → false; anything else (no
 * run, a status this build does not know, no T3 server running here, another schema, a read that fails) → null, which
 * is what such an agent shows without this.
 */

import { Database } from "bun:sqlite";
import { INBOX_CODEX_HOST, INBOX_T3_HOST, isCodexThreadId, isT3ThreadId } from "@plannotator/core/inbox-types";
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
const REQUESTS = "orchestration_v2_projection_runtime_requests";
const REQUEST_COLUMNS = ["thread_id", "status"];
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
      const has = (table: string, names: string[]) => {
        const columns = new Set((db.query(`PRAGMA table_info(${table})`).all() as { name: unknown }[]).map((column) => column.name));
        return names.every((name) => columns.has(name));
      };
      // Without the requests, a question waiting on the person could read as a turn at work: nothing is said.
      if (!has(RUNS, RUN_COLUMNS) || !has(REQUESTS, REQUEST_COLUMNS)) return null;
      const marks = threads.map(() => "?").join(", ");
      const asking = new Set(
        (db.query(`SELECT DISTINCT thread_id AS thread FROM ${REQUESTS} WHERE thread_id IN (${marks}) AND status = 'pending'`).all(...threads) as { thread: unknown }[]).map((row) => row.thread),
      );
      const newest = `(SELECT MAX(o.ordinal) FROM ${RUNS} AS o WHERE o.thread_id = r.thread_id)`;
      const rows = db
        .query(
          `SELECT r.thread_id AS thread, r.status AS status, r.ordinal = ${newest} AS newest FROM ${RUNS} AS r
           WHERE r.thread_id IN (${marks})
             AND (r.status IN ('waiting', 'preparing', 'starting', 'running') OR r.ordinal = ${newest})`,
        )
        .all(...threads) as { thread: unknown; status: unknown; newest: unknown }[];
      const seen = new Map<string, { waiting: boolean; working: boolean; over: boolean }>();
      for (const row of rows) {
        if (typeof row.thread !== "string" || typeof row.status !== "string") continue;
        const one = seen.get(row.thread) ?? { waiting: asking.has(row.thread), working: false, over: false };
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

/** Whether T3 runs `session` (the agent's own id) as the agent of this T3 thread, not as a subagent in it. */
export function t3ThreadRuns(t3Home: string, thread: string, session: string): boolean {
  try {
    const db = new Database(join(t3Home, "userdata", "statev2.sqlite"), { readonly: true });
    try {
      db.run("PRAGMA busy_timeout = 50");
      return (
        db
          .query(
            `SELECT 1 FROM orchestration_v2_projection_provider_threads
             WHERE thread_id = ? AND owner_node_id IS NULL AND lower(json_extract(payload_json, '$.nativeThreadRef.nativeId')) = lower(?)`,
          )
          .get(thread, session) !== null
      );
    } finally {
      db.close();
    }
  } catch {
    return false;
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

/** A Codex thread whose T3 thread was not found is looked for again after this long. */
const CODEX_RETRY_MS = 30_000;

/**
 * The T3 thread that runs a Codex thread, for a Codex session the person started in T3 Code (it reaches the Inbox as
 * an ordinary Codex thread): only one whose rollout says T3 runs it (`ownedByT3`), then T3's own state
 * (`T3Local.threadOfCodexThread`). Answers at once from what it found; a lookup runs in the background, once at a time.
 */
export function createT3CodexThreads(options: { ownedByT3(codex: string): Promise<boolean>; threadOf(codex: string): Promise<string | null>; now?: () => number }) {
  const now = options.now ?? Date.now;
  const found = new Map<string, string>();
  const looked = new Map<string, number>();
  const asking = new Set<string>();
  return {
    threadOf(codex: string): string | null {
      const known = found.get(codex);
      if (known) return known;
      const at = looked.get(codex);
      if (asking.has(codex) || (at !== undefined && now() - at < CODEX_RETRY_MS)) return null;
      asking.add(codex);
      void (async () => ((await options.ownedByT3(codex)) ? await options.threadOf(codex) : null))()
        .catch(() => null)
        .then((thread) => {
          asking.delete(codex);
          looked.set(codex, now());
          if (thread) found.set(codex, thread);
        });
      return null;
    },
  };
}

/**
 * A session the Inbox wakes itself, as T3's state says (inbox-sessions.ts `wakeOnlyBusy`): a T3 thread's own turn; a
 * Codex thread T3 runs, working while its T3 thread has a run at work and otherwise null. Never idle for Codex: the
 * same Codex thread may be resumed in a terminal, where T3 sees nothing of its turns. Any other: null.
 */
export function t3SessionBusyOf(session: string, host: string, turns: T3Turns, codexThreads: { threadOf(codex: string): string | null }): boolean | null {
  if (host === INBOX_T3_HOST && isT3ThreadId(session)) return turns.busyOf(session);
  if (host !== INBOX_CODEX_HOST || !isCodexThreadId(session)) return null;
  const thread = codexThreads.threadOf(session);
  return thread !== null && turns.busyOf(thread) === true ? true : null;
}
