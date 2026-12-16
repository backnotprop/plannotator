/**
 * A host that keeps its own draft page, mentions, the draft and files hooks' options and its whole Send flow: the
 * Inbox's thread pane (Thread.tsx). It hands them to the controller (useReplyComposer.tsx) instead of a store and an
 * uploader, so the box runs on the controller's words store, draft hook, files hook, key handler and guards while what
 * the Inbox does around them stays its own, unchanged:
 *
 * - The draft hook takes `draft` (another window's changes: `onWords`, `onFiles`, `ownedBox`, `onOffer`, and which
 *   threads keep drafts) on the host's `page`; the files hook takes `files` (its announcements, its uploader, what an
 *   unmount does with uploads). The host reads both back on the handle (`handle.wired`).
 * - `host.send` is the host's own Send, called once per press, synchronously inside the press: it claims the draft,
 *   clears it (`clear_draft`), empties the box and says what happened itself. The controller keeps a second press
 *   out while it runs, and takes no typing and no Discard while the host says its Send is out (`view().sending`,
 *   from the moment the Send holds the words). Files still come in meanwhile: the host's Send keeps them.
 * - The controller's own draft restore, file save and thread change do not run: the host's do. The line under the box
 *   is the controller's (the host sets its own lines on it, `handle.wired.setError`, and draws it), and so is when
 *   "Not saved" shows (`slots.draftStamp`). It is one line for the pane, whatever thread it shows: the host's arrival
 *   on another thread sets it. Discard does not clear it for this host: Discard is the host's (`view().discard`,
 *   Thread's discardReply), which leaves the line. For a plain host the controller's Discard clears it.
 *
 * `view()` is read as the box is drawn (and when a key or a press needs it): what the box shows and the host's
 * handlers, as they are in that render.
 *
 * So only the box's shell is shared. The draft's claim, sent and release, the Send's steps, restore after load, file
 * save, thread change, the Send's own lines, conflict handling and recipients still run in Thread.tsx for the Inbox and in
 * the controller for a plain host: two implementations, not one, until a later change moves each across.
 *
 * The types are generic over the host's engines (`Drafts`, `Files`): its page, mentions and hooks' options are what
 * those engines make and take, and `handle.wired` gives back their own hooks. The files hook is the files engine's
 * (`engines.files`); the drafts engine is not run for a wired host (its `page` and `mentions` are given), only its
 * types are read. The Inbox's pane is the one wired host; a second host uses the plain host (replyComposerHost.ts).
 */
import type { ReactNode } from 'react';
import type { ReplyComposerHost, ReplyComposerSlotsOf } from './replyComposerHost';
import type { ReplyBoxText, ReplyBoxRecipients, ReplyBoxSkills, ReplyBoxVoice, ReplyBoxWords, ReplyDraftEngine, ReplyDraftScope, ReplyFilesEngine } from './types';

/** The page a drafts engine makes. */
export type ReplyDraftPageOf<Drafts extends ReplyDraftEngine> = ReturnType<Drafts['create']>['page'];
/** The draft hook's options, as that page's `useReplyDraft` takes them. */
export type ReplyDraftOptionsOf<Drafts extends ReplyDraftEngine> = NonNullable<Parameters<ReplyDraftPageOf<Drafts>['useReplyDraft']>[1]>;
/** The draft hook that page gives. */
export type ReplyDraftHookOf<Drafts extends ReplyDraftEngine> = ReturnType<ReplyDraftPageOf<Drafts>['useReplyDraft']>;
/** The files hook's options, as a files engine's `useFiles` takes them. */
export type ReplyFilesOptionsOf<Files extends ReplyFilesEngine> = NonNullable<Parameters<Files['useFiles']>[1]>;
/** The files hook a files engine gives. */
export type ReplyFilesHookOf<Files extends ReplyFilesEngine> = ReturnType<Files['useFiles']>;

/** What the box shows and does in this render, for a wired host. */
export interface ReplyComposerWiringView<Slots = ReplyComposerSlotsOf<ReplyDraftEngine>, Voice extends ReplyBoxVoice = ReplyBoxVoice> {
  /** The box is open (closed: the host draws its own foot). */
  open: boolean;
  /** A Send of the shown thread is out, started by the host (the box shows it sending). */
  sending: boolean;
  /** The words are drawn in the thread as a sending bubble: the field shows none. */
  sendingWords: boolean;
  /** A separate buffer for a message begun before the prior Send settles. */
  nextText?: ReplyBoxText;
  /** A host with a second draft can accept that draft while the first POST is out. */
  sendNext?: () => void;
  nextFiles?: ReadonlySet<string>;
  slots: Slots;
  recipients?: ReplyBoxRecipients;
  voice?: Voice;
  skills?: ReplyBoxSkills;
  /** Words for this render over the host's own (the Inbox's Send reading "Trust and start"). Absent: the host's. */
  words?: Partial<ReplyBoxWords>;
  /** The line under the box as the host draws it, from the controller's line (`handle.wired.error`). */
  errorLine: ReactNode;
  /** The words changed (never called while a Send is out). */
  change: (text: string) => void;
  /** ⌘/Ctrl+Enter in the field: true when the host took it (the chord goes elsewhere); false sends. */
  chord: () => boolean;
  /**
   * A plain Enter sends, as the chord does (a coordinator's chat on a computer; Shift+Enter adds a line, and so does
   * Enter in an open code block). Answers whether Send can be pressed now: if not, the key does nothing. Absent: Enter
   * adds a line, as ever.
   */
  enterSends?: () => boolean;
  /** Escape in the field (an input method's own Escape never reaches it). */
  escape: () => void;
  /** The box's ×. */
  close: () => void;
  /** Discard (the bin): never called while a Send is out. */
  discard: () => void;
  /** The paperclip's files (also while a Send is out: the host's Send keeps them in the box). The controller clears the line. */
  attach: (list: FileList) => void;
}

/** What a wired host hands in. */
export interface ReplyComposerWiring<
  Drafts extends ReplyDraftEngine = ReplyDraftEngine,
  Files extends ReplyFilesEngine = ReplyFilesEngine,
  Slots extends ReplyComposerSlotsOf<Drafts> = ReplyComposerSlotsOf<Drafts>,
  Voice extends ReplyBoxVoice = ReplyBoxVoice,
> {
  /** The draft page the host's other parts read (the Inbox's floaters and row menus). */
  page: ReplyDraftPageOf<Drafts>;
  /** The mentions scope the host's other parts read. */
  mentions: ReplyDraftScope<Drafts>;
  /** The draft hook's options, as the host builds them each render (its store, if not the page's default). */
  draft: ReplyDraftOptionsOf<Drafts>;
  /**
   * The files hook's options, as the host builds them each render (no `uploader`: the hook's own). The words a long
   * paste is placed in are the controller's; `setText` is how the hook changes them (Put back, a paste's tile).
   */
  files: Omit<ReplyFilesOptionsOf<Files>, 'text'> & { setText: (text: string) => void };
  view: () => ReplyComposerWiringView<Slots, Voice>;
}

/**
 * A wired host: the plain host's contract without the store and uploader (the wiring's hooks carry their own), and
 * without `browserStorage` / `sendClearsDraft` (its page keeps what it keeps; its Send clears the draft itself).
 */
export interface ReplyComposerWiredHost<
  Drafts extends ReplyDraftEngine = ReplyDraftEngine,
  Files extends ReplyFilesEngine = ReplyFilesEngine,
  Slots extends ReplyComposerSlotsOf<Drafts> = ReplyComposerSlotsOf<Drafts>,
  Voice extends ReplyBoxVoice = ReplyBoxVoice,
> extends Omit<ReplyComposerHost<Drafts, Files, Slots, Voice>, 'uploader' | 'draftStore' | 'slots' | 'voice' | 'skills' | 'recipients' | 'browserStorage' | 'sendClearsDraft'> {
  wiring: ReplyComposerWiring<Drafts, Files, Slots, Voice>;
}
