/**
 * The anonymous usage totals' "a person used the Inbox" fact (`inbox.person.used`; usageApi.ts), and the moments the
 * window's daily facts are counted at.
 *
 * The Inbox server pings and reports whether or not anyone looks at it; this says a person was at the window that UTC
 * day. It is counted, once a UTC day per page, when the window is shown and has focus: as the page starts, when it
 * becomes shown again (`visibilitychange` to visible) with focus, or when it takes focus. A tab left hidden, a window
 * shown without focus, an agent's tool call, or the server's own timers never count it.
 *
 * The same moments count the list's view (listUsage.ts) while the window is shown.
 */
import { useEffect } from 'react';
import { countListViewInUse } from './listUsage';
import type { ListView } from './listView';
import { countUsage } from './usageApi';

/** The UTC day the person was last counted on (on this page). */
let personDay = '';

/** Count that a person used the window today, once a UTC day. */
export function countPersonUsedToday(now = Date.now()): void {
  const day = new Date(now).toISOString().slice(0, 10);
  if (day === personDay) return;
  personDay = day;
  countUsage('inbox.person.used');
}

const shown = () => document.visibilityState !== 'hidden';

/**
 * The window (app/useListView.ts `useListShown`, which every page of the window runs): count a person and the list's
 * view now, on each change of view, and when the window comes back (shown again or focused), which a window left open
 * past midnight needs to count the new day.
 */
export function useWindowUsageCounted(view: ListView): void {
  useEffect(() => {
    if (shown()) {
      countListViewInUse(view);
      if (document.hasFocus()) countPersonUsedToday();
    }
    const back = () => {
      if (!shown()) return;
      countListViewInUse(view);
      // Shown is not enough for a person (a screen unlocked with the window on it, a window raised by another program):
      // only with focus. The `focus` listener counts the moment they come in.
      if (document.hasFocus()) countPersonUsedToday();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
    };
  }, [view]);
}

/** Tests only: a page that has counted no person. */
export function resetWindowUsageForTests(): void {
  personDay = '';
}
