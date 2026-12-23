/**
 * The Inbox's engines for the reply box's controller (ui inbox-thread/reply/useReplyComposer.tsx `engines`): its
 * drafts (a box's own thread mentions and draft page: threadMentions.ts, replyDraft.ts) and its files (the tiles,
 * paste and drop: compose/ComposeFiles.tsx). The controller's old path (useReplyComposer.tsx here) hands them to every
 * box, so a box runs exactly as it did when the controller called these itself. Checked against the contract's
 * engine types with `satisfies`, never widened: a box's `mentions` and the wired pane's hooks keep the Inbox's types.
 */
import type { MentionRefs, ReplyDraftEngine, ReplyEngines, ReplyFilesEngine } from '@plannotator/ui/components/inbox-thread/reply';
import { useComposeFiles, useFileDrop } from '../../compose/ComposeFiles';
import { createReplyDraftPage, type ReplyDraftPage } from '../../replyDraft';
import { createThreadMentions, type ThreadMentions } from '../../threadMentions';

/** One box's mentions scope, then its draft page over it (as the controller made them, in that order). */
export const INBOX_REPLY_DRAFTS = {
  create: ({ keepInBrowser, refs }: { keepInBrowser: boolean; refs: MentionRefs }) => {
    const mentions = createThreadMentions({ keepInBrowser, refs });
    return { mentions, page: createReplyDraftPage({ keepInBrowser, mentions }) };
  },
} satisfies ReplyDraftEngine<ThreadMentions, ReplyDraftPage>;

export const INBOX_REPLY_FILES = { useFiles: useComposeFiles, useDrop: useFileDrop } satisfies ReplyFilesEngine;

export type InboxReplyDrafts = typeof INBOX_REPLY_DRAFTS;
export type InboxReplyFiles = typeof INBOX_REPLY_FILES;

export const INBOX_REPLY_ENGINES: ReplyEngines<InboxReplyDrafts, InboxReplyFiles> = { drafts: INBOX_REPLY_DRAFTS, files: INBOX_REPLY_FILES };
