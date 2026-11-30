/**
 * Showing or hiding a sidebar item, from the sidebar's right-click menu or the Customize panel. Most items are the
 * layout's (sidebarLayout.ts). Reviews is Code review's row (core `inboxSidebarCapability`; the owner, 2026-11-30: "If
 * a user toggles reviews off via the customize sidebar, it should ALSO turn off the capability"): hiding it turns Code
 * review off through the same save as Settings → Capabilities → Code review (`toggleCodeReview` in
 * data/actions/settings.ts, which registers itself here), so everything that switch does happens: agents stop getting
 * it, every window and linked computer follows, and the row goes (it is drawn only with Code review on). Turning Code
 * review on again there brings the row back: the layout never keeps it hidden.
 *
 * In the Inbox for code review only (reviewOnly.ts) Code review is held on, so the row is locked there, as Inbox and
 * Settings are (`sidebarItemLocked`).
 */
import { inboxSidebarCapability, inboxSidebarHideable, inboxSidebarSetShown, type InboxSidebarItem } from '@plannotator/core/inbox-sidebar';
import { readSidebarLayout, writeSidebarLayout } from './sidebarLayout';

let codeReviewSwitch: ((on: boolean) => unknown) | null = null;

/** The window's Code review switch (Settings → Capabilities), set where App runs `useSettingsSaves`. */
export function setCodeReviewSwitch(toggle: ((on: boolean) => unknown) | null): void {
  codeReviewSwitch = toggle;
}

/** The person ticked or unticked an item in the menu, or flipped its switch in the panel. */
export function setSidebarItemShown(item: InboxSidebarItem, shown: boolean): void {
  if (inboxSidebarCapability(item) === 'code_review') {
    // Shown is the capability on: the row is drawn only then, so there is nothing to show from here.
    if (!shown) void codeReviewSwitch?.(false);
    return;
  }
  void writeSidebarLayout(inboxSidebarSetShown(readSidebarLayout(), item, shown));
}

/** Whether the item cannot be hidden here: Inbox and Settings, and Reviews while code review only holds Code review on. */
export function sidebarItemLocked(item: InboxSidebarItem, reviewOnly: boolean): boolean {
  return !inboxSidebarHideable(item) || (reviewOnly && inboxSidebarCapability(item) === 'code_review');
}
