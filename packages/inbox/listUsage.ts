/**
 * The anonymous usage totals' list facts (usageApi.ts; the list of facts is @plannotator/core/usage-metrics):
 *
 *  - Which view the list is in (listView.ts: Smart groups, Simple list, Agents): counted once a UTC day per view while
 *    the window is shown, and again on the next day the window is shown or focused (windowUsage.ts), so a day's report
 *    says which views the list was in that day (as `inbox.caps.*` says which switches were on), not only that one was
 *    picked.
 *  - That the person switched the view (`writeListView`).
 *  - Which of the list's own orders the person turned on (listViewSwitch.ts: Recent activity, Last sent). They are kept
 *    nowhere (a reload ends them), so turning one on is what "in use that day" means.
 *
 * Only which one: never a thread, a project, a place or a time.
 */
import type { ListView } from './listView';
import { countUsage, type UsageWindowFact } from './usageApi';

const VIEW_FACTS: Readonly<Record<ListView, UsageWindowFact>> = {
  grouped: 'inbox.list.view_smart',
  list: 'inbox.list.view_simple',
  agents: 'inbox.list.view_agents',
};

/** The UTC day the views below were counted on, and the views counted on it (on this page). */
let countedDay = '';
let counted = new Set<ListView>();

/** Count `view` as the list's view today, once a UTC day per view. */
export function countListViewInUse(view: ListView, now = Date.now()): void {
  const day = new Date(now).toISOString().slice(0, 10);
  if (day !== countedDay) {
    countedDay = day;
    counted = new Set();
  }
  if (counted.has(view)) return;
  counted.add(view);
  countUsage(VIEW_FACTS[view]);
}

/** The person picked another view for the list. */
export function countListViewSwitched(): void {
  countUsage('inbox.list.view_switched');
}

/** The person turned on one of the list's own orders. */
export function countListSort(sort: 'recent' | 'sent'): void {
  countUsage(sort === 'recent' ? 'inbox.list.sort_recent' : 'inbox.list.sort_sent');
}

/** Tests only: a page that has counted no view. */
export function resetListUsageForTests(): void {
  countedDay = '';
  counted = new Set();
}
