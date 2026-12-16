/**
 * Super Threads sidecar EventLedger: per-Super-Thread directory layout (`<dataDir>/inbox/super/<id>/`):
 * - `state.json`: compact atomic state (counts including `today`, bounded dedupe key ring, durable `pending` queue)
 * - `YYYY-MM-DD.jsonl`: append-only day files written ONLY for real entries (`quiet`, `surfaced`, `digest`, `failed` —
 *   NEVER for unchanged `deduped` hits, preventing multi-megabyte log growth).
 * - `<dataDir>/inbox/super/sources.json`: shared per-source polling cursors (e.g. GitHub `Last-Modified`).
 *
 * `listQuiet` reads backwards from the tail of each day file in 64 KB chunks (never loading whole files)
 * and defaults to `verdict === "quiet"` when no `verdicts` filter is given.
 *
 * Strictly isolated from `InboxStore` (zero writes to `messages.jsonl`, zero `store.changes` bumps,
 * zero `rowsMemo` invalidations). Behind a narrow `InboxSuperEventLedger` seam for future Cloud swap.
 */
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  emptySuperCounts,
  inboxId,
  type InboxSuperActivityRecord,
  type InboxSuperCountEntry,
  type InboxSuperIncomingEvent,
  type InboxSuperQuietItem,
  type InboxSuperQuietPage,
  type InboxSuperReaderBy,
  type InboxSuperVerdict,
} from "@plannotator/core/inbox-types";

export interface InboxSuperSourceCursor {
  last_modified?: string;
  poll_interval_s?: number;
  last_poll_at?: string;
  last_error?: string | null;
  last_error_code?: string | null;
  retry_at?: string | null;
  /** When the transient-failure cursor hold began (ISO); null or absent when not holding. */
  hold_since?: string | null;
}

export interface InboxSuperKeyState {
  version?: string;
  count: number;
  last_at: string;
  thread_id: string | null;
  message_id: string | null;
}

export interface InboxSuperPendingEntry {
  event: InboxSuperIncomingEvent;
  count: number;
  fallback_reason?: string;
}

/** One incoming event waiting in the durable curation queue until its reader has it. */
export interface InboxSuperWaitingCurateEntry {
  id: string;
  event: InboxSuperIncomingEvent;
  count: number;
  queued_at: string;
  enqueued_ms: number;
}

/** One event currently handed to the reading agent awaiting a `bring` or `quiet` verdict. */
export interface InboxSuperCurateTicket {
  id: string;
  super_thread_id: string;
  event: InboxSuperIncomingEvent;
  count: number;
  curator_kind: "session" | "launch";
  session?: string | null;
  launch_id?: string | null;
  dispatched_at_ms: number;
  dispatched_at: string;
}

/** Remembered outcome of a settled curation ticket so retried `bring`/`quiet` calls are idempotent. */
export interface InboxSuperSettledCurate {
  super_thread_id: string;
  action: "bring" | "quiet";
  thread_id?: string | null;
  message_id?: string | null;
  at: string;
}

/** Remembered "Bring to Inbox" promotion of a quiet ledger entry. */
export interface InboxSuperPromotedQuiet {
  thread_id: string;
  message_id: string;
  at: string;
}

export interface InboxSuperRecordInput {
  /** Optional pre-minted `sev_…` id (reused from a curation ticket so quiet items keep their ticket id). */
  id?: string;
  super_thread_id: string;
  source: InboxSuperActivityRecord["source"];
  toolkit?: string;
  toolkit_name?: string;
  external_key: string;
  version?: string;
  title: string;
  body?: string;
  author?: string;
  repo?: string;
  url?: string;
  verdict: Exclude<InboxSuperVerdict, "deduped">;
  reason?: string;
  by?: InboxSuperReaderBy;
  count?: number;
  thread_id?: string | null;
  message_id?: string | null;
  occurred_at: string;
}

interface PersistedThreadState {
  counts: InboxSuperCountEntry;
  today_day: string;
  keys: Record<string, InboxSuperKeyState>;
  /** Dedicated map for `entity:*` thread links (`grouping: "per_entity"`), isolated from item-key eviction. */
  entity_keys: Record<string, InboxSuperKeyState>;
  pending: InboxSuperPendingEntry[];
  waiting_curate: InboxSuperWaitingCurateEntry[];
  in_flight_curate: InboxSuperCurateTicket[];
  curated_hour_ms: number[];
  promoted_quiet: Record<string, InboxSuperPromotedQuiet>;
  settled_curate: Record<string, InboxSuperSettledCurate>;
}

/** Narrow storage seam for Super Threads ingestion, dedupe, cursors, durable pending/curate queues, and quiet logs. */
export interface InboxSuperEventLedger {
  record(input: InboxSuperRecordInput): InboxSuperActivityRecord;
  /** Increment dedupe count in state without appending any JSONL line. */
  noteDedupe(superThreadId: string, count?: number): void;
  notePoll(superThreadId: string, at: string, error: string | null, errorCode?: string | null): void;
  lookupKey(superThreadId: string, externalKey: string): InboxSuperKeyState | null;
  linkSurfaced(superThreadId: string, externalKey: string, threadId: string, messageId: string, version?: string): void;
  /** Record that `(externalKey, version)` was seen without bumping counters, appending JSONL, or altering thread links. */
  markSeen(superThreadId: string, externalKey: string, version: string, occurredAt: string): void;
  getPending(superThreadId: string): InboxSuperPendingEntry[];
  setPending(superThreadId: string, entries: readonly InboxSuperPendingEntry[]): void;
  getWaitingCurate(superThreadId: string): InboxSuperWaitingCurateEntry[];
  setWaitingCurate(superThreadId: string, entries: readonly InboxSuperWaitingCurateEntry[]): void;
  getInFlightCurate(superThreadId: string): InboxSuperCurateTicket[];
  setInFlightCurate(superThreadId: string, tickets: readonly InboxSuperCurateTicket[]): void;
  getCuratedHourMs(superThreadId: string): number[];
  setCuratedHourMs(superThreadId: string, stamps: readonly number[]): void;
  /** Locate an in-flight curation ticket by `event_id` across all Super Threads. */
  findInFlightTicket(eventId: string): InboxSuperCurateTicket | null;
  /** Record & look up a settled curation verdict for idempotent retries. */
  recordSettledCurate(superThreadId: string, eventId: string, settled: InboxSuperSettledCurate): void;
  findSettledCurate(eventId: string): InboxSuperSettledCurate | null;
  /** Look up one quiet ledger entry by its `sev_…` id (scans tail-first across day files). */
  findQuietById(superThreadId: string, eventId: string): InboxSuperActivityRecord | null;
  getPromotedQuiet(superThreadId: string, eventId: string): InboxSuperPromotedQuiet | null;
  markPromotedQuiet(superThreadId: string, eventId: string, info: InboxSuperPromotedQuiet, quietRecord?: { count: number; recorded_at: string }): void;
  /** Delete the entire per-thread ledger directory and in-memory state (on Super Thread delete). */
  purge(superThreadId: string): void;
  listQuiet(
    superThreadId: string,
    opts?: { limit?: number; before?: string | null; verdicts?: readonly InboxSuperVerdict[] },
  ): InboxSuperQuietPage;
  counts(superThreadId: string): InboxSuperCountEntry;
  allCounts(): Record<string, InboxSuperCountEntry>;
  sourceCursor(sourceKey: string): InboxSuperSourceCursor;
  saveSourceCursor(sourceKey: string, patch: Partial<InboxSuperSourceCursor>): InboxSuperSourceCursor;
  /** `gone`: a super thread whose whole ledger goes (deleted a while ago). */
  prune(retentionDays?: number, gone?: (superThreadId: string) => boolean): number;
  subscribe(listener: (superThreadId: string, counts: InboxSuperCountEntry) => void): () => void;
}

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const DEFAULT_RETENTION_DAYS = 30;
const MAX_KEYS_PER_SUPER = 1_500;
const MAX_ENTITY_KEYS_PER_SUPER = 5_000;
const TAIL_CHUNK_BYTES = 64 * 1024;

function utcDayOf(iso: string): string {
  return iso.slice(0, 10);
}

/** Local calendar day (`YYYY-MM-DD`) so `counts.today` matches the person's own day. */
function localDayOf(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

function ensurePrivateDir(dir: string): void {
  if (existsSync(dir)) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Windows / restricted filesystems ignore POSIX modes.
  }
}

function writeAtomicPrivate(path: string, content: string): void {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod.
  }
  renameSync(tmp, path);
}

/**
 * Iterate lines of a JSONL file from tail to head in 64 KB chunks so `listQuiet`
 * never reads an entire day file into memory when only a page is needed.
 */
function forEachLineFromTail(filePath: string, visit: (line: string) => boolean): void {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return;
  }
  try {
    const size = fstatSync(fd).size;
    if (size <= 0) return;
    let pos = size;
    let carry = "";
    const buf = Buffer.allocUnsafe(Math.min(TAIL_CHUNK_BYTES, size));
    while (pos > 0) {
      const readLen = Math.min(buf.length, pos);
      pos -= readLen;
      const bytesRead = readSync(fd, buf, 0, readLen, pos);
      const chunk = buf.subarray(0, bytesRead).toString("utf8") + carry;
      const lines = chunk.split("\n");
      carry = pos > 0 ? (lines.shift() ?? "") : "";
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]?.trim();
        if (!line) continue;
        if (visit(line) === false) return;
      }
    }
    if (carry.trim()) visit(carry.trim());
  } finally {
    closeSync(fd);
  }
}

export function createDayFileSuperLedger(
  dataDir: string,
  options: { now?: () => number; maxKeysPerSuper?: number } = {},
): InboxSuperEventLedger {
  const rootDir = join(dataDir, "inbox", "super");
  const sourcesPath = join(rootDir, "sources.json");
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeysPerSuper ?? MAX_KEYS_PER_SUPER;

  const states = new Map<string, PersistedThreadState>();
  const sourceCursors = new Map<string, InboxSuperSourceCursor>();
  const listeners = new Set<(superThreadId: string, counts: InboxSuperCountEntry) => void>();
  let sourcesLoaded = false;

  const todayLocal = () => localDayOf(now());

  const threadDir = (superThreadId: string): string => {
    if (!SAFE_ID.test(superThreadId)) throw new Error(`Invalid super thread id: ${superThreadId}`);
    return join(rootDir, superThreadId);
  };

  const statePathOf = (superThreadId: string): string => join(threadDir(superThreadId), "state.json");

  const rollToday = (state: PersistedThreadState): void => {
    const day = todayLocal();
    if (state.today_day !== day) {
      state.today_day = day;
      state.counts.today = 0;
      state.counts.quiet_today = 0;
      state.counts.brought_today = 0;
    }
  };

  const MAX_SETTLED_CURATE = 300;

  const syncCurateCounts = (state: PersistedThreadState): void => {
    state.counts.waiting = state.waiting_curate.length;
    state.counts.curating = state.in_flight_curate.length;
  };

  const loadState = (superThreadId: string): PersistedThreadState => {
    let existing = states.get(superThreadId);
    if (existing) {
      rollToday(existing);
      syncCurateCounts(existing);
      return existing;
    }
    const day = todayLocal();
    const blank: PersistedThreadState = {
      counts: emptySuperCounts(),
      today_day: day,
      keys: {},
      entity_keys: {},
      pending: [],
      waiting_curate: [],
      in_flight_curate: [],
      curated_hour_ms: [],
      promoted_quiet: {},
      settled_curate: {},
    };
    const path = statePathOf(superThreadId);
    if (existsSync(path)) {
      try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<PersistedThreadState>;
        if (parsed && typeof parsed === "object") {
          const c = parsed.counts;
          if (c && typeof c === "object") {
            blank.counts = {
              quiet: typeof c.quiet === "number" ? c.quiet : 0,
              surfaced: typeof c.surfaced === "number" ? c.surfaced : 0,
              deduped: typeof c.deduped === "number" ? c.deduped : 0,
              today: typeof c.today === "number" ? c.today : 0,
              quiet_today: typeof c.quiet_today === "number" ? c.quiet_today : 0,
              brought_today: typeof c.brought_today === "number" ? c.brought_today : 0,
              waiting: typeof c.waiting === "number" ? c.waiting : 0,
              curating: typeof c.curating === "number" ? c.curating : 0,
              last_event_at: typeof c.last_event_at === "string" ? c.last_event_at : null,
              last_poll_at: typeof c.last_poll_at === "string" ? c.last_poll_at : null,
              last_error: typeof c.last_error === "string" ? c.last_error : null,
              last_error_code: typeof c.last_error_code === "string" ? c.last_error_code : null,
            };
          }
          if (typeof parsed.today_day === "string") blank.today_day = parsed.today_day;
          if (parsed.keys && typeof parsed.keys === "object" && !Array.isArray(parsed.keys)) {
            blank.keys = parsed.keys;
          }
          if (parsed.entity_keys && typeof parsed.entity_keys === "object" && !Array.isArray(parsed.entity_keys)) {
            blank.entity_keys = parsed.entity_keys;
          }
          if (Array.isArray(parsed.pending)) blank.pending = parsed.pending;
          if (Array.isArray(parsed.waiting_curate)) blank.waiting_curate = parsed.waiting_curate;
          if (Array.isArray(parsed.in_flight_curate)) blank.in_flight_curate = parsed.in_flight_curate;
          if (Array.isArray(parsed.curated_hour_ms)) {
            blank.curated_hour_ms = parsed.curated_hour_ms.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
          }
          if (parsed.promoted_quiet && typeof parsed.promoted_quiet === "object" && !Array.isArray(parsed.promoted_quiet)) {
            blank.promoted_quiet = parsed.promoted_quiet;
          }
          if (parsed.settled_curate && typeof parsed.settled_curate === "object" && !Array.isArray(parsed.settled_curate)) {
            blank.settled_curate = parsed.settled_curate;
          }
        }
      } catch {
        // Corrupt state file recovers cleanly from blank state.
      }
    }
    rollToday(blank);
    syncCurateCounts(blank);
    states.set(superThreadId, blank);
    return blank;
  };

  const loadAllKnownStates = (): void => {
    if (!existsSync(rootDir)) return;
    for (const entry of readdirSync(rootDir)) {
      if (SAFE_ID.test(entry) && existsSync(join(rootDir, entry, "state.json"))) loadState(entry);
    }
  };

  const trimRecord = <T>(record: Record<string, T>, max: number): void => {
    const keys = Object.keys(record);
    if (keys.length <= max) return;
    const drop = keys.length - max;
    for (let i = 0; i < drop; i++) delete record[keys[i]!];
  };

  const persistState = (superThreadId: string, state: PersistedThreadState): void => {
    ensurePrivateDir(threadDir(superThreadId));
    writeAtomicPrivate(statePathOf(superThreadId), `${JSON.stringify(state)}\n`);
  };

  const trimMap = (map: Record<string, InboxSuperKeyState>, limit: number): void => {
    const names = Object.keys(map);
    if (names.length <= limit) return;
    const drop = names.length - limit;
    for (let i = 0; i < drop; i++) delete map[names[i]!];
  };

  const setKey = (state: PersistedThreadState, externalKey: string, value: InboxSuperKeyState): void => {
    const isEntity = externalKey.startsWith("entity:");
    const target = isEntity ? state.entity_keys : state.keys;
    if (Object.hasOwn(target, externalKey)) delete target[externalKey];
    target[externalKey] = value;
    trimMap(target, isEntity ? MAX_ENTITY_KEYS_PER_SUPER : maxKeys);
  };

  const loadSources = (): void => {
    if (sourcesLoaded) return;
    sourcesLoaded = true;
    if (!existsSync(sourcesPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(sourcesPath, "utf8")) as Record<string, InboxSuperSourceCursor>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v === "object") sourceCursors.set(k, v);
        }
      }
    } catch {
      // Recover cleanly on corrupt cursor file.
    }
  };

  const persistSources = (): void => {
    ensurePrivateDir(rootDir);
    const out: Record<string, InboxSuperSourceCursor> = {};
    for (const [k, v] of sourceCursors) out[k] = v;
    writeAtomicPrivate(sourcesPath, `${JSON.stringify(out, null, 2)}\n`);
  };

  const notify = (superThreadId: string): void => {
    const snap = { ...loadState(superThreadId).counts };
    for (const listener of listeners) listener(superThreadId, snap);
  };

  const listDayFilesFor = (superThreadId: string): string[] => {
    const dir = threadDir(superThreadId);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => DAY_FILE.test(name))
      .sort();
  };

  return {
    record(input) {
      const state = loadState(input.super_thread_id);
      const recorded_at = new Date(now()).toISOString();
      const n = Math.max(1, input.count ?? 1);
      const rec: InboxSuperActivityRecord = {
        id: input.id && SAFE_ID.test(input.id) ? input.id : inboxId("sev"),
        super_thread_id: input.super_thread_id,
        source: input.source,
        ...(input.toolkit ? { toolkit: input.toolkit } : {}),
        ...(input.toolkit_name ? { toolkit_name: input.toolkit_name } : {}),
        external_key: input.external_key,
        title: input.title,
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.author ? { author: input.author } : {}),
        ...(input.repo ? { repo: input.repo } : {}),
        ...(input.url ? { url: input.url } : {}),
        verdict: input.verdict,
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.by ? { by: input.by } : {}),
        count: n,
        ...(input.thread_id !== undefined ? { thread_id: input.thread_id } : {}),
        ...(input.message_id !== undefined ? { message_id: input.message_id } : {}),
        occurred_at: input.occurred_at,
        recorded_at,
      };
      const dir = threadDir(input.super_thread_id);
      ensurePrivateDir(dir);
      appendFileSync(join(dir, `${utcDayOf(recorded_at)}.jsonl`), `${JSON.stringify(rec)}\n`, { encoding: "utf8", mode: 0o600 });

      if (rec.verdict === "quiet") {
        state.counts.quiet += n;
        if (todayLocal() === state.today_day) state.counts.quiet_today += n;
      } else if (rec.verdict === "surfaced" || rec.verdict === "digest") {
        state.counts.surfaced += n;
        if (todayLocal() === state.today_day) {
          state.counts.today += n;
          if (rec.by) state.counts.brought_today = (state.counts.brought_today ?? 0) + n;
        }
      }
      if (!state.counts.last_event_at || rec.occurred_at > state.counts.last_event_at) {
        state.counts.last_event_at = rec.occurred_at;
      }
      const prev = state.keys[rec.external_key];
      // A digest must never overwrite a per-item key's own thread_id, so later updates to that item
      // still land in its own thread rather than getting swallowed into the digest thread.
      const keepThreadId = rec.verdict === "digest" ? (prev?.thread_id ?? null) : (rec.thread_id ?? prev?.thread_id ?? null);
      const keepMessageId = rec.verdict === "digest" ? (prev?.message_id ?? null) : (rec.message_id ?? prev?.message_id ?? null);
      setKey(state, rec.external_key, {
        version: input.version ?? prev?.version,
        count: (prev?.count ?? 0) + n,
        last_at: prev && prev.last_at > rec.occurred_at ? prev.last_at : rec.occurred_at,
        thread_id: keepThreadId,
        message_id: keepMessageId,
      });
      persistState(input.super_thread_id, state);
      notify(input.super_thread_id);
      return rec;
    },

    noteDedupe(superThreadId, count = 1) {
      if (count <= 0) return;
      const state = loadState(superThreadId);
      state.counts.deduped += count;
      persistState(superThreadId, state);
      notify(superThreadId);
    },

    notePoll(superThreadId, at, error, errorCode = null) {
      const state = loadState(superThreadId);
      state.counts.last_poll_at = at;
      state.counts.last_error = error;
      state.counts.last_error_code = error ? (errorCode ?? "poll_error") : null;
      persistState(superThreadId, state);
      notify(superThreadId);
    },

    lookupKey(superThreadId, externalKey) {
      const state = loadState(superThreadId);
      const found = externalKey.startsWith("entity:")
        ? (state.entity_keys[externalKey] ?? state.keys[externalKey])
        : state.keys[externalKey];
      return found ? { ...found } : null;
    },

    linkSurfaced(superThreadId, externalKey, threadId, messageId, version) {
      const state = loadState(superThreadId);
      const prev = externalKey.startsWith("entity:")
        ? (state.entity_keys[externalKey] ?? state.keys[externalKey])
        : state.keys[externalKey];
      setKey(state, externalKey, {
        version: version ?? prev?.version,
        count: prev?.count ?? 1,
        last_at: prev?.last_at ?? new Date(now()).toISOString(),
        thread_id: threadId,
        message_id: messageId,
      });
      persistState(superThreadId, state);
    },

    markSeen(superThreadId, externalKey, version, occurredAt) {
      const state = loadState(superThreadId);
      const prev = state.keys[externalKey];
      setKey(state, externalKey, {
        version,
        count: prev?.count ?? 1,
        last_at: prev && prev.last_at > occurredAt ? prev.last_at : occurredAt,
        thread_id: prev?.thread_id ?? null,
        message_id: prev?.message_id ?? null,
      });
      persistState(superThreadId, state);
    },

    getPending(superThreadId) {
      return loadState(superThreadId).pending.map((entry) => ({ ...entry }));
    },

    setPending(superThreadId, entries) {
      const state = loadState(superThreadId);
      state.pending = entries.map((entry) => ({ event: entry.event, count: entry.count }));
      persistState(superThreadId, state);
    },

    getWaitingCurate(superThreadId) {
      return loadState(superThreadId).waiting_curate.map((entry) => ({ ...entry }));
    },

    setWaitingCurate(superThreadId, entries) {
      const state = loadState(superThreadId);
      const prevLen = state.waiting_curate.length;
      state.waiting_curate = entries.map((entry) => ({ ...entry }));
      syncCurateCounts(state);
      persistState(superThreadId, state);
      if (state.waiting_curate.length !== prevLen) notify(superThreadId);
    },

    getInFlightCurate(superThreadId) {
      return loadState(superThreadId).in_flight_curate.map((ticket) => ({ ...ticket }));
    },

    setInFlightCurate(superThreadId, tickets) {
      const state = loadState(superThreadId);
      const prevLen = state.in_flight_curate.length;
      state.in_flight_curate = tickets.map((ticket) => ({ ...ticket }));
      syncCurateCounts(state);
      persistState(superThreadId, state);
      if (state.in_flight_curate.length !== prevLen) notify(superThreadId);
    },

    getCuratedHourMs(superThreadId) {
      return [...loadState(superThreadId).curated_hour_ms];
    },

    setCuratedHourMs(superThreadId, stamps) {
      const state = loadState(superThreadId);
      state.curated_hour_ms = stamps.filter((n) => typeof n === "number" && Number.isFinite(n));
      persistState(superThreadId, state);
    },

    findInFlightTicket(eventId) {
      if (!SAFE_ID.test(eventId)) return null;
      for (const st of states.values()) {
        const hit = st.in_flight_curate.find((t) => t.id === eventId);
        if (hit) return { ...hit };
      }
      loadAllKnownStates();
      for (const st of states.values()) {
        const hit = st.in_flight_curate.find((t) => t.id === eventId);
        if (hit) return { ...hit };
      }
      return null;
    },

    recordSettledCurate(superThreadId, eventId, settled) {
      const state = loadState(superThreadId);
      if (Object.hasOwn(state.settled_curate, eventId)) delete state.settled_curate[eventId];
      state.settled_curate[eventId] = { ...settled };
      trimRecord(state.settled_curate, MAX_SETTLED_CURATE);
      persistState(superThreadId, state);
    },

    findSettledCurate(eventId) {
      if (!SAFE_ID.test(eventId)) return null;
      for (const st of states.values()) {
        const hit = st.settled_curate[eventId];
        if (hit) return { ...hit };
      }
      loadAllKnownStates();
      for (const st of states.values()) {
        const hit = st.settled_curate[eventId];
        if (hit) return { ...hit };
      }
      return null;
    },

    findQuietById(superThreadId, eventId) {
      if (!SAFE_ID.test(eventId)) return null;
      const files = listDayFilesFor(superThreadId).reverse();
      let found: InboxSuperActivityRecord | null = null;
      for (const file of files) {
        if (found) break;
        forEachLineFromTail(join(threadDir(superThreadId), file), (line) => {
          let rec: InboxSuperActivityRecord;
          try {
            rec = JSON.parse(line) as InboxSuperActivityRecord;
          } catch {
            return true;
          }
          if (rec.id === eventId && rec.verdict === "quiet") {
            found = rec;
            return false;
          }
          return true;
        });
      }
      return found;
    },

    getPromotedQuiet(superThreadId, eventId) {
      const hit = loadState(superThreadId).promoted_quiet[eventId];
      return hit ? { ...hit } : null;
    },

    markPromotedQuiet(superThreadId, eventId, info, quietRecord) {
      const state = loadState(superThreadId);
      const already = Object.hasOwn(state.promoted_quiet, eventId);
      if (already) delete state.promoted_quiet[eventId];
      state.promoted_quiet[eventId] = { ...info };
      // Never cap `promoted_quiet` at a small fixed count: entries expire with day-file retention in `prune()`
      // so promoted quiet entries can never reappear while their day file still exists on disk.
      if (!already && quietRecord) {
        const n = Math.max(1, quietRecord.count);
        state.counts.quiet = Math.max(0, state.counts.quiet - n);
        const recMs = Date.parse(quietRecord.recorded_at);
        if (Number.isFinite(recMs) && localDayOf(recMs) === state.today_day) {
          state.counts.quiet_today = Math.max(0, state.counts.quiet_today - n);
        }
      }
      persistState(superThreadId, state);
      notify(superThreadId);
    },

    purge(superThreadId) {
      states.delete(superThreadId);
      const dir = threadDir(superThreadId);
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    },

    listQuiet(superThreadId, opts = {}) {
      const state = loadState(superThreadId);
      const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
      // Default to quiet entries only so `/quiet` never leaks surfaced/digest rows.
      const verdicts = opts.verdicts && opts.verdicts.length > 0 ? opts.verdicts : (["quiet"] as const);
      const filterSet = new Set<InboxSuperVerdict>(verdicts);
      const beforeCursor = opts.before ?? null;
      let pastCursor = beforeCursor === null;
      const items: InboxSuperQuietItem[] = [];
      let next: string | null = null;
      let done = false;

      const files = listDayFilesFor(superThreadId).reverse();
      for (const file of files) {
        if (done) break;
        forEachLineFromTail(join(threadDir(superThreadId), file), (line) => {
          let rec: InboxSuperActivityRecord;
          try {
            rec = JSON.parse(line) as InboxSuperActivityRecord;
          } catch {
            return true;
          }
          if (!filterSet.has(rec.verdict)) return true;
          // Promoted quiet entries ("Bring to Inbox") leave the quiet list immediately.
          if (rec.verdict === "quiet" && Object.hasOwn(state.promoted_quiet, rec.id)) return true;
          if (!pastCursor) {
            if (rec.id === beforeCursor) pastCursor = true;
            return true;
          }
          if (items.length < limit) {
            const why = rec.reason ?? rec.verdict;
            items.push({
              id: rec.id,
              key: rec.external_key,
              source: rec.source,
              title: rec.title,
              body: rec.body ?? "",
              who: rec.author ?? null,
              where: rec.repo ?? rec.toolkit_name ?? null,
              why,
              by: rec.by ?? { agent: "agent", name: "Agent" },
              reason: why,
              count: rec.count,
              at: rec.occurred_at,
              ...(rec.url ? { url: rec.url } : {}),
              verdict: rec.verdict,
            });
            return true;
          }
          next = items[items.length - 1]!.id;
          done = true;
          return false;
        });
      }

      return {
        items,
        next,
        counts: { ...state.counts },
      };
    },

    counts(superThreadId) {
      return { ...loadState(superThreadId).counts };
    },

    allCounts() {
      loadAllKnownStates();
      const out: Record<string, InboxSuperCountEntry> = {};
      for (const [id, st] of states) {
        rollToday(st);
        syncCurateCounts(st);
        out[id] = { ...st.counts };
      }
      return out;
    },

    sourceCursor(sourceKey) {
      loadSources();
      return { ...(sourceCursors.get(sourceKey) ?? {}) };
    },

    saveSourceCursor(sourceKey, patch) {
      loadSources();
      const next: InboxSuperSourceCursor = { ...(sourceCursors.get(sourceKey) ?? {}), ...patch };
      sourceCursors.set(sourceKey, next);
      persistSources();
      return { ...next };
    },

    prune(retentionDays = DEFAULT_RETENTION_DAYS, gone) {
      if (!existsSync(rootDir)) return 0;
      const cutoff = now() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
      let removed = 0;
      for (const entry of readdirSync(rootDir)) {
        if (!SAFE_ID.test(entry)) continue;
        const dir = join(rootDir, entry);
        if (gone?.(entry)) {
          states.delete(entry);
          rmSync(dir, { recursive: true, force: true });
          continue;
        }
        let files: string[];
        try {
          files = readdirSync(dir).filter((name) => DAY_FILE.test(name));
        } catch {
          continue;
        }
        for (const file of files) {
          const day = file.slice(0, 10);
          if (Number.isFinite(dayMs(day)) && dayMs(day) < cutoff) {
            try {
              unlinkSync(join(dir, file));
              removed += 1;
            } catch {
              // Already removed.
            }
          }
        }
        // Drop promoted-quiet tombstones older than the day-file retention cutoff (matching removed day files).
        const st = loadState(entry);
        let prunedPromoted = false;
        for (const [eid, info] of Object.entries(st.promoted_quiet)) {
          const atMs = Date.parse(info.at);
          if (Number.isFinite(atMs) && atMs < cutoff) {
            delete st.promoted_quiet[eid];
            prunedPromoted = true;
          }
        }
        if (prunedPromoted) persistState(entry, st);
      }
      return removed;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
