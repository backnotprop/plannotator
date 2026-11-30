/**
 * Showing or hiding a sidebar item, from the sidebar's right-click menu or the Customize panel. Most items are the
 * layout's (sidebarLayout.ts). Reviews is Code review's row (core `inboxSidebarCapability`; the owner, 2026-11-30: "If
 * a user toggles reviews off via the customize sidebar, it should ALSO turn off the capability"): hiding it turns Code
 * review off through the same save as Settings → Capabilities → Code review (`toggleCodeReview` in
 * data/actions/settings.ts, which registers itself here), so everything that switch does happens: agents stop getting
 * it, every window and linked computer follows, and the row goes from the sidebar (it is drawn only with Code review
 * on). The layout never keeps it hidden.
 *
 * A capability's row stays listed in the menu and the panel while its capability is off, in its saved place, its switch
 * off (the owner, 2026-11-30: "Line stays with its switch off; switching it on there turns Code review back on"):
 * switching it on sends that same save with on, and the row comes back. This follows the core `capability` mark
 * (`sidebarListedItems`, `sidebarItemOn`), so another capability's row adopts it by taking the mark. If the save fails,
 * the switch goes back to what it showed (`toggleCodeReview`'s undo) and the settings are read again.
 *
 * In the Inbox for code review only (reviewOnly.ts) Code review is held on, so the row is locked there, as Inbox and
 * Settings are (`sidebarItemLocked`).
 */
import {
  INBOX_SIDEBAR_ITEMS,
  inboxSidebarCapability,
  inboxSidebarHideable,
  inboxSidebarSetShown,
  inboxSidebarShown,
  type InboxSidebarItem,
  type InboxSidebarLayout,
} from '@plannotator/core/inbox-sidebar';
import { readSidebarLayout, writeSidebarLayout } from './sidebarLayout';

let codeReviewSwitch: ((on: boolean) => unknown) | null = null;

/** The window's Code review switch (Settings → Capabilities), set where App runs `useSettingsSaves`. */
export function setCodeReviewSwitch(toggle: ((on: boolean) => unknown) | null): void {
  codeReviewSwitch = toggle;
}

/** The person ticked or unticked an item in the menu, or flipped its switch in the panel (either stays where it is). */
export function setSidebarItemShown(item: InboxSidebarItem, shown: boolean): void {
  if (inboxSidebarCapability(item) === 'code_review') {
    // Shown is the capability on: the row is drawn exactly then.
    void codeReviewSwitch?.(shown);
    return;
  }
  void writeSidebarLayout(inboxSidebarSetShown(readSidebarLayout(), item, shown));
}

/**
 * The items the menu and the panel list: the ones the sidebar draws, and in the full Inbox every capability's row
 * (core `capability` mark) while its capability is off, so it can be switched on there. Code review only holds Code
 * review on and locks its row, so nothing is added there.
 */
export function sidebarListedItems(drawn: ReadonlySet<InboxSidebarItem>, reviewOnly: boolean): ReadonlySet<InboxSidebarItem> {
  if (reviewOnly) return drawn;
  const listed = new Set(drawn);
  for (const { id } of INBOX_SIDEBAR_ITEMS) if (inboxSidebarCapability(id) !== null) listed.add(id);
  return listed;
}

/** Whether an item's switch (panel) or tick (menu) is on: a capability's row is its capability (drawn exactly while it is on), any other item the layout's. */
export function sidebarItemOn(item: InboxSidebarItem, layout: InboxSidebarLayout, drawn: ReadonlySet<InboxSidebarItem>): boolean {
  return inboxSidebarCapability(item) !== null ? drawn.has(item) : inboxSidebarShown(layout, item);
}

/** Whether the item cannot be hidden here: Inbox and Settings, and Reviews while code review only holds Code review on. */
export function sidebarItemLocked(item: InboxSidebarItem, reviewOnly: boolean): boolean {
  return !inboxSidebarHideable(item) || (reviewOnly && inboxSidebarCapability(item) === 'code_review');
}
