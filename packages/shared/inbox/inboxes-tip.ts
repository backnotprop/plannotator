/**
 * The New Inbox tip (the owner, 2026-11-30: a one-time tip pointing at the sidebar's header, "Want a separate Inbox?
 * Add one here."; packages/inbox/inboxes/newInboxTip.ts draws it). The Group and message rail tips' sibling, pure the
 * same way: the Inbox server (packages/server/inbox.ts) builds the state, reports `due` to the page (`GET
 * /api/inbox/settings` `reveal.inboxes_tip`) and spends the claim (`POST /api/inbox/reveal` `id: "inboxes_tip"`).
 *
 * Who: the person's pages, a day or more after first use (the Sidebar tip's tenure: never on a first-run day, which has
 * the tour), until it was shown once, and only while the person has never had a second Inbox: once one was made (and
 * deleted since or not), they found it. The card opened before the tip ever showed retires it too (`used`). Outside
 * the line of one-time dialogs (reveals.ts) but with its 40-minute gap both ways, as the other tips.
 */
import { SIDEBAR_TIP_TENURE_MS } from "./sidebar-tip";

/** What config.json keeps: `inboxReveals.inboxes_tip`. */
export interface InboxesTipSaved {
  shownAt?: string;
  key?: string;
  /** The person opened the Inboxes card before the tip ever showed: it never will (`inboxesTipUsed`). */
  usedAt?: string;
}

export interface InboxesTipState {
  /** An Inbox besides the first was ever made (store `inboxes.hadAnother()`). */
  hadAnother: boolean;
  /** The person's first use of the Inbox (an ISO time), or null while it is not known (nothing in the store yet). */
  firstUseAt: string | null;
  /** This Inbox keeps first use (a release build). A dev build keeps none, so it asks for no tenure. */
  tenure: boolean;
  saved: InboxesTipSaved | undefined;
}

function tenured(state: InboxesTipState, now: number): boolean {
  if (!state.tenure) return true;
  const first = state.firstUseAt ? Date.parse(state.firstUseAt) : NaN;
  return Number.isFinite(first) && now - first >= SIDEBAR_TIP_TENURE_MS;
}

/** The tip may show on this Inbox at `at`: what settings report as `reveal.inboxes_tip` (with the line's gap free). */
export function inboxesTipDue(state: InboxesTipState, at: string): boolean {
  return !state.hadAnother && !state.saved?.shownAt && tenured(state, Date.parse(at));
}

/**
 * A page about to show the tip claims it at `at`. `show`: the page draws it. `save`: what to write to config.json, or
 * null for nothing. The same page's key again (a retry after a lost answer) is shown it again without a write.
 */
export function inboxesTipClaim(state: InboxesTipState, key: string | null, at: string): { show: boolean; save: InboxesTipSaved | null } {
  if (key && state.saved?.shownAt && !state.saved.usedAt && state.saved.key === key && !state.hadAnother) return { show: true, save: null };
  if (!inboxesTipDue(state, at)) return { show: false, save: null };
  return { show: true, save: { ...state.saved, shownAt: at, ...(key ? { key } : {}) } };
}

/** The card opened before the tip ever showed: stamped so it never shows (whatever the tenure or the gap). */
export function inboxesTipUsed(state: InboxesTipState, at: string): InboxesTipSaved | null {
  if (state.saved?.shownAt) return null;
  return { ...state.saved, shownAt: at, usedAt: at };
}
