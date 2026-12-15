import { createContext, useContext, useLayoutEffect, useState } from 'react';

/** Undefined outside the coordinator. A mounted tab behind the active one gets no slot. */
export const FileTools = createContext<HTMLDivElement | null | undefined>(undefined);

/** A full-window file has its own bar. A phone or stacked coordinator stays inside the tab strip. */
export function useFileTools(full: boolean, locked: boolean) {
  const slot = useContext(FileTools);
  return full && !locked ? undefined : slot;
}

/** Measure the dock, not the screen. Only crossing the touch breakpoint changes React state. */
export function useSmallTab(slot: HTMLElement | null | undefined) {
  const [small, setSmall] = useState(false);
  useLayoutEffect(() => {
    const dock = slot?.closest<HTMLElement>('.ib-co-dock');
    if (!dock || typeof ResizeObserver === 'undefined') return;
    let last: boolean | undefined;
    const measure = () => {
      const next = dock.clientWidth < 370;
      if (next !== last) setSmall(next);
      last = next;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [slot]);
  return small;
}
