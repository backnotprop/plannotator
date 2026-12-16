import type { ComponentProps } from 'react';
import { ReplyRecipientControl as SharedReplyRecipientControl } from '@plannotator/ui/components/inbox-thread/reply/recipients/ReplyRecipientControl';
import type { PhoneReplyRecipient } from '../components/PhoneReplyRecipient';
import { INBOX_RECIPIENT_PARTS } from './recipientParts';

/**
 * The one place a thread's reply recipient control splits (a phone's in the box's row with its sheet, a computer's the
 * chip at the start of the words): ui's (inbox-thread/reply/recipients/ReplyRecipientControl.tsx), with the Inbox's
 * phone control and its agents' faces (recipientParts.ts).
 */
export function ReplyRecipientControl(props: ComponentProps<typeof PhoneReplyRecipient> & { phone: boolean }) {
  return <SharedReplyRecipientControl {...props} parts={INBOX_RECIPIENT_PARTS} />;
}
