/**
 * What a host hands the reply box's controller, and what a Send hands back: in ui with the controller
 * (inbox-thread/reply/replyComposerHost.ts, whose note states every rule). Here, the Inbox's own host, held to its
 * types as before: its store and uploader are required (its engines, replyEngines.ts, keep the draft and the files),
 * its voice is its VoiceHandle, and its slots are its box's (ReplyBox.tsx). The engines are the Inbox's, always: the
 * controller's old path (useReplyComposer.tsx) passes them.
 */
import type { DraftFileUploader, ReplyDraftStore } from '@plannotator/core/inbox-reply-draft';
import type { ReplyComposerHost as SharedReplyComposerHost, ReplyComposerOwned } from '@plannotator/ui/components/inbox-thread/reply';
import type { ReplyBoxProps } from './ReplyBox';
import type { ReplyBoxVoice } from './replyBoxSeams';
import type { InboxReplyDrafts, InboxReplyFiles } from './replyEngines';

export type {
  ReplyComposerDraft,
  ReplyComposerOwned,
  ReplyComposerRecipients,
  ReplyDraftConflict,
  ReplySendResult,
} from '@plannotator/ui/components/inbox-thread/reply';

/** The rest of the box (what shows above it and with the reply): neutral by default, the host's to fill. */
export type ReplyComposerSlots = Partial<Omit<ReplyBoxProps, ReplyComposerOwned>>;

export interface ReplyComposerHost
  extends Omit<SharedReplyComposerHost<InboxReplyDrafts, InboxReplyFiles, ReplyComposerSlots, ReplyBoxVoice>, 'engines' | 'uploader' | 'draftStore'> {
  /** Where the files' bytes go. `previewUrl` draws a reloaded draft's picture. A refusal's message shows on its tile. */
  uploader: DraftFileUploader;
  /** Where the draft is kept: read when the thread opens, saved after a pause in typing, cleared after a Send. */
  draftStore: ReplyDraftStore;
}
