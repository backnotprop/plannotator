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
import { keepMediaBoxPlace, keptMediaBoxPlaces, keptShelves, moveShelf, resetCommentDraftShelf, shelveCommentDraft, type MediaBoxPlace, type ShelvedCommentDraft } from './commentDraftShelf';

/** A comment's unsent words and the pictures or files attached to it. A diagram card's draft has no images. */
export interface StoredCommentDraft {
  text: string;
  images: ImageAttachment[];
  mark?: DraftMark;
}

/** Which writing the words are, so copies of them are known apart from words that only read the same: `ids` in it, and `over`, those its box opened with before they were changed. */
export interface DraftMark {
  ids: readonly string[];
  over: readonly string[];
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

// A host store that throws (a full local storage, a private window that refuses writes) must never break a box: the
// first throw is warned about once, and that key's words stay in this window's memory until the next reset.
const fellBack = new Set<string>();
let warned = false;
function hostFailed(hostKey: string, error: unknown): void {
  fellBack.add(hostKey);
  if (warned) return;
  warned = true;
  console.warn('[plannotator] the host comment draft store failed; unsent words stay in this window', error);
}

/** One kind of box's drafts, by its own key: `toHost`/`fromHost` turn a value into the host store's shape and back. */
function draftBin<T>(kind: 'comment' | 'diagram', memory: Map<string, T>, toHost: (value: T) => StoredCommentDraft,
  fromHost: (draft: StoredCommentDraft | undefined) => T | undefined): DraftBin<T> {
  const host = (key: string): { store: CommentDraftStore; key: string } | null => {
    if (!hostStore) return null;
    const hostKey = commentDraftHostKey(kind, key);
    return fellBack.has(hostKey) ? null : { store: hostStore, key: hostKey };
  };
  const get = (key: string): T | undefined => {
    const h = host(key);
    if (!h) return memory.get(key);
    try {
      return fromHost(h.store.get(h.key));
    } catch (error) {
      hostFailed(h.key, error);
      return memory.get(key);
    }
  };
  return {
    get,
    has: (key) => get(key) !== undefined,
    set: (key, value, openedAt) => {
      if (openedAt !== undefined && openedAt !== epoch) return;
      const h = host(key);
      if (h) {
        try {
          h.store.set(h.key, toHost(value));
          return;
        } catch (error) {
          hostFailed(h.key, error);
        }
      }
      memory.set(key, value);
    },
    delete: (key) => {
      memory.delete(key);
      const h = host(key);
      if (!h) return;
      try {
        h.store.delete(h.key);
      } catch (error) {
        hostFailed(h.key, error);
      }
    },
  };
}

const popoverMemory = new Map<string, StoredCommentDraft>();
const diagramMemory = new Map<string, string>();

/** `CommentPopover`'s drafts, by `draftKey`. */
export const commentBoxDrafts: DraftBin<StoredCommentDraft> = draftBin('comment', popoverMemory, (draft) => draft, (draft) => draft);

/** The words without blank lines before them or space after: a line's own indent counts. */
const plain = (text: string): string => text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
/** Whether `all` has the whole of `part` in one unbroken run of paragraphs. */
const hasWords = (all: string, part: string): boolean => `\n\n${plain(all)}\n\n`.includes(`\n\n${plain(part)}\n\n`);

/** The words of two boxes in one, an empty line between; one whose words are all in the other is not repeated. */
export const joinWords = (first: string, then: string): string =>
  then.trim() === '' || (first.trim() !== '' && hasWords(first, then)) ? first : first.trim() === '' || hasWords(then, first) ? then : `${first}\n\n${then}`;

const newId = (): string => {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
};
/** One box's writing, at its `change`: only that box makes the next one, from this one's words. */
const idOf = (writing: string, change: number): string => `${writing}.${change}`;
export const readDraftId = (id: string): { writing: string; change: number } => {
  const at = id.lastIndexOf('.');
  return { writing: id.slice(0, at), change: Number(id.slice(at + 1)) };
};
const newDraftMark = (): DraftMark => ({ ids: [idOf(newId(), 0)], over: [] });
const both = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];
const MOST_OVER = 100;

const sameWords = (a: StoredCommentDraft, b: StoredCommentDraft): boolean =>
  a.text === b.text && a.images.length === b.images.length && a.images.every((one, i) => one.path === b.images[i]!.path);

/** What a box writes from what it `opened` with: the mark of its words as they are now. An id never stands for two texts. */
export function draftWriting(opened: StoredCommentDraft): (now: StoredCommentDraft) => DraftMark {
  const writing = newId();
  const from = opened.mark ?? { ids: [], over: [] };
  let last = opened;
  let change = 0;
  return (now) => {
    if (!sameWords(last, now)) {
      last = now;
      change += 1;
    }
    return opened.mark && sameWords(opened, now) ? from : { ids: [idOf(writing, change)], over: both(from.over, from.ids).slice(-MOST_OVER) };
  };
}

/** Whether `one` was written in a box that showed all of `other`, just as those words are: the person changed them there. */
const isOver = (one: DraftMark | undefined, other: DraftMark | undefined): boolean => {
  if (!one || !other || other.ids.length === 0) return false;
  const had = [...one.ids, ...one.over].map(readDraftId);
  return other.ids.map(readDraftId).every((id) => had.some((own) => own.writing === id.writing && own.change >= id.change));
};

/** Words a host keeps itself and sends (no ids): shown in a box, never joined with others there, or they would be sent twice. */
export const KEPT_BY_HOST: DraftMark = { ids: [], over: [] };
export const isKeptByHost = (draft: Pick<StoredCommentDraft, 'mark'>): boolean => draft.mark?.ids.length === 0;

/** Two drafts of one box in one: the later writing of the two when one was made from the other, else the words of both. */
export function joinDrafts(first: StoredCommentDraft | undefined, then: StoredCommentDraft | undefined): StoredCommentDraft {
  if (!first || !then) return first ?? then ?? { text: '', images: [] };
  if (isKeptByHost(then) || isOver(first.mark, then.mark)) return first;
  if (isKeptByHost(first) || isOver(then.mark, first.mark)) return then;
  const marks = first.mark || then.mark ? [first.mark ?? newDraftMark(), then.mark ?? newDraftMark()] : null;
  return {
    text: joinWords(first.text, then.text),
    images: [...first.images, ...then.images.filter((one) => !first.images.some((own) => own.path === one.path))],
    ...(marks ? { mark: { ids: both(marks[0]!.ids, marks[1]!.ids), over: both(marks[0]!.over, marks[1]!.over) } } : {}),
  };
}

/** Whether `sent` has every word and picture of `kept`. */
export const hasDraft = (sent: StoredCommentDraft, kept: StoredCommentDraft): boolean =>
  (kept.text.trim() === '' ? kept.images.length > 0 : hasWords(sent.text, kept.text)) && kept.images.every((one) => sent.images.some((own) => own.path === one.path));

const boxes = new WeakMap<HTMLTextAreaElement, { key: string; mark: DraftMark }>();
/** The `draftKey` of the comment box `area` is in, and the mark of the words in it. */
export const commentBoxOf = (area: HTMLTextAreaElement): { key: string; mark: DraftMark } | undefined => boxes.get(area);
export function noteCommentBox(area: HTMLTextAreaElement, key: string | undefined, mark: DraftMark): void {
  if (key === undefined) boxes.delete(area);
  else boxes.set(area, { key, mark });
}

const returning = new WeakMap<object, DraftMark>();
/** A comment (or a view's request) that a host puts back carries its draft's mark into the box. */
export function withDraftMark<T extends object>(comment: T, mark: DraftMark | undefined): T {
  if (mark) returning.set(comment, mark);
  return comment;
}
export const returningMark = (comment: object): DraftMark | undefined => returning.get(comment);

const arriving = new WeakSet<DraftMark>();
const quietBoxes = new Set<string>();
/** The mark of words put back while the person is on something else: the next box opened with it takes no focus and scrolls nothing. */
export function arrivingMark(mark: DraftMark | undefined): DraftMark {
  const own = { ...(mark ?? newDraftMark()) };
  arriving.add(own);
  return own;
}
export const isArriving = (mark: DraftMark | undefined): boolean => mark !== undefined && arriving.has(mark);
/** Whether the `key` box is opening for such words; `openedBox` once it has. */
export const opensQuietly = (key: string | undefined): boolean => key !== undefined && quietBoxes.has(key);
export const openedBox = (key: string | undefined): void => void (key !== undefined && quietBoxes.delete(key));

let keeping = false;
/** Run `take`, which presses a box's own Comment to read its words, not to send them: nothing is spent. */
export function withoutSpending(take: () => void): void {
  const before = keeping;
  keeping = true;
  try {
    take();
  } finally {
    keeping = before;
  }
}

const spentListeners = new Set<(mark: DraftMark) => void>();
/** Be told which words a box sent or threw away, for a host that keeps copies of its own. Returns the unsubscribe. */
export function onCommentDraftSpent(listener: (mark: DraftMark) => void): () => void {
  spentListeners.add(listener);
  return () => { spentListeners.delete(listener); };
}

/** The `key` box is done with its words: its draft goes, and a host's copies of it (`mark`). */
export function spendCommentDraft(key: string, mark: DraftMark): void {
  commentBoxDrafts.delete(key);
  if (!keeping) for (const listener of [...spentListeners]) listener(mark);
}

/** Forget the drafts in this window's memory whose mark is `gone`. */
export function dropCommentDrafts(gone: (mark: DraftMark | undefined) => boolean): void {
  for (const [key, draft] of [...popoverMemory]) if (gone(draft.mark)) popoverMemory.delete(key);
}

/** Words put back in a box, after any waiting there. */
export function joinCommentBoxDraft(key: string, draft: StoredCommentDraft): void {
  // Once: put back again later, the same words open as any others.
  if (draft.mark && arriving.delete(draft.mark)) quietBoxes.add(key);
  else quietBoxes.delete(key);
  if (draft.text.trim() === '' && draft.images.length === 0) return;
  commentBoxDrafts.set(key, joinDrafts(commentBoxDrafts.get(key), draft));
}

/** The words waiting in one box wait in another, after any there. */
export function moveCommentBoxDraft(from: string, to: string): void {
  const draft = commentBoxDrafts.get(from);
  if (!draft || from === to) return;
  commentBoxDrafts.set(to, joinDrafts(commentBoxDrafts.get(to), draft));
  commentBoxDrafts.delete(from);
}

/** As `moveCommentBoxDraft`, for every box in this window's memory whose key is one of `from`. */
export function moveCommentBoxDrafts(from: (key: string) => boolean, to: string): void {
  for (const key of [...popoverMemory.keys()]) if (from(key)) moveCommentBoxDraft(key, to);
}

/** A diagram part's comment card's drafts (words only), by the card's key. */
export const diagramCardDrafts: DraftBin<string> = draftBin('diagram', diagramMemory, (text) => ({ text, images: [] }), (draft) => draft?.text);

/** Unsent words in this window's memory, and what each visible draft is on: what a host keeps over a reload. */
export interface KeptCommentDrafts {
  boxes: [string, StoredCommentDraft][];
  marks: [string, ShelvedCommentDraft[]][];
  /** The media viewer's boxes still open: their words are in `boxes`, under a key that starts with this one. */
  places?: [string, MediaBoxPlace][];
}

/** The media viewer's drafts: `<kind>:<scope>` (`LightboxImage.draftScope`). */
const MEDIA = ['image-region:', 'film-comment:'];

/** Those of the documents whose `draftScope` starts with `scope`. */
export const keptCommentDrafts = (scope: string): KeptCommentDrafts => ({
  boxes: [...popoverMemory].filter(([key]) => key.startsWith(`plan:${scope}`) || key.startsWith(`html:${scope}`) || key.startsWith('code-file:') || MEDIA.some((kind) => key.startsWith(kind + scope))),
  marks: keptShelves((one) => one.startsWith(scope)),
  places: keptMediaBoxPlaces((one) => MEDIA.some((kind) => one.startsWith(kind + scope))),
});

const DOCUMENT = ['plan:', 'html:'];
/** Whether unsent words wait in this window's memory on the document `draftScope`. */
export const draftsWaitOn = (scope: string): boolean => [...popoverMemory.keys()].some((key) => DOCUMENT.some((kind) => key.startsWith(`${kind}${scope}:`)));

/** The unsent words of a document, and what they are on, are another's from now on (another version of it). A box with words in both has both, the older first (`older`: those moved). */
export function moveCommentDrafts(from: string, to: string, older: boolean): void {
  for (const [key, draft] of [...popoverMemory]) {
    const kind = DOCUMENT.find((one) => key.startsWith(`${one}${from}:`));
    if (!kind) continue;
    popoverMemory.delete(key);
    const box = `${kind}${to}${key.slice(kind.length + from.length)}`;
    const there = popoverMemory.get(box);
    popoverMemory.set(box, older ? joinDrafts(draft, there) : joinDrafts(there, draft));
  }
  moveShelf(from, to, older);
}

/** Put them back as the window loads, before a document mounts. */
export function putBackCommentDrafts({ boxes, marks, places = [] }: KeptCommentDrafts): void {
  for (const [key, draft] of boxes) popoverMemory.set(key, draft);
  for (const [scope, drafts] of marks) for (const draft of drafts) shelveCommentDraft(scope, draft);
  for (const [scope, place] of places) keepMediaBoxPlace(scope, place);
}

// The comment boxes whose words were sent, by `draftKey`, with the reset count then: a save that fails after a reset
// (`restoreCommentDraft`) must not put the last person's words back.
const sentAt = new Map<string, number>();

/** A box sent its words (`CommentPopover`'s Comment): remember when, for `mayRestoreCommentDraft`. */
export function noteCommentDraftSent(key: string): void {
  sentAt.set(key, epoch);
}

/** Whether words sent from the `key` box may come back as its draft: not once a reset came after they were sent. */
export function mayRestoreCommentDraft(key: string, openedAt?: number): boolean {
  const at = sentAt.get(key);
  sentAt.delete(key);
  if (openedAt !== undefined && openedAt !== epoch) return false;
  return at === undefined || at === epoch;
}

const resetListeners = new Set<() => void>();

/**
 * Be told of `resetCommentDrafts()`: an open box clears its words, a mounted Viewer drops its "Draft" marks, a
 * pending host write is cancelled. Returns the unsubscribe.
 */
export function onCommentDraftsReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => { resetListeners.delete(listener); };
}

/**
 * Forget every unsent comment, for a host that ends one person's session and starts another's in the same window:
 * every comment box's words and pictures (in memory, or through the host store's `reset()`), every picture region's
 * and diagram part's draft (a diagram part's card, a native diagram's comment and question editors), and what each
 * visible draft mark was on (`utils/commentDraftShelf`). A box open at the time empties and saves what is typed next as
 * the new session's; a mounted Viewer drops its "Draft" marks and badges; a host-kept global draft's pending write
 * (`CommentDraftHostContext`) is cancelled, and a save that fails afterwards (`restoreCommentDraft`) puts nothing
 * back. What a host keeps itself (its `CommentDraftHostContext` store) is the host's to clear.
 */
export function resetCommentDrafts(): void {
  epoch += 1;
  popoverMemory.clear();
  diagramMemory.clear();
  fellBack.clear();
  resetCommentDraftShelf();
  if (hostStore) {
    try {
      hostStore.reset();
    } catch (error) {
      console.warn('[plannotator] the host comment draft store failed to reset', error);
    }
  }
  for (const listener of [...resetListeners]) listener();
}
