/**
 * A phone's list grows as the person nears its end. A list of about 1,000 rows (Quiet unfolded, or Simple list) drew
 * about 17,000 elements at once, which made a phone slow to show the list, open a thread and come back. The list is
 * the rows drawn and nothing else: no placeholder, so no empty area can show.
 *
 * - Each run of rows (an open group, or Simple list's one run) is its own small component (`Run`). It draws its first
 *   `FIRST_ROWS` (about two screens) and holds how many it draws, so a step renders the run and its new rows only:
 *   not the list, and no row already drawn (their elements are kept).
 * - One driver keeps each run's last drawn row `AHEAD` screens past the view's foot, a step at a time (about
 *   `STEP_MS` of render, measured as it goes), at most one a frame, each in its
 *   own task after a frame: after the first paint, after every commit of the list, on a resize and when the page shows
 *   again. A scroll that brings the end within `URGENT` screens draws a step in the scroll event itself, before the
 *   frame paints. A scroll down further than that at once to the drawn end (the scroll indicator dragged) is drawn ahead
 *   by its jump too, so each such drag about doubles the rows drawn; the list's own scroll (to its top on another
 *   project) is no jump. It never draws the whole list by itself: fewer rows keep opening a thread and Back fast.
 * - A step that adds rows to a run ending above the view (a fling went past it into the next group) holds a row in the
 *   view where it is, as a phone's list has no scroll anchoring.
 * - Groups and Simple list (or a sort) switched: the new view's runs draw at once, in order, as many rows as were drawn,
 *   so the list keeps its place.
 * - What must reach a row draws up to it first, in the same steps: the open thread's row and `AROUND` past it (a link,
 *   a notification, the sidebar, J), and `revealListRows` (Show's rows, ↓ and J past the last drawn row, End).
 * - Rows drawn stay drawn while the list shows the same project: by id when rows arrive above them, every row when a
 *   list that drew every row (a wider window) becomes a phone's, and a run's count across Simple list and back. A run
 *   starts again at its first rows when its group is folded or the list shows another project.
 *
 * A computer's list draws every row, as before (`on` false), with no extra component.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';

/** The rows a run draws at first: about two screens of phone rows (70 to 90 px each on an 844 px screen). */
export const FIRST_ROWS = 24;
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
/** Steps closer together than this are in one frame. */
const FRAME_MS = 12;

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

const reaches = new WeakMap<Element, (ids: Iterable<string> | null, done?: () => void) => boolean>();

/**
 * Draws the rows `ids` (null: every row) and `AROUND` past each in the list whose scroller is `body`. True: they are
 * drawn now (a list that draws every row always is). False: a first bounded step is drawn and `done` runs once the
 * rest are. Call it from an event or a timer, never while React renders.
 */
export function revealListRows(body: Element | null | undefined, ids: Iterable<string> | null, done?: () => void): boolean {
  const reach = body ? reaches.get(body) : undefined;
  return reach ? reach(ids, done) : true;
}

/** The rows of `ids` a run draws: its mark's count, more when rows arrived above its last row, never more because a sort moved that row down. */
function capOf(mark: Mark, ids: readonly string[]): number {
  const at = mark.last ? ids.indexOf(mark.last) + 1 : 0;
  const grown = Math.min(at, mark.n + Math.max(0, ids.length - mark.len));
  return Math.min(ids.length, Math.max(mark.n, grown));
}
const markOf = (n: number, ids: readonly string[]): Mark => ({ n, last: ids[n - 1] ?? null, len: ids.length });

function makeDriver(body: RefObject<HTMLElement | null>) {
  const runs = new Map<string, RunNow>();
  /** Each run's count, kept across Simple list and back; cleared by a fold and another project. */
  const kept = new Map<string, number>();
  let targets: Target[] = [];
  let now = { on: false, open: null as string | null, paused: false };
  let perRow = START_MS_PER_ROW;
  let lastStep = -Infinity;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  /** The last scroll's jump when it was more than `URGENT` screens (the scroll indicator dragged): drawn ahead too, until met. */
  let jump = 0;
  let lastTop: number | null = null;

  const lastRow = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`.ib-group > [data-thread-id="${CSS.escape(id)}"]`);
  /** A row in the middle of the view and its top, when a run about to grow ends above it (its new rows would push it down). */
  const holdRow = (root: HTMLElement, view: DOMRect, grow: readonly [RunNow, number][]) => {
    // The middle of the view: a group's band sticks at the top and does not move with the rows.
    const el = document.elementFromPoint?.(view.left + view.width / 2, view.top + view.height / 2)?.closest<HTMLElement>('.ib-group > [data-thread-id]');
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

  /** One step: what the open thread, the targets and (unless covered) the view within `horizon` screens still need. */
  const step = (horizon: number) => {
    const root = body.current;
    if (!now.on || !root) return false;
    const view = now.paused ? null : root.getBoundingClientRect();
    let left = Math.max(MIN_STEP, Math.min(MAX_STEP, Math.round(STEP_MS / perRow)));
    const grow: [RunNow, number][] = [];
    let rows = 0;
    let more = false;
    for (const run of runs.values()) {
      const { ids, n } = run;
      if (n >= ids.length) continue;
      let want = now.open ? wantOf(ids, new Set([now.open])) : 0;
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
      const t0 = performance.now();
      // Rows added above what the person sees (a run that ends above the view) would push it down: a phone's list has
      // no scroll anchoring (inbox.css turns it off, Safari has none). A row in the view is held where it is.
      const hold = view && view.height > 0 ? holdRow(root, view, grow) : null;
      flushSync(() => grow.forEach(([run, to]) => run.grow(to)));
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
      const each = (lastStep - t0) / rows;
      if (Number.isFinite(each) && each > 0) perRow = (perRow + each) / 2;
    }
    // A target is met once every run draws what it wants (the runs' counts are this step's, written as it committed).
    const met = targets.filter((target) => [...runs.values()].every((run) => run.n >= Math.min(run.ids.length, wantOf(run.ids, target.ids))));
    if (met.length > 0) {
      targets = targets.filter((target) => !met.includes(target));
      met.forEach((target) => target.done?.());
    }
    if (rows > 0 || more) schedule();
    else if (horizon > URGENT) jump = 0;
    return rows > 0;
  };

  /** The next step, in its own task after the next frame (so a step never delays a frame's paint). */
  const schedule = () => {
    if (frame || timer || !now.on) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      timer = setTimeout(() => {
        timer = 0;
        step(AHEAD);
      }, 0);
    });
  };

  return {
    runs,
    kept,
    set(next: typeof now) {
      now = next;
    },
    /** Another project or view: the list's own scroll there is no person's jump. */
    forget() {
      jump = 0;
      lastTop = null;
    },
    schedule,
    /** A scroll: a step before this frame paints when a run's end is near, and a look after it. */
    onScroll() {
      const root = body.current;
      if (root) {
        // Down, far, to the drawn end at once: the scroll indicator dragged. Not the list sent to its top (another
        // project) or a jump that stops short of the end (a row brought into view).
        const moved = lastTop === null ? 0 : root.scrollTop - lastTop;
        const atEnd = root.scrollTop >= root.scrollHeight - 2 * root.clientHeight;
        if (moved > URGENT * root.clientHeight && atEnd) jump = Math.max(jump, moved);
        lastTop = root.scrollTop;
      }
      if (performance.now() - lastStep >= FRAME_MS) step(URGENT);
      schedule();
    },
    reach(ids: Iterable<string> | null, done?: () => void) {
      const target: Target = { ids: ids === null ? null : new Set(ids) };
      targets.push(target);
      step(AHEAD);
      if (!targets.includes(target)) return true;
      target.done = done;
      return false;
    },
    stop() {
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
      frame = 0;
      timer = 0;
      // The list no longer grows (a wider window draws every row): what waited on rows (End, Show) goes on now.
      const waiting = targets;
      targets = [];
      if (waiting.some((target) => target.done)) setTimeout(() => waiting.forEach((target) => target.done?.()), 0);
    },
  };
}
type Driver = ReturnType<typeof makeDriver>;

/** One run of rows on a phone: its first rows, more as the driver asks; the elements of rows drawn are kept, so a step renders only the new ones. */
function Run({ driver, name, items, idOf, draw, seed, carry }: { driver: Driver; name: string; items: readonly unknown[]; idOf: (item: unknown) => string; draw: (item: unknown) => ReactNode; seed: boolean; carry: number }) {
  const ids = items.map(idOf);
  const [mark, setMark] = useState<Mark>(() => markOf(seed ? ids.length : Math.min(ids.length, Math.max(FIRST_ROWS, driver.kept.get(name) ?? 0, carry)), ids));
  const n = capOf(mark, ids);
  const drawn = useRef<{ items: readonly unknown[]; draw: (item: unknown) => ReactNode; els: ReactNode[] } | null>(null);
  if (drawn.current?.items !== items || drawn.current.draw !== draw) drawn.current = { items, draw, els: [] };
  const els = drawn.current.els;
  for (let i = els.length; i < n; i++) els.push(draw(items[i]));
  useLayoutEffect(() => {
    driver.kept.set(name, n);
    driver.runs.set(name, { ids, n, grow: (to) => setMark((was) => (to > capOf(was, ids) ? markOf(Math.min(to, ids.length), ids) : was)) });
  });
  useLayoutEffect(() => () => void driver.runs.delete(name), [driver, name]);
  return els;
}

export interface PhoneRowMount {
  /** The run's rows, `key` naming the run (a group's id, `list`): on a phone a `Run` that grows, else every row. */
  rows<T>(key: string, items: readonly T[], idOf: (item: T) => string, draw: (item: T) => ReactNode): ReactNode;
  /** The run's group was folded: opened again, it starts at its first rows. */
  fold(key: string): void;
}

export function usePhoneRowMount({ body, on, open, paused, scope, view }: {
  body: RefObject<HTMLElement | null>;
  /** A phone's list. Off: every row is drawn. */
  on: boolean;
  /** The open thread. */
  open: string | null;
  /** A thread covers the list: only what something must reach is drawn until it shows again. */
  paused: boolean;
  /** The project or tag shown: another one starts every run again (the list opens at its top). */
  scope: string | null;
  /** Groups or Simple list (a sort draws Simple list): a switch keeps the list's place. */
  view: 'groups' | 'list';
}): PhoneRowMount {
  const [driver] = useState(() => makeDriver(body));
  // A list that drew every row turns into a phone's (a window narrowed): its runs start with every row.
  const wasOn = useRef(on);
  const seed = on && !wasOn.current;
  const shownScope = useRef(scope);
  const shownView = useRef(view);
  const newScope = shownScope.current !== scope;
  if (newScope) driver.kept.clear();
  // Groups and Simple list draw the same rows in another order: the runs of the view switched to draw, in order, as
  // many rows as were drawn, so the list keeps its place (its scroll is not cut short).
  let carry = !newScope && shownView.current !== view ? [...driver.runs.values()].reduce((sum, run) => sum + run.n, 0) : 0;
  useLayoutEffect(() => {
    wasOn.current = on;
    if (shownScope.current !== scope || shownView.current !== view) driver.forget();
    shownScope.current = scope;
    shownView.current = view;
    driver.set({ on, open, paused });
  });
  // After every commit of the list: a look for what it needs now (a project switch, the list showing again, rows that moved).
  useEffect(() => {
    if (on) driver.schedule();
  });
  useEffect(() => {
    const root = body.current;
    if (!root || !on) return;
    reaches.set(root, driver.reach);
    root.addEventListener('scroll', driver.onScroll, { passive: true });
    window.addEventListener('resize', driver.schedule);
    document.addEventListener('visibilitychange', driver.schedule);
    return () => {
      reaches.delete(root);
      root.removeEventListener('scroll', driver.onScroll);
      window.removeEventListener('resize', driver.schedule);
      document.removeEventListener('visibilitychange', driver.schedule);
      driver.stop();
    };
  }, [body, on, driver]);

  return {
    rows(key, items, idOf, draw) {
      if (!on) return items.map(draw);
      // Runs are asked for in the order they are drawn: each takes what the runs above it leave of `carry`.
      const share = Math.min(items.length, carry);
      carry -= share;
      return <Run key={`${scope ?? ''}\n${key}`} driver={driver} name={key} items={items} idOf={idOf as (item: unknown) => string} draw={draw as (item: unknown) => ReactNode} seed={seed} carry={share} />;
    },
    fold(key) {
      driver.kept.delete(key);
    },
  };
}
