/**
 * The Sidebar tip (the owner, 2026-11-09: "the same thing we did for … launch new agents … you can customize the
 * sidebar … a little popover thing, arrow point into it"): a one-time card beside the sidebar that says it can be
 * customized. The Launch tip's sibling (launch-tip.ts), and pure the same way: the Inbox server
 * (packages/server/inbox.ts) builds the state from config.json, reports `due` to the page (`GET /api/inbox/settings`
 * `reveal.sidebar_tip`) and spends the claim (`POST /api/inbox/reveal` `id: "sidebar_tip"`).
 *
 * Who: the person's pages, on an Inbox whose sidebar was never customized (no layout was ever
 * saved: config.json `inboxSidebarRev` counts the saves, so a layout set back to the default still counts), a day or
 * more after the person's first use, until it was shown once. It stands outside the order of the line of one-time
 * dialogs (reveals.ts), but keeps its 40-minute gap both ways (the server: `tipFree`, `RevealState.tipShownAt`): it
 * never shows within the gap of a dialog, and no dialog follows it within the gap. It writes only
 * `inboxReveals.sidebar_tip`. Shown means seen, as the message rail tip (seen-tip.ts): today's page holds it for its
 * key (`step: "hold"`) and says when it was seen (`step: "seen"`); the third hold is final. A page from before the split
 * sends no step: its claim stamps it at once, with the page's key so that page's retry after a lost answer is shown it
 * again and no other window is.
 */
import { seenTipClaim, seenTipSeen, type SeenTipOthers, type SeenTipSaved, type SeenTipStep } from "./seen-tip";

/** A day after first use: never on a first-run day. */
export const SIDEBAR_TIP_TENURE_MS = 24 * 60 * 60 * 1000;

/** What the Inbox keeps: `inboxReveals.sidebar_tip`. */
export type SidebarTipSaved = SeenTipSaved;

export interface SidebarTipState {
  /** A sidebar layout was saved at least once (config.json `inboxSidebarRev` above 0, or a saved `inboxSidebar`). */
  customized: boolean;
  /** The person's first use of the Inbox (an ISO time), or null while it is not known (nothing in the store yet). */
  firstUseAt: string | null;
  /** This Inbox keeps first use (a release build). A dev build keeps none, so it asks for no tenure. */
  tenure: boolean;
  saved: SidebarTipSaved | undefined;
  /** The message rail pointer's and the Refresh tip's records: no new drawing while a window holds one of those cards unseen. */
  other?: SeenTipOthers;
}

function tenured(state: SidebarTipState, now: number): boolean {
  if (!state.tenure) return true;
  const first = state.firstUseAt ? Date.parse(state.firstUseAt) : NaN;
  return Number.isFinite(first) && now - first >= SIDEBAR_TIP_TENURE_MS;
}

/** The tip may show on this Inbox at `at`: what settings report as `reveal.sidebar_tip`. */
export function sidebarTipDue(state: SidebarTipState, at: string): boolean {
  return !state.customized && !state.saved?.shownAt && tenured(state, Date.parse(at));
}

/**
 * A page about to show the tip claims it at `at` (seen-tip.ts `seenTipClaim`). `show`: the page draws it. `save`: what
 * to write (`inboxReveals.sidebar_tip`), or null for nothing. Never once the sidebar was customized, not even the same
 * page's retry.
 */
export function sidebarTipClaim(state: SidebarTipState, key: string | null, at: string, step: SeenTipStep | null = null): { show: boolean; save: SidebarTipSaved | null } {
  if (state.customized) return { show: false, save: null };
  return seenTipClaim(state.saved, sidebarTipDue(state, at), key, at, step, state.other);
}

/** The page that holds the tip says at `at` it was seen (seen-tip.ts `seenTipSeen`). */
export function sidebarTipSeen(state: SidebarTipState, key: string, at: string): { seen: boolean; save: SidebarTipSaved | null } {
  return seenTipSeen(state.saved, key, at);
}
