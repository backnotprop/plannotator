import { statSync } from "node:fs";
import { INBOX_SESSION_OFF_SEEN_WRITE_MS, inboxSessionOffLapsesAt, type InboxSessionOffEntry, inboxSessionsOffPath, readInboxSessionsOff, touchInboxSessionOff, writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";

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
    return entry && now() < inboxSessionOffLapsesAt(entry) ? entry : null;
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
    if (!entry || now() - entry.seen < INBOX_SESSION_OFF_SEEN_WRITE_MS) return;
    write(() => touchInboxSessionOff(options.dataDir, session, now()));
    lapse();
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  const lapse = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    let next = Number.POSITIVE_INFINITY;
    for (const [session, entry] of Object.entries(sessions())) {
      const at = inboxSessionOffLapsesAt(entry);
      if (now() >= at) options.apply(session, false);
      else next = Math.min(next, at);
    }
    if (!Number.isFinite(next)) return;
    timer = setTimeout(lapse, Math.min(next - now() + 1, 2 ** 31 - 1));
    (timer as { unref?: () => void }).unref?.();
  };
  (setTimeout(lapse, 0) as { unref?: () => void }).unref?.();

  const isOff = (session: string): boolean => {
    const entry = entryOf(session);
    if (!entry) return false;
    if (options.statusOf(session) !== "dead") return true;
    write(() => writeInboxSessionOff(options.dataDir, entry.host, session, false, now()));
    options.apply(session, false);
    return false;
  };

  const refresh = (session: string): boolean => {
    cache = null;
    const off = isOff(session);
    options.apply(session, off);
    lapse();
    return off;
  };

  return { isOff, seen, refresh };
}

export function inboxOffHold(sessionsOff: Pick<InboxSessionsOff, "isOff">, keepsItsOwn: (session: string) => boolean): (session: string) => boolean {
  return (session) => !keepsItsOwn(session) && sessionsOff.isOff(session);
}
