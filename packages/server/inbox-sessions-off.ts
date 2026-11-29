import { statSync } from "node:fs";
import { type InboxSessionOffEntry, inboxSessionsOffPath, readInboxSessionsOff, writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";

export interface InboxSessionsOff {
  isOff: (session: string) => boolean;
  refresh: (session: string) => boolean;
  check: () => void;
}

export function createInboxSessionsOff(options: {
  dataDir: string;
  statusOf: (session: string) => "alive" | "dead" | null;
  apply: (session: string, off: boolean) => void;
}): InboxSessionsOff {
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
    if (cache?.key !== key) cache = { key, sessions: readInboxSessionsOff(options.dataDir) };
    return cache.sessions;
  };

  const isOff = (session: string): boolean => {
    const entry = session ? sessions()[session] : undefined;
    if (!entry) return false;
    if (options.statusOf(session) !== "dead") return true;
    cache = null;
    options.apply(session, false);
    try {
      writeInboxSessionOff(options.dataDir, entry.host, session, false);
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

  const check = (): void => {
    for (const session of Object.keys(sessions())) isOff(session);
  };

  return { isOff, refresh, check };
}

export function inboxOffHold(sessionsOff: Pick<InboxSessionsOff, "isOff">, keepsItsOwn: (session: string) => boolean): (session: string) => boolean {
  return (session) => !keepsItsOwn(session) && sessionsOff.isOff(session);
}
