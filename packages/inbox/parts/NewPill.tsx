/** The thread's "↓ N new" pill, and the small store its count lives in (so a scroll step redraws only the pill). */
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Icon } from '../icons';

/** A number that changes often, read by one small component (useSyncExternalStore) so a change redraws only that component. */
export interface CountStore {
  get: () => number;
  set: (next: number) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createCountStore(): CountStore {
  let value = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (next === value) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** Where the place saved before a link in the thread is, from the view: the way "Back" points. */
export type BackWay = 'up' | 'down';

/**
 * The "↓ N new" pill. Its count changes on most scroll steps past new messages; it reads it from `count` so that
 * only this button redraws then, not the thread. `onDrawn` runs after each of its draws (the phone's foot row
 * places the pill by its width, which its count changes). With nothing new to count and a place saved before a
 * link in the thread (`back`), it reads "↑ Back" / "↓ Back" and takes the person back there (`onBack`). Fading
 * out, it keeps what it last said.
 */
export function NewPill({ count, back = null, onJump, onBack, onDrawn }: { count: CountStore; back?: BackWay | null; onJump: (below: boolean) => void; onBack?: () => void; onDrawn?: () => void }) {
  const n = useSyncExternalStore(count.subscribe, count.get, count.get);
  const way = n > 0 ? null : back;
  const on = n > 0 || way !== null;
  const drawn = useRef<BackWay | null>(null);
  const shows = on ? way : drawn.current;
  useLayoutEffect(() => {
    if (on) drawn.current = way;
    onDrawn?.();
  });
  if (shows) {
    return (
      <button type="button" className="ib-npill" data-new-pill="" data-back-pill={shows} data-off={on ? undefined : ''} tabIndex={on ? 0 : -1} aria-hidden={!on} aria-label="Back to where you were" title="Back to where you were" onClick={onBack}>
        <Icon name={shows === 'up' ? 'arrowUp' : 'arrowDown'} size={15} />
        Back
      </button>
    );
  }
  return (
    <button type="button" className="ib-npill" data-new-pill="" data-off={on ? undefined : ''} tabIndex={on ? 0 : -1} aria-hidden={!on} onClick={() => onJump(true)}>
      <Icon name="arrowDown" size={15} />
      {Math.max(1, n)} new
    </button>
  );
}
