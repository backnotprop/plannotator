/** The reply box's field: ui's (inbox-thread/field/ReplyTextField.tsx), with the Inbox's own pieces (components/composerFieldParts.ts). */
import { ReplyTextField as SharedReplyTextField, type ReplyTextFieldProps } from '@plannotator/ui/components/inbox-thread/field/ReplyTextField';
import { useInboxFieldParts } from '../components/composerFieldParts';
import type { ThreadMentions } from '../threadMentions';
import type { VoiceHandle } from '../voice';

/** ui's props, held to the Inbox's own types as before: its voice handle and its thread mentions. */
export type InboxReplyTextFieldProps = Omit<ReplyTextFieldProps<ThreadMentions>, 'voice'> & { voice?: VoiceHandle };

export function ReplyTextField(props: InboxReplyTextFieldProps) {
  const parts = useInboxFieldParts(props.parts);
  return <SharedReplyTextField<ThreadMentions> {...props} parts={parts} />;
}
