/**
 * What this tab holds of comments not sent (heldComments.ts, fileCommentDrafts.ts, boxDraftsReload.ts), kept in this
 * browser's localStorage under the page's own id, so closing the tab or the browser loses none of it. A page takes
 * over what a page that is gone kept (pageAlive.ts), and never what an open tab holds: a reload its own, at once as it
 * loads; a new tab, before its first draw (`closedTabsTaken`), or one shown again, any closed tab's. What it takes is moved, so one page has it, and each kind
 * says how it joins what this page holds already (`onTakenOver`), or that it cannot now: it then stays for the next look.
 *
 * At most KEPT_MAX_AGE_MS from when it was last changed. A full or refused localStorage leaves it to sessionStorage (a
 * reload in this tab keeps it), and without that to the page's memory.
 */
import { holdPage, ifPageGone, localStore, locksKnown, pageId } from './pageAlive';
import { onTabHidden } from './pageLeave';

const PREFIX = 'plannotator-inbox-unsent:';
/** In sessionStorage: the page this tab showed last. */
const LAST = 'plannotator-inbox-unsent-last';
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** A closed tab's lock can outlive it a moment. */
const LOOK_AGAIN_MS = 1_000;
/** The longest the first draw waits for a closed tab's words. */
const FIRST_LOOK_MS = 500;

const mine = (name: string) => `${PREFIX}${pageId()}:${name}`;
const takers = new Map<string, (name: string, text: string) => boolean>();
/** What was taken over, by name, with its age: kept again as it was, it is no newer. */
const taken = new Map<string, { text: string; at: number }>();
let leaving = false;

function parse(raw: string | null): { text: string; at: number } | null {
  try {
    const kept = JSON.parse(raw ?? 'null') as { text?: unknown; at?: unknown } | null;
    return typeof kept?.text === 'string' && typeof kept.at === 'number' && Date.now() - kept.at <= MAX_AGE_MS ? { text: kept.text, at: kept.at } : null;
  } catch {
    return null;
  }
}

export function readKept(name: string): string | null {
  try {
    const kept = parse(localStore()?.getItem(mine(name)) ?? null);
    if (kept) return kept.text;
  } catch {
    // Refused: the tab's own storage may have it.
  }
  return window.sessionStorage.getItem(name);
}

/** Keep `text` under `name` (null: nothing any more). Throws when no storage takes it. */
export function writeKept(name: string, text: string | null): void {
  const before = taken.get(name);
  if (text !== null && before?.text !== text) taken.delete(name);
  try {
    const storage = localStore();
    if (text === null) storage?.removeItem(mine(name));
    else if (storage) {
      if (!leaving) holdPage('unsent');
      storage.setItem(mine(name), JSON.stringify({ text, at: before?.text === text ? before.at : Date.now() }));
      text = null;
    }
  } catch {
    try {
      // Full: an older copy there must not stand for this one.
      localStore()?.removeItem(mine(name));
    } catch {
      // Refused altogether.
    }
  }
  if (text === null) window.sessionStorage.removeItem(name);
  else window.sessionStorage.setItem(name, text);
}

/** How what a gone page kept under `prefix` joins what this page holds: false when it cannot now. */
export function onTakenOver(prefix: string, take: (name: string, text: string) => boolean): void {
  takers.set(prefix, take);
}

/** By page, the names other pages keep something under. */
function others(storage: Storage): Map<string, string[]> {
  const pages = new Map<string, string[]>();
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const cut = key.indexOf(':', PREFIX.length);
    const page = key.slice(PREFIX.length, cut);
    if (page !== pageId()) pages.set(page, [...(pages.get(page) ?? []), key.slice(cut + 1)]);
  }
  return pages;
}

function takeOver(storage: Storage, page: string, names: readonly string[]): void {
  for (const name of names) {
    const key = `${PREFIX}${page}:${name}`;
    const kept = parse(storage.getItem(key));
    const take = [...takers].find(([prefix]) => name.startsWith(prefix))?.[1];
    if (kept && !take) continue;
    if (kept) {
      const was = taken.get(name);
      taken.set(name, kept);
      if (!take!(name, kept.text)) {
        if (was) taken.set(name, was);
        else taken.delete(name);
        continue;
      }
    }
    storage.removeItem(key);
  }
}

/** Take over what closed tabs kept. */
export async function takeClosedTabs(): Promise<void> {
  try {
    const storage = localStore();
    if (!storage) return;
    for (const page of others(storage).keys()) await ifPageGone(page, () => takeOver(storage, page, others(storage).get(page) ?? []));
  } catch {
    // Refused: there is nothing to take.
  }
}

/** Change what closed tabs still keep: `change` gives a name's new text, the same, or null when nothing is left. Again a moment later, for a tab just closed. */
export function changeClosedTabs(change: (name: string, text: string) => string | null): void {
  const run = async () => {
    try {
      const storage = localStore();
      if (!storage) return;
      for (const [page, names] of others(storage)) {
        await ifPageGone(page, () => {
          for (const name of names) {
            const key = `${PREFIX}${page}:${name}`;
            const kept = parse(storage.getItem(key));
            const next = kept && change(name, kept.text);
            if (!kept || next === kept.text) continue;
            if (next === null) storage.removeItem(key);
            else storage.setItem(key, JSON.stringify({ text: next, at: kept.at }));
          }
        });
      }
    } catch {
      // Refused: they stay.
    }
  };
  void run();
  setTimeout(() => void run(), LOOK_AGAIN_MS);
}

let firstLook: Promise<void> | null = null;
/** Null: no other page keeps anything. A file opened before its closed tab's words are here keeps its own, so the window draws after. */
export const closedTabsTaken = (): Promise<void> | null => firstLook;

/** For tests: forget what is kept under `prefix`, whoever keeps it. */
export function clearKept(prefix: string): void {
  taken.clear();
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (const key of Array.from({ length: storage.length }, (_, i) => storage.key(i)!)) {
      if (key.startsWith(prefix) || (key.startsWith(PREFIX) && key.slice(key.indexOf(':', PREFIX.length) + 1).startsWith(prefix))) storage.removeItem(key);
    }
  }
}

/** Once, as the window loads, after each kind's `onTakenOver`. */
export function keepOverClosing(): void {
  holdPage();
  try {
    const last = window.sessionStorage.getItem(LAST);
    window.sessionStorage.removeItem(LAST);
    const storage = localStore();
    if (last && storage) takeOver(storage, last, others(storage).get(last) ?? []);
    if (storage && others(storage).size > 0) firstLook = Promise.race([takeClosedTabs(), new Promise<void>((done) => setTimeout(done, FIRST_LOOK_MS))]);
  } catch {
    // No storage here.
  }
  const sayLast = (id: string | null) => {
    try {
      if (id) window.sessionStorage.setItem(LAST, id);
      else window.sessionStorage.removeItem(LAST);
    } catch {
      // No storage here: the next page asks whether this one is gone.
    }
  };
  window.addEventListener(
    'pagehide',
    (event) => {
      if (event.persisted) return;
      leaving = true;
      sayLast(pageId());
    },
    true,
  );
  const look = () => {
    void takeClosedTabs();
    setTimeout(() => void takeClosedTabs(), LOOK_AGAIN_MS);
  };
  look();
  onTabHidden(
    () => {
      // A phone may end the tab here, and without Web Locks the next page could not tell for a while.
      if (!locksKnown()) sayLast(pageId());
    },
    () => {
      sayLast(null);
      look();
    },
  );
  window.addEventListener('focus', look);
}
