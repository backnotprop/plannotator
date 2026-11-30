/**
 * Where the words of a comment not sent yet wait.
 *
 * Two kinds of box keep unsent words: `CommentPopover` (a comment on words, on a picture region, on a code line, a
 * global comment...) under its `draftKey`, and a diagram part's comment card (`DiagramComposer`) under the part it is
 * on. Each keeps them in its own map in this window's memory. `resetCommentDrafts()` forgets them all.
 */
import type { ImageAttachment } from '../types';
import { resetCommentDraftShelf } from './commentDraftShelf';

/** A comment's unsent words and the pictures or files attached to it. A diagram card's draft has no images. */
export interface StoredCommentDraft {
  text: string;
  images: ImageAttachment[];
}

// Counts `resetCommentDrafts()` calls. A box remembers the count it opened under (`commentDraftEpoch()`) and passes it
// to `set`, so a box left open across a reset never writes the last person's words back. Never changes unless a host
// resets.
let epoch = 0;

/** The current reset count, for a box to remember as it opens. */
export function commentDraftEpoch(): number {
  return epoch;
}

/** The drafts of one kind of box. */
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
  get: (key) => popoverMemory.get(key),
  has: (key) => popoverMemory.has(key),
  set: (key, value, openedAt) => {
    if (openedAt !== undefined && openedAt !== epoch) return;
    popoverMemory.set(key, value);
  },
  delete: (key) => {
    popoverMemory.delete(key);
  },
};

/** A diagram part's comment card's drafts (words only), by the card's key. */
export const diagramCardDrafts: DraftBin<string> = {
  get: (key) => diagramMemory.get(key),
  has: (key) => diagramMemory.has(key),
  set: (key, value, openedAt) => {
    if (openedAt !== undefined && openedAt !== epoch) return;
    diagramMemory.set(key, value);
  },
  delete: (key) => {
    diagramMemory.delete(key);
  },
};

/**
 * Forget every unsent comment: the words (and pictures) of every comment box, every picture region's and diagram
 * part's draft, and what each visible draft mark was on (`utils/commentDraftShelf`). For a host that ends one
 * person's session and starts another's in the same window. A box open at the time keeps what it shows but never
 * writes it back. A mounted Viewer's "Draft" marks go when it mounts again (a new document, a new session's view).
 */
export function resetCommentDrafts(): void {
  epoch += 1;
  popoverMemory.clear();
  diagramMemory.clear();
  resetCommentDraftShelf();
}
