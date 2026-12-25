import { useRef, useSyncExternalStore } from 'react';

/** The line above the list: the notifications offer, or "tab slept". */
export type ListLine = 'ask' | 'slept';

/** `scope`: which list is drawn, null while none is. `away`: nobody can press its rows (`useListPlace`). */
export interface ListPlace {
  scope: string | null;
  away: boolean;
}

const watchHidden = (heard: () => void) => {
  document.addEventListener('visibilitychange', heard);
  return () => document.removeEventListener('visibilitychange', heard);
};
const isHidden = () => document.hidden;

/** `covered`: a thread or a page is over the list. */
export function useListPlace(scope: string | null, covered: boolean): ListPlace {
  const hidden = useSyncExternalStore(watchHidden, isHidden);
  return { scope, away: hidden || covered };
}

/**
 * Every line above the list is placed with the rows, never above rows already on screen. One exception: settings that
 * come after the rows place it as they come, or that load would never say notifications are off. It is decided when
 * the list is drawn from scratch (its first rows, the first-run screen's first thread included, or another list:
 * `scope` changes; null while no list is drawn or the settings are not read): `want` is the line due then. A line not
 * due then waits for the next such draw, or until the list is `away`. A placed line stays while it still `holds` (not
 * answered or hidden by the person), a one-time dialog open over the list included.
 */
export function usePlacedListLine<Line>(want: Line | null, holds: (line: Line) => boolean, { scope, away }: ListPlace): Line | null {
  const placed = useRef<{ scope: string | null; line: Line | null }>({ scope: null, line: null });
  const now = placed.current;
  if (scope === null) placed.current = { scope: null, line: null };
  else if (now.scope !== scope) placed.current = { scope, line: want };
  else if (now.line !== null && !holds(now.line)) placed.current = { scope, line: null };
  else if (now.line === null && away) placed.current = { scope, line: want };
  return placed.current.line;
}
