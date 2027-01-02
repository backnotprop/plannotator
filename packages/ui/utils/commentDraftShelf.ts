/**
 * Where visible comment drafts wait between mounts (opt-in: `configurePlannotatorUI({ visibleCommentDrafts })`).
 *
 * The words of a comment not sent live in CommentPopover's draft store, keyed by `draftKey`; that store already
 * outlives a popover. This shelf keeps what each one is on (the selection's stored positions and quote), per
 * document scope, so a Viewer that mounts again (another thread and back, a file closed and opened, a step to the
 * next file) paints every waiting draft as a draft mark with its "Draft" badge. An entry whose words no longer wait
 * (sent, binned, taken by a host) is dropped as the shelf is read. Kept in this window's memory, like the draft
 * store: a reload starts clean, unless the host keeps them over it (`keptCommentDrafts` in commentDraftStore).
 */
import type { SheetAnchor, SheetPlace } from '@plannotator/core/sheet-anchor';
import type { InboxVideoMark } from '@plannotator/core/inbox-types';
import type { AnnotationTextMeta } from '../types';
import type { NaturalBox } from '../components/imageZoom';

export interface ShelvedCommentDraft {
  /** The composer's own `draftKey` (the hook's; a host prefixes it with its scope for the draft store). */
  draftKey: string;
  /** web-highlighter positions, as stored (without a host's `belowTitle` slot). */
  startMeta: AnnotationTextMeta;
  endMeta: AnnotationTextMeta;
  /** The selected words. */
  text: string;
}

/** What closed comment boxes were on, by document scope and `draftKey`. */
function draftShelf<T extends { draftKey: string }>() {
  const shelves = new Map<string, Map<string, T>>();
  return {
    /** Remember what a draft is on, for the document `scope` (the last word for its `draftKey` wins). */
    put(scope: string, draft: T): void {
      let shelf = shelves.get(scope);
      if (!shelf) {
        shelf = new Map();
        shelves.set(scope, shelf);
      }
      shelf.delete(draft.draftKey);
      shelf.set(draft.draftKey, draft);
    },
    /** The drafts waiting in `scope`, oldest first; an entry whose words no longer wait (`waits` false) is dropped. */
    list(scope: string, waits: (draftKey: string) => boolean): T[] {
      const shelf = shelves.get(scope);
      if (!shelf) return [];
      const kept: T[] = [];
      for (const [key, draft] of [...shelf]) {
        if (waits(key)) kept.push(draft);
        else shelf.delete(key);
      }
      if (shelf.size === 0) shelves.delete(scope);
      return kept;
    },
    /** A document's drafts are another's from now on. Two on the same words stand where the older one did (`older`: those moved). */
    move(from: string, to: string, older: boolean): void {
      for (const draft of shelves.get(from)?.values() ?? []) if (older || !shelves.get(to)?.has(draft.draftKey)) this.put(to, draft);
      shelves.delete(from);
    },
    /** What the scopes `mine` takes hold, for a host to keep over a reload. */
    kept: (mine: (scope: string) => boolean): [string, T[]][] =>
      [...shelves].filter(([scope]) => mine(scope)).map(([scope, shelf]) => [scope, [...shelf.values()]]),
    clear: (): void => shelves.clear(),
  };
}

const textDrafts = draftShelf<ShelvedCommentDraft>();
export const shelveCommentDraft = textDrafts.put;
export const shelvedCommentDrafts = textDrafts.list;
export const moveShelf = (from: string, to: string, older: boolean): void => textDrafts.move(from, to, older);
export const keptShelves = textDrafts.kept;

/** A spreadsheet comment's box, closed with words in it (`components/sheet/SheetViewer.tsx`): the cells it was on. */
export interface ShelvedSheetDraft {
  draftKey: string;
  anchor: SheetAnchor;
  originalText: string;
  place: SheetPlace;
}
export const sheetDrafts = draftShelf<ShelvedSheetDraft>();

/** Where a comment box of the media viewer stands: a spot or an area of a picture, a moment or a stretch of a film. */
export type MediaBoxPlace = ({ box: NaturalBox } | { time: number; end: number | null; mark: InboxVideoMark | null }) & {
  /** `LightboxImage.version` it was opened on. */
  version?: string;
};

/** By the box's scope in the draft store: a viewer closed, or reloaded, with a box open brings it back there. */
const places = new Map<string, MediaBoxPlace>();
export const mediaBoxPlace = (scope: string): MediaBoxPlace | undefined => places.get(scope);
export function keepMediaBoxPlace(scope: string, place: MediaBoxPlace | null): void {
  if (place) places.set(scope, place);
  else places.delete(scope);
}
export const keptMediaBoxPlaces = (mine: (scope: string) => boolean): [string, MediaBoxPlace][] => [...places].filter(([scope]) => mine(scope));

/** For tests: forget every shelved draft. */
export function resetCommentDraftShelf(): void {
  textDrafts.clear();
  sheetDrafts.clear();
  places.clear();
}
