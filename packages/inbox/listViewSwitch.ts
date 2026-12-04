/**
 * DESIGN VARIANTS (not for merge as is): one-click switching between the list's views, Recent activity
 * (listRecentView.ts), Not seen (the filter's `notSeen`, listFilter.ts) and Last sent (listSentView.ts).
 *
 * The variant shows only with `?views=a`, `?views=b` or `?views=c` in the window's address; without it the window
 * is exactly as on main.
 * - a: resting the pointer on the funnel opens a short list of the views (ViewPeekMenu.tsx).
 * - b: while any view is on, the bar above the list holds the three views as one-click buttons, Done at its end
 *   (ViewSwitchBar.tsx).
 * - c: both.
 * In every variant the three are one choice: turning one on turns the other two off (the filter menu's rows too).
 */
import type { ListFilterSource } from './components/ListFilter';
import { leaveRecentView, showRecentView, useRecentView } from './listRecentView';
import { leaveSentView, showSentView, useSentView } from './listSentView';

export type ListViewKey = 'recent' | 'notSeen' | 'sent';
export type ViewSwitchDesign = 'a' | 'b' | 'c' | null;

function readDesign(): ViewSwitchDesign {
  if (typeof window === 'undefined') return null;
  const v = new URLSearchParams(window.location.search).get('views');
  return v === 'a' || v === 'b' || v === 'c' ? v : null;
}
/** Read once per page. */
export const viewSwitchDesign: ViewSwitchDesign = readDesign();
export const viewPeekOn = viewSwitchDesign === 'a' || viewSwitchDesign === 'c';
export const viewBarOn = viewSwitchDesign === 'b' || viewSwitchDesign === 'c';

/** Which views are on in this list. */
export function useViewsOn(source: ListFilterSource): Record<ListViewKey, boolean> {
  const place = source.place ?? '';
  return { recent: useRecentView(place), notSeen: source.filter.notSeen, sent: useSentView(place) };
}

/** Turn `key` on and the other two off; `key` already the only one on: back to the whole list. */
export function switchListView(key: ListViewKey | null, source: ListFilterSource, on: Record<ListViewKey, boolean>): void {
  const only = key !== null && on[key] && (Object.keys(on) as ListViewKey[]).every((k) => k === key || !on[k]);
  const next = only ? null : key;
  const place = source.place ?? '';
  if (next !== 'recent') leaveRecentView();
  if (next !== 'sent') leaveSentView();
  if ((next === 'notSeen') !== source.filter.notSeen) source.onChange({ ...source.filter, notSeen: next === 'notSeen' });
  if (next === 'recent') showRecentView(place);
  if (next === 'sent') showSentView(place);
}

/** The views' names and marks, in the order the person reads them. */
export const LIST_VIEWS: { key: ListViewKey; label: string; short: string; icon: 'clickHere' | 'envelope' | 'send' }[] = [
  { key: 'recent', label: 'Recent activity', short: 'Recent', icon: 'clickHere' },
  { key: 'notSeen', label: 'Not seen', short: 'Not seen', icon: 'envelope' },
  { key: 'sent', label: 'Last sent', short: 'Sent', icon: 'send' },
];
