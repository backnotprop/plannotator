/**
 * Whether an agent session works in other threads than the one shown (the person, 2026-12-17: an orchestrator's own
 * steps under one of its threads "makes no sense ... it's misleading"). Such a thread shows no running action line, only
 * its checklist and a wait on the person in the agent's terminal (inbox-outside-steps.ts, a launch's `run.quiet`).
 *
 * Another thread counts when the session wrote in it or a person's message there waits on it, the thread is not
 * archived, and something happened in it in the last `SHARED_DAYS` days. A coordinator's own chat is never quiet: it is
 * that agent's own chat. What a session's threads are is read again at most every `HELD_MS`, so a line never flickers.
 */

export const SHARED_DAYS = 3;
const HELD_MS = 10_000;

interface SessionThread {
  thread_id: string;
  resolved_at: string | null;
  last_at: string;
}

export interface SharedSessionsDeps {
  /** The threads the session wrote in. */
  wrote(session: string): readonly SessionThread[];
  /** The threads where a person's message waits on it. */
  asked(session: string): readonly string[];
  /** A live coordinator's own chat. */
  ownChat(thread: string): boolean;
  now(): number;
}

export function createSharedSessions(deps: SharedSessionsDeps) {
  const held = new Map<string, { at: number; open: readonly string[] }>();
  const openOf = (session: string): readonly string[] => {
    const now = deps.now();
    const kept = held.get(session);
    if (kept && now - kept.at < HELD_MS) return kept.open;
    const since = now - SHARED_DAYS * 86_400_000;
    const open = [...deps.wrote(session).filter((row) => row.resolved_at === null && Date.parse(row.last_at) >= since).map((row) => row.thread_id), ...deps.asked(session)];
    held.set(session, { at: now, open });
    return open;
  };
  return {
    /** The open threads of `sessions` (a session and the ones it continues). */
    open(sessions: readonly string[]): string[] {
      return [...new Set(sessions.flatMap(openOf))];
    },
    /** Whether any of `sessions` (a session and the ones it continues) works in an open thread other than `thread`. */
    elsewhere(sessions: readonly string[], thread: string): boolean {
      return !deps.ownChat(thread) && sessions.some((session) => openOf(session).some((other) => other !== thread));
    },
  };
}
export type SharedSessions = ReturnType<typeof createSharedSessions>;
