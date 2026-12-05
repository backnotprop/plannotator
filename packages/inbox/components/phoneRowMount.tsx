/**
 * A phone's list draws its rows as the person scrolls to them. A list of about 1,000 rows (Quiet unfolded, or Simple
 * list) drew about 17,000 elements at once, which made a phone slow to show the list, open a thread and come back.
 * Nothing on screen changes but speed.
 *
 * - Each run of rows (an open group, or Simple list's one run) draws its first `FIRST_ROWS`, about three screens.
 * - The rest hold their place with one empty block of their estimated height: the scrollbar and the bands under the
 *   run sit about where they will be, and a fling never meets a false end.
 * - Whenever a block is within two screens of the view, the next rows are drawn (`pump`). It runs on every scroll
 *   event (before that frame paints), when an IntersectionObserver on the list's scroller sees a block near, after
 *   every commit, on a resize and when the page shows again: no state leaves a block near the view with nothing to
 *   draw it. One step draws at most about `BUDGET_MS` of rows (measured as it goes); the rest follow, a step a frame.
 * - Rows drawn stay drawn: by id when rows arrive above them, and every row when a list that drew every row (a wider
 *   window) becomes a phone's. A run starts again only when its group is folded or the list shows another project,
 *   both of which take its rows away anyway.
 * - The open thread's row and `AROUND` rows past it are drawn, a step a frame after the thread opens, so Back, J / K
 *   and an archive's next row find theirs. `revealListRows` draws at once the rows something must reach now (Show's).
 *
 * A computer's list draws every row, as before (`on` false). No IntersectionObserver (an old browser): every row.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';

/** The rows a run draws at first: several screens of phone rows (70 to 90 px each on an 844 px screen). */
export const FIRST_ROWS = 60;
/** The rows a step wants past what reaches two screens ahead (it may take more than one step to draw them). */
export const MORE_ROWS = 60;
/** Rows drawn past the open thread's, so the next one is there for J, an archive or Back. */
export const AROUND = 30;
/** A phone row's height before any is measured (inbox.css: `contain-intrinsic-size` 66 px on `.ib-mrow`, plus 24 px of padding and border). */
const ROW_PX = 90;
/** How far ahead of the view the next rows are drawn: two screens. */
const AHEAD = 2;
/** The time one step may take to draw its rows, so the page never stalls on a long run. */
const BUDGET_MS = 24;
/** A step's rows: at least, at most, and the time a row takes before one is measured. */
const MIN_STEP = 12;
const MAX_STEP = 240;
const START_MS_PER_ROW = 0.4;
/** Steps closer together than this are in one frame. */
const FRAME_MS = 12;

/** What a run has drawn: its first `n` rows, the last of them `last` when the run was `len` long. */
type Mark = { readonly n: number; readonly last: string | null; readonly len: number };
type Marks = Readonly<Record<string, Mark>>;
type Reveal = (ids: Iterable<string>) => void;

const reveals = new WeakMap<Element, Reveal>();

/**
 * Draws the rows `ids` (and every row above them in their run) in the list whose scroller is `body`, before this
 * returns; a list that draws every row already does nothing. Call it from an event or a timer, never while React
 * renders or commits.
 */
export function revealListRows(body: Element | null | undefined, ids: Iterable<string>): void {
  if (body) reveals.get(body)?.(ids);
}

/**
 * The rows of `ids` a run draws: its mark's count, more when rows arrived above its last row (it stays drawn), never
 * more because a sort moved that row down.
 */
function capOf(mark: Mark | undefined, ids: readonly string[]): number {
  if (!mark) return Math.min(ids.length, FIRST_ROWS);
  const at = mark.last ? ids.indexOf(mark.last) + 1 : 0;
  const grown = Math.min(at, mark.n + Math.max(0, ids.length - mark.len));
  return Math.min(ids.length, Math.max(mark.n, grown));
}

export interface PhoneRowMount {
  /** The run's rows to draw, `key` naming the run (a group's id, `list`), then the block that holds the rest's place. */
  rows<T>(key: string, items: readonly T[], idOf: (item: T) => string, draw: (item: T) => ReactNode): ReactNode[];
  /** The run's group was folded: it starts again from its first rows when it opens. */
  fold(key: string): void;
  /** Every run drawn whole, now (End). */
  all(): void;
  /** The rows past `id` drawn, now (↓, J: the next row is there to move to). */
  near(id: string | null | undefined): void;
}

export function usePhoneRowMount({ body, on, open, paused, scope }: {
  body: RefObject<HTMLElement | null>;
  /** A phone's list. Off: every row is drawn. */
  on: boolean;
  /** The open thread. */
  open: string | null;
  /** The list is out of sight (a thread covers it): only the open thread's rows are drawn until it shows again. */
  paused: boolean;
  /** The project or tag shown: another one starts every run again (the list opens at its top). */
  scope: string | null;
}): PhoneRowMount {
  const live = on && typeof IntersectionObserver !== 'undefined';
  const [state, setState] = useState<{ scope: string | null; marks: Marks }>({ scope, marks: {} });
  const marks = state.scope === scope ? state.marks : {};
  // A list that drew every row turns into a phone's (a window narrowed): every row stays drawn.
  const wasLive = useRef(live);
  const seeding = live && !wasLive.current;
  // This render's runs (their ids in order) and how many rows of each it draws.
  const runs = new Map<string, readonly string[]>();
  const caps = new Map<string, number>();
  const now = useRef({ runs: runs as ReadonlyMap<string, readonly string[]>, caps: caps as ReadonlyMap<string, number>, scope, open, paused, live });
  const heights = useRef(new Map<string, number>());
  const perRow = useRef(START_MS_PER_ROW);
  const lastStep = useRef(-Infinity);
  const frame = useRef(0);
  const pumpRef = useRef<() => void>(() => {});
  const observer = useRef<IntersectionObserver | null>(null);

  /** Raises runs to draw at least `want` rows each, in the latest render's runs and scope. */
  const write = useCallback((want: ReadonlyMap<string, number>, sync: boolean) => {
    if (want.size === 0) return;
    const at = now.current;
    const apply = () =>
      setState((was) => {
        const base = was.scope === at.scope ? was.marks : {};
        let changed = was.scope !== at.scope;
        const out: Record<string, Mark> = { ...base };
        for (const [key, n] of want) {
          const ids = at.runs.get(key);
          if (!ids) continue;
          const to = Math.min(n, ids.length);
          if (to <= capOf(base[key], ids)) continue;
          out[key] = { n: to, last: ids[to - 1] ?? null, len: ids.length };
          changed = true;
        }
        return changed ? { scope: at.scope, marks: out } : was;
      });
    if (sync) flushSync(apply);
    else apply();
  }, []);

  const schedule = useCallback(() => {
    if (frame.current || typeof requestAnimationFrame === 'undefined') return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      pumpRef.current();
    });
  }, []);

  // The one place rows get drawn as the list scrolls: what every block near the view (and the open thread) still needs, a step.
  pumpRef.current = () => {
    const at = now.current;
    const root = body.current;
    if (!at.live || !root) return;
    const want = new Map<string, number>();
    if (!at.paused) {
      const view = root.getBoundingClientRect();
      if (view.height > 0) {
        for (const el of root.querySelectorAll<HTMLElement>('[data-mount-run]')) {
          const run = el.getAttribute('data-mount-run')!;
          const from = Number(el.getAttribute('data-mount-from'));
          const box = el.getBoundingClientRect();
          if (box.height === 0 || box.bottom < view.top - AHEAD * view.height) continue;
          const reach = view.bottom + AHEAD * view.height - box.top;
          if (reach <= 0) continue;
          want.set(run, from + Math.max(MORE_ROWS, Math.ceil(reach / (heights.current.get(run) ?? ROW_PX))));
        }
      }
    }
    if (at.open) {
      for (const [key, ids] of at.runs) {
        const i = ids.indexOf(at.open);
        if (i >= 0 && i + 1 + AROUND > (at.caps.get(key) ?? 0)) want.set(key, Math.max(want.get(key) ?? 0, i + 1 + AROUND));
      }
    }
    // One step a frame: each commit renders the whole list, so a second step in the same frame doubles its cost.
    if (want.size > 0 && performance.now() - lastStep.current < FRAME_MS) {
      schedule();
      return;
    }
    let left = Math.max(MIN_STEP, Math.min(MAX_STEP, Math.round(BUDGET_MS / perRow.current)));
    const step = new Map<string, number>();
    let rows = 0;
    let more = false;
    for (const [key, n] of want) {
      const cap = at.caps.get(key) ?? 0;
      if (n <= cap) continue;
      const take = Math.min(n - cap, left);
      if (take < n - cap) more = true;
      if (take <= 0) continue;
      step.set(key, cap + take);
      left -= take;
      rows += take;
    }
    if (rows > 0) {
      const t0 = performance.now();
      write(step, true);
      lastStep.current = performance.now();
      const each = (lastStep.current - t0) / rows;
      if (Number.isFinite(each) && each > 0) perRow.current = (perRow.current + each) / 2;
    }
    if (more) schedule();
  };

  useLayoutEffect(() => {
    now.current = { runs, caps, scope, open, paused, live };
    wasLive.current = live;
    if (!live) return;
    if (seeding) write(new Map([...runs].map(([key, ids]) => [key, ids.length])), false);
    // Each block as tall as its rows will be about: the run's drawn rows' average (their boxes only; a skipped row's box is its estimate).
    for (const el of body.current?.querySelectorAll<HTMLElement>('[data-mount-run]') ?? []) {
      const run = el.getAttribute('data-mount-run')!;
      const from = Number(el.getAttribute('data-mount-from'));
      const first = el.parentElement?.querySelector<HTMLElement>(':scope > [data-thread-id]');
      const each = first && from > 0 ? (el.getBoundingClientRect().top - first.getBoundingClientRect().top) / from : 0;
      if (each > 8 && each < 400) {
        heights.current.set(run, each);
        el.style.height = `${Math.round(Number(el.getAttribute('data-mount-rest')) * each)}px`;
      }
    }
  });

  useLayoutEffect(() => {
    const el = body.current;
    if (!el || !live) return;
    reveals.set(el, (ids) => {
      const want = new Set(ids);
      const next = new Map<string, number>();
      for (const [key, run] of now.current.runs) {
        let last = -1;
        run.forEach((id, i) => {
          if (want.has(id)) last = i;
        });
        if (last >= 0) next.set(key, last + 1 + AROUND);
      }
      write(next, true);
    });
    return () => void reveals.delete(el);
  }, [body, live, write]);

  // The list's scroller watched: each scroll (before the frame paints), the blocks nearing the view, a resize, the page showing again.
  useEffect(() => {
    const root = body.current;
    if (!root || !live) return;
    const pump = () => pumpRef.current();
    root.addEventListener('scroll', pump, { passive: true });
    window.addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', schedule);
    observer.current = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) pump();
    }, { root, rootMargin: `${AHEAD * 100}% 0px ${AHEAD * 100}% 0px` });
    return () => {
      root.removeEventListener('scroll', pump);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('visibilitychange', schedule);
      observer.current?.disconnect();
      observer.current = null;
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [body, live, schedule]);

  // After every commit: the blocks watched afresh, and a step looked for (a project switch, the list showing again, rows that moved).
  useEffect(() => {
    if (!live) return;
    const watch = observer.current;
    if (watch) {
      watch.disconnect();
      for (const el of body.current?.querySelectorAll('[data-mount-run]') ?? []) watch.observe(el);
    }
    schedule();
  });

  return {
    rows(key, items, idOf, draw) {
      if (!live) return items.map(draw);
      const ids = items.map(idOf);
      runs.set(key, ids);
      const cap = seeding ? ids.length : capOf(marks[key], ids);
      caps.set(key, cap);
      const out = items.slice(0, cap).map(draw);
      const rest = items.length - cap;
      if (rest > 0) {
        out.push(<div key={`mount-rest:${key}`} className="ib-mrest" aria-hidden="true" data-mount-rest={rest} data-mount-run={key} data-mount-from={cap} style={{ height: Math.round(rest * (heights.current.get(key) ?? ROW_PX)) }} />);
      }
      return out;
    },
    fold(key) {
      setState((was) => {
        if (!(key in was.marks)) return was;
        const { [key]: _gone, ...rest } = was.marks;
        return { scope: was.scope, marks: rest };
      });
    },
    all() {
      if (live) write(new Map([...now.current.runs].map(([key, ids]) => [key, ids.length])), true);
    },
    near(id) {
      if (live && id) revealListRows(body.current, [id]);
    },
  };
}
