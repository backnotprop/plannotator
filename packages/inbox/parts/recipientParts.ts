/**
 * The Inbox's own pieces of the reply recipient control (ui inbox-thread/reply/recipients/ReplyRecipientControl.tsx
 * `parts`): a phone's control with its sheet (PhoneReplyRecipient.tsx), and the face-aware agent mark (icons.tsx
 * `HostMark`: the face the person chose for an agent), which the chip, its list and a stack of agents draw.
 */
import type { RecipientParts } from '@plannotator/ui/components/inbox-thread/reply/recipients/ReplyRecipientControl';
import { PhoneReplyRecipient } from '../components/PhoneReplyRecipient';
import { HostMark } from '../icons';

export const INBOX_RECIPIENT_PARTS: RecipientParts = { PhoneRecipient: PhoneReplyRecipient, HostMark };
