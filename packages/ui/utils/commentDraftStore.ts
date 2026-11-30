/**
 * Where the words of a comment not sent yet wait (opt-in host store: `configurePlannotatorUI({ commentDraftStore })`).
 *
 * Two kinds of box keep unsent words: `CommentPopover` (a comment on words, on a picture region, on a code line, a
 * global comment...) under its `draftKey`, and a diagram part's comment card (`DiagramComposer`) under the part it is
 * on. Without a host store each keeps them in its own map in this window's memory, exactly as before. With one, both
 * go through the host's store and these maps are not used. `resetCommentDrafts()` forgets them all.
 *
 * The keys a host store sees carry no document text: `comment:<hash>` for a `CommentPopover` box and
 * `diagram:<hash>` for a diagram part's card, where `<hash>` is a 53-bit hash (base 36) of the box's own in-memory key,
 * then `.`, then that key's length (base 36). The in-memory key holds the selected words, a document's first
 * characters, a picture's address or a diagram part's label, so it is hashed; the same box on the same thing gets the
 * same key across mounts and reloads. A short key's text could be guessed by trying candidates: it is not encryption.
 */
import type { ImageAttachment } from '../types';
import { resetCommentDraftShelf } from './commentDraftShelf';

/** A comment's unsent words and the pictures or files attached to it. A diagram card's draft has no images. */
export interface StoredCommentDraft {
  text: string;
  images: ImageAttachment[];
}

/**
 * A host's store for every comment box's unsent words. Synchronous: it is read while a box opens. `get` answers
 * `undefined` when nothing waits under the key; `set` is called as the words change (only with words or images);
 * `delete` when they are sent, discarded, taken by Ask AI or emptied; `reset` by `resetCommentDrafts()`.
 */
export interface CommentDraftStore {
  get(key: string): StoredCommentDraft | undefined;
  set(key: string, draft: StoredCommentDraft): void;
  delete(key: string): void;
  reset(): void;
}

let hostStore: CommentDraftStore | null = null;

/** Install (or with null remove) the host's store. Default: none, the in-memory maps as before. */
export function setCommentDraftStore(store: CommentDraftStore | null): void {
  hostStore = store;
}

/** cyrb53: a fast 53-bit string hash. Not a security hash. */
function hash53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The key a host store sees for a box's in-memory key (see the file's header). */
export function commentDraftHostKey(kind: 'comment' | 'diagram', key: string): string {
  return `${kind}:${hash53(key)}.${key.length.toString(36)}`;
}

// Counts `resetCommentDrafts()` calls. A box remembers the count it opened under (`commentDraftEpoch()`) and passes it
// to `set`, so a box left open across a reset never writes the last person's words back. Never changes unless a host
// resets.
let epoch = 0;

/** The current reset count, for a box to remember as it opens. */
export function commentDraftEpoch(): number {
  return epoch;
}

/** The drafts of one kind of box: its in-memory map, or the host's store when one is installed. */
interface DraftBin<T> {
  get(key: string): T | undefined;
  has(key: string): boolean;
  /** `openedAt`: the box's `commentDraftEpoch()` as it opened; a write from before a reset is dropped. */
  set(key: string, value: T, openedAt?: number): void;
  delete(key: string): void;
}

const popoverMemory = new Map<string, StoredCommentDraft>();
const diagramMemory = new Map<string, string>();

/** `CommentPopover`'s drafts, by `draftKey`. */
export const commentBoxDrafts: DraftBin<StoredCommentDraft> = {
  get: (key) => (hostStore ? hostStore.get(commentDraftHostKey('comment', key)) : popoverMemory.get(key)),
  has: (key) => (hostStore ? hostStore.get(commentDraftHostKey('comment', key)) !== undefined : popoverMemory.has(key)),
  set: (key, value, openedAt) => {
    if (openedAt !== undefined && openedAt !== epoch) return;
    if (hostStore) hostStore.set(commentDraftHostKey('comment', key), value);
    else popoverMemory.set(key, value);
  },
  delete: (key) => {
    if (hostStore) hostStore.delete(commentDraftHostKey('comment', key));
    else popoverMemory.delete(key);
  },
};

/** A diagram part's comment card's drafts (words only), by the card's key. */
export const diagramCardDrafts: DraftBin<string> = {
  get: (key) => (hostStore ? hostStore.get(commentDraftHostKey('diagram', key))?.text : diagramMemory.get(key)),
  has: (key) => (hostStore ? hostStore.get(commentDraftHostKey('diagram', key)) !== undefined : diagramMemory.has(key)),
  set: (key, value, openedAt) => {
    if (openedAt !== undefined && openedAt !== epoch) return;
    if (hostStore) hostStore.set(commentDraftHostKey('diagram', key), { text: value, images: [] });
    else diagramMemory.set(key, value);
  },
  delete: (key) => {
    if (hostStore) hostStore.delete(commentDraftHostKey('diagram', key));
    else diagramMemory.delete(key);
  },
};

/**
 * Forget every unsent comment: the words (and pictures) of every comment box, every picture region's and diagram
 * part's draft, and what each visible draft mark was on (`utils/commentDraftShelf`). With a host store installed, its
 * `reset()` is called too. For a host that ends one
 * person's session and starts another's in the same window. A box open at the time keeps what it shows but never
 * writes it back. A mounted Viewer's "Draft" marks go when it mounts again (a new document, a new session's view).
 */
export function resetCommentDrafts(): void {
  epoch += 1;
  popoverMemory.clear();
  diagramMemory.clear();
  resetCommentDraftShelf();
  hostStore?.reset();
}
