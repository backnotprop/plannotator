import { useMemo, useSyncExternalStore } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { selfMachineId } from './inboxUrl';
import { useInboxAgents } from './agentsList';
import { useAccounts } from './useAccounts';
import { useUsageReads } from './usageReads';
import { usageActivity, usageSteps, withoutSetupRows } from './usageSetup';
import type { OverviewGroup } from './accountsOverview';

const preference = 'plannotator.inbox.usage.folded';
let fallback = false;
function folded() {
  try {
    return window.localStorage.getItem(preference) === 'yes';
  } catch {
    return fallback;
  }
}
export function foldUsageSetup(next: boolean) {
  fallback = next;
  try {
    if (next) window.localStorage.setItem(preference, 'yes');
    else window.localStorage.removeItem(preference);
  } catch {
    // A window without storage can still put the steps away.
  }
  window.dispatchEvent(new Event(preference));
}
function subscribe(read: () => void) {
  window.addEventListener(preference, read);
  window.addEventListener('storage', read);
  return () => {
    window.removeEventListener(preference, read);
    window.removeEventListener('storage', read);
  };
}

const empty: readonly InboxListRow[] = [];
export function useUsageSetup(groups: OverviewGroup[], threads: readonly InboxListRow[] = empty, canEnable = false) {
  const later = useSyncExternalStore(subscribe, folded, () => false);
  const { view, machines } = useAccounts();
  const usage = useUsageReads();
  const agents = useInboxAgents();
  const self = selfMachineId();
  const activity = useMemo(() => usageActivity(threads, agents, self), [threads, agents, self]);
  const steps = useMemo(() => usageSteps({ activity, view, machines, usage, canEnable }), [activity, view, machines, usage, canEnable]);
  const shown = useMemo(() => withoutSetupRows(groups, steps), [groups, steps]);
  // The usage store can still hold a previous window's readers at mount. Never advertise
  // setup before this window has heard back about Claude or while its first rows are landing.
  const first = view !== null && steps.length > 0 && !shown.some((g) => g.rows.length || g.line);
  return { groups: shown, steps, first, later };
}
