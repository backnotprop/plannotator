/**
 * Multiple Inboxes: the sent files a moved thread left in the Inbox it came from are kept for a day after the move, so
 * an agent that read the old absolute path just before the move still opens it. The keep is one line per move in the
 * source store's folder (`moved-files.jsonl`), written before the source lets go of the thread. The store's sweeps
 * (its re-read, and `sweepMovedFiles` at start and on every move) keep what an entry names until the entry's time is
 * up, then remove it like any file no message names. No move, no file: nothing is read or written.
 */
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const INBOX_MOVED_FILES_FILE = "moved-files.jsonl";
/** How long the source keeps a moved thread's sent files (plan §3.1). */
export const INBOX_MOVED_FILES_KEEP_MS = 24 * 60 * 60 * 1000;

export interface InboxMovedFilesEntry {
  v: 1;
  thread: string;
  /** Kept until this time (ISO). */
  until: string;
  blobs: string[];
  uploads: string[];
}

function readEntries(storeDir: string): InboxMovedFilesEntry[] | null {
  let text: string;
  try {
    text = readFileSync(join(storeDir, INBOX_MOVED_FILES_FILE), "utf8");
  } catch {
    return null;
  }
  const out: InboxMovedFilesEntry[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const entry = JSON.parse(raw) as InboxMovedFilesEntry;
      if (entry?.v === 1 && typeof entry.until === "string" && Array.isArray(entry.blobs) && Array.isArray(entry.uploads)) out.push(entry);
    } catch {
      // A torn line: skipped.
    }
  }
  return out;
}

/** Keep these sent files in `storeDir` until `until` (one line; a torn last line is closed first). */
export function keepMovedFiles(storeDir: string, entry: Omit<InboxMovedFilesEntry, "v">): void {
  if (entry.blobs.length === 0 && entry.uploads.length === 0) return;
  const file = join(storeDir, INBOX_MOVED_FILES_FILE);
  let prefix = "";
  try {
    const text = readFileSync(file, "utf8");
    if (text.length > 0 && !text.endsWith("\n")) prefix = "\n";
  } catch {
    // No file yet.
  }
  appendFileSync(file, `${prefix}${JSON.stringify({ v: 1, ...entry })}\n`, { mode: 0o600 });
}

/** The blobs and uploads `storeDir` keeps for moved threads at `now`; `expired`: some entry's time is up. */
export function movedFilesKept(storeDir: string, now: Date): { blobs: Set<string>; uploads: Set<string>; expired: boolean } {
  const blobs = new Set<string>();
  const uploads = new Set<string>();
  let expired = false;
  for (const entry of readEntries(storeDir) ?? []) {
    if (Date.parse(entry.until) <= now.getTime()) {
      expired = true;
      continue;
    }
    for (const sha of entry.blobs) blobs.add(sha);
    for (const id of entry.uploads) uploads.add(id);
  }
  return { blobs, uploads, expired };
}

/** Drop the entries whose time is up (the file rewritten by temp + rename). True when one was dropped. */
export function dropExpiredMovedFiles(storeDir: string, now: Date): boolean {
  const entries = readEntries(storeDir);
  if (!entries) return false;
  const live = entries.filter((entry) => Date.parse(entry.until) > now.getTime());
  if (live.length === entries.length) return false;
  const file = join(storeDir, INBOX_MOVED_FILES_FILE);
  writeFileSync(`${file}.tmp`, live.map((entry) => `${JSON.stringify(entry)}\n`).join(""), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  return true;
}
