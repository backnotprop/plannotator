/**
 * The controller's engines when a host passes none (`ReplyComposerHostSeams.engines`). Neither keeps, reads or sends
 * anything: no storage, no request.
 *
 * - `NO_DRAFTS`: each box gets a scope with no mentions and a page whose draft is never there. A claim resolves null
 *   (so no draft is cleared after a Send), save, flush, sent and release do nothing, and Discard only clears the box
 *   (the controller's own part of it).
 * - `NO_FILES`: no files. The controller then draws no + menu; a file dragged over the box is refused (no overlay, and
 *   the browser never opens it in the page), a paste is never taken as files, and a long paste stays words (no tile).
 */
import type { DragEvent } from 'react';
import type { InboxReplyMention } from '@plannotator/core/inbox-types';
import type { ReplyDraftEngine, ReplyDraftHook, ReplyDraftPage, ReplyFileDrop, ReplyFilesEngine, ReplyFilesHook, ReplyMentionsScope } from './types';

const NOTHING = () => {};
const NO_MENTIONS: readonly InboxReplyMention[] = Object.freeze([]);

const NO_SCOPE: ReplyMentionsScope = Object.freeze({ mentionsFor: () => NO_MENTIONS });

const NO_DRAFT: ReplyDraftHook = Object.freeze({
  loadedFor: null,
  draft: null,
  conflict: null,
  tooLong: false,
  failed: false,
  save: NOTHING,
  flush: NOTHING,
  discard: NOTHING,
  claim: async () => null,
  release: NOTHING,
  sent: NOTHING,
  boxTook: NOTHING,
  keepMine: NOTHING,
  takeTheirs: () => null,
  reload: async () => undefined,
});

const NO_PAGE: ReplyDraftPage = Object.freeze({
  useReplyDraft: () => NO_DRAFT,
  landInReplyDraft: async () => {},
  replyDraftUnsaved: () => false,
});

/** No drafts and no mentions kept: see the note above. */
export const NO_DRAFTS: ReplyDraftEngine = Object.freeze({ create: () => ({ mentions: NO_SCOPE, page: NO_PAGE }) });

const NO_FILE_LIST = Object.freeze([]);

const NO_FILES_HOOK: ReplyFilesHook = Object.freeze({
  files: NO_FILE_LIST,
  uploaded: NO_FILE_LIST,
  uploading: false,
  add: () => [],
  remove: NOTHING,
  forget: NOTHING,
  reset: NOTHING,
  detach: () => [],
  current: () => NO_FILE_LIST,
  paste: () => false,
  putBack: () => false,
  draftFiles: () => [],
  restoreDraft: NOTHING,
  follow: NOTHING,
});

/** A file dragged over the box or dropped on it (not words being moved). */
const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

/**
 * Over the box a dragged file shows it cannot go there, and a dropped one is refused: the browser never opens the
 * file in the page in place of the box (the words would be lost with it). Dragged words are left to the field.
 * Refused from the drag's first event on (dragenter too), so the drag stays the box's and its dragover and drop reach
 * it. An image dragged from another page carries `Files` beside its address (`text/uri-list`, `text/html`): it is
 * refused as a file, and the page does not go to the image.
 */
const refuseFile = (event: DragEvent) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
};

const NO_DROP: ReplyFileDrop = Object.freeze({
  over: false,
  handlers: Object.freeze({ onDragOver: refuseFile, onDragEnter: refuseFile, onDragLeave: NOTHING, onDrop: refuseFile }),
});

/** No files: see the note above. `attach: false` tells the controller so, whichever copy of this module a host has. */
export const NO_FILES: ReplyFilesEngine = Object.freeze({ attach: false, useFiles: () => NO_FILES_HOOK, useDrop: () => NO_DROP });
