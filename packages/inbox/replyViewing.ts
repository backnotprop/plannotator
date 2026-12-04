/**
 * What a Send from full screen's floating box says was on screen (the owner, 2026-11-04: "It doesn't mean I'm choosing
 * that one, it just means, oh, the user was on top of this image when they sent this comment"). The server reads the
 * file's name and message from the thread, and the agent's read words it (`inboxViewingLine`); the window draws nothing.
 */
import type { InboxAttachmentState, InboxMessageWire } from '@plannotator/core/inbox-types';
import { whenTime } from './format';

export interface ReplyViewing {
  attachment_id: string;
  time?: string;
  page?: string;
  as_sent?: true;
}

export function replyViewingOf(
  attachment: Pick<InboxAttachmentState, 'id' | 'message_id' | 'kind' | 'changed_since_sent' | 'unavailable'>,
  open: { version: 'current' | 'sent'; linked?: string | null },
  messages: readonly Pick<InboxMessageWire, 'id' | 'created_at'>[],
  // en-US whatever the person's locale: the agent reads it, and the store keeps only that shape (INBOX_VIEWING_TIME).
  time: (iso: string) => string = (iso) => whenTime(iso, new Date(), 'en-US'),
): ReplyViewing {
  const sentAt = messages.find((message) => message.id === attachment.message_id)?.created_at;
  // Only an HTML page opens linked pages. On any other file `linked=` is just words in an address an agent can write, and
  // nothing on screen. The route keeps the page's #fragment: the agent needs the page.
  const page = attachment.kind === 'html' ? open.linked?.split('#', 1)[0] : undefined;
  return {
    attachment_id: attachment.id,
    ...(sentAt ? { time: time(sentAt) } : {}),
    ...(page ? { page } : {}),
    // Sent and current are one picture until the file changes. With the file gone or unreadable, the sent copy is what the viewer shows.
    ...((open.version === 'sent' && attachment.changed_since_sent) || attachment.unavailable ? { as_sent: true as const } : {}),
  };
}
