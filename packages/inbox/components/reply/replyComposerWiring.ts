/**
 * A wired host of the reply box's controller (the Inbox's thread pane, Thread.tsx): in ui with the controller
 * (inbox-thread/reply/replyComposerWiring.ts, whose note says what the pane keeps and what the controller does).
 * Here, the pane's own types, held to the Inbox's engines (replyEngines.ts: its draft page, mentions and files hook)
 * and to its slots and voice, as before.
 */
import type {
  ReplyComposerWiredHost as SharedReplyComposerWiredHost,
  ReplyComposerWiring as SharedReplyComposerWiring,
  ReplyComposerWiringView as SharedReplyComposerWiringView,
  ReplyFilesOptionsOf,
} from '@plannotator/ui/components/inbox-thread/reply';
import type { ReplyBoxVoice } from './replyBoxSeams';
import type { ReplyComposerSlots } from './replyComposerHost';
import type { InboxReplyDrafts, InboxReplyFiles } from './replyEngines';

/** The files hook's options, as `useComposeFiles` takes them. */
export type ReplyComposerFilesOptions = ReplyFilesOptionsOf<InboxReplyFiles>;

/** What the box shows and does in this render, for the pane. */
export type ReplyComposerWiringView = SharedReplyComposerWiringView<ReplyComposerSlots, ReplyBoxVoice>;

/** What the pane hands in. */
export type ReplyComposerWiring = SharedReplyComposerWiring<InboxReplyDrafts, InboxReplyFiles, ReplyComposerSlots, ReplyBoxVoice>;

/** The pane as a host: the plain host's contract without the store and uploader, with its own wiring; its engines are the Inbox's. */
export type ReplyComposerWiredHost = Omit<SharedReplyComposerWiredHost<InboxReplyDrafts, InboxReplyFiles, ReplyComposerSlots, ReplyBoxVoice>, 'engines'>;
