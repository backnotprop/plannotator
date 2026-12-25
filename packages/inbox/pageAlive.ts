/**
 * Whether another page of this origin is still open, for what a page keeps in localStorage (replyWordsKept.ts,
 * tabKept.ts): only a page that is gone gives its words to another.
 *
 * Each page holds a Web Lock named for it for its life (the browser frees it when a tab closes, crashes or is ended).
 * Without Web Locks (plain http on a LAN, as a phone's page) a page keeping something writes a heartbeat instead, every
 * few seconds and as it hides or shows, and removes it as it goes for good: it is gone once its heartbeat is, or is
 * older than KEPT_ALIVE_MS.
 */
const LOCK_PREFIX = 'plannotator-inbox-reply-kept-page:';
const ALIVE_PREFIX = 'plannotator-inbox-reply-kept-alive:';
const BEAT_MS = 5_000;
export const KEPT_ALIVE_MS = 30_000;

const newPageId = (): string => {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
};
let page = newPageId();
let locked: string | null = null;
/** This page's id: what it keeps names it, and so does the lock it holds while it is open. */
export const pageId = (): string => page;

export function localStore(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

type LockRequest = {
  (name: string, callback: () => Promise<void>): Promise<unknown>;
  (name: string, options: { ifAvailable: true }, callback: (lock: unknown) => void): Promise<unknown>;
};
type Locks = { request: LockRequest; query: () => Promise<{ held?: { name?: string }[] }> };
const locks = (): Locks | null => {
  try {
    return ((typeof navigator !== 'undefined' && (navigator as unknown as { locks?: Locks }).locks) || null) ?? null;
  } catch {
    return null;
  }
};

/** Whether the browser itself says which pages are open. */
export const locksKnown = (): boolean => locks() !== null;

let beating: ReturnType<typeof setInterval> | null = null;
/** The page went for good (`pagehide`, not into the back/forward cache): it beats no more. */
let gone = false;
let listening = false;
/** Who keeps something in this page: without Web Locks it beats while anyone does. */
const holders = new Set<string>();

function beat(): void {
  const storage = localStore();
  if (!storage || gone) return;
  try {
    storage.setItem(ALIVE_PREFIX + page, String(Date.now()));
  } catch {
    // Full or blocked: nothing is kept here either.
  }
}

function stopBeat(): void {
  if (beating) clearInterval(beating);
  beating = null;
  try {
    localStore()?.removeItem(ALIVE_PREFIX + page);
  } catch {
    // Blocked: there is none.
  }
}

function listen(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  // Back from the back/forward cache: the lock is taken again (the browser may have let it go), the heartbeat goes on.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || locked !== page) return;
    gone = false;
    locked = null;
    hold();
  });
  // Gone for good (a reload, a closed tab): no longer open, so the next page takes its words back at once.
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    gone = true;
    stopBeat();
  });
  document.addEventListener('visibilitychange', () => beating && beat());
}

function hold(): void {
  listen();
  if (locked === page) return;
  const known = locks();
  if (!known && holders.size === 0) return;
  locked = page;
  if (!known) {
    beat();
    beating ??= setInterval(beat, BEAT_MS);
    return;
  }
  try {
    void known.request(LOCK_PREFIX + page, () => new Promise<void>(() => {})).catch(() => {});
  } catch {
    // The lock could not be asked for: other pages read it as free.
  }
}

/** The page is open, from now until it is gone. `holder` keeps something in it (none: only the lock, where there is one). */
export function holdPage(holder?: string): void {
  if (holder) holders.add(holder);
  hold();
}

/** Whether the page beats for `holder`, so that one with nothing left says so (`letPage`). */
export const beatsFor = (holder: string): boolean => beating !== null && holders.has(holder);
export function letPage(holder: string): void {
  holders.delete(holder);
  if (!beating || holders.size > 0) return;
  stopBeat();
  locked = null;
}

const beatsStill = (id: string): boolean => Date.now() - (Number(localStore()?.getItem(ALIVE_PREFIX + id)) || 0) <= KEPT_ALIVE_MS;

/** Those of `ids` still open; null when the browser cannot say (then none is known gone). */
export async function openPages(ids: readonly string[]): Promise<Set<string> | null> {
  const known = locks();
  if (!known) return new Set(ids.filter(beatsStill));
  const held = await known.query().catch(() => null);
  if (!held) return null;
  return new Set((held.held ?? []).flatMap((lock) => (lock.name?.startsWith(LOCK_PREFIX) ? [lock.name.slice(LOCK_PREFIX.length)] : [])));
}

/** Run `take` if the page `id` is gone; no other page runs its own for it at the same time. */
export async function ifPageGone(id: string, take: () => void): Promise<void> {
  const known = locks();
  if (!known) {
    if (!beatsStill(id)) take();
    return;
  }
  try {
    await known.request(LOCK_PREFIX + id, { ifAvailable: true }, (lock) => {
      if (lock) take();
    });
  } catch {
    // The browser cannot say: it stays for the next look.
  }
}

/** Another page's heartbeat that stopped (it is gone, or beats again once back) says nothing: it goes. */
export function dropStoppedBeats(storage: Storage): void {
  const stopped: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key?.startsWith(ALIVE_PREFIX) && key !== ALIVE_PREFIX + page && !beatsStill(key.slice(ALIVE_PREFIX.length))) stopped.push(key);
  }
  for (const key of stopped) storage.removeItem(key);
}

/** DOM tests: a new page (another id, its lock not taken yet, no heartbeat). */
export function newPageForTests(): void {
  if (beating) clearInterval(beating);
  beating = null;
  gone = false;
  page = newPageId();
  locked = null;
  holders.clear();
}
