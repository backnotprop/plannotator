/**
 * The coordinator chat's reply box floats over its messages (the owner, 2026-12-14: "it should just float above the
 * messages ... instead of the shadow and the line above"). The feed runs under the foot by the foot's height
 * (`--co-foot` on the pane, coordinator.css), so its last message still scrolls clear of the box. Every other thread
 * keeps its bar: with `on` false nothing is measured or set.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';

/** The ref for the pane's foot (`.ib-pfoot`); its height is kept on the pane while `on`. `onRoom`: it was just set. */
export function useFloatingFoot(on: boolean, onRoom?: () => void): RefObject<HTMLDivElement | null> {
  const footRef = useRef<HTMLDivElement>(null);
  const onRoomRef = useRef(onRoom);
  onRoomRef.current = onRoom;
  useLayoutEffect(() => {
    const foot = footRef.current;
    const pane = foot?.parentElement;
    if (!on || !foot || !pane || typeof ResizeObserver === 'undefined') return;
    // Up to the box's bottom edge: the room under it (the foot's own padding, the phone's home bar) shows no message.
    const set = () => {
      const top = foot.getBoundingClientRect().top;
      const bottom = Math.max(top, ...[...foot.children].map((el) => el.getBoundingClientRect()).filter((r) => r.height > 1).map((r) => r.bottom));
      pane.style.setProperty('--co-foot', `${Math.ceil(bottom - top)}px`);
      onRoomRef.current?.();
    };
    set();
    const watch = new ResizeObserver(set);
    watch.observe(foot);
    for (const el of foot.children) watch.observe(el);
    // A part that comes or goes (the box opening, an error line) is watched from then on.
    const parts = new MutationObserver(() => {
      for (const el of foot.children) watch.observe(el);
      set();
    });
    parts.observe(foot, { childList: true });
    return () => {
      watch.disconnect();
      parts.disconnect();
      pane.style.removeProperty('--co-foot');
    };
  }, [on]);
  return footRef;
}
