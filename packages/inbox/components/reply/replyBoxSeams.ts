/**
 * What a host hands the reply box (ReplyBox.tsx) beside its words store: who can get the reply, its skills and its
 * voice. Plain data and callbacks: the box fetches nothing, keeps nothing at module level and loads no voice code of
 * its own (the voice parts come in through `ReplyBoxVoice.parts`, from the voice entry, replyVoice.ts). The Inbox's
 * own wiring is in Thread.tsx.
 *
 * Who gets the reply and the skills are the contract's (ui inbox-thread/reply/types.ts), re-exported here. The voice
 * stays the Inbox's own, narrower than ui's: its handle is the Inbox's VoiceHandle, its parts the Inbox's VoiceMic.
 */
import type { ReplyBoxVoice as SharedReplyBoxVoice, ReplyVoiceParts as SharedReplyVoiceParts } from '@plannotator/ui/components/inbox-thread/reply';
import type { FieldVoiceParts } from '../ComposerFieldBase';
import type { VoiceMicButton, VoiceStatusLine } from '../VoiceMic';
import type { VoiceHandle } from '../../voice';

/**
 * Who gets the reply. In a swarm thread with Swarm on, its `many` is the Inbox's swarm wiring
 * (swarm/useThreadSwarm.tsx `useSwarmReply`): a tap on a row ticks or unticks it, under "Select all".
 */
export type { ReplyBoxRecipients, ReplyBoxSkills } from '@plannotator/ui/components/inbox-thread/reply';
/** The reply's voice. Absent from the box: no microphone, no voice line, and no voice code loaded. */
export interface ReplyBoxVoice extends SharedReplyBoxVoice {
  /** The box's voice session; `others.busy`: another take Send waits for (an Other answer's on a question card). */
  handle: VoiceHandle & { others: { busy: boolean } };
  /** What draws it, from the voice entry (components/reply/replyVoice.ts `replyVoiceParts`). */
  parts: ReplyVoiceParts;
}

/** The voice entry's parts: the row's microphone and status line, and the field's (its note, its painted caret). */
export interface ReplyVoiceParts extends FieldVoiceParts, SharedReplyVoiceParts {
  MicButton: typeof VoiceMicButton;
  StatusLine: typeof VoiceStatusLine;
}
