/**
 * The reply box's recipient control from plain data: ui's (inbox-thread/reply/recipients/ReplyBoxRecipients.tsx), with
 * the Inbox's phone control and its agents' faces (parts/recipientParts.ts). The box imports it from here, as before.
 */
import { ReplyBoxRecipientControl as SharedReplyBoxRecipientControl } from '@plannotator/ui/components/inbox-thread/reply/recipients/ReplyBoxRecipients';
import { INBOX_RECIPIENT_PARTS } from '../../parts/recipientParts';
import type { ReplyBoxRecipients } from './replyBoxSeams';

export function ReplyBoxRecipientControl({ phone, recipients }: { phone: boolean; recipients: ReplyBoxRecipients }) {
  return <SharedReplyBoxRecipientControl phone={phone} recipients={recipients} parts={INBOX_RECIPIENT_PARTS} />;
}
