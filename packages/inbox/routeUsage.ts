/**
 * The anonymous usage totals' facts the address tells (usageApi.ts; packages/core/usage-metrics.ts): a thread opened,
 * a project's list opened from anywhere (a sidebar row, a link, a search result, a row's project), and the Settings
 * sections nothing else counts. Called by writeRoute with the route it is about to write and the one on screen; only
 * the kind of page is read, never which thread, project or section beyond the fixed list. Once a UTC day per fact
 * per page (`firstUseToday`), in no hurry. Never throws.
 */
import type { UsageWindowFact } from '@plannotator/core/usage-metrics';
import type { Route } from './app/route';
import type { SettingsSection } from './settingsRoute';
import { countUsage } from './usageApi';
import { firstUseToday } from './usageMarks';

const SETTINGS_FACTS: Partial<Record<SettingsSection, UsageWindowFact>> = {
  prompts: 'ui.settings.prompts',
  'cloud-agents': 'ui.settings.cloud_agents',
  accounts: 'ui.settings.accounts',
  activity: 'ui.settings.activity',
  archived: 'ui.settings.archived',
  storage: 'ui.settings.storage',
};

/** The facts going from `now` to `next` marks. */
export function routeUsageFacts(next: Route, now: Route): UsageWindowFact[] {
  const out: UsageWindowFact[] = [];
  if (next.thread && next.thread !== now.thread) out.push('inbox.window.thread_opened');
  const projectPage = (r: Route) => r.page === 'inbox' && !r.thread && Boolean(r.project);
  if (projectPage(next) && !(projectPage(now) && now.project === next.project)) out.push('ui.nav.project_page');
  if (next.page === 'settings' && next.section && !(now.page === 'settings' && now.section === next.section)) {
    const fact = SETTINGS_FACTS[next.section];
    if (fact) out.push(fact);
  }
  return out;
}

/** Count what writing `next` over `now` marks (writeRoute). */
export function countRouteUsage(next: Route, now: Route): void {
  try {
    for (const fact of routeUsageFacts(next, now)) if (firstUseToday(fact)) countUsage(fact, 'later');
  } catch {
    // A count is never worth an error.
  }
}
