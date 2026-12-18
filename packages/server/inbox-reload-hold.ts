/**
 * Which outdated Claude Code sessions are not reloaded by themselves, and when
 * they are (docs/agent-guides/claude-code-mod.md, "Agents reload when written
 * to"). An agent a coordinator looks after, and one whose threads are all
 * archived, is offered the reload only when something waits for it: its items
 * are held back while the offer is out, so it reloads before the turn they
 * start. Every other session is offered it as before.
 */
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import type { InboxMessage } from "@plannotator/shared/inbox/store";

/** The longest waiting items are held for a reload; then they go to the old version, and it is not held again. */
export const INBOX_RELOAD_HOLD_MS = 15_000;

export interface ReloadQuietDeps {
  /** The coordinator switch. */
  on(): boolean;
  coordinators(): readonly InboxCoordinator[];
  /** The session that owns the thread now. */
  owner(threadId: string): string | null;
  /** The threads the session wrote in. */
  wrote(session: string): readonly { thread_id: string; archived: boolean }[];
  messages(threadId: string): readonly Pick<InboxMessage, "coordinator_note">[];
}

const HANDED_WORK: ReadonlySet<string> = new Set(["start", "send", "tell"]);

/** `sessions`: the one that polls and the ones its conversation had before. */
export function reloadsOnlyWhenWritten(sessions: readonly string[], deps: ReloadQuietDeps): boolean {
  const owns = (threadId: string) => {
    const owner = deps.owner(threadId);
    return owner !== null && sessions.includes(owner);
  };
  const all = deps.coordinators();
  const live = deps.on() ? all.filter((c) => !c.ended_at) : [];
  // A coordinator itself is the person's: it reloads as their own sessions do.
  if (live.some((c) => owns(c.thread_id))) return false;
  if (live.some((c) => c.managed.some((m) => !m.released_at && !m.machine && owns(m.thread_id)))) return true;
  const mine = sessions.flatMap((session) => deps.wrote(session)).filter((row) => owns(row.thread_id));
  // A coordinator this Inbox does not have is on a linked computer.
  const known = new Set(all.map((c) => c.id));
  const fromElsewhere = (threadId: string) =>
    deps.messages(threadId).some(({ coordinator_note: note }) => !!note && HANDED_WORK.has(note.kind) && !known.has(note.coordinator));
  if (mine.some((row) => !row.archived && fromElsewhere(row.thread_id))) return true;
  return mine.length > 0 && mine.every((row) => row.archived);
}

type Hold =
  | { version: string; phase: "quiet" }
  | { version: string; phase: "reloading"; until: number }
  | { version: string; phase: "gave_up" };

export interface ReloadStep {
  /** Send the reload offer on this answer. */
  offer: boolean;
  /** Keep the waiting items back for this much longer; null: hand them over. */
  holdMs: number | null;
  /** The first answer of a hold: it goes at once, so the offer arrives. */
  first: boolean;
}

export function createReloadHold(now: () => number) {
  const holds = new Map<string, Hold>();
  const step = (offer: boolean, holdMs: number | null = null, first = false): ReloadStep => ({ offer, holdMs, first });
  return {
    /** The session is up to date again, or has no reload to run. */
    clear(session: string): void {
      holds.delete(session);
    },
    next(session: string, input: { version: string; waiting: boolean; busy: boolean; onlyWhenWritten: () => boolean }): ReloadStep {
      let hold = holds.get(session);
      if (hold && hold.version !== input.version) hold = undefined;
      const { version } = input;
      if (!input.waiting) {
        if (hold?.phase === "gave_up") return step(false);
        if (!input.onlyWhenWritten()) {
          holds.delete(session);
          return step(true);
        }
        holds.set(session, { version, phase: "quiet" });
        return step(false);
      }
      // Already quiet counts even if its words just reopened the thread.
      if (!hold && !input.onlyWhenWritten()) return step(true);
      if (hold?.phase === "gave_up") return step(false);
      if (input.busy) {
        if (!hold) holds.set(session, { version, phase: "quiet" });
        return step(false);
      }
      const first = hold?.phase !== "reloading";
      const until = hold?.phase === "reloading" ? hold.until : now() + INBOX_RELOAD_HOLD_MS;
      if (now() >= until) {
        holds.set(session, { version, phase: "gave_up" });
        return step(false);
      }
      holds.set(session, { version, phase: "reloading", until });
      return step(true, until - now(), first);
    },
  };
}
