/**
 * Reviews' list holds still while the person reads (the owner, 2026-12-01: "the list keeps changing on me while I'm
 * like actively reading a review"). What is drawn is a snapshot of the order and grouping the person saw: a later read
 * updates each row in place (its title, state, counts; a PR's row that became its review's row too) but moves no row,
 * takes none away and adds none while something is open beside the list (a PR's page, a local diff, a review thread),
 * or for a short while the person's hand is on the list (the pointer over it, keys pressed in it). Never silently:
 * while the rows on screen are not the latest read's, the held list's own line says what came and went
 * ("N new · Show", "N new, M gone · Show"; HeldNoticeLine.tsx), and a row gone from the latest read takes the latest
 * read when pressed instead of opening a PR the list no longer has. Only what comes by itself waits: a row the person's
 * own action brought (the review they just started, open beside the list; a PR they showed again) is drawn at once and
 * never counted as new (`withOwnRows`). The notices above the rows are held the same way,
 * so a line coming or going never shoves the rows. With nothing held, a new order is taken at most every
 * `HOLD_TIMING.minMs`.
 */
import { useEffect, useReducer, useRef, useState, type RefObject } from 'react';
import type { InboxReviewRow } from '@plannotator/core/inbox-types';
import type { PullsNotice } from './notices';
import { readRoute, type Route } from '../app/route';

/**
 * With nothing held, the order is taken again at most this often (`minMs`); the hand on the list holds it at most this
 * long after it last moved there (`handMs`). A test shortens them and puts them back.
 */
export const HOLD_TIMING = { minMs: 4_000, handMs: 15_000 };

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

/** What makes two rows the same row whatever their id: a PR's key, a stack's id. */
const sameness = (row: InboxReviewRow): string[] => [...row.pull_keys.map((key) => `pr\n${key}`), ...row.stacks.map((stack) => `stack\n${stack.id}`)];

export interface HeldView {
  places: ReviewPlaces;
  notices: readonly PullsNotice[];
  /** Rows the latest read has that the held list does not draw. */
  added: number;
  /** Held rows the latest read no longer has (drawn as last seen): their ids. */
  stale: ReadonlySet<string>;
}

/**
 * What the held list draws: its places in its order, each row as the latest read has it (a row whose id changed, a PR's
 * row now its review's, found by its PRs and stacks), else as last drawn unless the person hid it (`hidden`), the
 * notices it held, and what the latest read has that it does not draw (`added`) or no longer has (`stale`).
 */
export function heldPlaces(fresh: ReviewPlaces, held: HeldReviews, hidden: (row: InboxReviewRow) => boolean): HeldView {
  const now = new Map<string, InboxReviewRow>();
  for (const rows of Object.values(fresh)) for (const row of rows) now.set(row.id, row);
  const heldIds = new Set(Object.values(held.order).flat());
  const unheld = new Map<string, InboxReviewRow>();
  for (const row of now.values()) if (!heldIds.has(row.id)) for (const key of sameness(row)) if (!unheld.has(key)) unheld.set(key, row);
  const drawn = new Set<string>();
  const stale = new Set<string>();
  const successor = (was: InboxReviewRow) => sameness(was).map((key) => unheld.get(key)).find((row) => row && !drawn.has(row.id)) ?? null;
  const places: Record<string, InboxReviewRow[]> = {};
  for (const name of Object.keys(fresh)) {
    const rows: InboxReviewRow[] = [];
    for (const id of held.order[name] ?? []) {
      if (drawn.has(id) || stale.has(id)) continue;
      let row = now.get(id) ?? null;
      if (!row) {
        const was = held.last.get(id);
        if (!was) continue;
        row = successor(was);
        if (!row) {
          if (hidden(was)) continue;
          stale.add(id);
          rows.push(was);
          continue;
        }
      }
      if (drawn.has(row.id)) continue;
      drawn.add(row.id);
      rows.push(row);
    }
    places[name] = rows;
  }
  let added = 0;
  for (const id of now.keys()) if (!drawn.has(id)) added += 1;
  return { places, notices: held.notices, added, stale };
}

/**
 * The person's own rows are never held back: a row `own` names (the review they just started and have open beside the
 * list, a PR they showed again) that the held list does not draw takes its place in the latest read, after the row
 * above it there, and the hold keeps it from then on. A row the hold already draws stays where it is (updated in
 * place). `placed`: the ids it put in.
 */
export function withOwnRows(fresh: ReviewPlaces, held: HeldReviews, hidden: (row: InboxReviewRow) => boolean, own: (row: InboxReviewRow) => boolean): { hold: HeldReviews; placed: string[] } {
  const drawn = new Set(Object.values(heldPlaces(fresh, held, hidden).places).flatMap((rows) => rows.map((row) => row.id)));
  const placed: string[] = [];
  let order: Record<string, string[]> | null = null;
  let last: Map<string, InboxReviewRow> | null = null;
  for (const [name, rows] of Object.entries(fresh)) {
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!;
      if (drawn.has(row.id) || !own(row)) continue;
      order ??= Object.fromEntries(Object.entries(held.order).map(([place, ids]) => [place, [...ids]]));
      last ??= new Map(held.last);
      const ids = (order[name] ??= []);
      let at = 0;
      for (let above = i - 1; above >= 0; above -= 1) {
        const k = ids.indexOf(rows[above]!.id);
        if (k >= 0) {
          at = k + 1;
          break;
        }
      }
      ids.splice(at, 0, row.id);
      last.set(row.id, row);
      drawn.add(row.id);
      placed.push(row.id);
    }
  }
  return { hold: order && last ? { ...held, order, last } : held, placed };
}

/** The latest read would draw something else: another order, a row come or gone, another notice. */
export function holdDiffers(fresh: ReviewPlaces, notices: readonly PullsNotice[], held: HeldReviews): boolean {
  for (const [name, rows] of Object.entries(fresh)) {
    const order = held.order[name] ?? [];
    if (order.length !== rows.length || rows.some((row, i) => row.id !== order[i])) return true;
  }
  return notices.length !== held.notices.length || notices.some((n, i) => n.key !== held.notices[i]!.key || n.line !== held.notices[i]!.line);
}

const rowCount = (places: ReviewPlaces): number => Object.values(places).reduce((sum, rows) => sum + rows.length, 0);

/**
 * One Reviews list per window: its hold outlives the list drawn again (a review thread opened from it, a diff closed
 * back to the PR's page), and is taken up again only while something is still open.
 */
let kept: HeldReviews | null = null;

/** Something open on Reviews that the list is drawn again under: a PR's page or diff, a local diff, a review thread. */
const openOnReviews = (route: Route): boolean => (route.page === 'reviews' && !!(route.stack || route.layer || route.local)) || !!route.reviews;

// Gone from Reviews (its list, a PR's page or diff, a thread opened from it): the next visit draws the list afresh.
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    const route = readRoute();
    if (route.page !== 'reviews' && !route.reviews) kept = null;
  });
}

/**
 * The person's hand is on the list: the pointer over it, or keys pressed in it (keyboard focus moving through the
 * rows), and it moved there (a pointer move, a key) within `HOLD_TIMING.handMs`. A pointer resting there longer holds
 * nothing, nor does focus alone (a click, or a closed pane giving focus back to its row, leaves it there).
 */
function useInHand(body: RefObject<HTMLElement | null> | undefined): boolean {
  const [hand, setHand] = useState(false);
  useEffect(() => {
    const el = body?.current;
    if (!el) return;
    let over = false;
    let keyed = false;
    let movedAt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const left = movedAt + HOLD_TIMING.handMs - Date.now();
      const held = (over || keyed) && left > 0;
      setHand(held);
      if (held) timer = setTimeout(update, left);
    };
    // A move while held only pushes the time out: the timer looks again when it fires.
    const moved = () => {
      movedAt = Date.now();
      if (!timer) update();
    };
    const enter = () => {
      over = true;
      moved();
    };
    const leave = () => {
      over = false;
      update();
    };
    const key = () => {
      keyed = true;
      moved();
    };
    // Focus leaving the list ends the keys' hold once it has landed (focusout fires before the next element has it).
    const out = () =>
      setTimeout(() => {
        if (el.contains(document.activeElement)) return;
        keyed = false;
        update();
      }, 0);
    el.addEventListener('pointerenter', enter);
    el.addEventListener('pointermove', moved);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('keydown', key);
    el.addEventListener('focusout', out);
    return () => {
      if (timer) clearTimeout(timer);
      el.removeEventListener('pointerenter', enter);
      el.removeEventListener('pointermove', moved);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('keydown', key);
      el.removeEventListener('focusout', out);
    };
  }, [body]);
  return hand;
}

/**
 * The list to draw: held while `open` and while the person's hand is on it (`body`, for a short while), else taken
 * afresh at most every `HOLD_TIMING.minMs`. A hold that would draw no row takes the latest read. The person's own rows
 * (`own`) come in at once whatever holds the list (`withOwnRows`; `placed`, those it put in now). `show` takes the
 * latest read now (the line's Show, a stale row pressed).
 */
export function useHeldReviews(
  scope: string,
  fresh: ReviewPlaces,
  notices: readonly PullsNotice[],
  open: boolean,
  hidden: (row: InboxReviewRow) => boolean,
  body?: RefObject<HTMLElement | null>,
  own?: (row: InboxReviewRow) => boolean,
): HeldView & { gone: number; show: () => void; placed: readonly string[] } {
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
  let view = heldPlaces(fresh, held.current, hidden);
  // A held list with no row (the first answer had none) never keeps the rows that came behind a line.
  if (rowCount(view.places) === 0 && rowCount(fresh) > 0) {
    held.current = takeHold(scope, fresh, notices);
    takenAt.current = Date.now();
    view = heldPlaces(fresh, held.current, hidden);
  }
  let placed: readonly string[] = [];
  if (own) {
    ({ hold: held.current, placed } = withOwnRows(fresh, held.current, hidden, own));
    if (placed.length > 0) view = heldPlaces(fresh, held.current, hidden);
  }
  kept = held.current;
  // Left with nothing open under it (another page, Code review turned off): no later list takes this hold up.
  useEffect(
    () => () => {
      if (!openOnReviews(readRoute())) kept = null;
    },
    [],
  );
  const holding = open || inHand;
  let differs = holdDiffers(fresh, notices, held.current);
  // Free to take the latest read (nothing holds it, `minMs` passed): taken in this drawing, never a beat behind what
  // is drawn around the list (its count, the board beside it).
  if (!holding && differs && Date.now() >= takenAt.current + HOLD_TIMING.minMs) {
    held.current = kept = takeHold(scope, fresh, notices);
    takenAt.current = Date.now();
    view = heldPlaces(fresh, held.current, hidden);
    differs = false;
  }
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
  return { ...view, gone: view.stale.size, show: take, placed };
}
