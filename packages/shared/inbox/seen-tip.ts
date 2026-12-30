/**
 * A one-time tip that counts as shown only once it was seen (the owner's Inbox stamped the message rail tip as the
 * window reloaded for an update, and it was never on screen). Shared by the message rail tip (ticks-tip.ts) and the
 * Sidebar tip (sidebar-tip.ts); each keeps its own rule for when it is due, this keeps the claim:
 *
 *  - `step: "hold"`: a page about to draw the card holds it for its key (`heldKey`, `heldAt`), so no other window draws
 *    it at the same time; nothing is stamped, so it stays due. Each hold counts (`holds`): the third is final, stamped as
 *    shown at its claim, so a card the person keeps leaving unseen is offered at most `SEEN_TIP_MAX_HOLDS` times ever,
 *    across reloads, windows and devices.
 *  - `step: "keep"`: the page whose card is still up renews its hold (it was hidden or behind another window, and is
 *    looked at again). Never counts.
 *  - `step: "seen"`: the card was on screen in a visible, focused page for a moment, or the person closed it. Stamps
 *    `shownAt` (the gap's start, never again).
 *  - No step (a page from before the split): stamped as shown at its claim, as it always was.
 *
 * Another page's hold lapses `SEEN_TIP_HOLD_MS` after its last claim, so a crashed or closed tab never keeps the tip.
 */

/** A page's hold lapses this long after its last claim, so a crashed or closed tab never keeps it from another window. */
export const SEEN_TIP_HOLD_MS = 2 * 60 * 1000;
/** Offered at most this many times: the last hold is stamped as shown at its claim. */
export const SEEN_TIP_MAX_HOLDS = 3;

export type SeenTipStep = "hold" | "keep";

/** The other such tips' records: while any window holds one of those cards up unseen, no new drawing of this one. */
export type SeenTipOthers = SeenTipSaved | readonly (SeenTipSaved | undefined)[];

/** What the Inbox keeps of such a tip (`inboxReveals.<id>`). */
export interface SeenTipSaved {
  /** Seen, offered `SEEN_TIP_MAX_HOLDS` times, or claimed by a page from before the split: never again. */
  shownAt?: string;
  key?: string;
  /** A page holds it, not seen yet: its key and when it last claimed. */
  heldKey?: string;
  heldAt?: string;
  /** How many times a page drew it unseen. */
  holds?: number;
}

/** Another page's hold, still live at `at` (a clock stepped back counts as lapsed). */
export function seenTipHeldElsewhere(saved: SeenTipSaved | undefined, key: string | null, at: string): boolean {
  if (!saved?.heldAt || !saved.heldKey || saved.heldKey === key) return false;
  const d = Date.parse(at) - Date.parse(saved.heldAt);
  return d >= 0 && d < SEEN_TIP_HOLD_MS;
}

/** The record without its hold. */
function unheld<T extends SeenTipSaved>(saved: T | undefined): T {
  const { heldKey: _key, heldAt: _at, ...rest } = saved ?? ({} as T);
  return rest as T;
}

/**
 * A page claims the tip at `at`; `due`: the tip's own rule says it may show. `show`: the page draws it (or keeps it up).
 * `save`: what to write, or null for nothing. `other`: the other such tips' records: while any window holds one of those
 * cards up, unseen (so its `shownAt`, which starts the 40-minute gap, is not written yet), no new drawing of this one.
 */
export function seenTipClaim<T extends SeenTipSaved>(saved: T | undefined, due: boolean, key: string | null, at: string, step: SeenTipStep | null, other?: SeenTipOthers): { show: boolean; save: T | null } {
  // The same page again once it is stamped: a retry after a lost answer, or its card still up. A new drawing never.
  if (step !== "hold" && key && saved?.shownAt && saved.key === key) return { show: true, save: null };
  if (!due || seenTipHeldElsewhere(saved, key, at)) return { show: false, save: null };
  const others: readonly (SeenTipSaved | undefined)[] = Array.isArray(other) ? other : [other as SeenTipSaved | undefined];
  if (step !== "keep" && others.some((one) => !one?.shownAt && seenTipHeldElsewhere(one, null, at))) return { show: false, save: null };
  if (step === null) return { show: true, save: { ...unheld(saved), shownAt: at, ...(key ? { key } : {}) } };
  if (!key) return { show: false, save: null };
  // Renewing a hold is only for the page whose hold it is: one that lapsed into another's hands draws a new one.
  if (step === "keep") return saved?.heldKey === key ? { show: true, save: { ...saved, heldKey: key, heldAt: at } } : { show: false, save: null };
  const before = saved?.holds;
  const holds = (typeof before === "number" && Number.isFinite(before) && before > 0 ? Math.floor(before) : 0) + 1;
  if (holds >= SEEN_TIP_MAX_HOLDS) return { show: true, save: { ...unheld(saved), holds, shownAt: at, key } };
  return { show: true, save: { ...(saved ?? ({} as T)), holds, heldKey: key, heldAt: at } };
}

/** The claim at `at` was written (read back: a read-only data dir writes nothing, and then nothing shows). */
export function seenTipWritten(kept: SeenTipSaved | undefined, at: string): boolean {
  return kept?.heldAt === at || kept?.shownAt === at;
}

/**
 * The page that holds the tip says at `at` it was seen: what to write, or null for nothing. `seen`: it is shown for good
 * now. Only the page whose hold it is, or any page once no other page holds it (its hold lapsed while the card stayed up).
 */
export function seenTipSeen<T extends SeenTipSaved>(saved: T | undefined, key: string, at: string): { seen: boolean; save: T | null } {
  if (saved?.shownAt) return { seen: saved.key === key, save: null };
  if (seenTipHeldElsewhere(saved, key, at)) return { seen: false, save: null };
  return { seen: true, save: { ...unheld(saved), shownAt: at, key } };
}
