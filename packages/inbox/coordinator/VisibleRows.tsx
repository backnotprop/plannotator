/**
 * The rows of one list in the Threads panel (a group of workers, the Asks). Up to `DRAW_ALL` rows, every row is drawn,
 * with nothing of this in the way: browser find and Tab reach them all. A longer list draws the rows in view and about
 * a screen each side; a blank of the right height (`.ib-co-gap`) stands for each run it leaves out, so the scrollbar,
 * the row's place and everything around it are as if all were drawn.
 *
 * - Some rows are drawn wherever the view is: the first and last (Tab into the list from either side), the one focused
 *   last and its neighbours (Tab and Shift+Tab go on from it, and focus is never lost to a scroll), and `keep` (the
 *   open drop-down's, which would read its thread again; the one the coordinator points at, to scroll to), and one of
 *   each kind, to know its height.
 * - Heights: a drawn row's own, measured; one left out has the usual height of its kind (`kindOf`), learned from the
 *   drawn ones, so a blank is exact whatever the text size or the device.
 * - When rows above the view change, the row at its top stays put: the browser's own scroll anchoring. Safari says it
 *   has that but lets the rows jump (2026-12-15), so there the list holds the place itself (`hold`), with Safari's off:
 *   the two would move the view twice. Never during a scroll: setting `scrollTop` stops a smooth one where it is.
 * - A scroll renders this list only, and only when the view nears the end of what is drawn.
 */
import { Fragment, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefCallback } from 'react';
import { flushSync } from 'react-dom';

/** A list this long or shorter draws every row. */
export const DRAW_ALL = 60;
/** Drawn before the view is measured. */
const FIRST_ROWS = 30;
const GUESS = 32;

/** For the row's `<li>`. Empty in a short list. */
export interface RowPlace {
  ref?: RefCallback<HTMLLIElement>;
  /** Its place from 1, and how many the list holds: a screen reader cannot count rows that are not drawn. */
  at?: number;
  of?: number;
}
const WHOLE: RowPlace = {};

export interface Range { start: number; end: number }

/** The row at `y`: the last whose top is at or above it. */
export function rowAt(tops: ArrayLike<number>, y: number): number {
  let low = 0;
  let high = tops.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (tops[mid]! <= y) low = mid;
    else high = mid - 1;
  }
  return Math.max(0, low);
}

/** The rows to draw for a view from `from` to `to` (pixels from the list's top). `now` while it still reaches half a screen past the view. */
export function rangeFor(tops: ArrayLike<number>, from: number, to: number, now: Range): Range {
  const count = tops.length - 1;
  const total = tops[count]!;
  const screen = to - from;
  const span = (past: number): Range =>
    to + past <= 0 || from - past >= total ? { start: 0, end: 0 } : { start: rowAt(tops, from - past), end: rowAt(tops, to + past) + 1 };
  const want = span(screen);
  // The same object for the same rows: a new one renders the list again, which asks here again, without end.
  if (want.start === want.end ? now.start === now.end : want.start === now.start && want.end === now.end) return now;
  if (want.start === want.end) return want;
  const need = span(screen / 2);
  return now.end <= count && now.start < now.end && need.start >= now.start && need.end <= now.end ? now : want;
}

/** The rows drawn, in order: the range, and the ones drawn wherever the view is. */
function drawnOf(count: number, range: Range, always: Iterable<number>): number[] {
  const drawn = new Set<number>();
  for (let i = Math.max(0, range.start); i < Math.min(count, range.end); i++) drawn.add(i);
  for (const i of always) if (i >= 0 && i < count) drawn.add(i);
  return [...drawn].sort((a, b) => a - b);
}

/** Safari's engine, which every browser on an iPhone has too; or no scroll anchoring at all. */
const holdsItself = () => navigator.vendor?.startsWith('Apple') || !CSS.supports?.('overflow-anchor', 'auto');
/** Scroll events closer together than this are one scroll, still going; a jump is a single one, and over. */
const SCROLLING_MS = 100;

/** The list that holds each scroller's place now. */
const holders = new WeakMap<HTMLElement, object>();
function holds(scroller: HTMLElement, list: object, on: boolean) {
  if (on === (holders.get(scroller) === list)) return;
  if (on) holders.set(scroller, list);
  else holders.delete(scroller);
  scroller.style.setProperty('overflow-anchor', on ? 'none' : '');
}

interface Props<T> {
  items: readonly T[];
  /** Tall rows such as pictures need only a few samples before measuring. */
  initialRows?: number;
  idOf: (item: T) => string;
  /** Rows of one kind are equally high while closed. */
  kindOf?: (item: T) => string;
  keep?: readonly (string | null | undefined)[];
  children: (item: T, place: RowPlace) => ReactNode;
}

const oneKind = () => '';

/**
 * Render it inside the list's `<ul>`, itself inside `.ib-co-scroll > .ib-co-rows`. One component for both lengths, so a
 * list that grows past `DRAW_ALL` keeps its rows' elements, the focus and the open drop-down.
 */
export function VisibleRows<T>({ items, idOf, initialRows = FIRST_ROWS, kindOf = oneKind, keep = [], children }: Props<T>) {
  const count = items.length;
  const long = count > DRAW_ALL;
  const [range, setRange] = useState<Range>({ start: 0, end: initialRows });
  const [focused, setFocused] = useState<string | null>(null);
  const [version, measured] = useReducer((n: number) => n + 1, 0);
  const [dom] = useState(() => ({
    rows: new Map<string, HTMLElement>(),
    ids: new WeakMap<Element, string>(),
    /** Drawn rows' own heights. */
    heights: new Map<string, number>(),
    /** Per kind, of a row that is not drawn. */
    usual: new Map<string, number>(),
    places: new Map<string, RowPlace>(),
    observer: null as ResizeObserver | null,
    scroller: null as HTMLElement | null,
    /** The rows at the view's top, and where each sat in the scrolled content (`hold`). */
    top: [] as { id: string; at: number }[],
    /** The last scroll that was not `hold`'s own, whether it went on from one before it, and where `hold`'s own went. */
    scrolled: -Infinity,
    going: false,
    held: -1,
  }));

  const index = useMemo(() => new Map(items.map((item, i) => [idOf(item), i])), [items, idOf]);
  const tops = useMemo(() => {
    const at = new Float64Array(count + 1);
    items.forEach((item, i) => {
      at[i + 1] = at[i]! + (dom.heights.get(idOf(item)) ?? dom.usual.get(kindOf(item)) ?? GUESS);
    });
    return at;
    // `version`: the heights changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, idOf, kindOf, count, version, dom]);

  const firstOfKind = useMemo(() => {
    const first = new Map<string, number>();
    items.forEach((item, i) => {
      if (!first.has(kindOf(item))) first.set(kindOf(item), i);
    });
    return [...first.values()];
  }, [items, kindOf]);

  const always = [0, count - 1, ...firstOfKind];
  for (const id of keep) if (id) always.push(index.get(id) ?? -1);
  const at = focused ? index.get(focused) : undefined;
  if (at !== undefined) always.push(at - 1, at, at + 1);
  const drawn = long ? drawnOf(count, range, always) : [];

  const placeOf = (id: string, i: number): RowPlace => {
    const had = dom.places.get(id);
    if (had?.at === i + 1 && had.of === count) return had;
    const place: RowPlace = {
      at: i + 1,
      of: count,
      ref: had?.ref ?? ((el) => {
        const old = dom.rows.get(id);
        if (old && old !== el) {
          dom.observer?.unobserve(old);
          dom.rows.delete(id);
          dom.heights.delete(id);
        }
        if (!el) return;
        dom.rows.set(id, el);
        dom.ids.set(el, id);
        dom.observer?.observe(el);
      }),
    };
    dom.places.set(id, place);
    return place;
  };

  // What the listeners below read: this commit's.
  const live = useRef({ items, idOf, kindOf, tops, range });

  /** Holds the view's place and draws what it needs. `now`: in this frame when the view is already past what is drawn. */
  const [place] = useState(() => (now: boolean) => {
    const { items: all, idOf: id, tops: at, range: had } = live.current;
    const scroller = dom.scroller;
    const first = dom.rows.get(id(all[0]!));
    // Hidden (another tab of the panel shows): nothing to measure, and the rows stay for when it shows again.
    if (!scroller?.clientHeight || !first) return;
    const viewTop = scroller.getBoundingClientRect().top;
    const placeIn = (row: HTMLElement) => row.getBoundingClientRect().top - viewTop + scroller.scrollTop;
    // Hold: content that moved under the view takes the scroll with it. Three rows vote, so one that left or changed
    // its place in the list does not take the view along. A scroll moves none of them.
    const moves = dom.top.flatMap((was) => (dom.rows.has(was.id) ? [placeIn(dom.rows.get(was.id)!) - was.at] : [])).sort((a, b) => a - b);
    const moved = moves.length === 2 ? moves.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)) : (moves[moves.length >> 1] ?? 0);
    if (Math.abs(moved) >= 1 && !(dom.going && performance.now() - dom.scrolled < SCROLLING_MS)) {
      scroller.scrollTop += moved;
      dom.held = scroller.scrollTop;
    }
    const from = viewTop - first.getBoundingClientRect().top;
    const to = from + scroller.clientHeight;
    dom.top = [];
    if (from > 0 && from < at[at.length - 1]! && holdsItself()) {
      const top = rowAt(at, from);
      for (const item of all.slice(top, top + 3)) {
        const row = dom.rows.get(id(item));
        if (row) dom.top.push({ id: id(item), at: placeIn(row) });
      }
    }
    holds(scroller, dom, dom.top.length > 0);
    const next = rangeFor(at, from, to, had);
    if (next === had) return;
    const blank = to > 0 && from < at[at.length - 1]! && (rowAt(at, from) < had.start || rowAt(at, to) >= had.end);
    if (!now || !blank) return setRange(next);
    // Before the draw, which also draws an update still waiting: the first row can leave with it.
    const list = first.parentElement!;
    flushSync(() => setRange(next));
    // Chromium's scroll anchoring took hold of the blank the view landed on, and keeps that until the next scroll: the
    // rows would move with every change above them. Out of the list and back in, it takes hold of a row.
    list.style.overflowAnchor = 'none';
    void list.offsetHeight;
    list.style.overflowAnchor = '';
  });

  useLayoutEffect(() => {
    live.current = { items, idOf, kindOf, tops, range };
  });
  useLayoutEffect(() => {
    if (!long) return;
    const first = dom.rows.get(live.current.idOf(live.current.items[0]!));
    const list = first?.parentElement;
    const scroller = (dom.scroller = first?.closest<HTMLElement>('.ib-co-scroll') ?? null);
    if (!list || !scroller) return;
    const onScroll = () => {
      if (scroller.scrollTop !== dom.held) {
        const now = performance.now();
        dom.going = now - dom.scrolled < SCROLLING_MS;
        dom.scrolled = now;
      }
      dom.held = -1;
      place(true);
    };
    const onFocus = (event: FocusEvent) => {
      let el = event.target as Element | null;
      while (el && el.parentElement !== list) el = el.parentElement;
      const id = el && dom.ids.get(el);
      // Kept when focus leaves: a dialog or another window hands it back here.
      if (id) setFocused(id);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    list.addEventListener('focusin', onFocus);
    if (typeof ResizeObserver === 'function') {
      const observer = (dom.observer = new ResizeObserver((entries) => {
        let changed = false;
        for (const { target } of entries) {
          const id = dom.ids.get(target);
          const height = id && dom.rows.get(id) === target ? target.getBoundingClientRect().height : 0;
          if (!id || !height || dom.heights.get(id) === height) continue;
          dom.heights.set(id, height);
          changed = true;
        }
        if (!changed) return place(false);
        learn();
        measured();
      }));
      // The view's size, and the content's: a group above that folds moves this list with no scroll.
      observer.observe(scroller);
      const content = list.closest('.ib-co-rows');
      if (content) observer.observe(content);
      for (const row of dom.rows.values()) observer.observe(row);
    }
    /** A kind's usual height: kept while a drawn row still has it, else a drawn row's. */
    function learn(): void {
      const { items: all, idOf: id, kindOf: kind } = live.current;
      const seen = new Map<string, Set<number>>();
      for (const item of all) {
        const height = dom.heights.get(id(item));
        if (height) seen.set(kind(item), (seen.get(kind(item)) ?? new Set()).add(height));
      }
      for (const [of, heights] of seen) if (!heights.has(dom.usual.get(of) ?? -1)) dom.usual.set(of, [...heights][0]!);
    }
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      list.removeEventListener('focusin', onFocus);
      dom.observer?.disconnect();
      dom.observer = null;
      holds(scroller, dom, false);
      dom.scroller = null;
      dom.top = [];
    };
  }, [dom, place, long]);

  useLayoutEffect(() => {
    if (!long) return;
    for (const id of dom.places.keys()) if (!dom.rows.has(id)) dom.places.delete(id);
    // The first rows of a kind: their height now, before the blanks made from it are painted.
    let learned = false;
    for (const i of drawn) {
      const kind = kindOf(items[i]!);
      const height = dom.usual.has(kind) ? 0 : (dom.rows.get(idOf(items[i]!))?.getBoundingClientRect().height ?? 0);
      if (!height) continue;
      dom.usual.set(kind, height);
      learned = true;
    }
    if (learned) return measured();
    place(false);
  });

  if (!long) return <>{items.map((item) => <Fragment key={`row:${idOf(item)}`}>{children(item, WHOLE)}</Fragment>)}</>;

  const out: ReactNode[] = [];
  let next = 0;
  const gap = (to: number) => {
    const height = tops[to]! - tops[next]!;
    if (height > 0) out.push(<li key={`gap:${out.length}`} className="ib-co-gap" aria-hidden="true" style={{ height }} />);
  };
  for (const i of drawn) {
    if (i > next) gap(i);
    const id = idOf(items[i]!);
    out.push(<Fragment key={`row:${id}`}>{children(items[i]!, placeOf(id, i))}</Fragment>);
    next = i + 1;
  }
  return <>{out}</>;
}
