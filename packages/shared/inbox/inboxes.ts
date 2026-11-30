/**
 * Multiple Inboxes (draft): the side files in the Inbox's data folder, outside the event log.
 *
 *   inbox/inboxes.json          { v: 1, inboxes: [{ id, name, colour, order, created_at }] }, 0600, written whole
 *   inbox/session-inboxes.json  { v: 1, sessions: { <agent session>: <inbox id> } }: the Inbox a session's new threads go to
 *
 * The first Inbox (`INBOX_FIRST_ID`) is listed only once it is renamed or recoloured. A deleted Inbox leaves the
 * file; its threads keep their `inbox` field and read as the first Inbox's (`inboxOf`), so nothing is deleted with it.
 * A file that does not parse reads as nothing saved.
 */
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inboxesInOrder, isInboxBoxId, isInboxColour, cleanInboxName, INBOX_FIRST_ID, type InboxDef } from "@plannotator/core/inbox-inboxes";

export const INBOX_INBOXES_FILE = "inboxes.json";
export const INBOX_SESSION_INBOXES_FILE = "session-inboxes.json";
/** A bound on session-inboxes.json: the newest sessions are kept. */
const SESSIONS_MAX = 2_000;

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

/** The Inboxes saved in inboxes.json (the first only when it was changed). A bad entry is skipped. */
export function readInboxDefs(inboxDirPath: string): InboxDef[] {
  const value = readJson(join(inboxDirPath, INBOX_INBOXES_FILE)) as { inboxes?: unknown } | null;
  if (!value || !Array.isArray(value.inboxes)) return [];
  const out: InboxDef[] = [];
  const seen = new Set<string>();
  for (const entry of value.inboxes as Record<string, unknown>[]) {
    if (!entry || typeof entry !== "object" || !isInboxBoxId(entry.id) || seen.has(entry.id)) continue;
    const name = cleanInboxName(entry.name);
    if (!name || !isInboxColour(entry.colour) || typeof entry.order !== "number" || typeof entry.created_at !== "string") continue;
    seen.add(entry.id);
    out.push({ id: entry.id, name, colour: entry.colour, order: entry.order, created_at: entry.created_at });
  }
  return out;
}

export function writeInboxDefs(inboxDirPath: string, defs: readonly InboxDef[]): void {
  writeJson(join(inboxDirPath, INBOX_INBOXES_FILE), { v: 1, inboxes: defs });
}

export function readSessionInboxes(inboxDirPath: string): Map<string, string> {
  const value = readJson(join(inboxDirPath, INBOX_SESSION_INBOXES_FILE)) as { sessions?: unknown } | null;
  const out = new Map<string, string>();
  if (!value || !value.sessions || typeof value.sessions !== "object") return out;
  for (const [session, id] of Object.entries(value.sessions as Record<string, unknown>)) if (isInboxBoxId(id)) out.set(session, id);
  return out;
}

export function writeSessionInboxes(inboxDirPath: string, sessions: ReadonlyMap<string, string>): void {
  const kept = [...sessions].slice(-SESSIONS_MAX);
  writeJson(join(inboxDirPath, INBOX_SESSION_INBOXES_FILE), { v: 1, sessions: Object.fromEntries(kept) });
}

/** The Inboxes in order (the first always there), read fresh from disk. */
export function inboxesOnDisk(inboxDirPath: string): InboxDef[] {
  return inboxesInOrder(readInboxDefs(inboxDirPath));
}

export { INBOX_FIRST_ID };
