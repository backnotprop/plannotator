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
 * Shown means seen (the owner's Inbox stamped it as the window reloaded for an update, and it was never on screen): a
 * page's claim (`step: "hold"`) only holds it for that page (`heldKey`, `heldAt`), so no other window draws it at the
 * same time; the page says it was seen (`step: "seen"`) once the card was on screen in a visible, focused page for a
 * moment or the person closed it. Only that stamps `shownAt` (the gap's start, never again). A page that reloads, leaves
 * the thread or was never looked at leaves it owed: the same tab asks again with the same key and is shown it again;
 * another window gets it once the hold has lapsed (`TICKS_TIP_HOLD_MS`). A page from before the split sends no step: its
 * claim stamps `shownAt` at once, as it always did, and keeps a live hold of another window's.
 * All in state.json `inboxReveals.ticks_tip` (machine state).
 */
import { SIDEBAR_TIP_TENURE_MS } from "./sidebar-tip";

/** A page's hold lapses this long after its last claim, so a crashed or closed tab never keeps it from another window. */
export const TICKS_TIP_HOLD_MS = 2 * 60 * 1000;

/** What the Inbox keeps: `inboxReveals.ticks_tip`. */
export interface TicksTipSaved {
  /** Seen (or claimed by a page from before the split): never again. Starts the other tips' gap. */
  shownAt?: string;
  key?: string;
  /** A page holds it, not seen yet: its key and when it last claimed. */
  heldKey?: string;
  heldAt?: string;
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

/** Another page's hold, still live at `at`. */
function heldElsewhere(saved: TicksTipSaved | undefined, key: string | null, at: string): boolean {
  if (!saved?.heldAt || !saved.heldKey || saved.heldKey === key) return false;
  const held = Date.parse(saved.heldAt);
  return Number.isFinite(held) && Date.parse(at) - held < TICKS_TIP_HOLD_MS;
}

/** The record without its hold. */
function unheld(saved: TicksTipSaved | undefined): TicksTipSaved {
  const { heldKey: _key, heldAt: _at, ...rest } = saved ?? {};
  return rest;
}

/**
 * A page about to show the tip claims it at `at`. `show`: the page draws it. `save`: what to write
 * (`inboxReveals.ticks_tip`), or null for nothing. `step: "hold"` (today's pages): held for this page's key, again on
 * every claim of the same key until it is seen. No step (a page from before the split): stamped as shown at once; that
 * page's retry after a lost answer is shown it again without a write.
 */
export function ticksTipClaim(state: TicksTipState, key: string | null, at: string, step: "hold" | null = null): { show: boolean; save: TicksTipSaved | null } {
  if (step === null && key && state.saved?.shownAt && state.saved.key === key) return { show: true, save: null };
  if (!ticksTipDue(state, at) || heldElsewhere(state.saved, key, at)) return { show: false, save: null };
  if (step === "hold") return key ? { show: true, save: { ...state.saved, heldKey: key, heldAt: at } } : { show: false, save: null };
  return { show: true, save: { ...unheld(state.saved), shownAt: at, ...(key ? { key } : {}) } };
}

/**
 * The page that holds the tip says at `at` it was seen (on screen in a visible, focused page for a moment, or closed by
 * the person): what to write, or null for nothing. `seen`: it is shown for good now. Only the page whose hold it is, or
 * any page once no other page holds it (its hold lapsed while the card stayed up); not after the rail was hidden.
 */
export function ticksTipSeen(state: TicksTipState, key: string, at: string): { seen: boolean; save: TicksTipSaved | null } {
  const saved = state.saved;
  if (saved?.shownAt) return { seen: saved.key === key, save: null };
  if (saved?.hiddenAt || heldElsewhere(saved, key, at)) return { seen: false, save: null };
  return { seen: true, save: { ...unheld(saved), shownAt: at, key } };
}
