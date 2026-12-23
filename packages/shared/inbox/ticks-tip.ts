/**
 * The message rail pointer (the owner, 2026-12-13: "I don't think we should show the content rail by default, but in
 * the drop-down above the message, we can have an option to show the content rail. Once somebody has a message like
 * longer than five or so, we can add a driver.js thing for one time and just say, hey, if you want to use the content
 * rail it's there. For all users they should see that."): a one-time card at the thread's ⋯ button saying the rail is
 * in that menu. The Search tip's sibling (search-tip.ts), pure the same way: the Inbox server (packages/server/inbox.ts)
 * builds the state from config.json, reports `due` to the page (`GET /api/inbox/settings` `reveal.rail_tip`) and spends
 * the claim (`POST /api/inbox/reveal` `id: "rail_tip"`).
 *
 * Who: every person whose rail is off (config.json `inboxThreadTicks` not true), until it was shown once. Its own
 * record (`inboxReveals.rail_tip`), so someone who saw the earlier tip beside the rail (`ticks_tip`) sees this one too.
 * It stands outside the order of the line of one-time dialogs (reveals.ts) but keeps its 40-minute gap both ways, as
 * the other tips do (the server: `tipFree`, `RevealState.tipShownAt`).
 *
 * Shown means seen (seen-tip.ts, shared with the Sidebar tip): a page's claim (`step: "hold"`) only holds it for that
 * page, the page says it was seen (`step: "seen"`) once the card was on screen in a visible, focused page for a moment
 * or the person closed it, and the third hold is final.
 */
import { SEEN_TIP_HOLD_MS, seenTipClaim, seenTipSeen, type SeenTipOthers, type SeenTipSaved, type SeenTipStep } from "./seen-tip";

/** A page's hold lapses this long after its last claim, so a crashed or closed tab never keeps it from another window. */
export const TICKS_TIP_HOLD_MS = SEEN_TIP_HOLD_MS;

/** What the Inbox keeps: `inboxReveals.rail_tip`. `shownAt` starts the other tips' gap. */
export type TicksTipSaved = SeenTipSaved;

export interface TicksTipState {
  /** The person turned the rail on (config.json `inboxThreadTicks: true`): they found it. */
  shown: boolean;
  saved: TicksTipSaved | undefined;
  /** The Sidebar and Refresh tips' records: no new drawing while a window holds one of those cards unseen. */
  other?: SeenTipOthers;
}

/** The pointer may show on this Inbox: what settings report as `reveal.rail_tip` (with the line's gap free). */
export function ticksTipDue(state: TicksTipState): boolean {
  return !state.shown && !state.saved?.shownAt;
}

/**
 * A page about to show the pointer claims it at `at` (seen-tip.ts `seenTipClaim`). `show`: the page draws it. `save`:
 * what to write (`inboxReveals.rail_tip`), or null for nothing.
 */
export function ticksTipClaim(state: TicksTipState, key: string | null, at: string, step: SeenTipStep | null = null): { show: boolean; save: TicksTipSaved | null } {
  return seenTipClaim(state.saved, ticksTipDue(state), key, at, step, state.other);
}

/** The page that holds the pointer says at `at` it was seen (seen-tip.ts `seenTipSeen`). */
export function ticksTipSeen(state: TicksTipState, key: string, at: string): { seen: boolean; save: TicksTipSaved | null } {
  return seenTipSeen(state.saved, key, at);
}
