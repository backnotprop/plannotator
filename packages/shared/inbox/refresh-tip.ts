/**
 * The Refresh tip (the owner, 2026-12-19: "let users know they can click inbox to refresh like early on in their usage
 * period and they never showed again"): a one-time card at the Inbox control (the sidebar's Inbox row, or the list's
 * title) that says a click there refreshes the list. The Sidebar tip's sibling (sidebar-tip.ts), pure the same way: the
 * Inbox server (packages/server/inbox.ts) reports `due` (`GET /api/inbox/settings` `reveal.refresh_tip`) and spends the
 * claim (`POST /api/inbox/reveal` `id: "refresh_tip"`). Shown means seen (seen-tip.ts).
 *
 * Who: a day or more after the person's first use (as the Sidebar tip), until it was shown once, and never once the
 * person refreshed by clicking Inbox themselves (`step: "used"` keeps `refreshedAt`; it starts no gap, as it was never
 * shown). Outside the line of one-time dialogs, keeping its 40-minute gap both ways (`tipFree`, `tipShownAt`).
 */
import { SIDEBAR_TIP_TENURE_MS } from "./sidebar-tip";
import { seenTipClaim, seenTipSeen, type SeenTipOthers, type SeenTipSaved, type SeenTipStep } from "./seen-tip";

/** What the Inbox keeps: `inboxReveals.refresh_tip`. */
export interface RefreshTipSaved extends SeenTipSaved {
  /** The person refreshed by clicking Inbox before the tip was seen: not needed, never shown. */
  refreshedAt?: string;
}

export interface RefreshTipState {
  /** The person's first use of the Inbox (an ISO time), or null while it is not known. */
  firstUseAt: string | null;
  /** This Inbox keeps first use (a release build). A dev build keeps none, so it asks for no tenure. */
  tenure: boolean;
  saved: RefreshTipSaved | undefined;
  /** The Sidebar tip's and the message rail pointer's records: no new drawing while a window holds one of them unseen. */
  other?: SeenTipOthers;
}

function tenured(state: RefreshTipState, now: number): boolean {
  if (!state.tenure) return true;
  const first = state.firstUseAt ? Date.parse(state.firstUseAt) : NaN;
  return Number.isFinite(first) && now - first >= SIDEBAR_TIP_TENURE_MS;
}

/** The tip may show on this Inbox at `at`: what settings report as `reveal.refresh_tip`. */
export function refreshTipDue(state: RefreshTipState, at: string): boolean {
  return !state.saved?.refreshedAt && !state.saved?.shownAt && tenured(state, Date.parse(at));
}

/** A page about to show the tip claims it at `at` (seen-tip.ts `seenTipClaim`). Never once the person refreshed on their own. */
export function refreshTipClaim(state: RefreshTipState, key: string | null, at: string, step: SeenTipStep | null = null): { show: boolean; save: RefreshTipSaved | null } {
  if (state.saved?.refreshedAt) return { show: false, save: null };
  return seenTipClaim(state.saved, refreshTipDue(state, at), key, at, step, state.other);
}

/** The page that holds the tip says at `at` it was seen (seen-tip.ts `seenTipSeen`). */
export function refreshTipSeen(state: RefreshTipState, key: string, at: string): { seen: boolean; save: RefreshTipSaved | null } {
  return seenTipSeen(state.saved, key, at);
}

/** The person clicked Inbox to refresh before the tip was seen: what to write (`refreshedAt`), or null when nothing changes. */
export function refreshTipUsed(saved: RefreshTipSaved | undefined, at: string): RefreshTipSaved | null {
  if (saved?.shownAt || saved?.refreshedAt) return null;
  const { heldKey: _key, heldAt: _at, ...rest } = saved ?? {};
  return { ...rest, refreshedAt: at };
}
