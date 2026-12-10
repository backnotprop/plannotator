/**
 * App: whether the Inbox page shows its first run ("Two ways to start", tour/TourEntry.tsx) instead of the list. A
 * first run is a list read with no project and no row. Rows can sit in no listed project: super threads not bound to a
 * repo write into the server's hidden backing project (packages/server/inbox-super.ts `projectFor`), which the list
 * leaves out of `projects`. A person whose only threads are those sees them, not the first run.
 */
import type { ListModel } from '../api';

export function isFirstRun(latest: Pick<ListModel, 'projects' | 'sections'> | null): boolean {
  return latest !== null && (latest.projects ?? []).length === 0 && !latest.sections.some((section) => section.threads.length > 0);
}
