/**
 * A thread in its own tab (the rows' menu's "Open in its own tab", beside "Open to the side"; the owner's approval
 * 2026-12-03, a smaller take on #4034). The tab shows that thread alone, as the thread in full screen does (no
 * sidebar, no list), and its title is the thread's name (tabCount.ts). There is no setting: a tab is the thread's
 * own tab because its address says so, `?thread-tab=<id>#thread=<id>`, so a reload keeps it.
 *
 * - The way back to the full Inbox is full screen's own "‹ Inbox" (or Escape, ⌘B, closing the thread): the tab
 *   becomes an Inbox tab where it is, the mark leaves its address, and from then on it is like any other tab.
 * - It never shows another thread. A route write that would open one (a notification's click, a link in a
 *   message) goes to that thread's own tab when one is open, else to the Inbox tab (`placeForWrite`).
 * - `plannotator inbox --open <thread>` asks the server, which knows each tab's `thread_tab` from its report:
 *   the tab used last when it is an Inbox tab or the thread's own tab, never another thread's tab (server inbox-windows.ts).
 *
 * Which threads have their own tab open is told over a BroadcastChannel (one origin, every tab): each own tab
 * says `here` when it starts and when asked, and `gone` when it ends or closes. A tab can bring another to the
 * front only through `window.open` with that tab's name: own tabs are named `plannotator-thread-<id>`, Inbox tabs
 * `plannotator-inbox`. Two tabs on one thread are safe: drafts live on the server and every tab reads them.
 */

export const THREAD_TAB_PARAM = 'thread-tab';
/** The window name of an Inbox tab (not a thread's own tab): where an own tab sends what it does not show. */
export const INBOX_TAB_NAME = 'plannotator-inbox';
const CHANNEL = 'plannotator-inbox-thread-tabs';

/** The window name of `threadId`'s own tab: "Open in its own tab" again brings the same tab back. */
export function threadTabName(threadId: string): string {
  return `plannotator-thread-${threadId}`;
}

/** The address that shows `threadId` alone in a tab. */
export function threadTabHref(threadId: string, at: Pick<Location, 'origin' | 'pathname'> = window.location): string {
  return `${at.origin}${at.pathname}?${new URLSearchParams({ [THREAD_TAB_PARAM]: threadId })}#${new URLSearchParams({ thread: threadId })}`;
}

/** The thread an address shows alone: `?thread-tab=` naming the thread its hash opens; else null. */
export function threadTabOf(search: string, hash: string): string | null {
  const own = new URLSearchParams(search).get(THREAD_TAB_PARAM);
  if (!own) return null;
  return new URLSearchParams(hash.replace(/^#/, '')).get('thread') === own ? own : null;
}

/** Where an open goes: this tab, the thread's own tab, the Inbox tab, or this tab after it stops being an own tab. */
export type OpenPlace = 'here' | 'own-tab' | 'inbox-tab' | 'leave';

/**
 * Where opening `threadId` from outside a click on its row goes (a notification): the thread's own tab when one is
 * open elsewhere; else here, unless this tab is another thread's own tab, which sends it to the Inbox tab.
 */
export function placeForOpen(threadId: string, own: string | null, hasOwnTab: (threadId: string) => boolean): OpenPlace {
  if (threadId === own) return 'here';
  if (hasOwnTab(threadId)) return 'own-tab';
  return own === null ? 'here' : 'inbox-tab';
}

/**
 * Where a route write goes. An Inbox tab writes it, as always. An own tab writes its own thread's places (a file,
 * a message, a guided review); another thread goes to that thread's own tab or the Inbox tab; anything else (the
 * thread closed, a page) is the person going back to the full Inbox in this tab (`leave`).
 */
export function placeForWrite(route: { page: string; thread?: string | null }, own: string | null, hasOwnTab: (threadId: string) => boolean): OpenPlace {
  if (own === null) return 'here';
  if (route.thread && route.thread !== own) return placeForOpen(route.thread, own, hasOwnTab);
  return route.page === 'inbox' && route.thread === own ? 'here' : 'leave';
}

type Note = { kind: 'here'; tab: string; thread: string } | { kind: 'gone'; tab: string } | { kind: 'who' };

/** undefined until first read from the address. */
let own: string | null | undefined;
const tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
/** Other tabs' own threads, by tab. */
const present = new Map<string, string>();
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;

/** The thread this tab shows alone, or null for an Inbox tab. */
export function threadTabNow(): string | null {
  if (own === undefined) own = typeof window === 'undefined' ? null : threadTabOf(window.location.search, window.location.hash);
  return own;
}

/** Another tab shows `threadId` alone. */
export function hasOwnTab(threadId: string): boolean {
  for (const thread of present.values()) if (thread === threadId) return true;
  return false;
}

/** Called when this tab stops being a thread's own tab (the window report says so again). */
export function onThreadTabChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function post(note: Note): void {
  try {
    channel?.postMessage(note);
  } catch {
    // A closed channel: nothing to tell.
  }
}

/** Join the tabs' channel and name this tab; the answer leaves it. One per page (App, through useThreadTabFull). */
export function startThreadTabs(): () => void {
  const mine = threadTabNow();
  try {
    window.name = mine ? threadTabName(mine) : INBOX_TAB_NAME;
  } catch {
    // A browser that refuses: the tab is only not found by name.
  }
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const joined = new BroadcastChannel(CHANNEL);
  channel = joined;
  joined.onmessage = (event: MessageEvent<Note>) => {
    const note = event.data;
    if (note?.kind === 'here' && typeof note.thread === 'string') present.set(note.tab, note.thread);
    else if (note?.kind === 'gone') present.delete(note.tab);
    else if (note?.kind === 'who' && own) post({ kind: 'here', tab: tabId, thread: own });
  };
  post({ kind: 'who' });
  if (mine) post({ kind: 'here', tab: tabId, thread: mine });
  const hide = () => {
    if (own) post({ kind: 'gone', tab: tabId });
  };
  const show = (event: PageTransitionEvent) => {
    if (event.persisted && own) post({ kind: 'here', tab: tabId, thread: own });
  };
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);
  return () => {
    hide();
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', show);
    joined.close();
    if (channel === joined) channel = null;
  };
}

/** The person went back to the full Inbox in this tab: it is an Inbox tab from now on. */
export function endThreadTab(): void {
  if (!threadTabNow()) return;
  post({ kind: 'gone', tab: tabId });
  own = null;
  try {
    window.name = INBOX_TAB_NAME;
  } catch {
    // Not found by name, as above.
  }
  const url = new URL(window.location.href);
  url.searchParams.delete(THREAD_TAB_PARAM);
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  for (const listener of listeners) listener();
}

/**
 * Bring `threadId`'s own tab to the front as it is, or open one at the thread when none is found by name ("Open in
 * its own tab", and an open sent to the thread's tab). False: the browser blocked it, and the caller shows the
 * thread in this tab instead, so an open is never lost.
 */
export function openOwnTab(threadId: string): boolean {
  const tab = window.open('', threadTabName(threadId));
  if (!tab) return false;
  try {
    // A new tab is blank: send it to the thread. One found by name is already there.
    if (tab.location.href === 'about:blank') tab.location.href = threadTabHref(threadId);
  } catch {
    // Not ours to read: it is the tab, already at its thread.
  }
  tab.focus();
  return true;
}

/** Show `hash` in the Inbox tab (found by name: a new Inbox tab when none is). False: the browser blocked it. */
function openInboxTab(hash: string): boolean {
  const tab = window.open(`${window.location.origin}${window.location.pathname}${hash}`, INBOX_TAB_NAME);
  if (!tab) return false;
  tab.focus();
  return true;
}

/** A notification's open of `threadId`: true when it went to the thread's own tab, else the caller opens it here. */
export function openInOwnTab(threadId: string): boolean {
  return placeForOpen(threadId, threadTabNow(), hasOwnTab) === 'own-tab' && openOwnTab(threadId);
}

/**
 * writeRoute's check: true when the write went to another tab and this one stays as it is. A blocked popup shows it
 * here, as `leave` does: the tab becomes an Inbox tab rather than the open being lost.
 */
export function routedAway(route: { page: string; thread?: string | null }, hash: string): boolean {
  const place = placeForWrite(route, threadTabNow(), hasOwnTab);
  if (place === 'here') return false;
  if (place !== 'leave' && (place === 'own-tab' ? openOwnTab(route.thread!) : openInboxTab(hash))) return true;
  endThreadTab();
  return false;
}

/** Tests: forget what was read and heard. */
export function resetThreadTabForTests(): void {
  own = undefined;
  present.clear();
  listeners.clear();
}
