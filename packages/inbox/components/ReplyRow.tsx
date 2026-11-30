/**
 * The reply box's row: ui's (inbox-thread/reply/ReplyRow.tsx), measured again when the Inbox's text size changes, as
 * before. Every Inbox row (the thread's box, Ask, a floater, a pull's first message) comes through here.
 */
import type { ComponentProps } from 'react';
import { ReplyRow as SharedReplyRow } from '@plannotator/ui/components/inbox-thread/reply/ReplyRow';
import { useInboxTextSize } from '../textSize';

export function ReplyRow(props: Omit<ComponentProps<typeof SharedReplyRow>, 'textSize'>) {
  const textSize = useInboxTextSize();
  return <SharedReplyRow {...props} textSize={textSize} />;
}
