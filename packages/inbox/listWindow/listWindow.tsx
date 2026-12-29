/**
 * The list draws the rows on screen and a little past them, over every group of one scroller; blanks as tall as the
 * rest stand in for them, in normal flow. Heights are measured, never listed: a row not drawn yet takes its kind's.
 * `reader` is where the person is; only their scroll or a settled change moves it. A `Change` holds one thing in
 * place, chosen once, and `settle` alone writes the scroll position. Under a finger or a running scroll a write would
 * cut the fling short: the shift is `owed`, taken out above every group, and written once the scroll ends.
 */
import { createContext, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Range } from '../coordinator/VisibleRows';
import { modalOpen } from '../shortcuts/guards';
import { both, covers, LEAST, nextRange, span, wanted } from './range';
import { kindOf } from './kind';
import { holdOf, rowToHold, type Hangs, type Hold, type RowTops } from './hold';

const FIRST = 60;
const AROUND = 30;
const GUESS = 50;
const LATE_KEY_MS = 50;
/** Screens drawn ahead for page keys, at most, wherever the keys go: held, the browser's scroll is four behind. */
const MOST_AHEAD = 6;
const SCROLLING_MS = 150;
const END_PX = 1;
/** Heights kept past the rows the list has, for rows a filter hides for a while. */
const SPARE_HEIGHTS = 5000;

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

interface GroupRows {
  ids: readonly string[];
  kinds: readonly string[];
  range: Range;
  set(range: Range): void;
  /** The element of its rows. */
  el: { readonly now: HTMLElement | null };
}
/** One object for as long as the list has a group of this key; a render changes what is in it. */
interface ListGroup extends GroupRows { readonly key: string }
/** A group as last measured: its order then, each row's top in it, and its own in the scrolled content. */
interface Placed { group: ListGroup; ids: readonly string[]; tops: Float64Array; top: number }
/** `top` is the scroll position as the browser has it, `S` where the rows are: a bounce past an end counts as at that end. */
interface Reader { top: number; S: number; view: number; atTop: boolean; atEnd: boolean }
interface Change {
  /** What asked for it: a scroll or a later frame draws rows, it changes none. */
  from: 'change' | 'scroll' | 'frame';
  at: Reader | null;
  rows: RowTops;
  /** Every row's place before it. */
  was: readonly Placed[];
  /** What the change before it left the view by: every pass of this one starts from the same. */
  hung: Hangs | null;
  hold: Hold | null;
  passes: number;
  /** Something new since the last draw. Without it nothing is drawn again. */
  fresh: boolean;
  /** Another page covered the list. */
  covered: boolean;
  /** A thread opened or closed beside the list: the rows can take their other shape a commit later. */
  turning: boolean;
}
/** `look`: what else can move or resize rows (their shape, the bar's lines). */
export interface WindowNow { look: string; /** Every row of every open group. */ total: number; open: string | null; beside: boolean; scope: string; epoch: string; firsts: ReadonlySet<string> }

const idOfEl = (el: Element) => el.getAttribute('data-item');

function makeWindow(body: RefObject<HTMLElement | null>) {
  const groups = new Map<string, ListGroup>();
  let now: WindowNow = { look: '', total: Infinity, open: null, beside: false, scope: '', epoch: '', firsts: new Set() };
  /** `now` as of the last settled change. */
  let was = now;
  let placed: Placed[] = [];
  let reader: Reader | null = null;
  let change: Change | null = null;
  /** Writing the scroll position is safe at rest only. */
  let phase: 'rest' | 'finger' | 'moving' = 'rest';
  let owed = 0;
  /** Where the page keys pressed so far take the view. Anything else that moves the list ends it. */
  let aim: number | null = null;
  /** The next change keeps the rows in view in place at the very top too. */
  let keepsRows = false;
  /** The next change is Show's: with the first row still in view, what it brings in comes into view. */
  let showsNew = false;
  /** The first row in view was taken out: the row right above it, by which it comes back into view, until the person scrolls. */
  let hangs: Hangs | null = null;
  /** Counts the person's scrolls taken in: a change set aside before one is not taken up again. */
  let heard = 0;
  let focused: string | null = null;
  let lastOpen: string | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let later = 0;
  let committing = false;
  let asked = false;
  let rows: ResizeObserver | null = null;
  let watched = new Set<Element>();

  const heights = new Map<string, number>();
  const kinds = new Map<string, { sum: number; n: number }>();
  let version = 0;
  let width = 0;
  let shape = '';
  /** Each shape of the rows: how tall they were, and which the list had for an epoch. */
  const tall = new Map<string, number>();
  const shapeOf = new Map<string, string>();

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
  const ordered = () => [...groups.values()].filter((g) => g.el.now?.isConnected).sort((a, b) => (a.el.now!.compareDocumentPosition(b.el.now!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  /** Where each group is, read from the page after its blanks are set; what is owed is above the view, so it is added back. */
  const place = (root: HTMLElement): Placed[] => {
    const origin = root.getBoundingClientRect().top - root.scrollTop - owed;
    return ordered().map((group) => ({ group, ids: group.ids, tops: topsOf(group), top: group.el.now!.getBoundingClientRect().top - origin }));
  };
  const rowTop = (id: string, among: readonly Placed[] = placed): { top: number; height: number } | undefined => {
    for (const { ids, tops, top } of among) {
      const i = indexOf(ids).get(id);
      if (i !== undefined) return { top: top + tops[i]!, height: tops[i + 1]! - tops[i]! };
    }
    return undefined;
  };
  const lastTop = (root: HTMLElement) => Math.max(0, root.scrollHeight - root.clientHeight);
  const topOf = (root: HTMLElement) => Math.max(0, Math.min(root.scrollTop, lastTop(root)));
  const S = (root: HTMLElement) => topOf(root) + owed;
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
  const rowsAt = (s: number, view: number): RowTops => {
    const out: { id: string; y: number }[] = [];
    for (const { ids, tops, top } of placed) {
      const n = ids.length;
      if (!n || top + tops[n]! <= s || top >= s + view) continue;
      for (let i = at(tops, s - top); i < n && top + tops[i]! < s + view; i++) out.push({ id: ids[i]!, y: top + tops[i]! - s });
    }
    return out;
  };
  const read = (root: HTMLElement): Reader => {
    const top = root.scrollTop;
    return { top, S: S(root), view: root.clientHeight, atTop: top <= 0 && !owed, atEnd: top > 0 && top >= lastTop(root) - END_PX };
  };
  const glide = () => {
    phase = 'moving';
    clearTimeout(idle);
    idle = setTimeout(rest, SCROLLING_MS);
  };
  /** The person scrolled, heard by its event or found first by a render. They win: a change under way lets go of what it held. */
  const hear = (root: HTMLElement) => {
    if (change?.covered || !scrolled(root)) return;
    change = null;
    hangs = null;
    heard++;
    if (phase !== 'finger') glide();
    // A key's own scroll only comes closer.
    if (aim !== null && Math.abs(aim - S(root)) > Math.abs(aim - (reader?.S ?? 0)) + END_PX) aim = null;
    // The top was reached with rows gone above it: the space still held for them goes as it comes into view.
    if (owed < 0 && root.scrollTop + owed < 0) {
      owed = -Math.max(0, root.scrollTop);
      blanks(root);
    }
    reader = read(root);
  };
  /** By the person, since `reader`: not our own write, nor the browser cutting the position to a list that got shorter. */
  const scrolled = (root: HTMLElement) => {
    const by = root.scrollTop - (reader?.top ?? 0);
    return root.clientHeight > 0 && Math.abs(by) > 0.01 && !(by < 0 && root.scrollTop >= lastTop(root) - END_PX);
  };
  const begin = (from: Change['from']): Change => {
    const root = body.current;
    if (root && reader) hear(root);
    return { from, at: reader, rows: reader ? rowsAt(reader.S, reader.view) : [], was: placed, hung: hangs, hold: null, passes: 0, fresh: from !== 'frame', covered: false, turning: false };
  };
  const write = (root: HTMLElement, top: number) => {
    // To the nearest pixel the screen has: WebKit cuts a fraction off, always the same way.
    const to = Math.max(0, Math.round(top * devicePixelRatio) / devicePixelRatio);
    if (Math.abs(root.scrollTop - to) >= 0.01) root.scrollTop = to;
  };
  /** Blanks as tall as the rows they stand for; what is owed is taken out above every group, by one element (it can be more or less than any blank). */
  const blanks = (root: HTMLElement) => {
    for (const group of ordered()) {
      const t = topsOf(group);
      for (const el of group.el.now!.querySelectorAll<HTMLElement>(':scope > [data-gap]')) {
        const [from, to] = el.dataset.gap!.split(',').map(Number) as [number, number];
        const height = `${t[to]! - t[from]!}px`;
        if (el.style.height !== height) el.style.height = height;
      }
    }
    const lead = root.querySelector<HTMLElement>(':scope > [data-list-lead]');
    if (!lead) return;
    // Space is a height: a margin would merge with the next group's own.
    lead.style.height = owed < 0 ? `${-owed}px` : '';
    lead.style.marginBottom = owed > 0 ? `${-owed}px` : '';
  };
  /** Any phase ends here: no scroll event for a while, or the page hidden, which can swallow the end of a touch. */
  const rest = () => {
    const root = body.current;
    clearTimeout(idle);
    phase = 'rest';
    // Scrolled, its event still to come: heard here, or a change begun before it would take the view back.
    if (root && !change?.covered && scrolled(root)) {
      hear(root);
      if (wants(root)) soon();
      return;
    }
    aim = null;
    if (!root?.clientHeight || !owed) return;
    const to = S(root);
    owed = 0;
    blanks(root);
    write(root, to);
    reader = read(root);
  };

  /** Every row drawn is measured; true when their shape changed. */
  const measure = (root: HTMLElement, { from }: Change): { reshaped: boolean; learnt: boolean } => {
    const drawnShape = /ib-(row|nrow|mrow)\b/.exec(ordered()[0]?.el.now?.querySelector('[data-thread-id]')?.className ?? '')?.[1] ?? shape;
    const reshaped = shape !== '' && drawnShape !== shape;
    if (kinds.size) tall.set(shape, learned(''));
    shapeOf.set(now.epoch, drawnShape);
    shape = drawnShape;
    if (reshaped || now.epoch !== was.epoch || Math.abs(root.clientWidth - width) > 0.5) {
      heights.clear();
      kinds.clear();
      version++;
      width = root.clientWidth;
    }
    let learnt = false;
    const drawn = new Set<Element>();
    for (const group of ordered()) {
      const index = indexOf(group.ids);
      for (const el of group.el.now!.children) {
        const id = idOfEl(el);
        if (!id) continue;
        drawn.add(el);
        // A scroll changes no row's height: only the rows it put in are measured. Any other change of one is the ResizeObserver's.
        if (from !== 'change' && watched.has(el)) continue;
        const h = el.getBoundingClientRect().height;
        if (!h || heights.get(id) === h) continue;
        heights.set(id, h);
        version++;
        learnt = true;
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
    let listed = SPARE_HEIGHTS;
    for (const group of groups.values()) listed += group.ids.length;
    if (heights.size > listed) for (const id of heights.keys()) if (![...groups.values()].some((group) => indexOf(group.ids).has(id))) heights.delete(id);
    return { reshaped, learnt };
  };

  /** The opened row, or the next one when it was archived as its thread closed. */
  const orNext = (id: string, before: readonly Placed[]): string | undefined => {
    if (rowTop(id)) return id;
    const ids = before.flatMap((group) => group.ids);
    const from = ids.indexOf(id);
    return from < 0 ? undefined : ids.slice(from + 1).find((one) => rowTop(one));
  };
  const choose = ({ from, rows, was: before, turning, covered, hold: had }: Change, at: Reader, reshaped: boolean): Hold => {
    const turned = turning || reshaped;
    const row = turned ? rows.find((r) => r.id === (now.open ?? lastOpen)) : undefined;
    const id = row && orNext(row.id, before);
    const lands = id === undefined ? undefined : rowTop(id);
    const [top] = before;
    const atTop = at.atTop || (showsNew && !!top && at.S <= top.top + (top.tops[1] ?? 0) / 2);
    return holdOf({ had, otherView: now.scope !== was.scope, covered, turned, opened: lands ? { id: id!, y: row!.y, stays: lands.top + lands.height <= at.view } : null, atTop, drawsEnd: at.atEnd && from !== 'change', keepsRows });
  };
  /** The row that is held, and the one whose place it takes (hold.ts `rowToHold`). */
  const stayer = ({ rows, was: before, hung }: Change): { id: string; place: string; shows?: string } | undefined => {
    if (!rows.length || (before.length === placed.length && before.every(({ ids }, i) => ids === placed[i]!.ids))) {
      const same = rows[0]?.id;
      return same === undefined ? undefined : { id: same, place: same };
    }
    const ids = before.flatMap((group) => group.ids);
    const first = ids.indexOf(rows[0]!.id);
    const after = new Map(placed.flatMap((group) => group.ids).map((id, i) => [id, i]));
    const y = rows[0]!.y;
    const held = rowToHold(ids, after, first, first + rows.length, { cut: y < -END_PX, fits: (i) => y + rowTop(ids[i]!)!.height > END_PX, hangs: hung });
    hangs = held?.hangs ?? null;
    return held ? { id: ids[held.index]!, place: ids[held.place]!, shows: held.shows } : undefined;
  };
  /** Where the view goes so that what is held is where it was. */
  const target = (root: HTMLElement, hold: Hold, one: Change, at: Reader): number => {
    if (hold !== 'rows') hangs = null;
    if (hold === 'top') return 0;
    if (hold === 'end') return lastTop(root) + owed;
    const opened = typeof hold === 'object' ? orNext(hold.id, one.was) : undefined;
    const row = opened === undefined ? undefined : rowTop(opened);
    if (row) return row.top - Math.max(0, Math.min((hold as { y: number }).y, at.view - row.height));
    const held = stayer(one);
    const next = held && rowTop(held.id);
    if (!next) return at.S;
    const to = at.S + next.top - rowTop(held.place, one.was)!.top;
    return held.shows ? Math.min(to, rowTop(held.shows)!.top) : to;
  };

  const settle = () => {
    const root = body.current;
    if (!root?.clientHeight || groups.size === 0) return;
    if (change?.at) hear(root);
    // A change still waiting for its rows' final shape takes the next one in, and what it holds stays.
    const one = (change ??= begin('change'));
    if (now.open && (now.open !== was.open || rowTop(now.open))) lastOpen = now.open;
    const { reshaped, learnt } = measure(root, one);
    one.fresh ||= learnt;
    if (now.beside !== was.beside && !one.turning) {
      one.turning = true;
      requestAnimationFrame(() => void (change === one && (change = null)));
    }
    blanks(root);
    placed = place(root);
    let meant: number | null = null;
    if (one.at) {
      const hold = (one.hold = choose(one, one.at, reshaped));
      if (one.from === 'change') keepsRows = showsNew = false;
      const to = (meant = Math.max(0, target(root, hold, one, one.at)));
      const had = owed;
      const writes = phase === 'rest' || hold === 'top' || hold === 'end';
      owed = writes ? 0 : to - topOf(root);
      if (Math.abs(owed) < 0.01) owed = 0;
      if (owed !== had) blanks(root);
      // Past an end the browser is bouncing, and comes back to it by itself.
      if (writes && !(hold === 'top' && root.scrollTop <= 0)) write(root, hold === 'end' ? lastTop(root) : to);
    }
    // Archived beside its thread, before that closes: the next one is what the closing holds.
    if (lastOpen) lastOpen = orNext(lastOpen, one.was) ?? lastOpen;
    was = now;
    reader = read(root);
    // The pixel written is up to half a pixel off: the next change starts from the place meant, or the two would add up.
    if (meant !== null && Math.abs(reader.S - meant) < 1) reader.S = meant;
    if (one.passes < PASSES - 1 && draw(root, 0)) return void one.passes++;
    if (wants(root) && one.fresh) soon(one.from === 'frame');
    one.passes = 0;
    one.fresh = false;
    if (!one.turning) change = null;
  };
  /** Draws for a scroll or a later frame: rows come in, none changes. */
  const drawNow = (root: HTMLElement, from: 'scroll' | 'frame', least?: number) => {
    const next = begin(from);
    const waiting = change;
    const before = heard;
    change = next;
    flushSync(() => void draw(root, least));
    if (heard === before) change = waiting;
  };
  /** The rest after the next paint: what a press or a scroll changed is painted first. A frame's own callback is followed by its paint. */
  const soon = (inFrame = false) => {
    if (later) return;
    const run = () => {
      later = 0;
      const root = body.current;
      if (root?.clientHeight) drawNow(root, 'frame');
    };
    later = requestAnimationFrame(inFrame ? run : () => void (later = requestAnimationFrame(run)));
  };
  const whole = () => now.total <= DRAW_ALL;
  /** From the view to where a page key takes it, never more than `MOST_AHEAD` screens, wherever that is. */
  const onTheWay = (root: HTMLElement, { tops, top }: Placed): Range | null => {
    if (aim === null) return null;
    const far = MOST_AHEAD * root.clientHeight;
    const by = Math.max(-far, Math.min(far, aim - S(root)));
    return span(tops, S(root) + Math.min(0, by) - top, S(root) + Math.max(0, by) - top + root.clientHeight, 0);
  };
  const wants = (root: HTMLElement) =>
    !whole() && placed.some((one) => wanted(one.tops, S(root) - one.top, S(root) - one.top + root.clientHeight, one.group.range, onTheWay(root, one)) !== one.group.range);
  /** Asks each group for the rows this view needs. True: a group draws again, and settles after. `least`: only if less than this share of a screen is drawn past the view. */
  const draw = (root: HTMLElement, least?: number): boolean => {
    if (whole()) return false;
    const s = S(root);
    let more = false;
    for (const one of placed) {
      const { group, tops, top } = one;
      const from = s - top;
      const to = from + root.clientHeight;
      const had = group.range;
      const way = onTheWay(root, one);
      const next = wanted(tops, from, to, had, way);
      if (next === had || (least !== undefined && covers(had, both(span(tops, from, to, least), way)))) continue;
      const some = both(nextRange(tops, from, to, had, next), way);
      if (some !== next && change) change.fresh = true;
      group.range = some;
      group.set(some);
      more = true;
    }
    return more;
  };
  const drawAgain = (id: string) => {
    for (const g of groups.values()) if (indexOf(g.ids).has(id)) g.set({ ...g.range });
  };

  return {
    tops: (ids: readonly string[], kinds: readonly string[]) => topsOf({ ids, kinds }),
    get focused() { return focused; },
    get now() { return now; },
    join(key: string, next: GroupRows) {
      const group = groups.get(key);
      if (group) Object.assign(group, next);
      else groups.set(key, { key, ...next });
    },
    /** A group goes only with a render of the whole list, which settles after. */
    leave(key: string, set: GroupRows['set']) {
      if (groups.get(key)?.set === set) groups.delete(key);
      asked = true;
    },
    set: (next: WindowNow) => void (now = next),
    /** While React renders, before the page changes: where the rows in view are. */
    before() {
      const root = body.current;
      if (!placed.length || !root) return;
      hear(root);
      change ??= begin('change');
    },
    /** Said just before a Refresh lands under the mouse: at the very top the rows in view stay too. */
    keepRows: () => void (keepsRows = true),
    /** Said just before Show brings its rows in: a few pixels off the top is the top. */
    showNew: () => void (showsNew = true),
    /** The rows of an order that will be in view once every row has the shape of `now`: as tall as that shape last was, the opened row where it is. */
    inView(ids: readonly string[]): Range | null {
      const index = indexOf(ids);
      const seen = change?.rows.filter(({ id }) => index.has(id)) ?? [];
      if (!change?.at || !seen.length) return null;
      const h = tall.get(shapeOf.get(now.epoch) ?? '');
      const last = index.get(seen[seen.length - 1]!.id)! + 1;
      if (!h) return { start: index.get(seen[0]!.id)!, end: last };
      const stays = seen.find(({ id }) => id === (now.open ?? lastOpen)) ?? seen[0]!;
      const start = change.at.atTop ? 0 : Math.max(0, index.get(stays.id)! - Math.ceil(stays.y / h));
      return { start, end: start + Math.ceil(change.at.view / h) + 1 };
    },
    /** One settle for a commit of the whole list, once every group's rows are in the page: a group alone would hold against half a list. */
    commit: () => void (committing = true),
    /** Another page covers the list: its rows can change unseen, and it comes back with these in place. */
    cover() {
      if (!placed.length) return;
      change = { ...begin('change'), covered: true };
      owed = 0;
      aim = null;
      phase = 'rest';
    },
    ask: () => (committing ? void (asked = true) : settle()),
    committed() {
      committing = false;
      if (asked) settle();
      asked = false;
    },
    /** To a scroll position the person had before (the title filter closed), its rows drawn at once. */
    goTo(top: number) {
      const root = body.current;
      if (!root?.clientHeight) return;
      change = null;
      hangs = null;
      heard++;
      aim = null;
      owed = 0;
      blanks(root);
      write(root, top);
      reader = read(root);
      drawNow(root, 'frame', 0);
      soon();
    },
    /** Where every row is now, in the list's view, to be asked once the list has changed. */
    places(): (id: string) => { top: number; height: number } | null {
      const root = body.current;
      const was = placed;
      const s = root ? S(root) : 0;
      return (id) => {
        for (const { ids, tops, top } of was) {
          const i = indexOf(ids).get(id);
          if (i !== undefined) return { top: top + tops[i]! - s, height: tops[i + 1]! - tops[i]! };
        }
        return null;
      };
    },
    /** Where a row is in the list's view, drawn or not; null when no open group has it. */
    placeOf(id: string): { top: number; height: number } | null {
      return this.places()(id);
    },
    /** Draws a row wherever the view is, as the focused one is, and moves nothing. */
    bring(id: string) {
      focused = id;
      flushSync(() => drawAgain(id));
    },
    attach(root: HTMLElement) {
      windows.set(root, this);
      const follow = () => {
        hear(root);
        // Also for a position a render heard before its event came.
        if (root.clientHeight) drawNow(root, 'scroll', LEAST);
        if (wants(root)) soon();
      };
      let again = 0;
      const onScroll = () => {
        follow();
        // A wheel over a page key's glide: Chromium says one position and paints another, with no event for it.
        again ||= requestAnimationFrame(() => {
          again = 0;
          if (scrolled(root)) follow();
        });
      };
      // Heard on the touched element: once its row has left the page, the end of the touch reaches only it.
      const lift = (e: Event) => {
        if ((e as TouchEvent).touches?.length) return;
        for (const type of ['touchend', 'touchcancel']) e.currentTarget!.removeEventListener(type, lift);
        glide();
      };
      const touch = (e: Event) => {
        phase = 'finger';
        aim = null;
        clearTimeout(idle);
        for (const type of ['touchend', 'touchcancel']) e.target!.addEventListener(type, lift, { passive: true });
      };
      // The browser scrolls by itself while the page draws: a page key's rows are drawn before it starts.
      let held = false;
      let pressed = false;
      const onPress = (e: Event) => {
        pressed = root.contains(e.target as Node);
        if (pressed) aim = null;
      };
      const onWheel = () => void (aim = null);
      const onKey = (e: KeyboardEvent) => {
        const on = e.target as Element;
        const end = e.key === 'End' || (e.metaKey && e.key === 'ArrowDown');
        const top = e.key === 'Home' || (e.metaKey && e.key === 'ArrowUp');
        // From a row or a group's header End and Home are the app's: they move the focus (listKeys.ts).
        if ((end || top) && (on === document.body ? now.open : on !== root && !e.metaKey)) return;
        const down = e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey);
        if (e.shiftKey && e.key !== ' ') return;
        if (!(end || top || down || e.key === 'PageUp' || e.key === ' ') || e.defaultPrevented || e.ctrlKey || e.altKey || (e.metaKey && !end && !top) || !root.clientHeight) return;
        // With nothing focused the browser scrolls what was pressed last.
        if (!(root.contains(on) || (on === document.body && pressed)) || on.closest(e.key === ' ' ? 'button, a, input, select, textarea, [contenteditable], [role="menu"]' : 'input, select, textarea, [contenteditable], [role="menu"]')) return;
        if (modalOpen()) return;
        // At once, as End on a focused row goes: the browser would glide past every row there is.
        if (end || top) return e.preventDefault(), this.goTo(end ? lastTop(root) : 0);
        // A held key repeats faster than a slow machine draws: late repeats are dropped, or the list would go on after the key is up.
        if (e.repeat && performance.now() - e.timeStamp > LATE_KEY_MS) return e.preventDefault();
        // Held, it is drawn one page earlier still, so the browser has painted it by then.
        const pages = e.repeat && !held ? 2 : 1;
        held = e.repeat;
        aim = Math.max(0, Math.min(lastTop(root) + owed, (aim ?? S(root)) + (down ? pages : -pages) * root.clientHeight));
        if (phase !== 'finger') glide();
        drawNow(root, 'scroll', 0);
      };
      // Let go, the browser would still glide through every page it is behind: a scroll of our own ends that.
      const onKeyUp = () => {
        if (held && aim !== null) root.scrollTo({ top: root.scrollTop + Math.sign(aim - S(root)), behavior: 'instant' });
        held = false;
      };
      const onFocus = (e: Event) => {
        const row = (e.target as Element).closest('[data-item]');
        const id = row && idOfEl(row);
        if (!id || id === focused) return;
        focused = id;
        drawAgain(id);
      };
      const changed = () => {
        if (!change?.passes) settle();
      };
      root.style.overflowAnchor = 'none';
      root.addEventListener('scroll', onScroll, { passive: true });
      root.addEventListener('touchstart', touch, { passive: true });
      root.addEventListener('focusin', onFocus);
      root.addEventListener('wheel', onWheel, { passive: true });
      document.addEventListener('keydown', onKey);
      document.addEventListener('keyup', onKeyUp);
      document.addEventListener('pointerdown', onPress, { capture: true, passive: true });
      const hid = () => void (document.hidden && rest());
      document.addEventListener('visibilitychange', hid);
      const size = new ResizeObserver(changed);
      size.observe(root);
      rows = new ResizeObserver((entries) => {
        if (entries.some(({ target }) => target.isConnected && Math.abs(target.getBoundingClientRect().height - (heights.get(idOfEl(target)!) ?? 0)) > 0.01)) changed();
      });
      // A line above the rows that comes, goes or grows by itself (the notifications ask) commits no list: it is held here.
      const pushed = () => {
        if (committing || !placed.length || !root.clientHeight) return;
        const { group, top } = placed[0]!;
        if (group.el.now?.isConnected && Math.abs(group.el.now.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop + owed - top) > 0.5) changed();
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
        cancelAnimationFrame(again);
        root.removeEventListener('touchstart', touch);
        root.removeEventListener('focusin', onFocus);
        root.removeEventListener('wheel', onWheel);
        document.removeEventListener('keydown', onKey);
        document.removeEventListener('keyup', onKeyUp);
        document.removeEventListener('pointerdown', onPress, { capture: true });
        document.removeEventListener('visibilitychange', hid);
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
    const held = { now: null as HTMLElement | null, set: (el: HTMLElement | null) => void (held.now = el) };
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
  const joined = useRef<GroupRows | null>(null);
  useInsertionEffect(() => {
    win.join(name, (joined.current = { ids, kinds: rowKinds, range, set: setRange, el: mark }));
  });
  // A render that moves and resizes no row (a menu, a hover, a word elsewhere) measures nothing.
  const { look, epoch, scope, open: opened, beside } = win.now;
  useLayoutEffect(() => win.ask(), [win, items, range, look, epoch, scope, opened, beside]);
  // A list another page covered has its effects run again without a render: its groups come back here.
  useLayoutEffect(() => {
    win.join(name, joined.current!);
    return () => win.leave(name, setRange);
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
  const put = (i: number, row: ReactNode) => out.push(<div key={ids[i]} role="listitem" aria-posinset={i + 1} aria-setsize={ids.length} data-item={ids[i]} data-first={i === 0 ? '' : undefined}>{row}</div>);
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
    showNew: win.showNew,
    first: (ids: Iterable<string>) => {
      firsts.ids = new Set(ids);
      win.set({ ...win.now, firsts: firsts.ids });
    },
    rows,
  };
}
