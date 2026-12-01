/**
 * The message rail tip (the owner, 2026-11-30: "users for the very first time should get a little like popover
 * tooltip ... that says, Hey, you can use the content rail to navigate. If you want to remove it, click this button or
 * keep it"): a one-time card beside the thread's message rail (packages/inbox/parts/ThreadTickRail.tsx) with Keep it
 * and Hide it. The Search tip's sibling (search-tip.ts), pure the same way: the Inbox server (packages/server/inbox.ts)
 * builds the state from config.json, reports `due` to the page (`GET /api/inbox/settings` `reveal.ticks_tip`) and
 * spends the claim (`POST /api/inbox/reveal` `id: "ticks_tip"`).
 *
 * Who: the person's pages, a day or more after the person's first use (the Sidebar tip's tenure: never on a first-run
 * day, which has the tour), until it was shown once. Not for someone who hid the rail, now (config.json
 * `inboxThreadTicks: false`) or ever (`hiddenAt`, kept when they hide it): they found it. It stands outside the order of the line of one-time dialogs (reveals.ts)
 * but keeps its 40-minute gap both ways, as the other tips do (the server: `tipFree`, `RevealState.tipShownAt`).
 *
 * Shown means seen (seen-tip.ts, shared with the Sidebar tip): a page's claim (`step: "hold"`) only holds it for that
 * page, the page says it was seen (`step: "seen"`) once the card was on screen in a visible, focused page for a moment
 * or the person closed it, and the third hold is final. A page that reloads, leaves the thread or was never looked at
 * leaves it owed. All in state.json `inboxReveals.ticks_tip` (machine state).
 */
import { SEEN_TIP_HOLD_MS, seenTipClaim, seenTipSeen, type SeenTipSaved, type SeenTipStep } from "./seen-tip";
import { SIDEBAR_TIP_TENURE_MS } from "./sidebar-tip";

/** A page's hold lapses this long after its last claim, so a crashed or closed tab never keeps it from another window. */
export const TICKS_TIP_HOLD_MS = SEEN_TIP_HOLD_MS;

/** What the Inbox keeps: `inboxReveals.ticks_tip`. `shownAt` starts the other tips' gap. */
export interface TicksTipSaved extends SeenTipSaved {
  /**
   * When the person first hid the rail while the tip had never shown: they know the rail and how to hide it, so the
   * tip is never due again, even once the rail is back. Not `shownAt`: that starts the other tips' gap.
   */
  hiddenAt?: string;
}

export interface TicksTipState {
  /** The person hid the rail (config.json `inboxThreadTicks: false`). */
  hidden: boolean;
  /** The person's first use of the Inbox (an ISO time), or null while it is not known (nothing in the store yet). */
  firstUseAt: string | null;
  /** This Inbox keeps first use (a release build). A dev build keeps none, so it asks for no tenure. */
  tenure: boolean;
  saved: TicksTipSaved | undefined;
  /** The Sidebar tip's record (`inboxReveals.sidebar_tip`): no new drawing while a window holds that card unseen. */
  other?: SeenTipSaved;
}

function tenured(state: TicksTipState, now: number): boolean {
  if (!state.tenure) return true;
  const first = state.firstUseAt ? Date.parse(state.firstUseAt) : NaN;
  return Number.isFinite(first) && now - first >= SIDEBAR_TIP_TENURE_MS;
}

/** The tip may show on this Inbox at `at`: what settings report as `reveal.ticks_tip` (with the line's gap free). */
export function ticksTipDue(state: TicksTipState, at: string): boolean {
  return !state.hidden && !state.saved?.shownAt && !state.saved?.hiddenAt && tenured(state, Date.parse(at));
}

/**
 * The person hides the rail at `at`: what to write to config.json (`inboxReveals.ticks_tip`), or null for nothing. A
 * hide before the tip ever showed marks it for good, so showing the rail again never brings the tip.
 */
export function ticksTipOnHide(saved: TicksTipSaved | undefined, at: string): TicksTipSaved | null {
  if (saved?.shownAt || saved?.hiddenAt) return null;
  return { ...saved, hiddenAt: at };
}

/**
 * A page about to show the tip claims it at `at` (seen-tip.ts `seenTipClaim`). `show`: the page draws it. `save`: what
 * to write (`inboxReveals.ticks_tip`), or null for nothing.
 */
export function ticksTipClaim(state: TicksTipState, key: string | null, at: string, step: SeenTipStep | null = null): { show: boolean; save: TicksTipSaved | null } {
  return seenTipClaim(state.saved, ticksTipDue(state, at), key, at, step, state.other);
}

/** The page that holds the tip says at `at` it was seen (seen-tip.ts `seenTipSeen`); not after the rail was hidden. */
export function ticksTipSeen(state: TicksTipState, key: string, at: string): { seen: boolean; save: TicksTipSaved | null } {
  if (!state.saved?.shownAt && state.saved?.hiddenAt) return { seen: false, save: null };
  return seenTipSeen(state.saved, key, at);
}
