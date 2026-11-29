import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const INBOX_SESSION_OFF_UNSEEN_MS = 7 * 24 * 60 * 60 * 1000;

export interface InboxSessionOffEntry {
  host: string;
  at: number;
  seen: number;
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
    if (now !== null && now - seen >= INBOX_SESSION_OFF_UNSEEN_MS) continue;
    out[session] = { host: entry.host, at: entry.at, seen };
  }
  return out;
}

function save(dataDir: string, sessions: Record<string, InboxSessionOffEntry>): void {
  const path = inboxSessionsOffPath(dataDir);
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, sessions })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}

export function writeInboxSessionOff(dataDir: string, host: string, session: string, off: boolean, now = Date.now()): void {
  const sessions = readInboxSessionsOff(dataDir, now);
  if (off) sessions[session] = { host, at: now, seen: now };
  else if (Object.hasOwn(sessions, session)) delete sessions[session];
  save(dataDir, sessions);
}

export function touchInboxSessionOff(dataDir: string, session: string, now = Date.now()): void {
  const sessions = readInboxSessionsOff(dataDir, now);
  const entry = sessions[session];
  if (!entry) return;
  entry.seen = now;
  save(dataDir, sessions);
}
