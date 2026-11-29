import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const INBOX_SESSION_OFF_UNSEEN_MS = 7 * 24 * 60 * 60 * 1000;
const LOCK_WAIT_MS = 2_000;
const LOCK_STALE_MS = 10_000;

export interface InboxSessionOffEntry {
  host: string;
  at: number;
  seen: number;
}

export function inboxSessionOffLapsesAt(entry: InboxSessionOffEntry): number {
  return entry.seen + INBOX_SESSION_OFF_UNSEEN_MS;
}

export function inboxSessionsOffPath(dataDir: string): string {
  return join(dataDir, "inbox", "sessions-off.json");
}

export function readInboxSessionsOff(dataDir: string, now: number | null = Date.now()): Record<string, InboxSessionOffEntry> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(inboxSessionsOffPath(dataDir), "utf8"));
  } catch {
    return {};
  }
  const sessions = parsed && typeof parsed === "object" ? (parsed as { sessions?: unknown }).sessions : undefined;
  if (!sessions || typeof sessions !== "object") return {};
  const out: Record<string, InboxSessionOffEntry> = {};
  for (const [session, value] of Object.entries(sessions as Record<string, unknown>)) {
    const entry = value as Partial<InboxSessionOffEntry> | null;
    if (!entry || typeof entry.host !== "string" || typeof entry.at !== "number") continue;
    const seen = typeof entry.seen === "number" ? entry.seen : entry.at;
    const kept = { host: entry.host, at: entry.at, seen };
    if (now !== null && now >= inboxSessionOffLapsesAt(kept)) continue;
    out[session] = kept;
  }
  return out;
}

export const INBOX_SESSION_OFF_SEEN_WRITE_MS = 60 * 60 * 1000;

export function isInboxSessionOffOnFile(dataDir: string, session: string, now = Date.now()): boolean {
  const entry = session ? readInboxSessionsOff(dataDir, now)[session] : undefined;
  if (!entry) return false;
  if (now - entry.seen >= INBOX_SESSION_OFF_SEEN_WRITE_MS) {
    try {
      touchInboxSessionOff(dataDir, session, now);
    } catch {
      return true;
    }
  }
  return true;
}

function pause(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until);
  }
}

function acquire(lock: string): boolean {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") return false;
    }
    try {
      if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") return false;
    }
    if (Date.now() >= deadline) return false;
    pause(10);
  }
}

function locked(dataDir: string, change: (sessions: Record<string, InboxSessionOffEntry>) => boolean, now: number): void {
  mkdirSync(join(dataDir, "inbox"), { recursive: true, mode: 0o700 });
  const path = inboxSessionsOffPath(dataDir);
  const lock = `${path}.lock`;
  const held = acquire(lock);
  try {
    const sessions = readInboxSessionsOff(dataDir, now);
    if (!change(sessions)) return;
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ v: 1, sessions })}\n`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } finally {
    if (held) rmSync(lock, { force: true });
  }
}

export function writeInboxSessionOff(dataDir: string, host: string, session: string, off: boolean, now = Date.now()): void {
  locked(
    dataDir,
    (sessions) => {
      if (off) sessions[session] = { host, at: now, seen: now };
      else delete sessions[session];
      return true;
    },
    now,
  );
}

export function touchInboxSessionOff(dataDir: string, session: string, now = Date.now()): void {
  locked(
    dataDir,
    (sessions) => {
      const entry = sessions[session];
      if (!entry) return false;
      entry.seen = now;
      return true;
    },
    now,
  );
}
