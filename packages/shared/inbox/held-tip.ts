/**
 * The "straight into the list" tip (the owner, 2026-12-09: "next time it appears, we could have like a little driver.js
 * thing that says, hey, if you just want new messages to go into the list, turn on this setting. Otherwise ignored."):
 * the next time the "N new · Show" line appears while Settings' "Put new messages straight into the list" is off, a
 * small card hangs from the line with Turn on and Not now. Once for the person, on any window or phone, then never.
 *
 * Pure, as the Group tip (band-tip.ts): the Inbox server (packages/server/inbox.ts) builds the state from config.json,
 * reports `due` to the page (`GET /api/inbox/settings` `reveal.held_tip`, only outside a dialog's gap and while the
 * setting is off) and spends the claim (`POST /api/inbox/reveal` `id: "held_tip"`), which stamps config.json
 * `inboxReveals.held_tip` with the page's key, so that page's retry after a lost answer is shown it again and no other
 * window is. Its tenure is the Sidebar tip's (a day after first use: day 0 is the tour's), and it keeps the gap both
 * ways, as the Search tip: claimed only while the line of one-time dialogs is free, and its show starts the gap.
 */
import { SIDEBAR_TIP_TENURE_MS } from "./sidebar-tip";

/** What config.json keeps: `inboxReveals.held_tip`. */
export interface HeldTipSaved {
  shownAt?: string;
  key?: string;
}

export interface HeldTipState {
  /** The person's first use of the Inbox (an ISO time), or null while it is not known (nothing in the store yet). */
  firstUseAt: string | null;
  /** This Inbox keeps first use (a release build). A dev build keeps none, so it asks for no tenure. */
  tenure: boolean;
  /** Settings' "Put new messages straight into the list" is on: there is no line, so nothing to tell. */
  straightIn: boolean;
  saved: HeldTipSaved | undefined;
}

function tenured(state: HeldTipState, now: number): boolean {
  if (!state.tenure) return true;
  const first = state.firstUseAt ? Date.parse(state.firstUseAt) : NaN;
  return Number.isFinite(first) && now - first >= SIDEBAR_TIP_TENURE_MS;
}

/** The tip may show on this Inbox at `at`: what settings report as `reveal.held_tip` (with the line's gap free). */
export function heldTipDue(state: HeldTipState, at: string): boolean {
  return !state.saved?.shownAt && !state.straightIn && tenured(state, Date.parse(at));
}

/**
 * A page whose line just appeared claims the tip at `at`. `show`: the page draws it. `save`: what to write to
 * config.json (`inboxReveals.held_tip`), or null for nothing. The same page's key again (a retry after a lost answer)
 * is shown it again without a write; any other claim once it is stamped gets no.
 */
export function heldTipClaim(state: HeldTipState, key: string | null, at: string): { show: boolean; save: HeldTipSaved | null } {
  if (state.saved?.shownAt) return { show: !!key && state.saved.key === key, save: null };
  if (!heldTipDue(state, at)) return { show: false, save: null };
  return { show: true, save: { shownAt: at, ...(key ? { key } : {}) } };
}
