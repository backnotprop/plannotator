/**
 * The `[[` thread picker as the Inbox's part of ui's composer field (`FieldParts.threadPicker`, issue #4102): the
 * hook (useThreadPicker.ts) and the list (ThreadPickerMenu.tsx) stay the Inbox's, since they read its list, its
 * archived threads, its letter marks and its Settings → Rows; ui's field draws the list in its floating box and hands
 * it the keys. A pick goes in through the Inbox's own thread-mentions part (replyMentions.tsx `replaceWithMention`),
 * so a field whose host passes another mentions part gets no picker.
 */
import type { ComponentProps } from 'react';
import type { InboxReplyMention } from '@plannotator/core/inbox-types';
import type { FieldThreadPicker, FieldThreadPickerHost, FieldThreadPickerPart } from '@plannotator/ui/components/inbox-thread/reply';
import type { useReplyMentions } from '../replyMentions';
import type { MentionRef } from '../threadMentions';
import { useThreadPicker, type ThreadPickerMenuState } from '../useThreadPicker';
import { ThreadPickerMenu } from './ThreadPickerMenu';

type InboxThreadPicker = FieldThreadPicker & { menu: ThreadPickerMenuState | null; select: (index: number) => void };
type InboxReplyMentions = ReturnType<typeof useReplyMentions>;

const NO_MENTIONS: readonly InboxReplyMention[] = [];
const NO_REPLACE = (_ref: MentionRef, _from: number, _to: number, _typed: string) => {};

function useInboxThreadPicker(host: FieldThreadPickerHost): InboxThreadPicker {
  // The Inbox's mentions part answers with `replaceWithMention` and `mentions`; another host's part does not, and then
  // the picker stays off (no thread to reply to).
  const own = host.threadMentions as Partial<InboxReplyMentions>;
  const replace = own.replaceWithMention;
  return useThreadPicker({
    text: host.text,
    fieldRef: host.fieldRef,
    replyThread: replace ? host.replyThread : undefined,
    replace: replace ?? NO_REPLACE,
    mentions: own.mentions ?? NO_MENTIONS,
    firstActive: host.firstActive,
    reader: host.reader,
  });
}

function InboxThreadPickerMenu({ id, picker, boundary, prefer, maxListHeight }: ComponentProps<FieldThreadPickerPart['Menu']>) {
  const own = picker as InboxThreadPicker;
  if (!own.menu) return null;
  return <ThreadPickerMenu id={id} menu={own.menu} onSelect={own.select} boundary={boundary} prefer={prefer} maxListHeight={maxListHeight} />;
}

export const INBOX_THREAD_PICKER: FieldThreadPickerPart = { use: useInboxThreadPicker, Menu: InboxThreadPickerMenu };
