/**
 * Multiple Inboxes in the window (draft; server: packages/server/inbox-inboxes.ts). The Inbox this window shows is
 * the WINDOW's state: saved per browser (localStorage) and in the address (`?inbox=<id>`, absent for the first
 * Inbox), never a server global. The list read asks for it (`inboxListQuery`), the window's presence report carries
 * it (where a new thread starts), and the list model's `inboxes` (every Inbox and what waits in each) lands here.
 * No React here: api.ts reads it.
 *
 * Off unless the Inbox's settings say `inboxes: { on: true }` (config.json `inboxMultipleInboxes`, config only). Off,
 * nothing here reaches a request (no `?inbox=`, no `inbox` field), the list's `inboxes` is not learned, and nothing is
 * written to the address or to storage. Each page starts off and waits for the settings' word: nothing a browser kept
 * turns it on, so a browser that once had it on sends what main sends until the settings say on.
 */
import { INBOX_FIRST_ID, type InboxesWire } from '@plannotator/core/inbox-inboxes';

const STORAGE_KEY = 'plannotator-inbox-current';
const ID = /^box_[0-9A-HJKMNP-TV-Z]{26}$/;

function initial(): string {
  try {
    const asked = new URLSearchParams(window.location.search).get('inbox');
    if (asked && ID.test(asked)) return asked;
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && ID.test(saved)) return saved;
  } catch {
    // No storage (a private window): the first Inbox.
  }
  return INBOX_FIRST_ID;
}

let current = typeof window === 'undefined' ? INBOX_FIRST_ID : initial();
let wire: InboxesWire | null = null;
let on = false;
/** Every switch counts one (readsInView). */
let switches = 0;
const listeners = new Set<() => void>();
let reader: (() => unknown) | null = null;
let snapshot: { current: string; wire: InboxesWire | null; on: boolean } = { current, wire, on };

const emit = () => {
  snapshot = { current, wire, on };
  for (const listener of listeners) listener();
};

/**
 * What reads the Inbox shown (Reviews, the Board, Archived, Decide, Activity, an open search): told when the reads ask
 * for another one (`onInboxShownChange`).
 */
const shownReaders = new Set<() => void>();
const shownChanged = () => {
  for (const read of shownReaders) read();
};

/**
 * `read` runs whenever the reads ask for another Inbox (`inboxListQuery` changes): the person switched, the server
 * named another Inbox (the one asked for is gone), or the feature went on or off. Reviews and the Board read again,
 * as the list does (`registerInboxListReader`), so they never show another Inbox's rows until their next read.
 */
export function onInboxShownChange(read: () => void): () => void {
  shownReaders.add(read);
  return () => {
    shownReaders.delete(read);
  };
}

/** Whether the Inbox has Multiple Inboxes on (its settings' `inboxes`), as this window last heard. */
export function inboxesOn(): boolean {
  return on;
}

/** The settings answer's word on the feature: true or false, or null before a settings answer. */
export function inboxesOnIn(settings: object | null | undefined): boolean | null {
  if (!settings) return null;
  return (settings as { inboxes?: { on?: unknown } }).inboxes?.on === true;
}

/**
 * The settings said on or off. A change says so to every listener (App reads the list again). Off: every Inbox's
 * state of this page is dropped, and the window is the one Inbox again.
 */
export function setInboxesOn(next: boolean): boolean {
  if (next === on) return false;
  on = next;
  // The reads now ask for another thing (an Inbox, or none): a list read still out was asked the old way.
  switches += 1;
  if (!next) {
    wire = null;
    current = INBOX_FIRST_ID;
  }
  emit();
  shownChanged();
  return true;
}

function writeAddress(id: string): void {
  try {
    const url = new URL(window.location.href);
    if (id === INBOX_FIRST_ID) url.searchParams.delete('inbox');
    else url.searchParams.set('inbox', id);
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url.href);
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Kept for this page only.
  }
}

/** The Inbox this window shows. */
export function currentInbox(): string {
  return current;
}

/** The query part of a read of the Inbox shown (the list, Reviews, the Board, Archived, Decide, Activity, search): this window's Inbox (off: nothing). */
export function inboxListQuery(): string {
  return on ? `&inbox=${encodeURIComponent(current)}` : '';
}

/** A write's `inbox` field (New message, a project's batch, the window's report): this window's Inbox (off: none). */
export function inboxBody(): { inbox?: string } {
  return on ? { inbox: current } : {};
}

/** A list model read: its `inboxes` (an older Inbox sends none). The server names the Inbox it listed. */
export function learnInboxes(model: object): void {
  const read = (model as { inboxes?: InboxesWire }).inboxes;
  if (!read || !on) return;
  wire = read;
  const switched = wire.current !== current;
  if (switched) {
    switches += 1;
    current = wire.current;
    writeAddress(current);
  }
  emit();
  if (switched) shownChanged();
}

/**
 * The window's list read, kept to the Inbox in view: an answer asked for while another Inbox was shown (a slow read
 * out across a switch) is not learned, since its `inboxes.current` would switch the window back, and its rows are
 * the other Inbox's. The read goes again for the Inbox now shown, and its caller gets that list. Archived, Decide,
 * Activity and search go through it too: an answer for the Inbox left never reaches them.
 */
export function readsInView<T extends object>(read: () => Promise<T>): () => Promise<T> {
  const inView = (): Promise<T> => {
    // The switch count, not the Inbox: across A → B → A the old read for A is still from before the switches (a move
    // between Inboxes does not move the store's cursor, so nothing else tells it apart).
    const asked = switches;
    return read().then(
      (model) => {
        if (switches !== asked) return inView();
        learnInboxes(model);
        return model;
      },
      (error: unknown) => {
        // A read out across a switch that fails (a change from the old Inbox's list, which the switch forgot) is
        // dropped quietly: its caller gets the list of the Inbox now shown, never an error for a list no one shows.
        if (switches !== asked) return inView();
        throw error;
      },
    );
  };
  return inView;
}

/** The window's list read (App's), called on a switch. */
export function registerInboxListReader(read: (() => unknown) | null): void {
  reader = read;
}

/** Switch this window to another Inbox: the list is read again for it. */
export function switchInbox(id: string): void {
  if (id === current) return;
  switches += 1;
  current = id;
  writeAddress(id);
  emit();
  reader?.();
  shownChanged();
}

export function subscribeInboxes(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function inboxesSnapshot(): { current: string; wire: InboxesWire | null; on: boolean } {
  return snapshot;
}
