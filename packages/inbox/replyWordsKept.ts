/**
 * Words this page holds for a thread that no draft holds (a conflict's, a save that did not land, words on their way
 * that must outlive the tab, another machine's thread), kept in this browser's localStorage too, so a tab the browser
 * ended (a phone short of memory, a crash) loses none: the thread opened again in a new page has them back, and its
 * conflict or "Not saved" line shows by itself (replyDraft.ts). One entry per page and thread, with the `updated_at` of
 * the draft the words were typed over. Written as they change, removed where the page lets them go.
 *
 * Several tabs of one origin share the storage: each page holds a Web Lock named for it for its life, and a page takes
 * back only the words of a page that is gone (its lock is free; the browser frees it when a tab closes, crashes or is
 * ended). Without Web Locks (plain http on a LAN, as a phone's page) a page keeping words writes a heartbeat instead,
 * every few seconds and as it hides or shows, and removes it as it goes for good: another page's words are taken back
 * only once its heartbeat is gone or older than KEPT_ALIVE_MS.
 *
 * Kept at most 14 days, at most 20 entries and 200 KB in all (the oldest go first, a Send's record before any words);
 * a full or blocked storage keeps nothing (the page still has the words). Words over MAX_CHARS keep only their entry here
 * (`long`), their text in IndexedDB (replyWordsLong.ts). The words are never logged.
 *
 * A Send given up with no answer (sendLanded.ts `late`) keeps its record here too, in its own slot (`keepLate`): a
 * reload before Send again still sends that reply under its keys, never a second one.
 */

import { dropLongWords, longWordsOf, putLongWords, sweepLongWords } from './replyWordsLong';

const PREFIX = 'plannotator-inbox-reply-kept:';
const LOCK_PREFIX = 'plannotator-inbox-reply-kept-page:';
/** No Web Locks: a page's heartbeat (when it last said it is open), and how often it beats while it keeps words. */
const ALIVE_PREFIX = 'plannotator-inbox-reply-kept-alive:';
const BEAT_MS = 5_000;
/** A page whose heartbeat is older than this (or gone) is gone: its words are free to take. */
export const KEPT_ALIVE_MS = 30_000;
/** The most entries kept, and their size in all (characters of key and value): the oldest go first. */
const MAX_ENTRIES = 20;
const MAX_TOTAL = 200_000;
/** Longer words are kept in IndexedDB, up to MAX_LONG (the page still holds longer ones). */
const MAX_CHARS = 100_000;
const MAX_LONG = 20_000_000;
/** Older entries are dropped as a page loads. */
export const KEPT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export type KeptKind = 'conflict' | 'failed' | 'remote';
export interface KeptWords {
  kind: KeptKind;
  words: string;
  /** The `updated_at` of the draft the words were typed over (null: none, or not known). */
  base: string | null;
}
interface Entry extends Omit<KeptWords, 'kind'> {
  kind: KeptKind | 'late';
  thread: string;
  page: string;
  at: number;
  /** The words are in IndexedDB, under this entry's key (`words` is empty). */
  long?: true;
  /** The gone page's entry these words were taken back from, still there until they are written here: this one stands for it. */
  from?: string;
  /** `late`: the Send's record, as sendLanded.ts writes it. */
  send?: unknown;
}

const newPageId = (): string => {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
};
/** This page's id: its entries' keys name it, and so does the lock it holds while it is open. */
let page = newPageId();
let locked: string | null = null;
let swept = false;

function store(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

type Locks = { request: (name: string, callback: () => Promise<void>) => Promise<unknown>; query: () => Promise<{ held?: { name?: string }[] }> };
const locks = (): Locks | null => {
  try {
    return ((typeof navigator !== 'undefined' && (navigator as unknown as { locks?: Locks }).locks) || null) ?? null;
  } catch {
    return null;
  }
};

let beating: ReturnType<typeof setInterval> | null = null;
/** The page went for good (`pagehide`, not into the back/forward cache): it beats no more. */
let gone = false;
let listening = false;

function beat(): void {
  const storage = store();
  if (!storage || gone) return;
  try {
    storage.setItem(ALIVE_PREFIX + page, String(Date.now()));
  } catch {
    // Full or blocked: nothing is kept here either.
  }
}

function stopBeat(storage: Storage): void {
  if (beating) clearInterval(beating);
  beating = null;
  remove(storage, ALIVE_PREFIX + page);
}

function listen(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  // Back from the back/forward cache: the lock is taken again (the browser may have let it go), the heartbeat goes on.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || locked !== page) return;
    gone = false;
    locked = null;
    holdPageLock();
  });
  // Gone for good (a reload, a closed tab): no longer open, so the next page takes these words back at once.
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    gone = true;
    const storage = store();
    if (storage) stopBeat(storage);
  });
  document.addEventListener('visibilitychange', () => beating && beat());
}

/**
 * Held until the page is gone (a promise that never settles): another page reading the locks knows it is open. Without
 * Web Locks the page beats while it keeps words.
 */
function holdPageLock(): void {
  listen();
  if (locked === page) return;
  locked = page;
  const known = locks();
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

function parse(key: string, raw: string | null): Entry | null {
  if (!raw || !key.startsWith(PREFIX)) return null;
  try {
    const kept = JSON.parse(raw) as Partial<Entry>;
    if (typeof kept.words !== 'string' || (kept.kind !== 'conflict' && kept.kind !== 'failed' && kept.kind !== 'remote' && kept.kind !== 'late')) return null;
    if (kept.base !== null && typeof kept.base !== 'string') return null;
    if (typeof kept.thread !== 'string' || typeof kept.page !== 'string' || typeof kept.at !== 'number') return null;
    if (kept.kind === 'late' && (typeof kept.send !== 'object' || kept.send === null)) return null;
    return { kind: kept.kind, words: kept.words, base: kept.base, thread: kept.thread, page: kept.page, at: kept.at, ...(kept.long ? { long: true as const } : {}), ...(typeof kept.from === 'string' ? { from: kept.from } : {}), ...(kept.kind === 'late' ? { send: kept.send } : {}) };
  } catch {
    return null;
  }
}

function entries(storage: Storage): { key: string; size: number; entry: Entry | null }[] {
  const list: { key: string; size: number; entry: Entry | null }[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const raw = storage.getItem(key);
    list.push({ key, size: key.length + (raw?.length ?? 0), entry: parse(key, raw) });
  }
  return list;
}

const remove = (storage: Storage, key: string) => {
  try {
    if (parse(key, storage.getItem(key))?.long) dropLongWords(key);
    storage.removeItem(key);
  } catch {
    // Blocked storage keeps nothing to remove.
  }
};

/** Entries that cannot be read or are older than 14 days go; then at most MAX_ENTRIES and MAX_TOTAL, the oldest first. */
function trim(storage: Storage): void {
  const now = Date.now();
  // Another page's heartbeat that stopped (it is gone, or beats again once back) says nothing: it goes.
  const stopped: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key?.startsWith(ALIVE_PREFIX) && key !== ALIVE_PREFIX + page && now - (Number(storage.getItem(key)) || 0) > KEPT_ALIVE_MS) stopped.push(key);
  }
  for (const key of stopped) remove(storage, key);
  const kept = entries(storage).filter(({ key, entry }) => {
    if (entry && now - entry.at <= KEPT_MAX_AGE_MS) return true;
    remove(storage, key);
    return false;
  });
  // A Send's record (`late`) goes before any words: it is a copy of what its page holds, while the words kept here may
  // be the only copy there is (a failed save's), so a long reply's record never pushes another thread's words out.
  kept.sort((a, b) => Number(b.entry!.kind === 'late') - Number(a.entry!.kind === 'late') || a.entry!.at - b.entry!.at);
  let total = kept.reduce((sum, { size }) => sum + size, 0);
  for (let count = kept.length; count > 0 && (count > MAX_ENTRIES || total > MAX_TOTAL); count -= 1) {
    const oldest = kept[kept.length - count]!;
    remove(storage, oldest.key);
    total -= oldest.size;
  }
}

function sweepOnce(storage: Storage): void {
  if (swept) return;
  swept = true;
  trim(storage);
  void sweepLongWords((key) => storage.getItem(key) !== null);
}

/** `remote`: a thread's words kept while its draft is not kept there, beside (never over) its other words. `late`: a Send's record. */
const keyOf = (threadId: string, slot: '' | ':remote' | ':late' = '') => `${PREFIX}${page}:${threadId}${slot}`;

/**
 * The newest words another page kept for the thread whose page is gone (null: none): its entry's key goes with it, for
 * `dropKept` once this page keeps them (`long`: once its copy is written). A page still open keeps its own. Throws when
 * the browser could not read long words: they stay for the next look.
 */
export async function keptWordsGone(threadId: string, remote?: boolean): Promise<(KeptWords & { key: string; long?: true }) | null> {
  // `remote` given: only the entries of that slot (a remote thread's page-only words sit beside its other words).
  const gone = await goneEntries(threadId, (entry) => entry.kind !== 'late' && (remote === undefined || (entry.kind === 'remote') === remote));
  for (const { key, entry } of gone) {
    const words = entry.long ? await longWordsOf(key) : entry.words;
    if (words === undefined) {
      dropKept(key); // its page ended before the words were written
      continue;
    }
    if (entry.from) dropKept(entry.from); // the entry these words were taken back from, left by a page that ended before it let it go
    return { kind: entry.kind as KeptKind, words, base: entry.base, key, ...(entry.long ? { long: true as const } : {}) };
  }
  return null;
}

/** The record of a Send given up (`keepLate`) that a page now gone kept for the thread, with its entry's key and when it was kept. */
export async function keptLateGone(threadId: string): Promise<{ key: string; send: unknown; at: number } | null> {
  const [gone] = await goneEntries(threadId, (entry) => entry.kind === 'late');
  return gone ? { key: gone.key, send: gone.entry.send, at: gone.entry.at } : null;
}

/** The entries of pages now gone for the thread, newest first. */
async function goneEntries(threadId: string, slotOf: (entry: Entry) => boolean): Promise<{ key: string; entry: Entry }[]> {
  const storage = store();
  if (!storage) return [];
  sweepOnce(storage);
  const theirs = entries(storage)
    .flatMap(({ key, entry }) => (entry && entry.thread === threadId && entry.page !== page && slotOf(entry) ? [{ key, entry }] : []))
    .sort((a, b) => b.entry.at - a.entry.at);
  if (theirs.length === 0) return [];
  const open = new Set<string>();
  const known = locks();
  if (known) {
    const held = await known.query().catch(() => null);
    // The locks could not be read: no page is known gone, so none is taken.
    if (!held) return [];
    for (const lock of held.held ?? []) if (lock.name?.startsWith(LOCK_PREFIX)) open.add(lock.name.slice(LOCK_PREFIX.length));
  } else {
    // No Web Locks: a page whose heartbeat is fresh is open.
    for (const { entry } of theirs) if (Date.now() - (Number(storage.getItem(ALIVE_PREFIX + entry.page)) || 0) <= KEPT_ALIVE_MS) open.add(entry.page);
  }
  return theirs.filter(({ entry }) => !open.has(entry.page));
}

/** By this page's entry: the gone page's one its words were taken back from, until that is let go. */
const takenFrom = new Map<string, string>();
/** This page takes a gone page's words back: its own entry names the one they came from until `letKeptGo`. */
export const takeKeptOver = (threadId: string, remote: boolean, key: string): void => void takenFrom.set(keyOf(threadId, remote ? ':remote' : ''), key);
/** This page's copy is written, or its words are saved, sent or discarded: the gone page's goes too. */
export function letKeptGo(threadId: string, remote = false): void {
  const mine = keyOf(threadId, remote ? ':remote' : '');
  const key = takenFrom.get(mine);
  if (key === undefined) return;
  takenFrom.delete(mine);
  dropKept(key);
}

/** Another page's entry, taken by this one (which keeps the words under its own). */
export function dropKept(key: string): void {
  const storage = store();
  if (storage) remove(storage, key);
}

/** Keep the thread's words (they replace what this page kept for it). */
export function keepWords(threadId: string, kept: KeptWords): void {
  const storage = store();
  if (!storage) return;
  const slot = kept.kind === 'remote' ? ':remote' : '';
  const long = kept.words.length > MAX_CHARS;
  if (kept.words.trim() === '' || kept.words.length > MAX_LONG) return forgetWords(threadId, slot);
  holdPageLock();
  sweepOnce(storage);
  try {
    const key = keyOf(threadId, slot);
    const from = takenFrom.get(key);
    const entry: Entry = { ...kept, ...(long ? { words: '', long } : {}), ...(from ? { from } : {}), thread: threadId, page, at: Date.now() };
    if (!long && parse(key, storage.getItem(key))?.long) dropLongWords(key);
    storage.setItem(key, JSON.stringify(entry));
    if (long) putLongWords(key, kept.words, () => remove(storage, key));
  } catch {
    // Full or blocked: the page still holds the words.
  }
  trim(storage);
}

/** Keep a Send's record for the thread (sendLanded.ts), its words with it: it replaces what this page kept for that Send. */
export function keepLate(threadId: string, words: string, send: object): void {
  const storage = store();
  if (!storage) return;
  if (words.length > MAX_CHARS) return forgetWords(threadId, ':late');
  holdPageLock();
  sweepOnce(storage);
  try {
    const entry: Entry = { kind: 'late', words, base: null, send, thread: threadId, page, at: Date.now() };
    storage.setItem(keyOf(threadId, ':late'), JSON.stringify(entry));
  } catch {
    // Full or blocked: the page still holds the record.
  }
  trim(storage);
}

export function forgetWords(threadId: string, slot: '' | ':remote' | ':late' = ''): void {
  const storage = store();
  if (!storage) return;
  remove(storage, keyOf(threadId, slot));
  if (slot !== ':late') letKeptGo(threadId, slot === ':remote');
  // Nothing of this page's kept any more: its heartbeat stops (the next words kept start it again).
  if (beating && !entries(storage).some(({ entry }) => entry?.page === page)) {
    stopBeat(storage);
    locked = null;
  }
}

/** DOM tests: a new page (another id, its lock not taken yet, no heartbeat, the sweep on load still to run). */
export function newKeptPageForTests(): void {
  if (beating) clearInterval(beating);
  beating = null;
  gone = false;
  page = newPageId();
  takenFrom.clear();
  locked = null;
  swept = false;
}
