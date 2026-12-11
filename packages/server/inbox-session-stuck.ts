/**
 * Whether a session a reply was delivered to is stuck (core inbox-session-stuck.ts), from what its connection says on
 * its polls and `state` events. Pure: inbox-sessions.ts hands it one session's state and the reply's delivery time.
 * A session that is working normally is never stuck: a turn that started after the reply and is still running reads
 * nothing until INBOX_STUCK_BUSY_MS, and one that ended normally reads nothing at all (the agent chose not to answer
 * in the thread, or answered elsewhere).
 */
import { INBOX_STUCK_BUSY_MS, INBOX_STUCK_NO_TURN_MS, INBOX_STUCK_PROMPT_MS, INBOX_STUCK_TURN_END_MS, type InboxSessionStuckKind } from "@plannotator/core/inbox-session-stuck";
import type { InboxBlockedKind, InboxTurnEnd } from "@plannotator/shared/inbox/connection";

export interface InboxStuckState {
  /** It polls now (or held a poll open in the last INBOX_SESSION_LIVE_MS). */
  live: boolean;
  /** It is still there by the asker grace: not live now, but heard from within INBOX_ASKER_GRACE_MS. */
  withinGrace: boolean;
  lastSeen: number;
  busy: boolean | null;
  /** When the last busy spell this Inbox saw started (its own clock); null: none seen. */
  busySince: number | null;
  /** When its connection says it last went idle (its own clock, the same machine's as the Inbox's); null: not said. */
  idleSince: number | null;
  /** A prompt up in its terminal now, and since when. */
  blocked: { kind: InboxBlockedKind; since: number } | null;
  /** How its last turn ended, when early. */
  turnEnd: InboxTurnEnd | null;
}

/** How far apart two stamps of the same moment may be (a connection's clock and this Inbox's, the delivery's record). */
const SAME_MOMENT_MS = 1_000;

export function inboxSessionStuckOf(state: InboxStuckState, deliveredAt: number, now: number): { kind: InboxSessionStuckKind; since: number } | null {
  if (!state.live) return state.withinGrace ? null : { kind: "ended", since: state.lastSeen };
  if (state.blocked) {
    const since = Math.max(state.blocked.since, deliveredAt);
    return now - since >= INBOX_STUCK_PROMPT_MS ? { kind: state.blocked.kind, since } : null;
  }
  if (state.busy === true) {
    const since = Math.max(state.busySince ?? deliveredAt, deliveredAt);
    return now - since >= INBOX_STUCK_BUSY_MS ? { kind: "busy", since } : null;
  }
  if (state.busy !== false) return null;
  const end = state.turnEnd;
  // The turn that took the reply ended early: refused by a safety check, or interrupted.
  if (end && end.at >= deliveredAt - SAME_MOMENT_MS) {
    return now - end.at >= INBOX_STUCK_TURN_END_MS ? { kind: end.reason === "refusal" ? "refused" : "stopped", since: end.at } : null;
  }
  // No turn since the reply went in: none seen starting after it, and the session's own idle start is before it.
  const turnSeen = state.busySince !== null && state.busySince >= deliveredAt - SAME_MOMENT_MS;
  const restsSinceBefore = state.idleSince === null || state.idleSince <= deliveredAt + SAME_MOMENT_MS;
  if (turnSeen || !restsSinceBefore || now - deliveredAt < INBOX_STUCK_NO_TURN_MS) return null;
  return { kind: end?.reason === "refusal" ? "refused" : "no_turn", since: deliveredAt };
}
