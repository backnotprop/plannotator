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
import { INBOX_T3_DRIVERS, t3AgentName } from "@plannotator/core/inbox-launch-choice";
import { INBOX_CODEX_HOST, INBOX_T3_HOST, isCodexThreadId, isT3ThreadId } from "@plannotator/core/inbox-types";
import { INBOX_EFFORT_LEVELS } from "@plannotator/shared/inbox/connection";
import { existsSync, statSync } from "node:fs";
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
const THREADS = "orchestration_v2_projection_threads";
const THREAD_COLUMNS = ["thread_id", "archived_at", "deleted_at", "payload_json"];
const PROVIDER_THREADS = "orchestration_v2_projection_provider_threads";
const PROVIDER_TURNS = "orchestration_v2_projection_provider_turns";
const AT_WORK = new Set(["preparing", "starting", "running"]);
const OVER = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);

function hasColumns(db: Database, table: string, names: readonly string[]): boolean {
  const columns = new Set((db.query(`PRAGMA table_info(${table})`).all() as { name: unknown }[]).map((column) => column.name));
  return names.every((name) => columns.has(name));
}

/** The database and its write-ahead log as they are: unchanged, T3 wrote nothing since. */
function dbStampOf(db: string): string {
  return [db, `${db}-wal`]
    .map((file) => {
      try {
        const s = statSync(file);
        return `${s.mtimeMs}:${s.size}`;
      } catch {
        return "-";
      }
    })
    .join("|");
}

const hasText = (value: unknown): boolean => typeof value === "string" && value.length > 0;

/** Each thread's turn as T3's runs say (true, false, or null); a thread T3 has no run of is absent. Null: not read. */
export function t3TurnsOf(dbPath: string, threads: readonly string[]): Map<string, boolean | null> | null {
  if (threads.length === 0) return new Map();
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      // Read on the Inbox's own thread: a lock is not waited out (WAL readers rarely meet one); the next read tries again.
      db.run("PRAGMA busy_timeout = 50");
      // Without the requests, a question waiting on the person could read as a turn at work: nothing is said.
      if (!hasColumns(db, RUNS, RUN_COLUMNS) || !hasColumns(db, REQUESTS, REQUEST_COLUMNS)) return null;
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

/** Whether T3 considers a thread open or settled (settled, archived, or deleted). */
export type T3ThreadState = "open" | "settled";

/** What T3 says of the agent that runs a thread now; null where it does not say. */
export interface T3ThreadFacts {
  /** T3's instance of the agent ("claudeAgent"; a name of the person's own for a second one). */
  provider: string;
  /** The agent: this app's id for it, null when it has none, and its name. */
  agent: string | null;
  name: string;
  model: string | null;
  effort: string | null;
  /** The part of the context window its newest turn used, in percent. */
  context: number | null;
  /** When its newest turn ended, else started (ISO). */
  active_at: string | null;
}

const EFFORT_OPTIONS = new Set(["effort", "reasoningEffort"]);
const jsonOf = (text: unknown): Record<string, any> | null => {
  try {
    const value = typeof text === "string" ? (JSON.parse(text) as unknown) : null;
    return value && typeof value === "object" ? (value as Record<string, any>) : null;
  } catch {
    return null;
  }
};

/** Reads each thread's facts on `db`, by primary key and T3's own (provider_thread_id, ordinal) index: a thread's history is never scanned. */
function factsReader(db: Database): (row: { selection: unknown; provider: unknown; active: unknown }) => T3ThreadFacts | null {
  const driverOf = hasColumns(db, PROVIDER_THREADS, ["provider_thread_id", "payload_json"]) ? db.query(`SELECT payload_json AS payload FROM ${PROVIDER_THREADS} WHERE provider_thread_id = ?`) : null;
  const turnsOf = hasColumns(db, PROVIDER_TURNS, ["provider_thread_id", "ordinal", "started_at", "completed_at", "payload_json"])
    ? db.query(`SELECT started_at, completed_at, CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.tokenUsage') END AS usage FROM ${PROVIDER_TURNS} WHERE provider_thread_id = ? ORDER BY ordinal DESC LIMIT 3`)
    : null;
  return ({ selection, provider: created, active }) => {
    const picked = jsonOf(selection);
    const provider = [picked?.instanceId, picked?.provider, created].find(hasText) as string | undefined;
    if (!provider) return null;
    const running = hasText(active) ? jsonOf((driverOf?.get(active as string) as { payload: unknown } | null)?.payload) : null;
    // Changed to another agent and not run on it yet: the provider thread T3 names is still the last one's.
    const current = running !== null && (running.providerInstanceId ?? running.driver) === provider;
    const driver = current && hasText(running.driver) ? (running.driver as string) : provider;
    const options = picked?.options;
    const effort = Array.isArray(options) ? options.find((one) => EFFORT_OPTIONS.has(one?.id))?.value : (options?.effort ?? options?.reasoningEffort);
    const turns = current ? ((turnsOf?.all(active as string) ?? []) as { started_at: unknown; completed_at: unknown; usage: unknown }[]) : [];
    const usage = turns.map((turn) => jsonOf(turn.usage)).find((one) => one !== null);
    const share = usage && usage.maxTokens > 0 ? Math.round((usage.usedTokens / usage.maxTokens) * 100) : Number.NaN;
    const at = Date.parse(String(turns[0]?.completed_at ?? turns[0]?.started_at ?? ""));
    return {
      provider,
      agent: Object.keys(INBOX_T3_DRIVERS).find((id) => INBOX_T3_DRIVERS[id] === driver) ?? null,
      name: t3AgentName(provider, driver),
      model: hasText(picked?.model) ? (picked!.model as string) : null,
      effort: (INBOX_EFFORT_LEVELS as readonly unknown[]).includes(effort) ? (effort as string) : null,
      context: Number.isFinite(share) ? Math.max(0, Math.min(100, share)) : null,
      active_at: Number.isFinite(at) ? new Date(at).toISOString() : null,
    };
  };
}

/**
 * Each thread's open/settled state from T3's threads projection (`orchestration_v2_projection_threads`).
 * Threads absent from the table (including hard-deleted rows) are omitted so callers fall back to existing behavior;
 * returns null when the database is missing, unreadable, or lacks the columns. `facts` is given what T3 says of each
 * thread's agent, from the same read.
 */
export function t3ThreadStatesOf(dbPath: string, threads: readonly string[], facts?: Map<string, T3ThreadFacts>): Map<string, T3ThreadState> | null {
  if (threads.length === 0) return new Map();
  if (!existsSync(dbPath)) return null;
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      db.run("PRAGMA busy_timeout = 50");
      if (!hasColumns(db, THREADS, THREAD_COLUMNS)) return null;
      const out = new Map<string, T3ThreadState>();
      const factsOf = facts && hasColumns(db, THREADS, ["active_provider_thread_id"]) ? factsReader(db) : null;
      for (let i = 0; i < threads.length; i += 500) {
        const batch = threads.slice(i, i + 500);
        const marks = batch.map(() => "?").join(", ");
        const rows = db
          .query(
            `SELECT
               thread_id AS thread,
               archived_at AS archived_at,
               deleted_at AS deleted_at,
               CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.archivedAt') END AS payload_archived_at,
               CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledOverride') END AS settled_override,
               CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END AS settled_at
               ${factsOf ? `, active_provider_thread_id AS active,
               CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.modelSelection') END AS selection,
               CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.providerInstanceId') END AS provider` : ""}
             FROM ${THREADS}
             WHERE thread_id IN (${marks})`,
          )
          .all(...batch) as { thread: unknown; archived_at: unknown; deleted_at: unknown; payload_archived_at: unknown; settled_override: unknown; settled_at: unknown; active: unknown; selection: unknown; provider: unknown }[];
        for (const row of rows) {
          if (typeof row.thread !== "string") continue;
          const settled =
            hasText(row.deleted_at) ||
            hasText(row.archived_at) ||
            hasText(row.payload_archived_at) ||
            row.settled_override === "settled" ||
            (hasText(row.settled_at) && row.settled_override !== "active");
          out.set(row.thread, settled ? "settled" : "open");
          const said = factsOf?.(row);
          if (said) facts!.set(row.thread, said);
        }
      }
      return out;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export interface T3ThreadStates {
  /** Whether this T3 thread is open or settled; null when T3's state is absent or unreadable. */
  stateOf(thread: string): T3ThreadState | null;
  /** What T3 says of the thread's agent, as `stateOf` last read it (no read of its own); null when it does not say. */
  factsOf(thread: string): T3ThreadFacts | null;
  /** Moves when what the windows show of a thread's agent does. */
  factsSignature(): string;
  /**
   * Read all given thread ids in one batch when the DB stamp changed or any thread is uncached.
   * Returns true when `cachedStamp()` reflects a successful snapshot covering `threads`.
   */
  prime(threads: readonly string[]): boolean;
  /**
   * Batch-prime `threads` before per-session `stateOf` calls while respecting `readMs` (for hot cache and transient
   * lock backoff), so a cold tick with N uncached threads performs at most one SQLite read.
   */
  warm(threads: readonly string[]): void;
  /** Cheap mtime/size stamp of statev2.sqlite and its WAL, or null when unavailable. */
  stamp(): string | null;
  /** The DB stamp of the last successful read, or null if no read succeeded. */
  cachedStamp(): string | null;
}

/** Cached reader for T3 thread open/settled state. Unlike live turn state, settlement stays valid while T3 is closed. */
export function createT3ThreadStates(options: { home: () => string | null; now?: () => number; read?: typeof t3ThreadStatesOf; readMs?: number }): T3ThreadStates {
  const now = options.now ?? Date.now;
  const read = options.read ?? t3ThreadStatesOf;
  const readMs = options.readMs ?? T3_TURNS_READ_MS;
  const asked = new Map<string, number>();
  let last: { at: number; stamp: string | null; threads: Set<string>; states: Map<string, T3ThreadState> } | null = null;
  let facts = new Map<string, T3ThreadFacts>();
  let signature = "";
  const refresh = (at: number, threads: Set<string>): { states: Map<string, T3ThreadState>; ok: boolean } => {
    const home = options.home();
    if (home === null) {
      last = { at, stamp: null, threads, states: new Map() };
      return { states: last.states, ok: false };
    }
    const db = join(home, "userdata", "statev2.sqlite");
    if (!existsSync(db)) {
      last = { at, stamp: null, threads, states: new Map() };
      return { states: last.states, ok: false };
    }
    const stamp = dbStampOf(db);
    const before = last;
    if (before && before.stamp === stamp && [...threads].every((one) => before.threads.has(one))) {
      last = { ...before, at };
      return { states: last.states, ok: true };
    }
    const said = new Map<string, T3ThreadFacts>();
    const states = read(db, [...threads], said);
    if (states) {
      facts = said;
      signature = [...said].map(([thread, one]) => `${thread}:${one.provider}:${one.model}:${one.effort}:${one.context === null ? "" : Math.floor(one.context / 5)}`).sort().join("|");
    }
    // Keep the last good snapshot across transient lock/read failures so settled agents do not flicker back.
    last = { at, stamp: states ? stamp : null, threads, states: states ?? before?.states ?? new Map() };
    return { states: last.states, ok: states !== null };
  };
  return {
    stateOf(thread) {
      const at = now();
      asked.set(thread, at);
      if (last && at - last.at < readMs && (last.threads.has(thread) || last.stamp === null)) return last.states.get(thread) ?? null;
      for (const [one, when] of asked) if (at - when > ASKED_MS) asked.delete(one);
      return refresh(at, new Set(asked.keys())).states.get(thread) ?? null;
    },
    factsOf: (thread) => facts.get(thread) ?? null,
    factsSignature: () => signature,
    prime(threads) {
      if (threads.length === 0) return true;
      const at = now();
      for (const one of threads) asked.set(one, at);
      for (const [one, when] of asked) if (at - when > ASKED_MS) asked.delete(one);
      return refresh(at, new Set(asked.keys())).ok;
    },
    warm(threads) {
      if (threads.length === 0) return;
      const at = now();
      for (const one of threads) asked.set(one, at);
      if (last && at - last.at < readMs && (last.stamp === null || threads.every((one) => last!.threads.has(one)))) return;
      for (const [one, when] of asked) if (at - when > ASKED_MS) asked.delete(one);
      refresh(at, new Set(asked.keys()));
    },
    stamp() {
      const home = options.home();
      if (home === null) return null;
      const db = join(home, "userdata", "statev2.sqlite");
      return existsSync(db) ? dbStampOf(db) : null;
    },
    cachedStamp() {
      return last?.stamp ?? null;
    },
  };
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
      const stamp = dbStampOf(db);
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

/**
 * The T3 thread state (open or settled) for an Inbox session: a T3 thread's own state, or the T3 thread running a
 * Codex session. Null for non-T3 sessions or when T3's state is unavailable.
 */
export function t3SessionStateOf(session: string, host: string, states: T3ThreadStates, codexThreads: { threadOf(codex: string): string | null }): T3ThreadState | null {
  if (host === INBOX_T3_HOST && isT3ThreadId(session)) return states.stateOf(session);
  if (host !== INBOX_CODEX_HOST || !isCodexThreadId(session)) return null;
  const thread = codexThreads.threadOf(session);
  return thread === null ? null : states.stateOf(thread);
}

/** The T3 thread a session runs in: a T3 thread's own id, or the one that runs a Codex. Null for any other. */
export const t3ThreadOfSession = (session: string, host: string | null, codexThreads: { threadOf(codex: string): string | null }): string | null =>
  host === INBOX_T3_HOST && isT3ThreadId(session) ? session : host === INBOX_CODEX_HOST && isCodexThreadId(session) ? codexThreads.threadOf(session) : null;

/**
 * Batch-warm T3 thread states for all sessions about to be checked in `agentSessions`, avoiding N individual DB reads
 * when multiple uncached T3 or newly resolved Codex-in-T3 sessions appear on the same tick.
 */
export function t3WarmSessions(
  entries: Iterable<{ session: string; host: string }>,
  states: T3ThreadStates,
  codexThreads: { threadOf(codex: string): string | null },
): void {
  const threads: string[] = [];
  for (const { session, host } of entries) {
    if (host === INBOX_T3_HOST && isT3ThreadId(session)) threads.push(session);
    else if (host === INBOX_CODEX_HOST && isCodexThreadId(session)) {
      const thread = codexThreads.threadOf(session);
      if (thread !== null) threads.push(thread);
    }
  }
  if (threads.length > 0) states.warm(threads);
}

/**
 * Shared sidebar-listing override for T3 Code sessions (used by inbox.ts and tests):
 * - mid-turn sessions stay visible;
 * - settled T3 threads leave the sidebar (without altering `isLive`, `pollsNow`, or reply delivery);
 * - open T3 threads whose idle process ended stay visible while `t3Held(session)` holds.
 */
export function t3AgentListed(
  session: string,
  host: string,
  liveNow: boolean,
  busy: boolean | null,
  states: T3ThreadStates,
  codexThreads: { threadOf(codex: string): string | null },
  t3Held: (session: string) => boolean,
): boolean | null {
  if (busy === true) return null;
  const state = t3SessionStateOf(session, host, states, codexThreads);
  if (state === "settled") return false;
  if (!liveNow && host === INBOX_T3_HOST && t3Held(session)) return true;
  return null;
}
