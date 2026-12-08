/**
 * The anonymous usage totals' list view facts (`inbox.view.grouped`, `.list`, `.agents`; usageApi.ts): which views a
 * window had chosen on a day, whether or not the list was on screen. The view is each browser's cookie (listView.ts),
 * so only the window can count it. Counted at most once a UTC day per view on this page: noted each time the page
 * reads its view (every render of the list), at each pick, and when the page is shown again, so a tab left open for
 * days counts each day.
 */
import { countUsage } from './usageApi';

type View = 'grouped' | 'list' | 'agents';

const countedOn = new Map<View, string>();
let shown: View | null = null;

const utcDay = () => new Date().toISOString().slice(0, 10);

/** Note the view this page shows now; counts it if it was not counted today. Never throws. */
export function noteListViewShown(view: View): void {
  try {
    shown = view;
    const day = utcDay();
    if (countedOn.get(view) === day) return;
    countedOn.set(view, day);
    // In no hurry: no request of its own while the page loads (usageApi.ts `later`).
    countUsage(`inbox.view.${view}`, 'later');
  } catch {
    // A count is never worth an error.
  }
}

/** Tests only: a page that has counted nothing. */
export function resetListViewUsageForTests(): void {
  countedOn.clear();
  shown = null;
}

if (typeof document !== 'undefined') {
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && shown) noteListViewShown(shown);
    });
  } catch {
    // Never.
  }
}
