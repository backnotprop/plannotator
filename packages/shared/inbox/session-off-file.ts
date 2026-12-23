import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const LOCK_WAIT_MS = 2_000;
const LOCK_STALE_MS = 10_000;

export interface InboxSessionOffEntry {
  host: string;
  at: number;
}

export function inboxSessionsOffPath(dataDir: string): string {
  return join(dataDir, "inbox", "sessions-off.json");
}

export function readInboxSessionsOff(dataDir: string): Record<string, InboxSessionOffEntry> {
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
    out[session] = { host: entry.host, at: entry.at };
  }
  return out;
}

export function isInboxSessionOffOnFile(dataDir: string, session: string): boolean {
  return !!session && Object.hasOwn(readInboxSessionsOff(dataDir), session);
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

function locked(dataDir: string, change: (sessions: Record<string, InboxSessionOffEntry>) => void): void {
  mkdirSync(join(dataDir, "inbox"), { recursive: true, mode: 0o700 });
  const path = inboxSessionsOffPath(dataDir);
  const lock = `${path}.lock`;
  const held = acquire(lock);
  try {
    const sessions = readInboxSessionsOff(dataDir);
    change(sessions);
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ v: 1, sessions })}\n`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } finally {
    if (held) rmSync(lock, { force: true });
  }
}

export function writeInboxSessionOff(dataDir: string, host: string, session: string, off: boolean, now = Date.now()): void {
  locked(dataDir, (sessions) => {
    if (off) sessions[session] = { host, at: now };
    else delete sessions[session];
  });
}
