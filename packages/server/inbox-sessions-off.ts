import { statSync } from "node:fs";
import { INBOX_SESSION_OFF_SEEN_WRITE_MS, INBOX_SESSION_OFF_UNSEEN_MS, type InboxSessionOffEntry, inboxSessionsOffPath, readInboxSessionsOff, touchInboxSessionOff, writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";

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

  const write = (change: () => void): void => {
    cache = null;
    try {
      change();
    } catch {
      return;
    }
  };

  const seen = (session: string): void => {
    const entry = entryOf(session);
    if (entry && now() - entry.seen >= INBOX_SESSION_OFF_SEEN_WRITE_MS) write(() => touchInboxSessionOff(options.dataDir, session, now()));
  };

  const isOff = (session: string): boolean => {
    const entry = entryOf(session);
    if (!entry) return false;
    if (options.statusOf(session) !== "dead") return true;
    write(() => writeInboxSessionOff(options.dataDir, entry.host, session, false, now()));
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

export function inboxOffHold(sessionsOff: Pick<InboxSessionsOff, "isOff">, keepsItsOwn: (session: string) => boolean): (session: string) => boolean {
  return (session) => !keepsItsOwn(session) && sessionsOff.isOff(session);
}
