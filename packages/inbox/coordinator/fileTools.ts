import { createContext, type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useCoversStrip } from '../shell/WindowStrip';

/** Undefined outside the coordinator. A mounted tab behind the active one gets no slot. */
export const FileTools = createContext<HTMLDivElement | null | undefined>(undefined);

// The viewer can mount long after an agent's request. Suppress its initial
// focus at the source, without blurring an editor or intercepting later clicks.
export const AgentFile = createContext<string | null>(null);

export function useFileFocus(section: RefObject<HTMLElement | null>, file: string, request: string | number | undefined) {
  const agentFile = useContext(AgentFile);
  const last = useRef<{ file: string; request: typeof request } | null>(null);
  useEffect(() => {
    const previous = last.current;
    last.current = { file, request };
    if (!request || previous?.request === request) return;
    // A later explicit request (for example, full screen) still takes focus.
    if (agentFile !== file || previous?.file === file) section.current?.focus({ preventScroll: true });
  }, [section, request, file, agentFile]);
}

/** A full-window file has its own bar, and covers the window strip. A phone or stacked coordinator stays inside the tab strip. */
export function useFileTools(full: boolean, locked: boolean) {
  useCoversStrip(full);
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

/** Only a chat tab behind another dock panel. Closing the tab releases the entire pane. */
export const BehindChatFile = createContext(false);
