/**
 * The space store's file discipline: append-only JSON lines with the Inbox's torn-line rule (a file whose last line
 * was cut short by a crash gets a newline before the next write, and the cut line is never read), whole files
 * written to a temp name and renamed into place, and one lock file per folder so two writers (two processes) take
 * turns (`withFolderLock`). A dead lock is taken over.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { InboxError } from "../schema";

/** How long a write waits for a busy lock in all, and between tries. */
const LOCK_WAIT_MS = 5_000;
const LOCK_RETRY_MS = 10;
/** A lock this old is dead whatever it says. */
export const LOCK_STALE_MS = 60_000;
const HOST = hostname();
/** This process's start time: with its pid, it tells this process from an earlier one that had the same pid. */
const STARTED = Math.round(Date.now() - process.uptime() * 1000);

/** Every whole line of a file (the cut last line of a crash left out), whether it ends mid-line, and its size in bytes. */
export function readLines(path: string): { lines: string[]; torn: boolean; size: number } {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    return { lines: [], torn: false, size: 0 };
  }
  const text = bytes.toString("utf8");
  const torn = text.length > 0 && !text.endsWith("\n");
  const parts = text.split("\n");
  // The last part is "" after a final newline, or the cut line.
  parts.pop();
  return { lines: parts.filter((line) => line.trim() !== ""), torn, size: bytes.length };
}

/** A file's size, mtime and last whole line, read from its end (not the whole file); null when there is no file. */
export function tailOf(path: string): { size: number; mtimeMs: number; last: string | null } | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const { size, mtimeMs } = fstatSync(fd);
    for (let span = 4096; ; span *= 4) {
      const from = Math.max(0, size - span);
      const bytes = Buffer.alloc(size - from);
      readSync(fd, bytes, 0, bytes.length, from);
      // A cut first character decodes as U+FFFD; only text after a newline in this piece (or from the start) is used.
      const text = bytes.toString("utf8");
      const end = text.endsWith("\n") ? text.length - 1 : text.lastIndexOf("\n");
      if (end < 0 && from === 0) return { size, mtimeMs, last: null };
      const start = end < 0 ? -1 : text.lastIndexOf("\n", end - 1);
      if (end >= 0 && (start >= 0 || from === 0)) return { size, mtimeMs, last: text.slice(start + 1, end) };
    }
  } finally {
    closeSync(fd);
  }
}

/** Each line that parses as a JSON object. */
export function readJsonLines<T>(path: string): T[] {
  const out: T[] = [];
  for (const line of readLines(path).lines) {
    try {
      const value = JSON.parse(line);
      if (value && typeof value === "object" && !Array.isArray(value)) out.push(value as T);
    } catch {
      // A damaged line: skipped.
    }
  }
  return out;
}

/** Append one line (JSON text, no newline), after a newline when the file ends mid-line. */
export function appendLine(path: string, line: string): void {
  appendFileSync(path, `${endsMidLine(path) ? "\n" : ""}${line}\n`, { mode: 0o600 });
}

/** Whether a file's last byte is not a newline (a crash cut its last line): one byte read, not the file. */
function endsMidLine(path: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return false;
  }
  try {
    const { size } = fstatSync(fd);
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}

/** Write a whole file: a temp name, then renamed into place, so a reader never sees half of it. */
export function writeWhole(path: string, text: string): void {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, path);
}

/** A lock as read: its file's identity, age and text. */
export interface LockSeen {
  ino: number;
  mtimeMs: number;
  content: string;
}

export function seeLock(path: string): LockSeen | null {
  try {
    const stat = statSync(path);
    return { ino: stat.ino, mtimeMs: stat.mtimeMs, content: readFileSync(path, "utf8") };
  } catch {
    return null;
  }
}

/**
 * Whether a lock is dead. Older than `LOCK_STALE_MS`: dead, whatever it says (a holder keeps it for one write, a few
 * milliseconds). Younger: an empty, unreadable or other host's lock is live; one of this host is dead when its process
 * is gone, or is an earlier process that had this one's pid (another start time).
 */
export function lockDead(lock: LockSeen, now = Date.now()): boolean {
  if (now - lock.mtimeMs > LOCK_STALE_MS) return true;
  let holder: Partial<LockHolder>;
  try {
    holder = JSON.parse(lock.content);
  } catch {
    return false;
  }
  if (!holder || holder.host !== HOST || !Number.isSafeInteger(holder.pid) || holder.pid! <= 0) return false;
  if (holder.pid === process.pid) return holder.started !== STARTED;
  try {
    process.kill(holder.pid!, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * Put `content` at `path` only if nothing is there: written whole to a temp name, then hard-linked (atomic, fails on
 * EEXIST). A disk with no hard links: an exclusive create, which a reader may see empty for a moment (live, as such).
 */
/** The hard link `createWhole` makes: a test stands in a disk that has none (files.test.ts). */
export const lockLink = { link: linkSync };

function createWhole(path: string, content: string): boolean {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
  try {
    lockLink.link(temp, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    try {
      writeFileSync(path, content, { mode: 0o600, flag: "wx" });
      return true;
    } catch (again) {
      if ((again as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw again;
    }
  } finally {
    unlinkSync(temp);
  }
}

/**
 * Remove the lock only if it is still the one judged (same inode and text): renamed aside first, so a lock taken in
 * between is never deleted; one that is not the judged one is put back (the update lock's `removeJudgedLock`).
 */
function removeJudged(path: string, judged: LockSeen): void {
  const aside = `${path}.${randomUUID()}.aside`;
  try {
    renameSync(path, aside);
  } catch {
    return;
  }
  const now = seeLock(aside);
  if (!now || now.ino !== judged.ino || now.content !== judged.content) {
    try {
      linkSync(aside, path);
    } catch {
      // A newer lock is in place: the one put aside was released or judged dead meanwhile.
    }
  }
  unlinkSync(aside);
}

/**
 * Take over a dead lock: only under `<lock>.takeover` (itself a lock), re-judged there, so two waiters that both found
 * it dead never remove the lock the first of them then took. True when the dead lock is gone.
 */
function takeOver(path: string, judged: LockSeen, body: string): boolean {
  const guard = `${path}.takeover`;
  if (!createWhole(guard, body)) {
    const other = seeLock(guard);
    if (other && lockDead(other)) removeJudged(guard, other);
    return false;
  }
  try {
    const now = seeLock(path);
    if (!now) return true;
    if (now.ino !== judged.ino || now.content !== judged.content || !lockDead(now)) return false;
    removeJudged(path, now);
    return true;
  } finally {
    const mine = seeLock(guard);
    if (mine?.content === body) removeJudged(guard, mine);
  }
}

interface LockHolder {
  pid: number;
  started: number;
  host: string;
  token: string;
}

/**
 * Run `work` holding the folder's lock (`.lock`): `{ pid, started, host, token }` in place at once (`createWhole`).
 * A busy lock is waited for in short sleeps (the Inbox's one thread stays free), up to `LOCK_WAIT_MS`, then
 * `space_busy`. Released only while it is still this holder's (its token). `work` calls `held()` right before each
 * line it appends: a holder stalled past `LOCK_STALE_MS` may have lost the lock to a takeover, and then appends nothing.
 */
export async function withFolderLock<T>(dir: string, work: (held: () => void) => T | Promise<T>, waitMs = LOCK_WAIT_MS): Promise<T> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, ".lock");
  const body = JSON.stringify({ pid: process.pid, started: STARTED, host: HOST, token: randomUUID() } satisfies LockHolder);
  const busy = () => new InboxError("space_busy", "Another write to this space is still running. Try again.");
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (createWhole(path, body) && seeLock(path)?.content === body) break;
    const held = seeLock(path);
    if (held && lockDead(held) && takeOver(path, held, body)) continue;
    if (Date.now() >= deadline) throw busy();
    await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
  }
  try {
    return await work(() => {
      if (seeLock(path)?.content !== body) throw busy();
    });
  } finally {
    const mine = seeLock(path);
    if (mine?.content === body) removeJudged(path, mine);
  }
}
