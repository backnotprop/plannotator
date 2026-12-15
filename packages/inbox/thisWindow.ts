/**
 * This tab's window id, as it reports itself to the Inbox (notify.ts `useWindowReport`, the event stream's `window=`):
 * what else the tab tells the Inbox about itself goes under the same id, so the tab's `gone` ends it too.
 */
let id: string | null = null;
let own: string | null = null;

export function setThisWindowId(windowId: string): void {
  id = windowId;
}

/** The id the tab reports, else one of its own for the page's life (a window that reports nothing yet, a test). */
export function thisWindowId(): string {
  if (id) return id;
  own ??= `w${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
  return own;
}
