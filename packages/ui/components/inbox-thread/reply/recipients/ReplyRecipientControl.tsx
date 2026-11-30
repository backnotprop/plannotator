import type { ReactNode } from 'react';
import type { HostMarkProps, RecipientControlProps } from '../types';
import { RecipientMarkProvider } from './RecipientMark';
import { ReplyRecipient } from './ReplyRecipient';
import type { RecipientWords } from './words';

/** The host's pieces of the recipient control (the contract's `ReplyBoxParts` members of the same names). */
export interface RecipientParts {
  /** A phone's control, in the box's row (the Inbox's PhoneReplyRecipient). Absent: a phone draws no control. */
  PhoneRecipient?(props: RecipientControlProps): ReactNode;
  /** The agent mark (RecipientMark.tsx). Absent: the nearest provider's, else ui's plain mark. */
  HostMark?(props: HostMarkProps): ReactNode;
}

/**
 * The one place a thread's reply recipient control splits: a phone's is in the box's row with its sheet (approval
 * "inbox-phone-composer-picker", kept there by the owner, 2026-11-20), a computer's is the chip at the start of the
 * words, the field's lead ("inbox-reply-target-chip"). Both show by the same rule (Thread's `pillActive`): a thread with
 * one agent has no control at all. A phone's is the host's part; `plain` and `words` are the chip's.
 */
export function ReplyRecipientControl({
  phone,
  parts,
  plain,
  words,
  ...props
}: RecipientControlProps & { phone: boolean; parts?: RecipientParts; plain?: boolean; words?: Partial<RecipientWords> }) {
  const PhoneRecipient = parts?.PhoneRecipient;
  if (phone) return PhoneRecipient ? <PhoneRecipient {...props} /> : null;
  const { section: _section, ...rest } = props;
  return (
    <RecipientMarkProvider mark={parts?.HostMark}>
      <ReplyRecipient chip {...rest} plain={plain} words={words} />
    </RecipientMarkProvider>
  );
}
