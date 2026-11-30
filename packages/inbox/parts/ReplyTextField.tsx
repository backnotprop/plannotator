/** The reply box's field: ui's (inbox-thread/field/ReplyTextField.tsx), with the Inbox's own pieces (components/composerFieldParts.ts). */
import type { ComponentProps } from 'react';
import { ReplyTextField as SharedReplyTextField } from '@plannotator/ui/components/inbox-thread/field/ReplyTextField';
import { INBOX_FIELD_PARTS } from '../components/composerFieldParts';

export function ReplyTextField(props: ComponentProps<typeof SharedReplyTextField>) {
  return <SharedReplyTextField {...props} parts={props.parts ?? INBOX_FIELD_PARTS} />;
}
