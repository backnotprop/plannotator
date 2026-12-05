/**
 * A phone's list draws its rows as the person scrolls to them (the owner, 2026-12-04: an iPhone slowed to a crawl with
 * Quiet unfolded or Simple list on, about 1,000 rows and 16,000 elements drawn at once). Nothing on screen changes but
 * speed.
 *
 * - Each run of rows (an open group, or Simple list's one run) draws its first `FIRST_ROWS`, about three screens.
 * - The rest hold their place with one empty block of their estimated height (`MountRest`): the scrollbar and the
 *   bands under the run sit about where they will be, and a fling never meets a false end.
 * - When that block comes within two screens of the view (an IntersectionObserver on the list's scroller), the next
 *   rows are drawn in that same callback, before the frame paints (`flushSync`): at least `MORE_ROWS`, and as many as
 *   reach two screens past the view's foot, so a fling or a jump into the block never shows it empty for long.
 * - Rows drawn stay drawn for as long as the list is (a run starts again only when its group is folded or the list
 *   shows another project, both of which take its rows away anyway). The open thread's row, and `AROUND` rows past it,
 *   are always drawn, so J / K, Back's focus and an archive's next row find theirs; `revealListRows` draws any other
 *   row something must reach (Show's rows, which the pill counts and goes to).
 *
 * A computer's list draws every row, as before (`on` false). No IntersectionObserver (an old browser): every row.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';

/** The rows a run draws at first: several screens of phone rows (70 to 90 px each on an 844 px screen). */
export const FIRST_ROWS = 60;
/** The fewest rows a step draws. */
export const MORE_ROWS = 60;
/** Rows drawn past the open thread's, so the next one is there for J, an archive or Back. */
export const AROUND = 30;
/** A phone row's height before any is measured (inbox.css: `contain-intrinsic-size` 66 px on `.ib-mrow`, plus 24 px of padding and border). */
const ROW_PX = 90;
/** How far ahead of the view a step starts: two screens. */
const AHEAD = 2;

type Counts = Readonly<Record<string, number>>;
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
  /** The list is out of sight (a thread covers it): nothing more is drawn until it shows again. */
  paused: boolean;
  /** The project or tag shown: another one starts every run again (the list opens at its top). */
  scope: string | null;
}): PhoneRowMount {
  const [state, setState] = useState<{ scope: string | null; counts: Counts }>({ scope, counts: {} });
  const counts = state.scope === scope ? state.counts : {};
  const live = on && typeof IntersectionObserver !== 'undefined';
  // This render's runs (their ids in order) and the rows it had to draw past a run's count.
  const runs = new Map<string, readonly string[]>();
  const raised = new Map<string, number>();
  const drawn = useRef<ReadonlyMap<string, readonly string[]>>(runs);
  const heights = useRef(new Map<string, number>());
  const raise = useCallback((next: ReadonlyMap<string, number>, sync: boolean) => {
    if (next.size === 0) return;
    const write = () =>
      setState((was) => {
        const base = was.scope === scope ? was.counts : {};
        let changed = was.scope !== scope;
        const out: Record<string, number> = { ...base };
        for (const [key, n] of next) if (n > (out[key] ?? FIRST_ROWS)) (out[key] = n), (changed = true);
        return changed ? { scope, counts: out } : was;
      });
    if (sync) flushSync(write);
    else write();
  }, [scope]);
  useLayoutEffect(() => {
    drawn.current = runs;
    if (state.scope !== scope) setState({ scope, counts: Object.fromEntries(raised) });
    else raise(raised, false);
  });
  const reveal = useCallback((ids: Iterable<string>) => {
    const want = new Set(ids);
    const next = new Map<string, number>();
    for (const [key, run] of drawn.current) {
      let last = -1;
      run.forEach((id, i) => {
        if (want.has(id)) last = i;
      });
      if (last >= 0) next.set(key, last + 1 + AROUND);
    }
    raise(next, true);
  }, [raise]);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || !live) return;
    reveals.set(el, reveal);
    return () => void reveals.delete(el);
  }, [body, live, reveal]);
  const more = useCallback((key: string, from: number, rows: number) => raise(new Map([[key, from + Math.max(MORE_ROWS, rows)]]), true), [raise]);
  return {
    rows(key, items, idOf, draw) {
      if (!live) return items.map(draw);
      const ids = items.map(idOf);
      runs.set(key, ids);
      const at = open ? ids.indexOf(open) : -1;
      const base = counts[key] ?? FIRST_ROWS;
      if (at >= 0 && at + 1 + AROUND > base) raised.set(key, at + 1 + AROUND);
      const cap = Math.min(items.length, Math.max(base, at >= 0 ? at + 1 + AROUND : 0));
      const out = items.slice(0, cap).map(draw);
      if (cap < items.length) {
        out.push(<MountRest key={`mount-rest:${cap}:${paused ? 'p' : ''}`} body={body} run={key} from={cap} rest={items.length - cap} paused={paused} heights={heights.current} onNear={more} />);
      }
      return out;
    },
    fold(key) {
      setState((was) => {
        if (!(key in was.counts)) return was;
        const { [key]: _gone, ...rest } = was.counts;
        return { scope: was.scope, counts: rest };
      });
    },
    all() {
      if (!live) return;
      raise(new Map([...drawn.current].map(([key, run]) => [key, run.length])), true);
    },
    near(id) {
      if (live && id) reveal([id]);
    },
  };
}

/**
 * The place of a run's rows not drawn yet: empty, as tall as they will be about (the run's drawn rows' average, else
 * `ROW_PX`). It is the list's sentinel too: a new one each step, so its first notice says where it is now.
 */
function MountRest({ body, run, from, rest, paused, heights, onNear }: { body: RefObject<HTMLElement | null>; run: string; from: number; rest: number; paused: boolean; heights: Map<string, number>; onNear: (run: string, from: number, rows: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The drawn rows' average height: their boxes only (a skipped row's box is its estimate, so nothing inside is laid out).
    const first = el.parentElement?.querySelector<HTMLElement>(':scope > [data-thread-id]');
    const each = first ? (el.getBoundingClientRect().top - first.getBoundingClientRect().top) / from : 0;
    if (each > 8 && each < 400) {
      heights.set(run, each);
      el.style.height = `${Math.round(rest * each)}px`;
    }
    // A new block each step (its key): what it reads is fixed for its life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // After the commit (the list's own ref is set only after its rows' layout effects run on the first draw).
  useEffect(() => {
    const el = ref.current;
    const root = body.current;
    if (!el || !root || paused) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        const view = entry.rootBounds ?? root.getBoundingClientRect();
        const reach = view.bottom + AHEAD * view.height - entry.boundingClientRect.top;
        onNear(run, from, Math.ceil(reach / (heights.get(run) ?? ROW_PX)));
      },
      { root, rootMargin: `${AHEAD * 100}% 0px ${AHEAD * 100}% 0px` },
    );
    observer.observe(el);
    return () => observer.disconnect();
    // A new block each step (its key): what it reads is fixed for its life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div ref={ref} className="ib-mrest" aria-hidden="true" data-mount-rest={rest} style={{ height: Math.round(rest * (heights.get(run) ?? ROW_PX)) }} />;
}
