/**
 * The anonymous usage totals' list view facts (`inbox.view.grouped`, `.list`, `.agents`; usageApi.ts): which views a
 * window showed on a day. The view is each browser's cookie (listView.ts), so only the window can count it. Counted
 * at most once a UTC day per view on this page: when the page first reads its view, at each pick, and when the page
 * is shown again (an Inbox tab stays open for days).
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
    countUsage(`inbox.view.${view}`);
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
