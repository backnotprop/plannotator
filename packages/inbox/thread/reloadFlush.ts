import { useEffect, useRef } from 'react';
import { registerReloadFlush } from '../stalePage';

/**
 * A part's save before the page's Reload (stalePage.ts `registerReloadFlush`), registered once for the part's life and
 * always run as the part's latest render has it: true when what it holds is saved.
 */
export function useReloadFlush(flush: () => Promise<boolean>): void {
  const latest = useRef(flush);
  latest.current = flush;
  useEffect(() => registerReloadFlush(() => latest.current()), []);
}
