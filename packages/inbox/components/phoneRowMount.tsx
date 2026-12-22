/**
 * A phone's list grows as the person nears its end. A list of about 1,000 rows (Quiet unfolded, or Simple list) drew
 * about 17,000 elements at once, which made a phone slow to show the list, open a thread and come back. The list is
 * the rows drawn and nothing else: no placeholder, so no empty area can show.
 *
 * - Each run of rows (an open group, or Simple list's one run) is its own small component (`Run`). It draws its first
 *   `FIRST_ROWS` (about six screens) and holds how many it draws, so a step renders the run and its new rows only:
 *   not the list, and no row already drawn (their elements are kept).
 * - One driver keeps each run's last drawn row `AHEAD` screens past the view's foot, a step at a time (about
 *   `STEP_MS` of render, measured as it goes), at most one a frame, each in its
 *   own task after a frame: after the first paint, after every commit of the list, on a resize and when the page shows
 *   again. A scroll that brings the end within `URGENT` screens draws a step in the scroll event itself, before the
 *   frame paints. A scroll down further than that at once to the drawn end (the scroll indicator dragged) is drawn ahead
 *   by its jump too; the list's own scroll (to its top on another project) is no jump. Such a jump that lands at the
 *   very end of the rows drawn (the indicator dragged to the bottom) keeps the view at the end while the steps go on,
 *   to the last row, as a computer's list goes there in one drag. A touch, a wheel, a key or a press on the list stops
 *   that at once, as does the person's scroll up, also one the page hears no input for (a screen reader, find in page),
 *   but not the view moved as rows in view take their real height; and it lasts no longer than `HOLD_MS` after the
 *   last step that drew rows, and never past `HOLD_MAX_MS`.
 *   Otherwise it never draws the whole list by itself: fewer rows keep opening a thread and Back fast.
 * - A step that adds rows to a run ending above the view (a fling went past it into the next group) holds a row in the
 *   view where it is, as a phone's list has no scroll anchoring.
 * - Groups and Simple list (or a sort) switched: the new view's runs draw at once, in order, as many rows as were drawn,
 *   so the list keeps its place.
 * - What must reach a row draws up to it first, in the same steps: the open thread's row and `AROUND` past it (a link,
 *   a notification, the sidebar, J), and `revealListRows` (Show's rows, End). J, K, ↑ and ↓ step by the list's whole
 *   order (`listRowOrder`), as a Shift range picks by it: the row a key goes to is drawn first (`drawListRows`).
 * - Rows drawn stay drawn while the list shows the same project: by id when rows arrive above them, every row when a
 *   list that drew every row (a wider window) becomes a phone's, and a run's count across Simple list and back. A run
 *   starts again at its first rows when its group is folded (by any path) or the list shows another project.
 * - Words typed in Filter by typing draw the matches in the same runs, from their first rows (a row they match keeps
 *   its element, so the filter's motion glides it); a group they empty or cut short keeps its count. Closed, every run
 *   is drawn to its count before the list's scroll goes back (`scrollListTo`, drawing what reaches it in one commit
 *   after a reload), so the same rows are in view and nothing is taken for a drag to the end. Other words or picks end
 *   a drag's keeping the view at the end.
 *
 * A computer's list (`on` false) draws every row too, but not all in its first commit: each run draws its first rows (and
 * the open thread's row and `AROUND` past it), the first frame paints, and the driver draws the rest in tasks of about
 * `FILL_STEP_MS`, one after another, until every row is drawn (about 0.3 s on 3,000 rows); from then on every row a run
 * gets is drawn at once, as before. Until then each run ends in a block as tall as its rows not drawn yet (`Rest`, the
 * height the run's last rows take: off screen that is their `contain-intrinsic-size`, the height a row drawn there takes),
 * so the scroll indicator is as long from the first frame and nothing below moves as the rows come in. Find in page
 * misses the rows not drawn for that moment.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';

/** The rows a run draws at first: about six screens of phone rows (70 to 90 px each on an 844 px screen). */
export const FIRST_ROWS = 60;
/** Rows drawn past a row something must reach (the open thread's, Show's, the focused one), for J, an archive or Back. */
export const AROUND = 30;
/** How far past the view's foot each run's last row is kept: screens. */
const AHEAD = 8;
/** A scroll that brings a run's end this near (screens) draws a step before the frame paints. */
const URGENT = 2;
/** What one step may take to render its rows, and its rows at least and at most. */
const STEP_MS = 8;
const MIN_STEP = 8;
const MAX_STEP = 120;
const START_MS_PER_ROW = 0.3;
/** The most rows the list's own scroll back to a place (Filter by typing closed after a reload) draws in one commit. */
const MAX_REACH = 1500;
/** A computer's fill: what one task may take to render rows, and its rows at most (see the module comment). */
const FILL_STEP_MS = 12;
const FILL_MAX_STEP = 400;
/** The last rows of a run a `Rest` takes its height per row from. */
const REST_SAMPLE = 20;
/** Steps closer together than this are in one frame. */
const FRAME_MS = 12;
/** Steps (a frame apart) the end must stand still before a drag to the bottom stops keeping the view there. */
const SETTLE = 1;
/**
 * While a drag to the bottom keeps the view at the end, how far the view may be found above both where it was put and
 * the end now (`away`), as a part of the view's height, before that is the person's scroll that sent the page no input
 * (a screen reader, find in page, a scrollbar dragged): the keeping ends there. Rows taking their real height move the
 * view up with the end (the list got shorter) or the end down (rows in view got taller), not both: measured at most
 * 9 px at a step (WebKit and Chromium, titles short to long; the view up alone to 337 px, the end down alone to 146 px;
 * 13 px in all over a drag), here 36 px on a 607 px view. Added up over looks (a step or a scroll, one a frame) each
 * within `AWAY_MS` of the one before: a slow scroll, which each step puts back, so each finds it a little up. (A look
 * that finds the view back at the end does not start the count again: the keeping put it there, after noise and the
 * slow scroll alike.)
 */
const AWAY = 0.06;
/** `AWAY` at least this (px): a short view (a phone held sideways, about 280 px) leaves the measured noise a margin. */
const AWAY_MIN_PX = 32;
const AWAY_MS = 100;
/** How long a drag to the bottom keeps the view at the end after the last step that drew rows (or the drag). */
const HOLD_MS = 3000;
/** The longest it keeps the view there from the drag, though steps go on drawing rows. */
const HOLD_MAX_MS = 10_000;
/** Steps after every row is drawn that the keeping may go on (the last rows taking their height), whatever happens. */
const DRAWN_STEPS = SETTLE + 2;
/** The person's input the driver hears (its `input`): on the list, and where a key or a mouse button's release lands. */
const ON_LIST = ['touchstart', 'touchmove', 'touchcancel', 'wheel', 'pointerdown'] as const;
const ON_WINDOW = ['keydown', 'pointerup', 'pointercancel'] as const;

/** What a run draws: its first `n` rows, the last of them `last` when the run was `len` long. */
type Mark = { readonly n: number; readonly last: string | null; readonly len: number };
interface RunNow {
  readonly ids: readonly string[];
  readonly n: number;
  grow(to: number): void;
}
interface Target {
  readonly ids: ReadonlySet<string> | null;
  done?: () => void;
}

const drivers = new WeakMap<object, Driver>();
/** A run's row as the group holds it: a phone's row itself, a computer's in its box (`.ib-rw[data-row]`, rowParts.tsx). */
const RUN_ROW = '.ib-group > [data-thread-id], .ib-group > [data-row]';
const runRow = (root: ParentNode, id: string) => root.querySelector<HTMLElement>(`.ib-group > [data-thread-id="${CSS.escape(id)}"], .ib-group > [data-row="${CSS.escape(id)}"]`);
const driverOf = (body: ParentNode | null | undefined) => (body ? drivers.get(body) : undefined);
/** The browser keeps the view on its own anchor as rows above it change height (Chromium; not WebKit, nor `overflow-anchor: none`). */
const anchors = (root: HTMLElement) => typeof CSS !== 'undefined' && !!CSS.supports?.('overflow-anchor', 'auto') && getComputedStyle(root).overflowAnchor !== 'none';

/**
 * Draws the rows `ids` (null: every row) and `AROUND` past each in the list whose scroller is `body`. True: they are
 * drawn now (a list that draws every row always is). False: a first bounded step is drawn and `done` runs once the
 * rest are. Call it from an event or a timer, never while React renders.
 */
export function revealListRows(body: Element | null | undefined, ids: Iterable<string> | null, done?: () => void): boolean {
  const driver = driverOf(body);
  return driver ? driver.reach(ids, done) : true;
}

/**
 * The list's own scroll to `top` (Filter by typing: its matches start at the top, its close puts the place back),
 * never taken for the person's drag. On a phone the rows up to `top` are drawn first, so the same rows are in view.
 */
export function scrollListTo(body: HTMLElement, top: number): void {
  const driver = driverOf(body);
  if (driver) driver.scrollTo(top);
  else body.scrollTop = top;
}

/** As `revealListRows`, every step now: for a key that goes to a row (J, K, ↑, ↓), which must be there to focus. */
export function drawListRows(body: ParentNode | null | undefined, ids: Iterable<string>): void {
  driverOf(body)?.drawNow(ids);
}

/**
 * The ids of the list's rows in the order a computer draws them: the rows on screen, each run's rows not drawn yet
 * after its last drawn one. What steps or picks by the list's order (J, K, a Shift range) reads, never the rows drawn.
 */
export function listRowOrder(body: ParentNode | null | undefined): string[] {
  const tails = new Map<string, readonly string[]>();
  for (const run of driverOf(body)?.runs.values() ?? []) if (run.n > 0 && run.n < run.ids.length) tails.set(run.ids[run.n - 1]!, run.ids.slice(run.n));
  const ids: string[] = [];
  for (const el of body?.querySelectorAll<HTMLElement>('[data-thread-id]') ?? []) {
    const id = el.getAttribute('data-thread-id');
    if (!id) continue;
    ids.push(id);
    const tail = el.matches('.ib-group > [data-thread-id]') || el.closest('.ib-group > [data-row]')?.getAttribute('data-row') === id ? tails.get(id) : undefined;
    if (!tail) continue;
    ids.push(...tail);
    tails.delete(id);
  }
  return ids;
}

/** When `id` is the last drawn row of a run with rows not drawn yet: that run's last row (↑ and K from below it go there). */
export function runEndPast(body: ParentNode | null | undefined, id: string): string | null {
  for (const run of driverOf(body)?.runs.values() ?? []) if (run.n < run.ids.length && run.ids[run.n - 1] === id) return run.ids[run.ids.length - 1]!;
  return null;
}

/**
 * The rows of `ids` a run draws: its mark's count (which may be more than the rows it had: a short run draws every
 * row that comes, up to it), more when rows arrived above its last row, never more because a sort moved that row
 * down. A run that drew every row it had draws the rows that arrive too (a step's worth at most), as a computer's.
 */
function capOf(mark: Mark, ids: readonly string[]): number {
  const came = Math.max(0, ids.length - mark.len);
  const at = mark.last ? ids.indexOf(mark.last) + 1 : 0;
  const grown = mark.n >= mark.len ? mark.len + Math.min(MAX_STEP, came) : Math.min(at, mark.n + came);
  return Math.min(ids.length, Math.max(mark.n, grown));
}
const markOf = (n: number, ids: readonly string[]): Mark => ({ n, last: ids[n - 1] ?? null, len: ids.length });

function makeDriver(body: RefObject<HTMLElement | null>) {
  const runs = new Map<string, RunNow>();
  /** Each run's count, kept across Simple list and back; cleared by a fold and another project. */
  const kept = new Map<string, number>();
  let targets: Target[] = [];
  let now = { on: false, fill: false, open: null as string | null, paused: false };
  /** A computer's fill is done: every row a run gets is drawn at once from now on. */
  let filled = false;
  /** Each run's row height for its `Rest`, measured once (a read of layout each step cost WebKit a layout of the list). */
  const restEach = new Map<string, number>();
  /** Rows a computer's list draws in its first commit too (`PhoneRowMount.first`). */
  let firsts: ReadonlySet<string> = new Set();
  let perRow = START_MS_PER_ROW;
  let lastStep = -Infinity;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  /** The last scroll's jump when it was more than `URGENT` screens (the scroll indicator dragged): drawn ahead too, until met. */
  let jump = 0;
  let lastTop: number | null = null;
  /**
   * Such a jump landed at the very end of the rows drawn (the indicator dragged to the bottom): the list draws on, a
   * step a frame, the view kept at its growing end, to the last row. It ends: on the person's input, at once (a touch, a
   * wheel, a key, a press on the list: the list's `input`); on their scroll up (`free`), or one the page heard no input
   * for (`movedUp`); once the end stood still `SETTLE` steps with nothing left to draw; `DRAWN_STEPS` steps after every
   * row is drawn, `HOLD_MS` after the last step that drew rows (or the drag) and `HOLD_MAX_MS` after the drag, whatever
   * happens; when a thread covers the list, or the list shows another
   * project, view or filter, or stops growing.
   */
  let pinned = false;
  /** Steps the end stood still while pinned (see `SETTLE`). */
  let still = 0;
  /** While pinned: where it last put the view, when the drag landed, steps since every row was drawn. */
  let keptAt = 0;
  let pinnedAt = 0;
  let drawnFor = 0;
  /** While pinned: how far looks close together found the view `away` in all (see `AWAY`), the last of them when. */
  let awayPx = 0;
  let awayAt = -Infinity;
  /**
   * Since the drag landed, the finger still on the indicator moved (or the browser took its touch), or a mouse button is
   * still held there (a scrollbar's drag tells the page no moves): a scroll up is then the person's. Else a scroll up
   * is mostly rows taking their real height (below) and the view is kept at the end, unless it is the person's scroll
   * the page heard no input for (`movedUp`).
   */
  let free = false;
  let mouse = false;
  const undrawn = () => [...runs.values()].some((run) => run.n < run.ids.length);
  /**
   * The view went up from where it was left and is no longer at the end. While pinned and not `free` this is mostly not
   * the person: rows that came into view took their real height (inbox.css's estimate until then), those above the view
   * shorter, so the browser moved the view up inside the shorter list, and those in view taller, so the end moved down.
   */
  const leftEnd = (root: HTMLElement) => lastTop !== null && root.scrollTop < lastTop - 1 && root.scrollTop < root.scrollHeight - root.clientHeight - 1;
  /** How far the view is above both where the keeping last put it and the end now (see `AWAY`). */
  const away = (root: HTMLElement) => Math.min(keptAt - root.scrollTop, root.scrollHeight - root.clientHeight - root.scrollTop);
  /** While pinned and not `free`: the person moved the view up with no input the page hears, at once or slowly (`AWAY`). */
  const movedUp = (root: HTMLElement) => {
    const t = performance.now();
    const px = away(root);
    if (px > 1 && t - awayAt >= FRAME_MS) {
      awayPx = (t - awayAt <= AWAY_MS ? awayPx : 0) + px;
      awayAt = t;
    }
    return Math.max(px, awayPx) > Math.max(AWAY * root.clientHeight, AWAY_MIN_PX);
  };

  const lastRow = (root: HTMLElement, id: string) => runRow(root, id);
  /** A row in the middle of the view and its top, when a run about to grow ends above it (its new rows would push it down). */
  const holdRow = (root: HTMLElement, view: DOMRect, grow: readonly [RunNow, number][]) => {
    // The middle of the view: a group's band sticks at the top and does not move with the rows.
    const el = document.elementFromPoint?.(view.left + view.width / 2, view.top + view.height / 2)?.closest<HTMLElement>(RUN_ROW);
    if (!el || !root.contains(el)) return null;
    const top = el.getBoundingClientRect().top;
    const above = grow.some(([run]) => {
      const end = lastRow(root, run.ids[run.n - 1]!)?.getBoundingClientRect();
      return !!end && end.height > 0 && end.bottom <= top;
    });
    return above ? { el, top } : null;
  };
  const wantOf = (ids: readonly string[], set: ReadonlySet<string> | null) => {
    if (set === null) return ids.length;
    let last = -1;
    for (let i = ids.length - 1; i >= 0 && last < 0; i--) if (set.has(ids[i]!)) last = i;
    return last < 0 ? 0 : last + 1 + AROUND;
  };

  /**
   * One step: what the open thread, the targets and (unless covered) the view within `horizon` screens still need.
   * `rowsTo`: the list's own scroll draws this many rows at once (its scroll is set after, so no row is held).
   */
  const step = (horizon: number, rowsTo = 0) => {
    const root = body.current;
    if (!(now.on || (now.fill && !filled)) || !root) return false;
    // A scroll up whose event has not come yet, or one the page heard no input for: the view is not pulled back to the
    // end. Nor past `HOLD_MS` from the last step that drew rows (a slow phone may still be drawing), nor ever past
    // `HOLD_MAX_MS` from the drag.
    const t = performance.now();
    if (pinned && ((free ? leftEnd(root) : movedUp(root)) || t - Math.max(pinnedAt, lastStep) > HOLD_MS || t - pinnedAt > HOLD_MAX_MS)) pinned = false;
    const view = now.paused ? null : root.getBoundingClientRect();
    let left = rowsTo > 0 ? rowsTo : now.on ? Math.max(MIN_STEP, Math.min(MAX_STEP, Math.round(STEP_MS / perRow))) : Math.max(MIN_STEP, Math.min(FILL_MAX_STEP, Math.round(FILL_STEP_MS / perRow)));
    const grow: [RunNow, number][] = [];
    let rows = 0;
    let more = false;
    for (const run of runs.values()) {
      const { ids, n } = run;
      if (n >= ids.length) continue;
      // A computer's fill: every row.
      let want = now.on ? (now.open ? wantOf(ids, new Set([now.open])) : 0) : ids.length;
      for (const target of targets) want = Math.max(want, wantOf(ids, target.ids));
      if (want <= n && view && view.height > 0) {
        const end = lastRow(root, ids[n - 1]!)?.getBoundingClientRect();
        if (end && end.height > 0 && end.bottom < view.bottom + Math.max(horizon * view.height, horizon > URGENT ? jump : 0)) want = ids.length;
      }
      want = Math.min(want, ids.length);
      if (want <= n) continue;
      const take = Math.min(want - n, left);
      if (take < want - n) more = true;
      if (take <= 0) continue;
      grow.push([run, n + take]);
      left -= take;
      rows += take;
    }
    if (rows > 0) {
      let t0 = performance.now();
      // Rows added above what the person sees (a run that ends above the view) would push it down: a phone's list has
      // no scroll anchoring (inbox.css turns it off, Safari has none). A row in the view is held where it is.
      // A computer's list where the browser keeps its own anchor (Chromium's scroll anchoring) needs no hold.
      const hold = !pinned && rowsTo === 0 && view && view.height > 0 && (now.on || !anchors(root)) ? holdRow(root, view, grow) : null;
      if (!now.on) t0 = performance.now(); // A computer's fill times its render alone, not the hold's reads of layout.
      flushSync(() => grow.forEach(([run, to]) => run.grow(to)));
      const rendered = performance.now();
      // Not timed across a forced layout: in WebKit that made each step cost about 0.1 ms per row already drawn, so steps
      // fell to their least and a drag to the bottom took three times as long, with more long frames, not fewer.
      if (hold) {
        const moved = hold.el.getBoundingClientRect().top - hold.top;
        if (moved !== 0) {
          root.scrollTop += moved;
          lastTop = root.scrollTop; // The list's own scroll: no jump of the person's.
        }
      }
      lastStep = performance.now();
      const each = ((now.on ? lastStep : rendered) - t0) / rows;
      if (Number.isFinite(each) && each > 0) perRow = (perRow + each) / 2;
    }
    if (pinned && now.paused) pinned = false;
    // Every row drawn: `DRAWN_STEPS` more steps at most (counted from the step that drew the last of them).
    if (pinned && !undrawn() && ++drawnFor > DRAWN_STEPS + 1) pinned = false;
    if (pinned) {
      // Kept at the end while steps draw, then until the end stays put (rows coming into view take their own height).
      // The end must stand still for `SETTLE` steps, a frame apart: a row brought into view at the end takes its real
      // height a frame after (its estimate until then, inbox.css), so one step's look is not enough. Then a step at the
      // end that draws nothing (every row drawn, or a run that cannot grow) ends it: nothing is scheduled, so a later
      // step for something else must not pull the view to the end.
      const end = root.scrollHeight - root.clientHeight;
      if (rows > 0 || root.scrollTop < end - 1) {
        still = 0;
        root.scrollTop = end;
        lastTop = keptAt = root.scrollTop; // The list's own scroll.
        schedule();
      } else if (still < SETTLE) {
        still += 1;
        schedule();
      } else pinned = false;
    }
    // A target is met once every run draws what it wants (the runs' counts are this step's, written as it committed).
    const met = targets.filter((target) => [...runs.values()].every((run) => run.n >= Math.min(run.ids.length, wantOf(run.ids, target.ids))));
    if (met.length > 0) {
      targets = targets.filter((target) => !met.includes(target));
      met.forEach((target) => target.done?.());
    }
    if (rows > 0 || more) schedule();
    else if (horizon > URGENT) jump = 0;
    if (!now.on && now.fill && !undrawn()) filled = true;
    return rows > 0;
  };

  /** The next step, in its own task after the next frame (so a step never delays a frame's paint). A computer's fill goes on in the next task. */
  const schedule = () => {
    if (frame || timer || !(now.on || (now.fill && !filled))) return;
    if (!now.on) {
      // Every row drawn already (a list of a screen or two): done now, no task.
      if (!undrawn()) {
        filled = true;
        return;
      }
      timer = setTimeout(() => {
        timer = 0;
        step(AHEAD);
      }, 0);
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = 0;
      timer = setTimeout(() => {
        timer = 0;
        step(AHEAD);
      }, 0);
    });
  };

  /**
   * A computer's list scrolled while its rest is still coming (a drag of the indicator, a key, a jump to a heading): the
   * rows of every block above the view's foot and a screen past it, drawn in the scroll event, so the frame it paints
   * shows rows, never a block. Rows above the view take the height their block gave them (their estimate off screen).
   */
  const reachView = () => {
    const root = body.current;
    if (!root || filled) return;
    const view = root.getBoundingClientRect();
    const grow: [RunNow, number][] = [];
    for (const rest of root.querySelectorAll<HTMLElement>('[data-rows-rest]')) {
      const run = runs.get(rest.getAttribute('data-rows-run') ?? '');
      const box = rest.getBoundingClientRect();
      const left = Number(rest.getAttribute('data-rows-rest'));
      if (!run || !(left > 0) || box.height <= 0 || box.top >= view.bottom + view.height) continue;
      const reach = Math.min(box.bottom, view.bottom + view.height) - box.top;
      grow.push([run, run.n + Math.min(left, Math.ceil(reach / (box.height / left)) + MIN_STEP)]);
    }
    if (grow.length === 0) return;
    flushSync(() => grow.forEach(([run, to]) => run.grow(to)));
    lastStep = performance.now();
    schedule();
  };

  /** Another project, view or filter, or the list just shown: a jump is measured from where it is now; the list's own scroll there is no person's jump. */
  const forget = () => {
    jump = 0;
    lastTop = body.current?.scrollTop ?? null;
    pinned = false;
  };

  return {
    runs,
    kept,
    /** A computer's list draws its first rows, then the rest, again. */
    refill() {
      filled = false;
    },
    get filled() {
      return filled;
    },
    get firsts() {
      return firsts;
    },
    restEach,
    setFirsts(ids: Iterable<string>) {
      firsts = new Set(ids);
    },
    set(next: typeof now) {
      now = next;
    },
    forget,
    /**
     * The list's own scroll to `top`: the rows above it drawn first until it is in reach (a reload drew only the first
     * rows), and no jump of the person's. Drawn in one commit, as many rows as the drawn ones' height says reach a
     * screen past `top` (at most `MAX_REACH` a commit), not in a step's few.
     */
    scrollTo(top: number) {
      const root = body.current;
      if (!root) return;
      forget();
      root.scrollTop = top;
      while (root.scrollTop < top - 1) {
        const drawn = [...runs.values()].reduce((sum, run) => sum + run.n, 0);
        const rowPx = drawn > 0 && root.scrollHeight > 0 ? root.scrollHeight / drawn : 1;
        const want = Math.ceil((top + 2 * root.clientHeight - root.scrollHeight) / rowPx);
        if (!step(AHEAD, Math.max(MIN_STEP, Math.min(MAX_REACH, want)))) break;
        root.scrollTop = top;
      }
      forget();
    },
    schedule,
    /** The person's input on the list: a new one scrolls again, so the view is no longer kept at the end (see `free`). */
    input(e: Event) {
      if (e.type === 'touchmove' || e.type === 'touchcancel') free = true;
      else if (e.type === 'pointerup' || e.type === 'pointercancel') mouse = false;
      else {
        pinned = false;
        if (e.type === 'pointerdown') mouse = (e as PointerEvent).pointerType !== 'touch';
      }
    },
    /** A scroll: a step before this frame paints when a run's end is near, and a look after it. */
    onScroll() {
      if (!now.on && filled) return;
      if (!now.on) return reachView();
      const root = body.current;
      if (root) {
        // Down, far, to the drawn end at once: the scroll indicator dragged. Not the list sent to its top (another
        // project) or a jump that stops short of the end (a row brought into view).
        const moved = lastTop === null ? 0 : root.scrollTop - lastTop;
        if (pinned && (free ? leftEnd(root) : movedUp(root))) pinned = false;
        const atEnd = root.scrollTop >= root.scrollHeight - 2 * root.clientHeight;
        if (moved > URGENT * root.clientHeight && atEnd) {
          jump = Math.max(jump, moved);
          if (root.scrollTop >= root.scrollHeight - root.clientHeight - 1 && undrawn()) {
            pinned = true;
            still = 0;
            free = mouse;
            keptAt = root.scrollTop;
            pinnedAt = performance.now();
            drawnFor = 0;
            awayPx = 0;
            awayAt = -Infinity;
          }
        }
        lastTop = root.scrollTop;
      }
      if (performance.now() - lastStep >= FRAME_MS) step(URGENT);
      schedule();
    },
    reach(ids: Iterable<string> | null, done?: () => void) {
      if (!now.on && filled) return true;
      // A computer's list still drawing its rest (End, Show's rows): every row now, as it would have been.
      if (!now.on) {
        step(AHEAD, Number.MAX_SAFE_INTEGER);
        return true;
      }
      const target: Target = { ids: ids === null ? null : new Set(ids) };
      targets.push(target);
      step(AHEAD);
      if (!targets.includes(target)) return true;
      target.done = done;
      return false;
    },
    drawNow(ids: Iterable<string>) {
      if (!now.on && filled) return;
      if (!now.on) {
        step(AHEAD, Number.MAX_SAFE_INTEGER);
        return;
      }
      const target: Target = { ids: new Set(ids) };
      targets.push(target);
      let drew = true;
      while (drew && targets.includes(target)) drew = step(AHEAD);
      targets = targets.filter((t) => t !== target);
    },
    stop() {
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
      frame = 0;
      timer = 0;
      pinned = false;
      // The list no longer grows (a wider window draws every row): what waited on rows (End, Show) goes on now.
      const waiting = targets;
      targets = [];
      if (waiting.some((target) => target.done)) setTimeout(() => waiting.forEach((target) => target.done?.()), 0);
    },
  };
}
type Driver = ReturnType<typeof makeDriver>;

/**
 * One run of rows on a phone: its first rows, more as the driver asks; the elements of rows drawn are kept, so a step
 * renders only the new ones. `keep` false (the rows narrowed by typed words): it draws the matches from its first rows
 * and its count is not kept; `keep` true again, it draws its kept count in the same render. The same instance either
 * way, so a row the words match keeps its element (the filter's motion glides it).
 */
function Run({ driver, name, items, idOf, draw, seed, carry, keep, fill, open }: { driver: Driver; name: string; items: readonly unknown[]; idOf: (item: unknown) => string; draw: (item: unknown) => ReactNode; seed: boolean; carry: number; keep: boolean; fill: boolean; open: string | null }) {
  const ids = items.map(idOf);
  // Not cut to the rows there are now: a run shorter than its count draws the rows that come later, up to it.
  const first = () => markOf(Math.max(FIRST_ROWS, keep ? (driver.kept.get(name) ?? 0) : 0, carry), ids);
  // A computer's run: its first rows and the open thread's (and `AROUND` past it), and the rows it was given to draw
  // first (`first`), until the fill is done; then every row.
  const opening = () => {
    if (driver.filled) return markOf(Math.max(FIRST_ROWS, ids.length), ids);
    let at = -1;
    ids.forEach((id, i) => {
      if (id === open || driver.firsts.has(id)) at = i;
    });
    const want = Math.max(FIRST_ROWS, carry, at < 0 ? 0 : at + 1 + AROUND);
    // A rest no longer than the first rows is drawn with them: a second pass and its block cost more than its rows.
    return markOf(ids.length - want <= FIRST_ROWS ? ids.length : want, ids);
  };
  const [mark, setMark] = useState<Mark>(() => (seed ? markOf(Math.max(FIRST_ROWS, ids.length), ids) : fill ? opening() : first()));
  const [keptAs, setKeptAs] = useState(keep);
  let now = mark;
  if (keptAs !== keep) {
    // Words typed or cleared: set in render, so the close draws every kept row before the list's scroll goes back.
    now = first();
    setKeptAs(keep);
    setMark(now);
  }
  if (seed && driver.filled && now.n < ids.length) {
    // A computer's list that drew every row became a phone's: it keeps them (the run was there already).
    now = markOf(ids.length, ids);
    setMark(now);
  }
  const n = fill && driver.filled ? ids.length : capOf(now, ids);
  const drawn = useRef<{ items: readonly unknown[]; draw: (item: unknown) => ReactNode; els: ReactNode[] } | null>(null);
  if (drawn.current?.items !== items || drawn.current.draw !== draw) drawn.current = { items, draw, els: [] };
  const els = drawn.current.els;
  for (let i = els.length; i < n; i++) els.push(draw(items[i]));
  useLayoutEffect(() => {
    if (keep) driver.kept.set(name, n);
    driver.runs.set(name, { ids, n, grow: (to) => setMark((was) => (to > capOf(was, ids) ? markOf(Math.min(to, ids.length), ids) : was)) });
  });
  useLayoutEffect(() => () => void driver.runs.delete(name), [driver, name]);
  return fill && n < ids.length ? [...els, <Rest key="\u0000rest" driver={driver} run={name} rows={ids.length - n} />] : els;
}

/**
 * The rows a computer's run has not drawn yet, as one block as tall as they will be: its rows' height each, from the run's
 * last `REST_SAMPLE` rows (set before the frame paints). Off screen a row takes its `contain-intrinsic-size`, and a row
 * drawn in its place there takes the same, so the indicator stays as long and nothing below moves as rows come in.
 */
function Rest({ driver, run, rows }: { driver: Driver; run: string; rows: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let each = driver.restEach.get(run);
    if (each === undefined) {
      let k = 0;
      let from: Element = el;
      for (let sib = el.previousElementSibling; sib && k < REST_SAMPLE; sib = sib.previousElementSibling, k++) from = sib;
      each = k > 0 ? Math.max(0, (el.getBoundingClientRect().top - from.getBoundingClientRect().top) / k) : 0;
      if (k > 0) driver.restEach.set(run, each);
    }
    el.style.height = `${Math.round(each * rows)}px`;
  });
  // Never the browser's scroll anchor (Chromium): rows taking its top would move the view down with it, onto the block.
  return <div ref={ref} aria-hidden="true" data-rows-rest={rows} data-rows-run={run} style={{ overflowAnchor: 'none' }} />;
}

export interface PhoneRowMount {
  /** The run's rows, `key` naming the run (a group's id, `list`): on a phone a `Run` that grows, else every row. */
  rows<T>(key: string, items: readonly T[], idOf: (item: T) => string, draw: (item: T) => ReactNode): ReactNode;
  /**
   * Rows a computer's list draws in its first commit too, with the first rows (a list read from its drawn cells, as the
   * counts' column is fitted, needs them there). Called while the list renders, before its runs render.
   */
  first(ids: Iterable<string>): void;
}

export function usePhoneRowMount({ body, on, open, paused, scope, view, filter = '', picks }: {
  body: RefObject<HTMLElement | null>;
  /** A phone's list. Off: every row is drawn. */
  on: boolean;
  /** The open thread. */
  open: string | null;
  /** A thread covers the list: only what something must reach is drawn until it shows again. */
  paused: boolean;
  /** The project or tag shown: another one starts every run again (the list opens at its top). */
  scope: string | null;
  /**
   * Groups or Simple list (a sort draws Simple list): a switch keeps the list's place. The Agents view draws no run.
   * Priority's rows are drawn unlike any other's, so a switch to or from it starts at the first rows.
   */
  view: 'groups' | 'list' | 'agents' | 'priority';
  /**
   * The typed words narrowing the rows ('' none, TitleFilter.tsx). While they do, a run emptied or cut short keeps its
   * count, and the narrowed runs start at their first rows: closed, every run draws what it drew, so the place comes back.
   */
  filter?: string;
  /** The filter menu's picks: another pick, as other words, ends a drag's keeping the view at the end. */
  picks?: unknown;
}): PhoneRowMount {
  const [driver] = useState(() => makeDriver(body));
  // A list that drew every row turns into a phone's (a window narrowed): its runs start with every row.
  const wasOn = useRef(on);
  const seed = on && !wasOn.current;
  const shownScope = useRef(scope);
  const shownView = useRef(view);
  const shownFilter = useRef({ filter, picks });
  const newScope = shownScope.current !== scope;
  if (newScope) driver.kept.clear();
  // Groups and Simple list draw the same rows in another order: the runs of the view switched to draw, in order, as
  // many rows as were drawn, so the list keeps its place (its scroll is not cut short).
  let carry = !newScope && shownView.current !== view ? [...driver.runs.values()].reduce((sum, run) => sum + run.n, 0) : 0;
  if (shownView.current !== view && (shownView.current === 'priority' || view === 'priority')) {
    carry = 0;
    if (!on) driver.refill();
  }
  /** The runs this render draws. */
  const asked: string[] = [];
  const askedBefore = useRef<readonly string[]>([]);
  useLayoutEffect(() => {
    wasOn.current = on;
    const refiltered = shownFilter.current.filter !== filter || shownFilter.current.picks !== picks;
    if (shownScope.current !== scope || shownView.current !== view || refiltered) driver.forget();
    // A run drawn before and not now, in the same view and filter: its group was folded (its band, a key, another
    // window) or emptied. Opened again, it starts at its first rows. Not a group the typed words empty: it comes back.
    else if (!filter) for (const key of askedBefore.current) if (!asked.includes(key)) driver.kept.delete(key);
    askedBefore.current = asked;
    shownScope.current = scope;
    shownView.current = view;
    shownFilter.current = { filter, picks };
    driver.set({ on, fill: !on, open, paused });
  });
  // After every commit of the list: a look for what it needs now (a project switch, the list showing again, rows that moved).
  useEffect(() => {
    driver.schedule();
  });
  useEffect(() => {
    const root = body.current;
    if (!root) return;
    drivers.set(root, driver);
    driver.forget(); // So the first scroll, a drag of the indicator on a list just shown, is measured too.
    root.addEventListener('scroll', driver.onScroll, { passive: true });
    for (const type of ON_LIST) root.addEventListener(type, driver.input, { passive: true });
    for (const type of ON_WINDOW) window.addEventListener(type, driver.input, { passive: true });
    window.addEventListener('resize', driver.schedule);
    document.addEventListener('visibilitychange', driver.schedule);
    return () => {
      drivers.delete(root);
      root.removeEventListener('scroll', driver.onScroll);
      for (const type of ON_LIST) root.removeEventListener(type, driver.input);
      for (const type of ON_WINDOW) window.removeEventListener(type, driver.input);
      window.removeEventListener('resize', driver.schedule);
      document.removeEventListener('visibilitychange', driver.schedule);
      driver.stop();
    };
  }, [body, on, driver]);

  return {
    first(ids) {
      driver.setFirsts(ids);
    },
    rows(key, items, idOf, draw) {
      asked.push(key);
      // Runs are asked for in the order they are drawn: each takes what the runs above it leave of `carry`.
      const share = Math.min(items.length, carry);
      carry -= share;
      // Narrowed by typed words, the same run (its rows keep their elements); cleared, it draws its kept count at once.
      return <Run key={`${scope ?? ''}\n${key}`} driver={driver} name={key} items={items} idOf={idOf as (item: unknown) => string} draw={draw as (item: unknown) => ReactNode} seed={seed} carry={share} keep={!filter} fill={!on} open={open} />;
    },
  };
}
