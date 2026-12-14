/**
 * The space store's file discipline: append-only JSON lines with the Inbox's torn-line rule (a file whose last line
 * was cut short by a crash gets a newline before the next write, and the cut line is never read), whole files
 * written to a temp name and renamed into place, and one lock file per folder so two writers (two processes) take
 * turns. A lock left by a process that is gone is taken over.
 */
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { InboxError } from "../schema";

const LOCK_WAIT_MS = 5_000;
const sleeper = new Int32Array(new SharedArrayBuffer(4));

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
  const torn = readLines(path).torn;
  appendFileSync(path, `${torn ? "\n" : ""}${line}\n`, { mode: 0o600 });
}

/** Write a whole file: a temp name, then renamed into place, so a reader never sees half of it. */
export function writeWhole(path: string, text: string): void {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, path);
}

function lockHolderGone(path: string): boolean {
  let pid: number;
  try {
    pid = Number(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Run `work` holding the folder's lock (`.lock`, created with O_EXCL). */
export function withFolderLock<T>(dir: string, work: () => T): T {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, ".lock");
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (lockHolderGone(path)) {
        try {
          unlinkSync(path);
        } catch {
          // Another writer took it over first.
        }
        continue;
      }
      if (Date.now() > deadline) throw new InboxError("space_busy", "Another write to this space is still running. Try again.");
      Atomics.wait(sleeper, 0, 0, 5);
    }
  }
  try {
    return work();
  } finally {
    try {
      unlinkSync(path);
    } catch {
      // Already gone.
    }
  }
}
