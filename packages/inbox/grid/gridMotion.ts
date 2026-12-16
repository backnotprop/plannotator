/**
 * Grid's motion (approval "inbox-agent-grid", the life round, take "glint"; owner-approved 2026-11-25). What is left of
 * it on the lines without bars (the bars taken out 2026-11-29): a line that changes group slides there (0.38 to 0.8 s
 * by distance) instead of jumping, and the lines it passes slide up or down to their new places with it, the group
 * headings and "N more" too; a new heading fades in. The light across a Moving bar, the waiting tip's breath, a stale
 * tail's cooling, a merge mark's settle and a nudge's light along the bar had the bars to move on, and went with them.
 *
 * Cost: transform and opacity only, so it runs on the compositor. The slide reads the lines' places in a layout effect
 * (never during render), only after a draw that changed what the groups hold, when the browser lays the page out
 * anyway, and slides from the places the last such read left. Places that move without the groups changing (a window
 * resize, a phone turned, the Inbox's font size, a question wrapping onto a second line) are read again when the work
 * list's size changes (a ResizeObserver, after layout). With prefers-reduced-motion nothing moves, nothing is observed
 * or read, and lines change group in place.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { GridGroup, GridModel } from '../../shared/inbox/grid';

/** The approved curve. */
const IN_OUT = 'cubic-bezier(0.65, 0, 0.35, 1)';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useGridMotion(list: RefObject<HTMLElement | null>, model: GridModel | null): void {
  const groups = useRef(new Map<string, GridGroup>());
  /** Where each line, group heading (`h:<group>`) and "N more" (`d:<group>`) was; a heading's or a door's group is null. */
  const before = useRef(new Map<string, { top: number; group: GridGroup | null }>());

  /** What the places were read for (`shapeOf`): read again only when it changes. */
  const shape = useRef('');

  /**
   * After each draw of the page (a layout effect, never during render): when the model changed and a line changed
   * group, each line the change moves (the line itself and the lines it passes) slides from where the draw before left
   * it, as the approved take does. Then where everything is now is kept, on the work list's own coordinates (a scroll,
   * or the counts or Since line above it changing, moves nothing), for the next draw. The places are read only when
   * what is drawn in the groups changed (a line changed group, came, went, opened or grew a row: `shapeOf`, read
   * from the elements, no layout), after the draw's own changes, when the browser lays the page out anyway; a minute's
   * tick or a list read that moved nothing reads none. With reduced motion, never.
   */
  const drawn = useRef<GridModel | null>(null);
  useLayoutEffect(() => {
    const root = list.current;
    if (!root || !model) return;
    const changed = drawn.current !== model;
    drawn.current = model;
    const next = new Map<string, GridGroup>();
    for (const { id, lines } of model.groups) for (const line of lines) next.set(line.id, id);
    const was = groups.current;
    groups.current = next;
    if (reducedMotion()) {
      before.current.clear();
      shape.current = '';
      return;
    }
    const all = sliders(root);
    const drawnNow = shapeOf(all);
    if (drawnNow === shape.current) return;
    shape.current = drawnNow;
    const now = placesOf(root, all);
    const moving = changed && [...next].some(([id, group]) => was.has(id) && was.get(id) !== group);
    if (moving) {
      for (const [key, { el, top }] of now.at) {
        const at = before.current.get(key);
        // A group heading that was not there comes in softly, as the approved take does.
        if (!at) {
          if (key.startsWith('h:') && typeof el.animate === 'function') el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
          continue;
        }
        const group = at.group === null ? null : next.get(key);
        if (group === undefined) continue;
        const dy = at.top - top;
        if (Math.abs(dy) > 1 && typeof el.animate === 'function') {
          // A longer way takes longer: 0.38 s to 0.8 s. A line going further than a row rides over the others.
          const ms = 380 + Math.min(420, Math.abs(dy) * 0.9);
          const far = group !== null && Math.abs(dy) > 40;
          if (far) el.setAttribute('data-far', '');
          const travel = el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: ms, easing: IN_OUT });
          if (far) travel.onfinish = travel.oncancel = () => el.removeAttribute('data-far');
        }
      }
    }
    keep(now);
  });

  // Where everything is now, for the next slide: a line by its group now; a heading's or a door's group is null. With
  // the work list's size, so a change of size the draw itself made is not read twice.
  const size = useRef('');
  const keep = (now: Places) => {
    size.current = now.size;
    before.current = new Map([...now.at].map(([key, { top }]) => [key, { top, group: key.startsWith('h:') || key.startsWith('d:') ? null : (groups.current.get(key) ?? null) }]));
  };
  const keepRef = useRef(keep);
  keepRef.current = keep;

  // The work list's size changed with the groups the same (a resize, a turn, a font size, a question re-wrapping): read
  // the places again, after layout, so the next slide starts from where the lines really are. A slide running then is
  // let finish first (its lines' places would read mid-way). Never under reduced motion.
  useEffect(() => {
    const root = list.current;
    if (!root || typeof ResizeObserver !== 'function' || reducedMotion()) return;
    const work = workOf(root);
    let off = false;
    const read = () => {
      if (off || reducedMotion() || shape.current === '') return;
      const sliding = [...sliders(root).values()].flatMap((el) => (typeof el.getAnimations === 'function' ? el.getAnimations() : []));
      if (sliding.length > 0) {
        void Promise.allSettled(sliding.map((a) => a.finished)).then(read);
        return;
      }
      const all = sliders(root);
      if (shapeOf(all) !== shape.current) return; // the next draw reads them
      const now = placesOf(root, all);
      if (now.size !== size.current) keepRef.current(now);
    };
    const watch = new ResizeObserver(read);
    watch.observe(work);
    return () => {
      off = true;
      watch.disconnect();
    };
  }, [list]);
}

type Places = { at: Map<string, { el: HTMLElement; top: number }>; size: string };

/** The work list: the page's first list (Earlier and Hidden come after it). What sits above it never shifts a slide. */
const workOf = (root: HTMLElement): HTMLElement => root.querySelector<HTMLElement>('.ib-grid-list') ?? root;

/** Every slider's top on the work list's coordinates, and the list's size. */
function placesOf(root: HTMLElement, all: ReadonlyMap<string, HTMLElement>): Places {
  const box = workOf(root).getBoundingClientRect();
  const at = new Map<string, { el: HTMLElement; top: number }>();
  for (const [key, el] of all) at.set(key, { el, top: el.getBoundingClientRect().top - box.top });
  return { at, size: `${box.width}x${box.height}` };
}

/** What slides when a line changes group: every line, and each group's heading and "N more", by a key that outlives the draw. */
function sliders(root: HTMLElement): Map<string, HTMLElement> {
  const all = new Map<string, HTMLElement>();
  for (const el of root.querySelectorAll<HTMLElement>('[data-grid-line], [data-grid-group] > .ib-grid-gh, [data-grid-group] > .ib-grid-door')) {
    const line = el.dataset.gridLine;
    const group = (el.parentElement as HTMLElement).dataset.gridGroup;
    all.set(line ?? `${el.classList.contains('ib-grid-gh') ? 'h' : 'd'}:${group}`, el);
  }
  return all;
}

/**
 * What is drawn in the groups, read from the elements without laying anything out: each slider in order, its group, and
 * what can change its height (how many rows it holds: a question, a "Nudged" line, a tap's readout; `data-open`).
 */
function shapeOf(all: ReadonlyMap<string, HTMLElement>): string {
  let out = '';
  for (const [key, el] of all) out += `${key}@${(el.parentElement as HTMLElement).dataset.gridGroup}:${el.childElementCount}${el.hasAttribute('data-open') ? 'o' : ''}|`;
  return out;
}
