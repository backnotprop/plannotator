/**
 * Reviews' list holds still while the person reads (the owner, 2026-12-01: "the list keeps changing on me while I'm
 * like actively reading a review"). What is drawn is a snapshot of the order and grouping the person saw: a later read
 * updates each row in place (its title, state, counts) but moves no row, takes none away and adds none while something
 * is open beside the list (a PR's page, a diff closed back to it, a review thread). New rows wait behind the held
 * list's own "N new · Show" (HeldNoticeLine.tsx, the Inbox list's words). The notices above the rows are held the same
 * way, so a line coming or going never shoves the rows. With nothing open, a new order is taken at most once every
 * `HOLD_TIMING.minMs`, and never while the pointer is over the list or focus is in it.
 */
import { useEffect, useReducer, useRef, useState, type RefObject } from 'react';
import type { InboxReviewRow } from '@plannotator/core/inbox-types';
import type { PullsNotice } from './notices';
import { readRoute } from '../app/route';

/** With nothing open, the order is taken again at most this often (`minMs`; a test shortens it and puts it back). */
export const HOLD_TIMING = { minMs: 4_000 };

/** Rows by their place on screen: each group's, in order (the risk filter's "Not ranked" too). */
export type ReviewPlaces = Record<string, readonly InboxReviewRow[]>;

export interface HeldReviews {
  /** The list it was taken for (filter, project, risk filter): another list is drawn afresh. */
  scope: string;
  order: Record<string, readonly string[]>;
  /** Each row as last drawn: a row the latest read left out stays as it was until the hold ends. */
  last: ReadonlyMap<string, InboxReviewRow>;
  notices: readonly PullsNotice[];
}

/** The order on screen now. */
export function takeHold(scope: string, places: ReviewPlaces, notices: readonly PullsNotice[]): HeldReviews {
  const order: Record<string, string[]> = {};
  const last = new Map<string, InboxReviewRow>();
  for (const [name, rows] of Object.entries(places)) {
    order[name] = rows.map((row) => row.id);
    for (const row of rows) last.set(row.id, row);
  }
  return { scope, order, last, notices };
}

/**
 * What the held list draws: its places in its order, each row as the latest read has it (else as last drawn, unless
 * the person hid it: `gone`), the notices it held, and how many rows the latest read has that it does not (`added`).
 */
export function heldPlaces(fresh: ReviewPlaces, held: HeldReviews, gone: (row: InboxReviewRow) => boolean): { places: ReviewPlaces; notices: readonly PullsNotice[]; added: number } {
  const now = new Map<string, InboxReviewRow>();
  for (const rows of Object.values(fresh)) for (const row of rows) now.set(row.id, row);
  const drawn = new Set<string>();
  const places: Record<string, InboxReviewRow[]> = {};
  for (const name of Object.keys(fresh)) {
    const rows: InboxReviewRow[] = [];
    for (const id of held.order[name] ?? []) {
      const row = now.get(id) ?? held.last.get(id);
      if (!row || drawn.has(id) || (!now.has(id) && gone(row))) continue;
      drawn.add(id);
      rows.push(row);
    }
    places[name] = rows;
  }
  let added = 0;
  for (const id of now.keys()) if (!drawn.has(id)) added += 1;
  return { places, notices: held.notices, added };
}

/** The latest read would draw something else: another order, a row come or gone, another notice. */
export function holdDiffers(fresh: ReviewPlaces, notices: readonly PullsNotice[], held: HeldReviews): boolean {
  for (const [name, rows] of Object.entries(fresh)) {
    const order = held.order[name] ?? [];
    if (order.length !== rows.length || rows.some((row, i) => row.id !== order[i])) return true;
  }
  return notices.length !== held.notices.length || notices.some((n, i) => n.key !== held.notices[i]!.key || n.line !== held.notices[i]!.line);
}

/**
 * One Reviews list per window: its hold outlives the list drawn again (a review thread opened from it, a diff closed
 * back to the PR's page), and is taken up again only while something is still open.
 */
let kept: HeldReviews | null = null;

// Gone from Reviews (its list, a PR's page or diff, a thread opened from it): the next visit draws the list afresh.
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    const route = readRoute();
    if (route.page !== 'reviews' && !route.reviews) kept = null;
  });
}

/** The pointer is over the list, or focus is in it: no new order then. */
function useInHand(body: RefObject<HTMLElement | null> | undefined): boolean {
  const [hand, setHand] = useState(false);
  useEffect(() => {
    const el = body?.current;
    if (!el) return;
    let over = false;
    const update = () => setHand(over || el.contains(document.activeElement));
    const enter = () => {
      over = true;
      update();
    };
    const leave = () => {
      over = false;
      update();
    };
    // Focus leaving moves on only once it has landed (focusout fires before the next element has it).
    const out = () => setTimeout(update, 0);
    el.addEventListener('pointerenter', enter);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('focusin', update);
    el.addEventListener('focusout', out);
    return () => {
      el.removeEventListener('pointerenter', enter);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('focusin', update);
      el.removeEventListener('focusout', out);
    };
  }, [body]);
  return hand;
}

/**
 * The list to draw: held while `open` (and while the pointer or focus is on it, `body`), else taken afresh at most
 * every `HOLD_TIMING.minMs`. `show` takes the latest read now (the "N new" line's Show).
 */
export function useHeldReviews(
  scope: string,
  fresh: ReviewPlaces,
  notices: readonly PullsNotice[],
  open: boolean,
  gone: (row: InboxReviewRow) => boolean,
  body?: RefObject<HTMLElement | null>,
): { places: ReviewPlaces; notices: readonly PullsNotice[]; added: number; show: () => void } {
  const inHand = useInHand(body);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const held = useRef<HeldReviews | null>(null);
  const takenAt = useRef(0);
  // Drawn again (a thread opened from the list, a diff closed back to it): the hold it had, while something is open.
  if (held.current === null && kept && kept.scope === scope && open) held.current = kept;
  // Another list (the person changed the filter, the project or the risk filter): drawn as it is.
  if (!held.current || held.current.scope !== scope) {
    held.current = takeHold(scope, fresh, notices);
    takenAt.current = Date.now();
  }
  kept = held.current;
  const holding = open || inHand;
  const differs = holdDiffers(fresh, notices, held.current);
  const latest = useRef({ scope, fresh, notices });
  latest.current = { scope, fresh, notices };
  const take = () => {
    const now = latest.current;
    held.current = kept = takeHold(now.scope, now.fresh, now.notices);
    takenAt.current = Date.now();
    redraw();
  };
  useEffect(() => {
    if (holding || !differs) return;
    const timer = setTimeout(take, Math.max(0, takenAt.current + HOLD_TIMING.minMs - Date.now()));
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holding, differs, fresh, notices]);
  const view = heldPlaces(fresh, held.current, gone);
  return { ...view, show: take };
}
