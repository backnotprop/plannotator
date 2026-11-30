/**
 * The controller's engines when a host passes none (`ReplyComposerHostSeams.engines`). Neither keeps, reads or sends
 * anything: no storage, no request.
 *
 * - `NO_DRAFTS`: each box gets a scope with no mentions and a page whose draft is never there. A claim resolves null
 *   (so no draft is cleared after a Send), save, flush, sent and release do nothing, and Discard only clears the box
 *   (the controller's own part of it).
 * - `NO_FILES`: no files. The controller then draws no + menu; the drop does nothing (no overlay), a paste is never
 *   taken as files, and a long paste stays words (no tile).
 */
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

const NO_DROP: ReplyFileDrop = Object.freeze({
  over: false,
  handlers: Object.freeze({ onDragOver: NOTHING, onDragEnter: NOTHING, onDragLeave: NOTHING, onDrop: NOTHING }),
});

/** No files: see the note above. */
export const NO_FILES: ReplyFilesEngine = Object.freeze({ useFiles: () => NO_FILES_HOOK, useDrop: () => NO_DROP });
