/**
 * The list draws the rows on screen and a little past them, over every group of one scroller; blanks as tall as the
 * rest stand in for them, in normal flow. Heights are measured, never listed: a row not drawn yet takes its kind's.
 * One hold keeps the reader's row in place through every change (`settle`), and it alone writes the scroll position.
 * Positions are the data's: `S` is scrollTop plus what is still owed to it. During a touch or a running scroll the
 * shift is taken out above every group, and written once the scroll ends: a write would cut the fling short.
 */
import { createContext, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Range } from '../coordinator/VisibleRows';
import { covers, LEAST, nextRange, span, wanted } from './range';
import { holdsAt, peekCause, takeCause } from './cause';
import { kindOf } from './kind';
import { sharedShift } from './hold';

const FIRST = 60;
const AROUND = 30;
const GUESS = 50;
const SCROLLING_MS = 150;
const END_PX = 1;

/** Measure, hold, draw: this often before the paint, the rest in the next frame. */
const PASSES = 2;

/** A whole list of this many rows or fewer, about a screen of them, is drawn whole. */
export const DRAW_ALL = 20;
const indexes = new WeakMap<readonly string[], Map<string, number>>();
/** Each id's place in its order, worked out once an order. */
const indexOf = (ids: readonly string[]) => {
  let index = indexes.get(ids);
  if (!index) indexes.set(ids, (index = new Map(ids.map((id, i) => [id, i]))));
  return index;
};

interface ListGroup {
  key: string;
  ids: readonly string[];
  kinds: readonly string[];
  range: Range;
  set(range: Range): void;
  /** The element of its rows. */
  readonly mark: HTMLElement | null;
}
interface Placed { group: ListGroup; tops: Float64Array; top: number }
interface Note { rows: { id: string; y: number }[]; S: number; view: number; atTop: boolean; atEnd: boolean }
/** `look`: what else can move or resize rows (their shape, the bar's lines). */
export interface WindowNow { look: string; /** Every row of every open group. */ total: number; open: string | null; beside: boolean; scope: string; epoch: string; firsts: ReadonlySet<string> }

const idOfEl = (el: Element) => el.getAttribute('data-item');

function makeWindow(body: RefObject<HTMLElement | null>) {
  const groups = new Map<string, ListGroup>();
  const heights = new Map<string, number>();
  const kinds = new Map<string, { sum: number; n: number }>();
  let now: WindowNow = { look: '', total: Infinity, open: null, beside: false, scope: '', epoch: '', firsts: new Set() };
  let was = now;
  let placed: Placed[] = [];
  let note: Note | null = null;
  let passes = 0;
  let settling = false;
  let owed = 0;
  let lastScroll = -Infinity;
  let running = false;
  let ownTop = -1;
  let touching = false;
  let stayEnd = false;
  let focused: string | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let width = 0;
  /** Where the view was when last read: a list another page covers has no size to read. */
  let seen: { S: number; view: number } | null = null;
  /** Set while another page covers the list: the rows it will be put back to. */
  let away: Note | null = null;
  let shape = '';
  /** Each shape of the rows: how tall they were, and which the list had for an epoch. */
  const tall = new Map<string, number>();
  const shapeOf = new Map<string, string>();
  let lastOpen: string | null = null;
  let rows: ResizeObserver | null = null;
  let watched = new Set<Element>();
  let later = 0;
  let inFrame = false;
  /** This draw follows a scroll, not a change. */
  let drawsOnly = false;
  /** Where the rows were when the list's width began to change: its rows can take their other shape a commit later, and the last one decides. */
  let turning: Note | null = null;
  let committing = false;
  let asked = false;
  /** Something new since the last draw: data, a scroll, the width, a height not known before. Without it nothing is drawn again. */
  let fresh = true;

  const learned = (kind: string) => {
    const k = kinds.get(kind);
    if (k) return k.sum / k.n;
    let sum = 0;
    let n = 0;
    for (const other of kinds.values()) (sum += other.sum), (n += other.n);
    return n ? sum / n : GUESS;
  };
  /** By the order's own array: the same order at the same heights is added up once. */
  const added = new WeakMap<readonly string[], { version: number; tops: Float64Array }>();
  let version = 0;
  const topsOf = (group: Pick<ListGroup, 'ids' | 'kinds'>) => {
    const kept = added.get(group.ids);
    if (kept?.version === version) return kept.tops;
    const tops = new Float64Array(group.ids.length + 1);
    const usual = new Map<string, number>();
    group.ids.forEach((id, i) => {
      let h = heights.get(id);
      if (h === undefined) {
        const kind = group.kinds[i]!;
        h = usual.get(kind);
        if (h === undefined) usual.set(kind, (h = learned(kind)));
      }
      tops[i + 1] = tops[i]! + h;
    });
    added.set(group.ids, { version, tops });
    return tops;
  };
  const ordered = () => [...groups.values()].filter((g) => g.mark?.isConnected).sort((a, b) => (a.mark!.compareDocumentPosition(b.mark!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  /** Each group's rows' top in the scrolled content, read from the page after its blanks are set; what is owed is above the view, so it is added back. */
  const place = (root: HTMLElement, tops: Map<ListGroup, Float64Array>): Placed[] => {
    const origin = root.getBoundingClientRect().top - root.scrollTop;
    return ordered().map((group) => ({ group, tops: tops.get(group)!, top: group.mark!.getBoundingClientRect().top - origin }));
  };
  const S = (root: HTMLElement) => root.scrollTop + owed;
  const at = (tops: Float64Array, y: number) => {
    let low = 0;
    let high = tops.length - 2;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (tops[mid]! <= y) low = mid;
      else high = mid - 1;
    }
    return Math.max(0, low);
  };
  const rowsAt = (s: number, view: number): Note['rows'] => {
    const out: Note['rows'] = [];
    for (const { group, tops, top } of placed) {
      const n = tops.length - 1;
      if (!n || top + tops[n]! <= s || top >= s + view) continue;
      for (let i = at(tops, s - top); i < n && top + tops[i]! < s + view; i++) out.push({ id: group.ids[i]!, y: top + tops[i]! - s });
    }
    return out;
  };
  const read = (root: HTMLElement): Note => {
    const s = S(root);
    const view = root.clientHeight;
    seen = { S: s, view };
    return { rows: rowsAt(s, view), S: s, view, atTop: root.scrollTop <= 0 && !owed, atEnd: root.scrollTop > 0 && root.scrollTop >= root.scrollHeight - view - END_PX };
  };
  const write = (root: HTMLElement, top: number) => {
    // To the nearest pixel the screen has: WebKit cuts a fraction off, always the same way.
    const to = Math.max(0, Math.round(top * devicePixelRatio) / devicePixelRatio);
    if (Math.abs(root.scrollTop - to) < 0.01) return;
    root.scrollTop = to;
    ownTop = root.scrollTop;
  };
  /** Blanks as tall as the rows they stand for; what is owed is taken out above every group, by one element's margin (it can be more or less than any blank). */
  const blanks = (root: HTMLElement, tops: Map<ListGroup, Float64Array>) => {
    for (const group of ordered()) {
      const t = tops.get(group)!;
      for (const el of group.mark!.querySelectorAll<HTMLElement>(':scope > [data-gap]')) {
        const [from, to] = el.dataset.gap!.split(',').map(Number) as [number, number];
        const height = `${t[to]! - t[from]!}px`;
        if (el.style.height !== height) el.style.height = height;
      }
    }
    const lead = root.querySelector<HTMLElement>(':scope > [data-list-lead]');
    if (lead) lead.style.marginBottom = owed ? `${-owed}px` : '';
  };
  const pay = () => {
    const root = body.current;
    if (!root || !owed) return;
    const total = S(root);
    owed = 0;
    blanks(root, new Map(placed.map((p) => [p.group, p.tops])));
    write(root, total);
  };
  const busy = () => touching || (running && performance.now() - lastScroll < SCROLLING_MS);

  /** The top was reached with rows gone above it: the space still held for them goes as it comes into view. */
  const useUp = (root: HTMLElement) => {
    if (owed >= 0 || S(root) >= 0) return;
    owed = -Math.max(0, root.scrollTop);
    blanks(root, new Map(placed.map((p) => [p.group, p.tops])));
  };

  const settle = () => {
    const root = body.current;
    if (!root?.clientHeight || groups.size === 0) return;
    const returned = away !== null;
    if (away) {
      note = away;
      away = null;
      lastScroll = -Infinity;
    }
    // The rows can take their other shape a commit after the thread opens (narrower.ts), still before the paint.
    const drawnShape = /ib-(row|nrow|mrow)\b/.exec(ordered()[0]?.mark?.querySelector('[data-thread-id]')?.className ?? '')?.[1] ?? shape;
    const reshaped = shape !== '' && drawnShape !== shape;
    if (kinds.size) tall.set(shape, learned(''));
    shapeOf.set(now.epoch, drawnShape);
    shape = drawnShape;
    if (now.open) lastOpen = now.open;
    if (reshaped || now.epoch !== was.epoch || Math.abs(root.clientWidth - width) > 0.5) {
      heights.clear();
      kinds.clear();
      version++;
      width = root.clientWidth;
    }
    const drawn = new Set<Element>();
    for (const group of ordered()) {
      const index = indexOf(group.ids);
      for (const el of group.mark!.children) {
        const id = idOfEl(el);
        if (!id) continue;
        drawn.add(el);
        // A scroll changes no row's height: only the rows it put in are measured. Any other change of one is the ResizeObserver's.
        if (drawsOnly && watched.has(el)) continue;
        const h = el.getBoundingClientRect().height;
        if (!h || heights.get(id) === h) continue;
        heights.set(id, h);
        version++;
        fresh = true;
        const i = index.get(id);
        if (i === undefined) continue;
        const kind = group.kinds[i]!;
        const k = kinds.get(kind) ?? { sum: 0, n: 0 };
        // The latest heights lead: a kind that changed (a font that arrived) is learned again.
        kinds.set(kind, k.n >= 200 ? { sum: (k.sum / k.n) * 100 + h, n: 101 } : { sum: k.sum + h, n: k.n + 1 });
      }
    }
    if (rows) {
      for (const el of watched) if (!drawn.has(el)) rows.unobserve(el);
      for (const el of drawn) if (!watched.has(el)) rows.observe(el);
      watched = drawn;
    }

    const tops = new Map([...groups.values()].map((group) => [group, topsOf(group)] as const));
    if (note && !settling && now.beside !== was.beside) {
      turning = { ...note };
      requestAnimationFrame(() => void (turning = null));
    } else if (reshaped && turning) note = { ...turning };
    const before = note;
    let s = before?.S ?? S(root);
    blanks(root, tops);
    placed = place(root, tops);
    if (owed) for (const p of placed) p.top += owed;

    if (before) {
      const said = settling ? 'data' : peekCause();
      const beside = reshaped || (!settling && now.beside !== was.beside);
      const why = beside ? (now.beside ? ('open' as const) : ('back' as const)) : now.scope !== was.scope ? ('start' as const) : returned ? ('back' as const) : said;
      if (!settling) takeCause();
      const yOf = (id: string): number | undefined => {
        for (let k = placed.length - 1; k >= 0; k--) {
          const { group, tops: t, top } = placed[k]!;
          const i = indexOf(group.ids).get(id);
          if (i !== undefined) return top + t[i]!;
        }
        return undefined;
      };
      const opened = beside ? (now.open ?? lastOpen) : null;
      const row = opened ? before.rows.find((r) => r.id === opened) : undefined;
      const lands = row ? yOf(row.id) : undefined;
      // At the very top the list stays there, unless the opened row would leave the view.
      const leaves = before.atTop && lands !== undefined && lands + (heights.get(row!.id) ?? 0) > before.view;
      if (leaves || holdsAt(why, before.atTop)) {
        if (row && lands !== undefined) {
          s = yOf(row.id)! - Math.max(0, Math.min(row.y, before.view - (heights.get(row.id) ?? 0)));
          before.rows = [{ id: row.id, y: yOf(row.id)! - s }];
        } else {
          s = before.S + sharedShift(before.rows, (id) => {
            const next = yOf(id);
            return next === undefined ? undefined : next - before.S;
          });
        }
        if ((before.atEnd || stayEnd) && why === 'data') {
          stayEnd = true;
          owed = 0;
          blanks(root, tops);
          s = root.scrollHeight - root.clientHeight;
        }
      } else s = why === 'start' ? before.S : 0;
      s = Math.max(0, s);
      const due = s - root.scrollTop;
      if (Math.abs(due) > 0.01) {
        if (busy() && !stayEnd) {
          owed = due;
          blanks(root, tops);
        } else {
          owed = 0;
          blanks(root, tops);
          write(root, s);
        }
      }
    }
    was = now;
    note = read(root);
    if (passes < PASSES - 1 && draw(root, 0)) {
      passes++;
      settling = true;
      return;
    }
    if (wants(root) && fresh) soon();
    fresh = false;
    settling = false;
    passes = 0;
    note = null;
  };
  /** The rest after the next paint: what a press or a scroll changed is painted first. A frame's own callback is followed by its paint. */
  const soon = () => {
    if (later) return;
    const run = () => {
      later = 0;
      const root = body.current;
      if (!root?.clientHeight) return;
      note = read(root);
      inFrame = drawsOnly = true;
      flushSync(() => void draw(root));
      inFrame = drawsOnly = false;
      note = null;
    };
    later = requestAnimationFrame(inFrame ? run : () => void (later = requestAnimationFrame(run)));
  };
  const whole = () => now.total <= DRAW_ALL;
  const wants = (root: HTMLElement) => !whole() && placed.some(({ group, tops, top }) => wanted(tops, S(root) - top, S(root) - top + root.clientHeight, group.range) !== group.range);
  /** Asks each group for the rows this view needs. True: a group draws again, and settles after. `least`: only if less than this share of a screen is drawn past the view. */
  const draw = (root: HTMLElement, least?: number): boolean => {
    if (whole()) return false;
    const s = S(root);
    let more = false;
    for (const { group, tops, top } of placed) {
      const from = s - top;
      const to = from + root.clientHeight;
      const had = group.range;
      const next = wanted(tops, from, to, had);
      if (next === had || (least !== undefined && covers(had, span(tops, from, to, least)))) continue;
      const now = nextRange(tops, from, to, had, next);
      if (now !== next) fresh = true;
      group.range = now;
      group.set(now);
      more = true;
    }
    return more;
  };

  return {
    tops: (ids: readonly string[], kinds: readonly string[]) => topsOf({ ids, kinds }),
    get focused() { return focused; },
    get now() { return now; },
    join: (group: ListGroup) => void groups.set(group.key, group),
    /** A group goes only with a render of the whole list, which settles after. */
    leave(group: ListGroup) {
      if (groups.get(group.key) === group) groups.delete(group.key);
      asked = true;
    },
    set: (next: WindowNow) => void (now = next),
    /** While React renders, before the page changes: where the rows in view are. */
    before() {
      const root = body.current;
      if (!settling && root?.clientHeight && placed.length) note = read(root);
    },
    /** The rows of an order that will be in view once every row has the shape of `now`: as tall as that shape last was, the opened row where it is. */
    inView(ids: readonly string[]): Range | null {
      const index = indexOf(ids);
      const seen = note?.rows.filter(({ id }) => index.has(id)) ?? [];
      if (!note || !seen.length) return null;
      const h = tall.get(shapeOf.get(now.epoch) ?? '');
      const last = index.get(seen[seen.length - 1]!.id)! + 1;
      if (!h) return { start: index.get(seen[0]!.id)!, end: last };
      const stays = seen.find(({ id }) => id === (now.open ?? lastOpen)) ?? seen[0]!;
      const start = note.atTop ? 0 : Math.max(0, index.get(stays.id)! - Math.ceil(stays.y / h));
      return { start, end: start + Math.ceil(note.view / h) + 1 };
    },
    settle,
    /** One settle for a commit of the whole list, once every group's rows are in the page: a group alone would hold against half a list. */
    commit: () => void (committing = true),
    /** Another page covers the list: its rows can change unseen, and it comes back with these in place. */
    cover() {
      const root = body.current;
      // A scroll just made is not heard yet.
      if (root?.clientHeight) seen = { S: S(root), view: root.clientHeight };
      if (seen && placed.length) away ??= { rows: rowsAt(seen.S, seen.view), S: seen.S, view: seen.view, atTop: seen.S <= 0, atEnd: false };
      owed = 0;
      stayEnd = false;
    },
    ask: () => (committing ? void (asked = true) : settle()),
    committed() {
      committing = false;
      if (asked) (fresh = true), settle();
      asked = false;
    },
    /** The row's place, scrolled to the middle and drawn at once. */
    reveal(id: string, y?: number): boolean {
      const root = body.current;
      const hit = placed.find((p) => p.group.ids.includes(id));
      if (!root || !hit) return false;
      for (let i = 0; i < 6; i++) {
        // A group is a new object after each render: found again by its row.
        const now = placed.find((p) => p.group.key === hit.group.key);
        const at = now ? now.group.ids.indexOf(id) : -1;
        if (!now || at < 0) return false;
        owed = 0;
        stayEnd = false;
        write(root, now.top + now.tops[at]! - (y ?? root.clientHeight / 2));
        note = null;
        flushSync(() => void draw(root, 0));
      }
      soon();
      return true;
    },
    /** Where every row is now, in the list's view, to be asked once the list has changed. */
    places(): (id: string) => { top: number; height: number } | null {
      const root = body.current;
      const was = placed;
      const s = root ? S(root) : 0;
      return (id) => {
        for (const { group, tops, top } of was) {
          const i = indexOf(group.ids).get(id);
          if (i !== undefined) return { top: top + tops[i]! - s, height: tops[i + 1]! - tops[i]! };
        }
        return null;
      };
    },
    /** Where a row is in the list's view, drawn or not; null when no open group has it. */
    placeOf(id: string): { top: number; height: number } | null {
      const root = body.current;
      if (!root) return null;
      for (const { group, tops, top } of placed) {
        const i = indexOf(group.ids).get(id);
        if (i !== undefined) return { top: top + tops[i]! - S(root), height: tops[i + 1]! - tops[i]! };
      }
      return null;
    },
    /** Draws a row wherever the view is, as the focused one is, and moves nothing. */
    bring(id: string) {
      focused = id;
      flushSync(() => {
        for (const g of groups.values()) if (g.ids.includes(id)) g.set({ ...g.range });
      });
    },
    attach(root: HTMLElement) {
      windows.set(root, this);
      const onScroll = () => {
        if (root.scrollTop === ownTop) return void (ownTop = -1);
        const t = performance.now();
        running = t - lastScroll < SCROLLING_MS;
        lastScroll = t;
        seen = { S: S(root), view: root.clientHeight };
        if (root.scrollTop < root.scrollHeight - root.clientHeight - END_PX) stayEnd = false;
        clearTimeout(idle);
        idle = setTimeout(() => !touching && pay(), SCROLLING_MS);
        note = null;
        fresh = true;
        useUp(root);
        drawsOnly = true;
        flushSync(() => void draw(root, LEAST));
        if (wants(root)) soon();
        drawsOnly = false;
      };
      const touch = (e: Event) => {
        touching = e.type === 'touchstart' || e.type === 'touchmove';
        stayEnd = false;
        if (!touching) {
          clearTimeout(idle);
          idle = setTimeout(pay, SCROLLING_MS);
        }
      };
      const wheel = () => void (stayEnd = false);
      const onFocus = (e: Event) => {
        const row = (e.target as Element).closest('[data-item]');
        const id = row && idOfEl(row);
        if (!id || id === focused) return;
        focused = id;
        for (const g of groups.values()) if (g.ids.includes(id)) g.set({ ...g.range });
      };
      const changed = () => {
        if (settling || !root.clientHeight) return;
        note = read(root);
        fresh = true;
        settle();
      };
      root.style.overflowAnchor = 'none';
      root.addEventListener('scroll', onScroll, { passive: true });
      for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) root.addEventListener(type, touch, { passive: true });
      root.addEventListener('wheel', wheel, { passive: true });
      root.addEventListener('focusin', onFocus);
      const size = new ResizeObserver(changed);
      size.observe(root);
      rows = new ResizeObserver((entries) => {
        if (entries.some(({ target }) => target.isConnected && Math.abs(target.getBoundingClientRect().height - (heights.get(idOfEl(target)!) ?? 0)) > 0.01)) changed();
      });
      // A line above the rows that comes, goes or grows by itself (the notifications ask) commits no list: it is held here.
      const pushed = () => {
        if (settling || committing || !placed.length || !root.clientHeight) return;
        const { group, top } = placed[0]!;
        if (group.mark?.isConnected && Math.abs(group.mark.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop + owed - top) > 0.5) changed();
      };
      const lines = new ResizeObserver(pushed);
      const watchLines = () => {
        lines.disconnect();
        for (let el = root.querySelector(':scope > [data-list-lead]')?.previousElementSibling; el; el = el.previousElementSibling) lines.observe(el);
      };
      const lineCame = new MutationObserver(() => (watchLines(), pushed()));
      lineCame.observe(root, { childList: true });
      watchLines();
      return () => {
        root.removeEventListener('scroll', onScroll);
        for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) root.removeEventListener(type, touch);
        root.removeEventListener('wheel', wheel);
        root.removeEventListener('focusin', onFocus);
        size.disconnect();
        lines.disconnect();
        lineCame.disconnect();
        rows?.disconnect();
        rows = null;
        watched = new Set();
        clearTimeout(idle);
        cancelAnimationFrame(later);
        later = 0;
        if (windows.get(root) === this) windows.delete(root);
      };
    },
  };
}
export type ListWindow = ReturnType<typeof makeWindow>;

const windows = new WeakMap<object, ListWindow>();
/** The window of the list whose scroller is `body`; undefined where every row is always drawn. */
export const listWindowOf = (body: ParentNode | null | undefined): ListWindow | undefined => (body ? windows.get(body) : undefined);

function Rows({ win, name, label, items, idOf, draw }: { win: ListWindow; name: string; label?: string; items: readonly unknown[]; idOf: (item: unknown) => string; draw: (item: unknown) => ReactNode }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ids = useMemo(() => items.map(idOf), [items]);
  const rowKinds = useMemo(() => items.map(kindOf), [items]);
  const [range, setRange] = useState<Range>(() => {
    const at = win.now.open ? ids.indexOf(win.now.open) : -1;
    return at < FIRST ? { start: 0, end: FIRST } : { start: at - AROUND, end: at + AROUND };
  });
  const firstOfKind = useMemo(() => {
    const first = new Map<string, number>();
    rowKinds.forEach((kind, i) => void (first.has(kind) || first.set(kind, i)));
    return [...first.values()];
  }, [rowKinds]);
  const [mark] = useState(() => {
    const held = { el: null as HTMLElement | null, set: (el: HTMLElement | null) => void (held.el = el) };
    return held;
  });
  win.before();
  // Every row takes its other shape in this commit: only those in view, and the view's rest before the paint.
  const [shapedFor, setShapedFor] = useState(win.now.epoch);
  if (shapedFor !== win.now.epoch) {
    setShapedFor(win.now.epoch);
    const seen = win.inView(ids);
    if (seen) setRange(seen);
  }
  const joined = useRef<ListGroup | null>(null);
  useInsertionEffect(() => {
    win.join((joined.current = { key: name, ids, kinds: rowKinds, range, set: setRange, get mark() { return mark.el; } }));
  });
  // A render that moves and resizes no row (a menu, a hover, a word elsewhere) measures nothing.
  const { look, epoch, scope, open: opened, beside } = win.now;
  useLayoutEffect(() => win.ask(), [win, items, range, look, epoch, scope, opened, beside]);
  // A list another page covered has its effects run again without a render: its groups come back here.
  useLayoutEffect(() => {
    win.join(joined.current!);
    return () => win.leave(joined.current!);
  }, [win, name]);

  /** This order's rows as last drawn by the same `draw`: the same element again, so React passes over it. */
  const [kept] = useState(() => ({ draw: null as unknown, rows: new Map<unknown, ReactNode>() }));
  const rowOf = (item: unknown): ReactNode => {
    let row = before?.get(item);
    if (row === undefined) row = draw(item);
    kept.rows.set(item, row);
    return row;
  };
  const before = kept.draw === draw ? kept.rows : null;
  kept.draw = draw;
  kept.rows = new Map();

  const out: ReactNode[] = [];
  const put = (i: number, row: ReactNode) => out.push(<div key={ids[i]} role="listitem" aria-posinset={i + 1} aria-setsize={ids.length} data-item={ids[i]}>{row}</div>);
  if (!ids.length) return null;
  const want = new Set<number>([0, ids.length - 1, ...firstOfKind]);
  const [from, to] = win.now.total <= DRAW_ALL ? [0, ids.length] : [range.start, range.end];
  for (let i = Math.max(0, from); i < Math.min(ids.length, to); i++) want.add(i);
  const { open, firsts } = win.now;
  if (open || firsts.size || win.focused) {
    ids.forEach((id, i) => {
      if (id === open || firsts.has(id)) want.add(i);
      if (id === win.focused) for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < ids.length) want.add(j);
    });
  }
  // A blank is as tall as its rows from the first moment: one short layout, read by anyone, and the browser cuts the scroll position to it.
  const tops = win.tops(ids, rowKinds);
  let next = 0;
  for (const i of [...want].sort((a, b) => a - b)) {
    if (i > next) out.push(<div key={`\u0000gap${out.length}`} data-gap={`${next},${i}`} style={{ height: tops[i]! - tops[next]! }} className="ib-gap" aria-hidden="true" />);
    put(i, rowOf(items[i]));
    next = i + 1;
  }
  return <div role="list" aria-label={label} ref={mark.set}>{out}</div>;
}

type DrawRows = <T>(key: string, items: readonly T[], idOf: (item: T) => string, draw: (item: T) => ReactNode, label?: string) => ReactNode;
/** The list's window, for the parts that draw rows of their own (Agents, Archived). Without one every row is drawn. */
export const ListWindowContext = createContext<DrawRows>((_key, items, _idOf, draw) => items.map(draw));

export function useListWindow(body: RefObject<HTMLElement | null>, next: Omit<WindowNow, 'firsts' | 'look' | 'total'>) {
  const [win] = useState(() => makeWindow(body));
  const [firsts] = useState(() => ({ ids: new Set<string>() as ReadonlySet<string> }));
  // Read while this renders by the groups under it: the open row is drawn with the commit that opens it.
  const before = win.now;
  win.before();
  win.set({ ...next, look: before.look, total: before.total, firsts: firsts.ids });
  useInsertionEffect(() => win.commit());
  useLayoutEffect(() => {
    win.committed();
    // Before each commit's own, and as another page covers the list: the groups that come back settle together.
    return () => win.commit();
  });
  useLayoutEffect(() => () => win.cover(), [win]);
  useEffect(() => {
    const root = body.current;
    if (!root) return;
    return win.attach(root);
  }, [body, win]);
  const [rows] = useState((): DrawRows => (key, items, idOf, draw, label) => (
    <Rows key={key} win={win} name={key} label={label} items={items} idOf={idOf as (item: unknown) => string} draw={draw as (item: unknown) => ReactNode} />
  ));
  return {
    /** Said while the list renders, before its groups do. */
    look: (look: string, total: number) => win.set({ ...win.now, look, total }),
    first: (ids: Iterable<string>) => {
      firsts.ids = new Set(ids);
      win.set({ ...win.now, firsts: firsts.ids });
    },
    rows,
  };
}
