/**
 * Who gets the reply on a computer: the chip at the start of the words and its list, or a PR's new thread's pill
 * (`PullThreadStart`). ui's (inbox-thread/reply/recipients/ReplyRecipient.tsx), drawn with the Inbox's agents' faces
 * (icons.tsx `HostMark`), so every caller here keeps its import and its faces.
 */
import { placesSaid, useAgentPlaces } from '../agents/placeMark';
import { REPLY_BOX_WORDS } from '@plannotator/ui/components/inbox-thread/reply/words';
import type { ComponentProps } from 'react';
import { ReplyRecipient as SharedReplyRecipient } from '@plannotator/ui/components/inbox-thread/reply/recipients/ReplyRecipient';
import { HostMarkProvider } from '@plannotator/ui/components/inbox-thread/reply/recipients/hostMarks';
import { INBOX_HOST_MARKS } from '../parts/hostMarks';

export { chipDropsTo, saysWords, type ChipWidths } from '@plannotator/ui/components/inbox-thread/reply/recipients/ReplyRecipient';

export function ReplyRecipient(props: ComponentProps<typeof SharedReplyRecipient>) {
  const places = useAgentPlaces();
  const change = props.words?.recipientChange ?? REPLY_BOX_WORDS.recipientChange;
  const suffix = placesSaid(places, props.chosen);
  const words = suffix
    ? { ...props.words, recipientChange: (names: string, ended: boolean, noun: 'reply' | 'message') => change(names + suffix, ended, noun) }
    : props.words;
  return (
    <HostMarkProvider marks={INBOX_HOST_MARKS}>
      <SharedReplyRecipient {...props} words={words} />
    </HostMarkProvider>
  );
}
