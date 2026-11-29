import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const INBOX_SESSION_OFF_MS = 12 * 60 * 60 * 1000;

export interface InboxSessionOffEntry {
  host: string;
  at: number;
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
    if (now !== null && (entry.at > now || now - entry.at >= INBOX_SESSION_OFF_MS)) continue;
    out[session] = { host: entry.host, at: entry.at };
  }
  return out;
}

export function writeInboxSessionOff(dataDir: string, host: string, session: string, off: boolean, now = Date.now()): void {
  const sessions = readInboxSessionsOff(dataDir, now);
  if (off) sessions[session] = { host, at: now };
  else if (Object.hasOwn(sessions, session)) delete sessions[session];
  const path = inboxSessionsOffPath(dataDir);
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, sessions })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}
