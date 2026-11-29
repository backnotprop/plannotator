import { statSync } from "node:fs";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { INBOX_SESSION_OFF_UNSEEN_MS, type InboxSessionOffEntry, inboxSessionsOffPath, readInboxSessionsOff, touchInboxSessionOff, writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";

const SEEN_WRITE_EVERY_MS = 60 * 60 * 1000;

export interface InboxSessionsOff {
  isOff: (session: string) => boolean;
  seen: (session: string) => void;
  refresh: (session: string) => boolean;
}

export function createInboxSessionsOff(options: {
  dataDir: string;
  statusOf: (session: string) => "alive" | "dead" | null;
  apply: (session: string, off: boolean) => void;
  now?: () => number;
}): InboxSessionsOff {
  const now = () => options.now?.() ?? Date.now();
  const path = inboxSessionsOffPath(options.dataDir);
  let cache: { key: string; sessions: Record<string, InboxSessionOffEntry> } | null = null;

  const sessions = (): Record<string, InboxSessionOffEntry> => {
    let key = "";
    try {
      const stat = statSync(path);
      key = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    } catch {
      return {};
    }
    if (cache?.key !== key) cache = { key, sessions: readInboxSessionsOff(options.dataDir, null) };
    return cache.sessions;
  };

  const entryOf = (session: string): InboxSessionOffEntry | null => {
    const entry = session ? sessions()[session] : undefined;
    return entry && now() - entry.seen < INBOX_SESSION_OFF_UNSEEN_MS ? entry : null;
  };

  const seen = (session: string): void => {
    const entry = entryOf(session);
    if (!entry || now() - entry.seen < SEEN_WRITE_EVERY_MS) return;
    cache = null;
    try {
      touchInboxSessionOff(options.dataDir, session, now());
    } catch {
      return;
    }
  };

  const isOff = (session: string): boolean => {
    const entry = entryOf(session);
    if (!entry) return false;
    const status = options.statusOf(session);
    if (status === "alive") seen(session);
    if (status !== "dead") return true;
    cache = null;
    try {
      writeInboxSessionOff(options.dataDir, entry.host, session, false, now());
    } catch {
      return false;
    }
    return false;
  };

  const refresh = (session: string): boolean => {
    cache = null;
    const off = isOff(session);
    options.apply(session, off);
    return off;
  };

  return { isOff, seen, refresh };
}

export function inboxWakeHolds(withdrawn: (item: InboxMessage) => boolean, sessionsOff: Pick<InboxSessionsOff, "isOff">): (item: InboxMessage, session: string) => boolean {
  return (item, session) => withdrawn(item) || sessionsOff.isOff(session);
}
