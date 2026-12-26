/**
 * Compaction: a project's record files without the old versions no read needs. Every change appends a full snapshot
 * of its record, so most lines are old versions; a replay keeps only the latest, except for what it reads from the
 * ORDER of lines (`history.ts`, and the indexes `InboxStore.apply` builds as each line lands).
 *
 * The keep rule, per record: its first line, its latest line, and every line whose record differs from the line
 * before it in anything but the fields below. Those fields are read only from the latest line, so dropping a line
 * where nothing else changed leaves every fact the replay works out from the order exactly as it was: the next line
 * kept sees, as the record before it, one equal in every other field. A field not named here (one added later
 * included) keeps its lines. Unreadable lines are kept as they are; blank lines go.
 *
 * The result is a subset of the same lines, byte for byte, in the same order, so every older version reads it. It is
 * put in place only after a replay of the project before and after reads the same (`everyReadDigest`), and the
 * swap (`InboxLogCompaction.swap`) keeps the original beside it until the next start. Runs in a child process
 * (`packages/server/inbox-compact.ts`), never in the Inbox's own.
 */
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { INBOX_RECORD_VERSION, type InboxLine } from "@plannotator/core/inbox-types";
import { MESSAGES_FILE, parseInboxLine, PULLS_FILE, QUESTIONS_FILE, STEPS_FILE, SWARM_FILE } from "../schema";
import { InboxStore } from "../store";
import { COMPACTED_FILES, compactTempPath, FileLines, FileWriter, jsonlInboxLog } from "./jsonl-log";
import type { InboxCompactionSnapshot } from "./log";
import { everyReadDigest, storeSessions, threadSessions } from "./reads";

/**
 * Per compacted file: its kind, and the fields read only from a record's latest line. Each was checked against
 * every path `apply` takes (history.ts, acted.ts, take-back.ts and the indexes in store.ts):
 * - messages: the person's look and read positions and an agent's check (`markSeen`, `markRead`, `markAgentChecked`);
 * - questions: the answer as it is typed and its revision, and Mark read's set-aside (`picked_*`, `sent_*`,
 *   `answered_in_reply` and `action_result` are read in order: the person's last act, the Send before a take-back);
 * - steps: the list itself; PRs: the forge state the reader writes; swarm: everything but where it belongs.
 */
const FILES: Record<(typeof COMPACTED_FILES)[number], { kind: InboxLine["kind"]; latestOnly: ReadonlySet<string> }> = {
  [MESSAGES_FILE]: { kind: "message", latestOnly: new Set(["person_seen_seq", "person_seen_before_read", "person_read_at", "person_read_seq", "agent_checked_at", "agent_checked_seq"]) },
  [QUESTIONS_FILE]: { kind: "question", latestOnly: new Set(["answer", "revision", "set_aside"]) },
  [STEPS_FILE]: { kind: "steps", latestOnly: new Set(["steps", "updated_at", "checked_at", "corrections"]) },
  [PULLS_FILE]: { kind: "thread_pull", latestOnly: new Set(["state", "title", "base", "head", "read_at"]) },
  [SWARM_FILE]: { kind: "swarm", latestOnly: new Set(["on", "ghost_id", "members", "person_seen_at", "on_seq", "plan", "converted", "started_at", "updated_at"]) },
};

const READ_BYTES = 4 * 1024 * 1024;

/** A file is compacted when that saves at least this share of it and this many bytes. */
export const COMPACT_WORTH = { share: 0.2, bytes: 64 * 1024 };

export type CompactPlan =
  | { ok: true; lines: number; kept: number; keptBytes: number; keep: number[] }
  | { ok: false; why: string };

/** The lines of a file's first `bytes` the keep rule keeps (indexes of its lines, ascending), or why it is left as it is. */
export function planCompaction(path: string, bytes: number): CompactPlan {
  const file = (FILES as Record<string, (typeof FILES)[keyof typeof FILES] | undefined>)[basename(path)];
  if (!file) return { ok: false, why: "not a compacted file" };
  const reader = FileLines.open(path, READ_BYTES, bytes);
  if (!reader) return { ok: false, why: "not there" };
  const records = new Map<string, { fp: string; project: unknown; last: number; lastBytes: number; lastKept: boolean }>();
  const keep: number[] = [];
  let keptBytes = 0;
  let index = -1;
  let lastSeq = 0;
  for (let raw = reader.next(); raw; raw = reader.next()) {
    index++;
    const text = raw.toString("utf8");
    if (!text.trim()) continue;
    const size = raw.length + 1;
    const line = parseInboxLine(text);
    if (!line) {
      keep.push(index);
      keptBytes += size;
      continue;
    }
    // Only lines this version wrote, in seq order, of the file's own kind; anything else is left alone.
    if (line.v !== INBOX_RECORD_VERSION) return { ok: false, why: `a line of version ${line.v}` };
    if (line.kind !== file.kind) return { ok: false, why: `a ${line.kind} line` };
    if (line.seq <= lastSeq) return { ok: false, why: "out of seq order" };
    lastSeq = line.seq;
    const record = line.record as unknown as Record<string, unknown>;
    const fp = fingerprint(record, file.latestOnly);
    const known = records.get(line.id);
    // A page row's line that adds actions carries only the new ones: every one is kept.
    const addsActions = (record.page_actions as { added?: boolean } | undefined)?.added === true;
    if (known && known.project !== record.project_id) return { ok: false, why: "a record changed project" };
    const kept = !known || known.fp !== fp || addsActions;
    if (kept) {
      keep.push(index);
      keptBytes += size;
    }
    if (known) Object.assign(known, { fp, last: index, lastBytes: size, lastKept: kept });
    else records.set(line.id, { fp, project: record.project_id, last: index, lastBytes: size, lastKept: true });
  }
  if (reader.torn) return { ok: false, why: "its last line is torn" };
  for (const record of records.values()) {
    if (record.lastKept) continue;
    keep.push(record.last);
    keptBytes += record.lastBytes;
  }
  keep.sort((a, b) => a - b);
  return { ok: true, lines: index + 1, kept: keep.length, keptBytes, keep };
}

/** The record without its latest-only fields, hashed: equal for two lines that differ only in them. */
function fingerprint(record: Record<string, unknown>, latestOnly: ReadonlySet<string>): string {
  const rest: Record<string, unknown> = {};
  for (const key of Object.keys(record)) if (!latestOnly.has(key)) rest[key] = record[key];
  return createHash("sha256").update(JSON.stringify(rest)).digest("base64");
}

/**
 * Write the planned lines of a file's first `bytes` to `temp`, each exactly as it is. Returns where each kept line
 * moved, as pairs of its offset before and after, so the store can move its record directory's places.
 */
export function writeCompacted(path: string, bytes: number, keep: readonly number[], temp: string): number[] {
  const reader = FileLines.open(path, READ_BYTES, bytes);
  if (!reader) throw new Error(`${path} is gone`);
  const out = new FileWriter(temp);
  const moves: number[] = [];
  try {
    let next = 0;
    let index = -1;
    let written = 0;
    for (let raw = reader.next(); raw && next < keep.length; raw = reader.next()) {
      if (++index === keep[next]) {
        moves.push(reader.at, written);
        out.line(raw);
        written += raw.length + 1;
        next++;
      }
    }
    if (next !== keep.length) throw new Error(`${path} changed while it was compacted`);
    out.close();
    return moves;
  } catch (error) {
    out.abandon();
    throw error;
  }
}

export interface InboxCompactJob {
  snapshot: InboxCompactionSnapshot;
  /** The clock both replays read (ISO). */
  now: string;
  /** Whose temp files (`compactTempPath`): the Inbox's pid. */
  pid: number;
  /** Override `COMPACT_WORTH` (tests compact small files). */
  worth?: { share: number; bytes: number };
  /** The Inbox's version: the child compacts only for its own (`runInboxCompactCommand`). */
  version?: string;
}

export interface InboxCompactedFile {
  path: string;
  temp: string;
  lines: number;
  kept: number;
  bytes: number;
  keptBytes: number;
  /** Each kept line's offset in the file, then in the copy. */
  moves: number[];
}

export interface InboxCompactResult {
  /** Copies ready to swap in, each with its file's lines and bytes before and after, and where its kept lines moved. */
  compacted: InboxCompactedFile[];
  skipped: { path: string; why: string }[];
  /** Null when nothing was worth compacting; false when the replays differed (nothing is left to swap). */
  same: boolean | null;
  ms: number;
  /** The child's version; an Inbox takes copies only from its own. */
  version?: string;
}

export interface InboxCompactOptions {
  /** Runs between the reads of a check, and with `true` once a store is done with: where the runtime can free memory. */
  between?: (now?: boolean) => void;
}

/** Plan each file, write the copies worth it, and check a replay of the project reads the same with them. */
export function compactProject(job: InboxCompactJob, { between = () => {} }: InboxCompactOptions = {}): InboxCompactResult {
  const started = performance.now();
  const worth = job.worth ?? COMPACT_WORTH;
  const bytesOf = new Map(job.snapshot.files.map((file) => [file.path, file.bytes]));
  const compacted: InboxCompactResult["compacted"] = [];
  const skipped: InboxCompactResult["skipped"] = [];
  for (const path of job.snapshot.compact) {
    const bytes = bytesOf.get(path) ?? 0;
    const plan = planCompaction(path, bytes);
    if (!plan.ok) {
      skipped.push({ path, why: plan.why });
      continue;
    }
    const saved = bytes - plan.keptBytes;
    if (saved < worth.bytes || saved < worth.share * bytes) {
      skipped.push({ path, why: `saves ${saved} of ${bytes} bytes` });
      continue;
    }
    const temp = compactTempPath(path, job.pid);
    const moves = writeCompacted(path, bytes, plan.keep, temp);
    compacted.push({ path, temp, lines: plan.lines, kept: plan.kept, bytes, keptBytes: statSync(temp).size, moves });
  }
  if (compacted.length === 0) return { compacted, skipped, same: null, ms: performance.now() - started };
  let same = false;
  try {
    const before = projectDigest(job.snapshot.files, job.now, between);
    between(true);
    const tempOf = new Map(compacted.map((file) => [file.path, file]));
    const after = projectDigest(
      job.snapshot.files.map((file) => {
        const copy = tempOf.get(file.path);
        return copy ? { path: copy.temp, bytes: copy.keptBytes } : file;
      }),
      job.now,
      between,
      before.sessions,
    );
    same = before.digest === after.digest;
  } finally {
    if (!same) for (const file of compacted) rmSync(file.temp, { force: true });
  }
  return { compacted: same ? compacted : [], skipped, same, ms: performance.now() - started };
}

/** Remove the copies a child that died left. */
export function dropCopies(snapshot: InboxCompactionSnapshot, pid: number): void {
  for (const path of snapshot.compact) rmSync(compactTempPath(path, pid), { force: true });
}

/** Every read of a store replayed from exactly these files, as one hash; the sessions it read as (the first replay's, for the second). */
function projectDigest(files: readonly { path: string; bytes: number }[], now: string, between: () => void, sessions?: readonly string[]): { digest: string; sessions: string[] } {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-compact-"));
  try {
    const clock = new Date(now);
    const store = InboxStore.open(dataDir, { now: () => clock, log: (dir) => jsonlInboxLog(dir, { files }) });
    const readAs = sessions ? [...sessions] : storeSessions(store);
    return { digest: everyReadDigest(store, { sessions: readAs, threadSessions: (id) => threadSessions(store, id), bytes: false }, between), sessions: readAs };
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}
