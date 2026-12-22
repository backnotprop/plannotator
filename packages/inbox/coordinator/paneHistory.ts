import type { Route } from '../app/route';
import type { WorkerTarget } from './CoordinatorScreen';

const hasFile = (route: Route) => !!(route.file || route.ref);
export const withoutFile = (route: Route): Route => ({ ...route, file: null, ref: null });

/** The desktop pane belongs to the current destination. A phone has one more
 * screen for the entire pane, regardless of which tab is showing in it. */
export function paneChange(from: Route, to: Route, phone: boolean, inTabs: boolean) {
  if (from.thread !== to.thread || from.page !== to.page || !!from.artifacts !== !!to.artifacts ||
      from.guide !== to.guide || !!from.links !== !!to.links || (!hasFile(from) && !hasFile(to))) return null;
  // A full screen over the chat covers the window: its own entry, so Back closes it. A tab beside the chat is not one.
  if (!hasFile(from) && (phone ? !inTabs : to.file?.view === 'full')) return 'push';
  return 'replace';
}

// A worker is not the window's thread. Its id belongs in history.state only,
// never the URL. A reload starts fresh, as it does for desktop worker tabs.
const session = Math.random().toString(36).slice(2);
interface TabScreen {
  session: string;
  chat: string;
  target: WorkerTarget | null;
}

export function phoneTabs(chat: string, state = window.history.state): TabScreen | null {
  const tab = state?.ibCoordinatorTab;
  return tab?.session === session && tab.chat === chat ? tab : null;
}

/** Threads and workers use the chat's URL. Even with the same hash, a
 * traversal between these entries fires popstate. Switching replaces in place. */
export function showPhoneTabs(chat: string, target: WorkerTarget | null, fromFile: boolean) {
  const history = window.history;
  const ibCoordinatorTab: TabScreen = { session, chat, target };
  if (fromFile || phoneTabs(chat)) history.replaceState({ ...history.state, ibCoordinatorTab }, '');
  else history.pushState({ ibFrom: window.location.hash, ibCoordinatorTab }, '');
}

export function clearPhoneTabs(state: Record<string, unknown> | null) {
  if (!state?.ibCoordinatorTab) return state;
  const { ibCoordinatorTab, ...rest } = state;
  return rest;
}
