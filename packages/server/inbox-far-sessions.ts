/**
 * The sessions of this computer that wrote in a linked computer's thread, or were handed a wake from one: the message
 * is only there, so a restarted Inbox would not know them (`far-sessions.json` in the Inbox folder). Written when a
 * session is new, or once a day; past FAR_SESSIONS_KEPT the one noted longest ago goes.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { INBOX_SESSION_ID_PATTERN } from "@plannotator/core/inbox-types";

export const FAR_SESSIONS_KEPT = 1_000;
const REFRESH_MS = 24 * 60 * 60_000;

export interface FarSession {
  host: string;
  at: number;
  /** The folder it last wrote from. */
  path?: string;
}

export function createInboxFarSessions(dir: string, now: () => number = Date.now) {
  const file = join(dir, "far-sessions.json");
  const sessions = new Map<string, FarSession>();
  try {
    const kept = (JSON.parse(readFileSync(file, "utf8")) as { sessions: Record<string, FarSession> }).sessions;
    for (const [session, { host, at, path }] of Object.entries(kept).sort((a, b) => a[1].at - b[1].at)) {
      if (INBOX_SESSION_ID_PATTERN.test(session) && typeof host === "string" && Number.isFinite(at)) sessions.set(session, { host, at, ...(typeof path === "string" ? { path } : {}) });
    }
  } catch {
    // None yet, or unreadable: nothing is known from it.
  }
  return {
    note: (session: unknown, host: unknown, folder?: unknown): void => {
      if (typeof session !== "string" || !INBOX_SESSION_ID_PATTERN.test(session) || typeof host !== "string" || !host || host.length > 64) return;
      const before = sessions.get(session);
      const path = typeof folder === "string" && isAbsolute(folder) ? folder : before?.path;
      if (before && before.host === host && before.path === path && now() - before.at < REFRESH_MS) return;
      sessions.delete(session);
      sessions.set(session, { host, at: now(), ...(path ? { path } : {}) });
      while (sessions.size > FAR_SESSIONS_KEPT) sessions.delete(sessions.keys().next().value as string);
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const temp = `${file}.${process.pid}.tmp`;
        writeFileSync(temp, `${JSON.stringify({ v: 1, sessions: Object.fromEntries(sessions) })}\n`, { mode: 0o600 });
        renameSync(temp, file);
      } catch {
        // Known until this Inbox stops.
      }
    },
    get: (session: string): FarSession | null => sessions.get(session) ?? null,
    ofHost: (host: string): string[] => [...sessions].filter(([, one]) => one.host === host).map(([session]) => session),
  };
}
