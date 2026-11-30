/**
 * The reply box's controller: in ui (inbox-thread/reply/useReplyComposer.tsx, whose note states its guards). This is
 * the Inbox's way in, as before: every box gets the Inbox's engines (replyEngines.ts), so it keeps its server draft,
 * its thread mentions and its files exactly as when the controller called them itself, and the host and handle keep
 * the Inbox's types (replyComposerHost.ts, replyComposerWiring.ts). Render `<ReplyBox {...box.props} />`.
 */
import {
  useReplyComposer as useSharedReplyComposer,
  type ReplyComposerBox,
  type ReplyComposerHandle as SharedReplyComposerHandle,
  type ReplyComposerWiredHandle as SharedReplyComposerWiredHandle,
} from '@plannotator/ui/components/inbox-thread/reply/useReplyComposer';
import type { ThreadMentions } from '../../threadMentions';
import type { ReplyBoxVoice } from './replyBoxSeams';
import type { ReplyComposerHost, ReplyComposerSlots } from './replyComposerHost';
import type { ReplyComposerWiredHost } from './replyComposerWiring';
import { INBOX_REPLY_ENGINES, type InboxReplyDrafts, type InboxReplyFiles } from './replyEngines';

export { UPLOADING_LINE } from '../../sendFailure';

/** The outside surfaces' way in (ui's handle), with the box's mentions as the Inbox's scope. */
export type ReplyComposerHandle = SharedReplyComposerHandle<ThreadMentions>;
/** The pane's handle: `wired` gives back the Inbox's own draft and files hooks. */
export type ReplyComposerWiredHandle = SharedReplyComposerWiredHandle<InboxReplyDrafts, InboxReplyFiles>;
/** The box's props, with the Inbox's slots (its comments) and voice as the host gave them. */
export type ReplyComposerBoxProps = ReplyComposerBox<ThreadMentions, ReplyComposerSlots & { voice?: ReplyBoxVoice }>;

export function useReplyComposer(host: ReplyComposerWiredHost): { box: ReplyComposerBoxProps; handle: ReplyComposerWiredHandle };
export function useReplyComposer(host: ReplyComposerHost): { box: ReplyComposerBoxProps; handle: ReplyComposerHandle };
export function useReplyComposer(host: ReplyComposerHost | ReplyComposerWiredHost): {
  box: ReplyComposerBoxProps;
  handle: ReplyComposerHandle | ReplyComposerWiredHandle;
} {
  return useSharedReplyComposer<InboxReplyDrafts, InboxReplyFiles, ReplyComposerSlots, ReplyBoxVoice>({ ...host, engines: INBOX_REPLY_ENGINES });
}
