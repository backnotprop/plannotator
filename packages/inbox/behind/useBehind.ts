import { useCallback, useEffect, useRef, useState } from 'react';
import { behindApi, type BehindAnswer } from './behindApi';

/**
 * A rule that turns on 2 hours or a day after the last movement needs one look now and then even when no event
 * comes: once every 15 minutes while the page shows. Everything else rides the list's own reads.
 */
const BEHIND_TICK_MS = 15 * 60_000;

/**
 * Fallen behind's list for the sidebar pill: read again whenever the list itself was read again (`heard` changes:
 * the list's live events already drive those reads), and on a slow tick for the age rules. No poll of its own.
 */
export function useBehind(enabled: boolean, heard: unknown): { answer: BehindAnswer | null; reload: () => Promise<void>; set: (answer: BehindAnswer) => void } {
  const [answer, setAnswer] = useState<BehindAnswer | null>(null);
  const turn = useRef(0);
  const reload = useCallback(async () => {
    if (!enabled) return;
    const mine = ++turn.current;
    try {
      const next = await behindApi.list();
      // Only an answer of this route's shape (an Inbox without it may answer something else).
      if (mine === turn.current && Array.isArray(next?.rows) && typeof next.count === 'number') setAnswer(next);
    } catch {
      // An older Inbox without the route, or a read that failed: the pill stays as it was.
    }
  }, [enabled]);
  useEffect(() => {
    void reload();
  }, [reload, heard]);
  useEffect(() => {
    if (!enabled) return;
    const tick = setInterval(() => {
      if (document.visibilityState === 'visible') void reload();
    }, BEHIND_TICK_MS);
    return () => clearInterval(tick);
  }, [enabled, reload]);
  const set = useCallback((next: BehindAnswer) => {
    turn.current++;
    setAnswer(next);
  }, []);
  return { answer: enabled ? answer : null, reload, set };
}
