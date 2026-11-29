import { statSync } from "node:fs";
import { INBOX_SESSION_OFF_MS, type InboxSessionOffEntry, inboxSessionsOffPath, readInboxSessionsOff, writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";

export interface InboxSessionsOff {
  isOff: (session: string) => boolean;
  refresh: (session: string) => boolean;
  stop: () => void;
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
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const sessions = (): Record<string, InboxSessionOffEntry> => {
    let key = "";
    try {
      const stat = statSync(path);
      key = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return {};
    }
    if (cache?.key !== key) cache = { key, sessions: readInboxSessionsOff(options.dataDir, null) };
    return cache.sessions;
  };

  const expireLater = (session: string, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(session);
      options.apply(session, isOff(session));
    }, ms);
    (timer as { unref?: () => void }).unref?.();
    timers.set(session, timer);
  };

  const isOff = (session: string): boolean => {
    const entry = session ? sessions()[session] : undefined;
    if (!entry) return false;
    const at = now();
    if (at < entry.at || at - entry.at >= INBOX_SESSION_OFF_MS) return false;
    if (options.statusOf(session) !== "dead") {
      if (!timers.has(session)) expireLater(session, entry.at + INBOX_SESSION_OFF_MS - at + 1);
      return true;
    }
    try {
      writeInboxSessionOff(options.dataDir, entry.host, session, false, at);
    } catch {
      return false;
    }
    return false;
  };

  const refresh = (session: string): boolean => {
    clearTimeout(timers.get(session));
    timers.delete(session);
    const off = isOff(session);
    options.apply(session, off);
    return off;
  };

  return {
    isOff,
    refresh,
    stop: () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
