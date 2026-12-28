/**
 * Plannotator Inbox: a conversation that goes on under a new session id.
 *
 * A person's reply goes to a session id (the author of the message it
 * answers, or the session it is addressed to), and that session's connection
 * polls for it. When the host gives a conversation a new id (Claude Code's
 * branch of a conversation: the new transcript names the session it came
 * from; its hand-over to a new session: the old transcript names the new
 * one), the old id never polls again, and a reply would wait on it for good.
 *
 * So a connection may say, on every poll, which session ids its conversation
 * continues (`continues`, set by the host from its own records, never by the
 * model). While a session it continues is not live, the continuing session
 * stands in for it: it is handed what waits for the old id, and the old id
 * reads as there. Nothing is written for it: the store's routing is unchanged,
 * and a claim lasts as long as its session keeps polling with it.
 *
 * The poll may also say which of those ids the host itself handed over to
 * this conversation (`handed_over`: Claude Code's `continued-in` record in
 * the old transcript, with no turn after it there). Such an id is taken over:
 * its waiting items are the continuing session's even while the old id still
 * polls (issue #4208: something kept polling as the old id for hours, and the
 * person's new threads waited on it), and the old id's own poll is handed
 * none of them.
 *
 * The rules, all of them here:
 * - A live session keeps its own, unless a live session the host handed it
 *   over to takes it over. Nothing else is inherited from a session whose
 *   connection polls (a fork where both conversations go on).
 * - A session that is taken over is nobody's heir: what it would inherit goes
 *   to the session that took it over.
 * - A line stops at its first live session that is not taken over: with
 *   A → B → C and B live, C inherits nothing of A's (B is the nearer
 *   continuation) unless the host handed B over to C.
 * - One heir at a time: a handed-over claim comes before any other; among
 *   equals, the first live session to stand in for an old id keeps it while
 *   it is live and still claims it, and another takes over only after that.
 * - The old id polling again takes everything back at once, unless it is
 *   taken over; and when its taker stops polling or no longer says it was
 *   handed over (the person went back to the old session), it is the old id's
 *   own again.
 * - Two live sessions whose claims name each other take nothing from each
 *   other.
 */

/** The most session ids one poll's `continues` may name. */
export const INBOX_CONTINUES_MAX = 8;
/** The longest session id a claim may name. */
const SESSION_ID_MAX = 200;

/** A poll's `continues` as a list of session ids, nearest first: a string or an array of strings, never `self`. */
export function parseInboxContinues(value: unknown, self: string): string[] {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || id.length > SESSION_ID_MAX || id === self || out.includes(id)) continue;
    out.push(id);
    if (out.length >= INBOX_CONTINUES_MAX) break;
  }
  return out;
}

/**
 * A poll's `handed_over` (INBOX_HANDED_OVER_POLL_FIELD): the ids of its `continues` that the host itself handed over
 * to this conversation, as a string or a list. An id that is not in `continues` is no claim and is dropped.
 */
export function parseInboxHandedOver(value: unknown, continues: readonly string[]): string[] {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  const out: string[] = [];
  for (const item of list) {
    const id = typeof item === "string" ? item.trim() : "";
    if (continues.includes(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

export interface InboxContinuations {
  /**
   * `heir`'s poll said which sessions its conversation continues (nearest first), and which of those the host
   * handed over to it (`handedOver`, a part of `continues`); an empty `continues` withdraws the claim.
   */
  claim(heir: string, continues: readonly string[], handedOver?: readonly string[]): void;
  /** Every session `heir`'s conversation continues, nearest first, through the claims of the sessions it names. */
  lineOf(heir: string): string[];
  /** The sessions `heir` stands in for now, nearest first; empty when `heir` is not live or is taken over itself. */
  inheritedBy(heir: string): string[];
  /** The live session standing in for `session` now, or null: `session` is live itself and not taken over, or nobody continues it. */
  heirOf(session: string): string | null;
  /** Every session `session`'s conversation goes on under or came from: the one that answers for it now first, then nearest first. */
  familyOf(session: string): string[];
  /** Every session some claim names. */
  claimed(): string[];
  /** Who stands in for whom now, as one string: it changes when an heir arrives, goes, or the old id comes back. */
  signature(): string;
}

export function createInboxContinuations(deps: { isLive(session: string): boolean }): InboxContinuations {
  /** heir → the sessions its poll named, nearest first. */
  const claims = new Map<string, string[]>();
  /** heir → the sessions of its claim the host handed over to it. */
  const handed = new Map<string, ReadonlySet<string>>();
  /** old id → the session standing in for it. */
  const holders = new Map<string, string>();

  const handedTo = (heir: string, session: string): boolean => handed.get(heir)?.has(session) === true;

  const lineOf = (heir: string): string[] => {
    const out: string[] = [];
    const walk = (session: string) => {
      for (const named of claims.get(session) ?? []) {
        if (named === heir || out.includes(named)) continue;
        out.push(named);
        walk(named);
      }
    };
    walk(heir);
    return out;
  };

  /** The part of `heir`'s line it may stand in for: up to, not including, its first live session not handed over to it. */
  const reachOf = (heir: string): string[] => {
    const out: string[] = [];
    for (const session of lineOf(heir)) {
      if (deps.isLive(session) && !handedTo(heir, session)) break;
      out.push(session);
    }
    return out;
  };

  /** Whether `heir` may stand in for `session` now. `seen`: the sessions whose heir is being worked out (claims that go round). */
  const holds = (heir: string, session: string, seen: ReadonlySet<string>): boolean => {
    if (heir === session || !deps.isLive(heir) || !reachOf(heir).includes(session)) return false;
    // A live session only by the host's own hand-over, and never by one whose claims name each other.
    if (deps.isLive(session) && (!handedTo(heir, session) || lineOf(session).includes(heir))) return false;
    // A session taken over itself is nobody's heir.
    return heirOf(heir, seen) === null;
  };

  function heirOf(session: string, seen: ReadonlySet<string> = new Set()): string | null {
    // A live session nobody says was handed over to them is its own (most sessions: nothing to look at).
    if (seen.has(session) || (deps.isLive(session) && ![...handed.values()].some((ids) => ids.has(session)))) {
      if (!seen.has(session)) holders.delete(session);
      return null;
    }
    const next = new Set(seen).add(session);
    const able = [...claims.keys()].filter((heir) => holds(heir, session, next));
    const handedOver = able.filter((heir) => handedTo(heir, session));
    const best = handedOver.length > 0 ? handedOver : able;
    const current = holders.get(session);
    const heir = current !== undefined && best.includes(current) ? current : (best[0] ?? null);
    if (heir === null) holders.delete(session);
    else holders.set(session, heir);
    return heir;
  }

  return {
    claim(heir, continues, handedOver = []) {
      if (continues.length === 0) {
        claims.delete(heir);
        handed.delete(heir);
        return;
      }
      claims.set(heir, [...continues]);
      const ids = new Set(handedOver.filter((id) => continues.includes(id)));
      if (ids.size > 0) handed.set(heir, ids);
      else handed.delete(heir);
    },
    lineOf,
    inheritedBy: (heir) => (deps.isLive(heir) ? reachOf(heir).filter((session) => heirOf(session) === heir) : []),
    heirOf: (session) => heirOf(session),
    familyOf: (session) => {
      const now = heirOf(session) ?? session;
      return [...new Set([now, ...lineOf(now), session, ...[...claims.keys()].filter((later) => lineOf(later).includes(session))])];
    },
    claimed: () => [...new Set([...claims.values()].flat())],
    signature: () =>
      [...new Set([...claims.values()].flat())]
        .sort()
        .flatMap((session) => {
          const heir = heirOf(session);
          return heir ? [`${session}>${heir}`] : [];
        })
        .join(","),
  };
}
