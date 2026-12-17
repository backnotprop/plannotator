/**
 * The coordinator chat's reply box floats over its messages (the owner, 2026-12-14: "it should just float above the
 * messages ... instead of the shadow and the line above"). The feed runs under the foot by the foot's height
 * (`--co-foot` on the pane, coordinator.css), so its last message still scrolls clear of the box. A reader at the end
 * stays there while the box grows or the view gets shorter (a longer draft, the keyboard); one higher up is not moved.
 * Every other thread keeps its bar: with `on` false nothing is measured or set.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { keepEnd } from './keepEnd';

/** Within this of the bottom, the reader is at the end (seenOnSight.ts `AT_END_PX`, which imports this file). */
const AT_END = 24;

/** The part of a thread's scroll area that shows its messages: in a coordinator's chat, down to the foot floating over it. */
export function shownFeed(body: HTMLElement): { top: number; bottom: number; left: number; right: number } {
  const { top, bottom, left, right } = body.getBoundingClientRect();
  const pane = body.parentElement;
  if (!pane?.hasAttribute('data-co-chat')) return { top, bottom, left, right };
  const foot = [...pane.children].find((el) => el.classList.contains('ib-pfoot'))?.getBoundingClientRect();
  return { top, bottom: foot && foot.height > 0 ? Math.min(bottom, foot.top) : bottom, left, right };
}

/** The ref for the pane's foot (`.ib-pfoot`); its height is kept on the pane while `on`. `onRoom`: it was just set, and the reader's place kept. */
export function useFloatingFoot(on: boolean, onRoom?: () => void): RefObject<HTMLDivElement | null> {
  const footRef = useRef<HTMLDivElement>(null);
  const onRoomRef = useRef(onRoom);
  onRoomRef.current = onRoom;
  useLayoutEffect(() => {
    const foot = footRef.current;
    const pane = foot?.parentElement;
    if (!on || !foot || !pane || typeof ResizeObserver === 'undefined') return;
    const body = [...pane.children].find((el): el is HTMLElement => el instanceof HTMLElement && el.classList.contains('ib-pbody')) ?? null;
    // The feed's end as the last change left it: the room under its last message, and the view's height.
    const room = () => (body ? parseFloat(getComputedStyle(body).paddingBottom) || 0 : 0);
    let was = { room: room(), view: body?.clientHeight ?? 0 };
    const measure = () => {
      const end = body?.lastElementChild instanceof HTMLElement ? body.lastElementChild.offsetTop + body.lastElementChild.offsetHeight : 0;
      // Opening a one-line chat can shrink the foot. The browser may have already
      // clamped scrollTop at the new end. Don't count that clamp as scrolling up.
      const short = body ? Math.min(end + was.room - body.scrollTop - was.view, body.scrollHeight - body.clientHeight - body.scrollTop) : 0;
      // Up to the box's bottom edge: what is under it (an error line, the foot's own padding, the phone's home bar)
      // shows no message round it. With no box, up to the lowest part.
      // A foot scrolled inside itself (the keyboard up on a short screen) ends at its own edge, not its parts'.
      const box = foot.getBoundingClientRect();
      const boxes = [...foot.children].filter((el) => el.matches('.ib-rbox, .ib-footrow'));
      const parts = (boxes.length ? boxes : [...foot.children]).map((el) => el.getBoundingClientRect()).filter((r) => r.height > 1);
      const bottom = Math.min(box.bottom, Math.max(box.top, ...parts.map((r) => r.bottom)));
      pane.style.setProperty('--co-foot', `${Math.ceil(bottom - box.top)}px`);
      if (!body) return;
      was = { room: room(), view: body.clientHeight };
      // Hidden (a file over the thread): nothing to keep.
      if (was.view === 0 || short > AT_END) return;
      const to = body.scrollHeight - was.view - Math.max(0, short);
      if (Math.abs(body.scrollTop - to) > 0.5) body.scrollTop = to;
    };
    // Last, and whatever `measure` decided: after a Send the end is followed from any distance (followEnd.ts).
    const set = () => {
      measure();
      onRoomRef.current?.();
    };
    set();
    const watch = new ResizeObserver(set);
    watch.observe(foot);
    if (body) watch.observe(body);
    for (const el of foot.children) watch.observe(el);
    // A part that comes or goes (the box opening, an error line) is watched from then on.
    const parts = new MutationObserver(() => {
      for (const el of foot.children) watch.observe(el);
      set();
    });
    parts.observe(foot, { childList: true });
    const unkeep = body ? keepEnd(body) : null;
    return () => {
      unkeep?.();
      watch.disconnect();
      parts.disconnect();
      pane.style.removeProperty('--co-foot');
    };
  }, [on]);
  return footRef;
}
