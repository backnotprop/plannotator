/**
 * Super Threads sidecar EventLedger: daily JSONL files (`<dataDir>/inbox/super-events/YYYY-MM-DD.jsonl`),
 * atomic `cursors.json`, and a bounded in-memory dedupe ring rebuilt lazily from the last 7 days.
 *
 * Strictly isolated from `InboxStore` (never writes to `messages.jsonl`, never bumps `store.changes`,
 * never invalidates `rowsMemo`, never touches phone relay). Behind a narrow `InboxSuperEventLedger`
 * interface so Cloud (Postgres/D1) or SQLite can swap in later without changing callers.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  emptySuperCounts,
  type InboxSuperActivityRecord,
  type InboxSuperCountEntry,
  type InboxSuperQuietItem,
  type InboxSuperQuietPage,
  type InboxSuperVerdict,
} from "@plannotator/core/inbox-super-types";
import { inboxId } from "@plannotator/core/inbox-types";

export interface InboxSuperCursor {
  last_modified?: string;
  poll_interval_s?: number;
  last_poll_at?: string;
  last_error?: string | null;
}

export interface InboxSuperKeyState {
  version?: string;
  count: number;
  last_at: string;
  thread_id: string | null;
  message_id: string | null;
}

export interface InboxSuperRecordInput {
  super_thread_id: string;
  source: InboxSuperActivityRecord["source"];
  external_key: string;
  version?: string;
  title: string;
  url?: string;
  verdict: InboxSuperVerdict;
  reason?: string;
  count?: number;
  thread_id?: string | null;
  message_id?: string | null;
  occurred_at: string;
}

/** Narrow storage seam for Super Threads ingestion, dedupe, cursors, and activity logs. */
export interface InboxSuperEventLedger {
  record(input: InboxSuperRecordInput): InboxSuperActivityRecord;
  lookupKey(superThreadId: string, externalKey: string): InboxSuperKeyState | null;
  linkSurfaced(superThreadId: string, externalKey: string, threadId: string, messageId: string, version?: string): void;
  listQuiet(
    superThreadId: string,
    opts?: { limit?: number; before?: string | null; verdicts?: readonly InboxSuperVerdict[] },
  ): InboxSuperQuietPage;
  counts(superThreadId: string): InboxSuperCountEntry;
  allCounts(): Record<string, InboxSuperCountEntry>;
  cursor(superThreadId: string): InboxSuperCursor;
  saveCursor(superThreadId: string, patch: Partial<InboxSuperCursor>): InboxSuperCursor;
  prune(retentionDays?: number): number;
  subscribe(listener: (superThreadId: string, counts: InboxSuperCountEntry) => void): () => void;
}

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const DEFAULT_RETENTION_DAYS = 30;
const HYDRATE_DAYS = 7;
const MAX_KEYS_PER_SUPER = 2_000;

function utcDayOf(iso: string): string {
  return iso.slice(0, 10);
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

export function createDayFileSuperLedger(
  dataDir: string,
  options: { now?: () => number; maxKeysPerSuper?: number; hydrateDays?: number } = {},
): InboxSuperEventLedger {
  const dir = join(dataDir, "inbox", "super-events");
  const cursorsPath = join(dir, "cursors.json");
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeysPerSuper ?? MAX_KEYS_PER_SUPER;
  const hydrateDays = options.hydrateDays ?? HYDRATE_DAYS;

  const keysBySuper = new Map<string, Map<string, InboxSuperKeyState>>();
  const countsBySuper = new Map<string, InboxSuperCountEntry>();
  const cursors = new Map<string, InboxSuperCursor>();
  const listeners = new Set<(superThreadId: string, counts: InboxSuperCountEntry) => void>();
  let hydrated = false;

  const countsFor = (id: string): InboxSuperCountEntry => {
    let entry = countsBySuper.get(id);
    if (!entry) {
      entry = emptySuperCounts();
      countsBySuper.set(id, entry);
    }
    return entry;
  };

  const keysFor = (id: string): Map<string, InboxSuperKeyState> => {
    let map = keysBySuper.get(id);
    if (!map) {
      map = new Map();
      keysBySuper.set(id, map);
    }
    return map;
  };

  const setKey = (superThreadId: string, externalKey: string, state: InboxSuperKeyState): void => {
    const map = keysFor(superThreadId);
    // Refresh insertion order for LRU eviction when over capacity.
    if (map.has(externalKey)) map.delete(externalKey);
    map.set(externalKey, state);
    while (map.size > maxKeys) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  const applyRecord = (rec: InboxSuperActivityRecord, version?: string): void => {
    const c = countsFor(rec.super_thread_id);
    const n = Math.max(1, rec.count);
    if (rec.verdict === "quiet") c.quiet += n;
    else if (rec.verdict === "deduped") c.deduped += n;
    else if (rec.verdict === "surfaced" || rec.verdict === "digest") c.surfaced += n;
    if (!c.last_event_at || rec.occurred_at > c.last_event_at) c.last_event_at = rec.occurred_at;

    const prev = keysFor(rec.super_thread_id).get(rec.external_key);
    setKey(rec.super_thread_id, rec.external_key, {
      version: version ?? prev?.version,
      count: (prev?.count ?? 0) + n,
      last_at: prev && prev.last_at > rec.occurred_at ? prev.last_at : rec.occurred_at,
      thread_id: rec.thread_id ?? prev?.thread_id ?? null,
      message_id: rec.message_id ?? prev?.message_id ?? null,
    });
  };

  const listDayFiles = (): string[] => {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => DAY_FILE.test(name))
      .sort();
  };

  const hydrate = (): void => {
    if (hydrated) return;
    hydrated = true;
    if (existsSync(cursorsPath)) {
      try {
        const parsed = JSON.parse(readFileSync(cursorsPath, "utf8")) as Record<string, InboxSuperCursor>;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [id, cur] of Object.entries(parsed)) {
            if (!cur || typeof cur !== "object") continue;
            cursors.set(id, cur);
            const c = countsFor(id);
            if (typeof cur.last_poll_at === "string") c.last_poll_at = cur.last_poll_at;
            if (cur.last_error !== undefined) c.last_error = cur.last_error ?? null;
          }
        }
      } catch {
        // Corrupt cursor file is ignored; pollers recover safely on next tick.
      }
    }
    const cutoff = now() - hydrateDays * 24 * 60 * 60 * 1000;
    for (const file of listDayFiles()) {
      const day = file.slice(0, 10);
      if (Number.isFinite(dayMs(day)) && dayMs(day) < cutoff) continue;
      let raw = "";
      try {
        raw = readFileSync(join(dir, file), "utf8");
      } catch {
        continue;
      }
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as InboxSuperActivityRecord & { _v?: string };
          if (parsed && typeof parsed.super_thread_id === "string" && typeof parsed.external_key === "string") {
            applyRecord(parsed, parsed._v);
          }
        } catch {
          // Skip truncated trailing line after an abrupt crash.
        }
      }
    }
  };

  const notify = (superThreadId: string): void => {
    const snap = { ...countsFor(superThreadId) };
    for (const listener of listeners) listener(superThreadId, snap);
  };

  const persistCursors = (): void => {
    ensurePrivateDir(dir);
    const out: Record<string, InboxSuperCursor> = {};
    for (const [id, cur] of cursors) out[id] = cur;
    writeAtomicPrivate(cursorsPath, `${JSON.stringify(out, null, 2)}\n`);
  };

  return {
    record(input) {
      hydrate();
      const recorded_at = new Date(now()).toISOString();
      const rec: InboxSuperActivityRecord = {
        id: inboxId("sev"),
        super_thread_id: input.super_thread_id,
        source: input.source,
        external_key: input.external_key,
        title: input.title,
        ...(input.url ? { url: input.url } : {}),
        verdict: input.verdict,
        ...(input.reason ? { reason: input.reason } : {}),
        count: Math.max(1, input.count ?? 1),
        ...(input.thread_id !== undefined ? { thread_id: input.thread_id } : {}),
        ...(input.message_id !== undefined ? { message_id: input.message_id } : {}),
        occurred_at: input.occurred_at,
        recorded_at,
      };
      ensurePrivateDir(dir);
      const filePath = join(dir, `${utcDayOf(recorded_at)}.jsonl`);
      const wire = input.version ? { ...rec, _v: input.version } : rec;
      appendFileSync(filePath, `${JSON.stringify(wire)}\n`, { encoding: "utf8", mode: 0o600 });
      applyRecord(rec, input.version);
      notify(rec.super_thread_id);
      return rec;
    },

    lookupKey(superThreadId, externalKey) {
      hydrate();
      const state = keysBySuper.get(superThreadId)?.get(externalKey);
      return state ? { ...state } : null;
    },

    linkSurfaced(superThreadId, externalKey, threadId, messageId, version) {
      hydrate();
      const prev = keysFor(superThreadId).get(externalKey);
      setKey(superThreadId, externalKey, {
        version: version ?? prev?.version,
        count: prev?.count ?? 1,
        last_at: prev?.last_at ?? new Date(now()).toISOString(),
        thread_id: threadId,
        message_id: messageId,
      });
    },

    listQuiet(superThreadId, opts = {}) {
      hydrate();
      const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
      const filterSet = opts.verdicts && opts.verdicts.length > 0 ? new Set(opts.verdicts) : null;
      const beforeCursor = opts.before ?? null;
      let pastCursor = beforeCursor === null;
      const items: InboxSuperQuietItem[] = [];
      let next: string | null = null;

      // Read day files newest first, lazily stopping once `limit + 1` records match.
      const files = listDayFiles().reverse();
      outer: for (const file of files) {
        let raw = "";
        try {
          raw = readFileSync(join(dir, file), "utf8");
        } catch {
          continue;
        }
        const lines = raw.split("\n");
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i]?.trim();
          if (!line) continue;
          let rec: InboxSuperActivityRecord;
          try {
            const { _v: _, ...clean } = JSON.parse(line) as InboxSuperActivityRecord & { _v?: string };
            rec = clean;
          } catch {
            continue;
          }
          if (rec.super_thread_id !== superThreadId) continue;
          if (filterSet && !filterSet.has(rec.verdict)) continue;
          if (!pastCursor) {
            if (rec.id === beforeCursor) pastCursor = true;
            continue;
          }
          if (items.length < limit) {
            items.push({
              id: rec.id,
              key: rec.external_key,
              title: rec.title,
              reason: rec.reason ?? rec.verdict,
              count: rec.count,
              at: rec.occurred_at,
              ...(rec.url ? { url: rec.url } : {}),
              verdict: rec.verdict,
            });
          } else {
            next = items[items.length - 1]!.id;
            break outer;
          }
        }
      }

      return {
        items,
        next,
        counts: { ...countsFor(superThreadId) },
      };
    },

    counts(superThreadId) {
      hydrate();
      return { ...countsFor(superThreadId) };
    },

    allCounts() {
      hydrate();
      const out: Record<string, InboxSuperCountEntry> = {};
      for (const [id, entry] of countsBySuper) out[id] = { ...entry };
      return out;
    },

    cursor(superThreadId) {
      hydrate();
      return { ...(cursors.get(superThreadId) ?? {}) };
    },

    saveCursor(superThreadId, patch) {
      hydrate();
      const next: InboxSuperCursor = { ...(cursors.get(superThreadId) ?? {}), ...patch };
      cursors.set(superThreadId, next);
      const c = countsFor(superThreadId);
      if (patch.last_poll_at !== undefined) c.last_poll_at = patch.last_poll_at ?? null;
      if (patch.last_error !== undefined) c.last_error = patch.last_error ?? null;
      persistCursors();
      notify(superThreadId);
      return { ...next };
    },

    prune(retentionDays = DEFAULT_RETENTION_DAYS) {
      const cutoff = now() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
      let removed = 0;
      for (const file of listDayFiles()) {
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
