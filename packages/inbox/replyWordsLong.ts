/**
 * The text of replies too long for localStorage (replyWordsKept.ts keeps their entry, `long`, and this their words), in
 * this browser's IndexedDB under the entry's key. A reply longer than a draft holds lives only in its box, so without
 * this a tab that ends loses it. Written at most every LONG_SAVE_MS while the person types, and as the page goes.
 */
export interface LongWordsStore {
  get(key: string): Promise<string | undefined>;
  put(key: string, words: string): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

const DB = 'plannotator-inbox-reply-long';
const WORDS = 'words';
export const LONG_SAVE_MS = 500;

let opened: Promise<IDBDatabase> | null = null;
function database(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((done, fail) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(WORDS);
    request.onsuccess = () => {
      // Closed by the browser (its storage cleared or lost): opened again by the next call.
      request.result.onclose = () => (opened = null);
      done(request.result);
    };
    request.onerror = () => fail(request.error);
  });
  // Not opened (blocked storage): tried again by the next call.
  opened.catch(() => (opened = null));
  return opened;
}
/** Once more on a fresh connection when the first try fails: a browser can drop a connection without a word. */
const run = <T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
  once(mode, ask).catch(() => {
    opened = null;
    return once(mode, ask);
  });
async function once<T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const tx = (await database()).transaction(WORDS, mode);
  const request = ask(tx.objectStore(WORDS));
  return new Promise<T>((done, fail) => {
    tx.oncomplete = () => done(request.result);
    tx.onerror = tx.onabort = () => fail(tx.error);
  });
}
const browserStore: LongWordsStore = {
  get: (key) => run<string | undefined>('readonly', (store) => store.get(key)),
  put: (key, words) => run('readwrite', (store) => store.put(words, key)).then(() => {}),
  delete: (key) => run('readwrite', (store) => store.delete(key)),
  keys: () => run('readonly', (store) => store.getAllKeys()).then((keys) => keys.map(String)),
};
let store = browserStore;

/** Words waiting to be written, and what to do when they cannot be. */
const waiting = new Map<string, { words: string; failed: () => void }>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** Writes what waits; whether all of it was written. */
async function write(): Promise<boolean> {
  if (timer) clearTimeout(timer);
  timer = null;
  const puts = [...waiting].map(([key, { words, failed }]) => store.put(key, words).then(() => true, () => (failed(), false)));
  waiting.clear();
  return (await Promise.all(puts)).every(Boolean);
}
/** Writes what waits now, and answers once it is written (false: some could not be). */
export const longWordsWritten = write;
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => void write());

export function putLongWords(key: string, words: string, failed: () => void): void {
  waiting.set(key, { words, failed });
  timer ??= setTimeout(() => void write(), LONG_SAVE_MS);
}
/** The words, undefined when there are none under the key; it throws when they could not be read (tried twice). */
export const longWordsOf = (key: string): Promise<string | undefined> => store.get(key).catch(() => store.get(key));
export function dropLongWords(key: string): void {
  waiting.delete(key);
  void store.delete(key).catch(() => {});
}
/** Text whose entry is gone (its page ended between the two removals) goes. */
export async function sweepLongWords(hasEntry: (key: string) => boolean): Promise<void> {
  for (const key of await store.keys().catch(() => [])) if (!hasEntry(key)) dropLongWords(key);
}

/** DOM tests (happy-dom has no IndexedDB): a store of the test's, or none for the browser's. */
export function setLongWordsStoreForTests(next: LongWordsStore | null): void {
  store = next ?? browserStore;
}
