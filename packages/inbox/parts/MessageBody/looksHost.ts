/**
 * A question's things to look at in a thread (ui `QuestionLooks`): each row opens its thing the way its link opens
 * (beside the thread); the one open beside the thread now is marked as the open row.
 */
import type { InboxAttachment, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionShows } from '@plannotator/core/question-block';
import { useMemo } from 'react';
import { QuestionLooksHost, type QuestionLooksHostValue } from '@plannotator/ui/components/blocks/QuestionLooks';
import { messageAttachmentForLink } from '../../links';

/** The attachment a thing to look at names: a picture the body captured, else a file its link opens. */
export function lookAttachmentId(
  look: QuestionShows,
  place: { message: Pick<InboxMessageWire, 'attachments' | 'inline_images' | 'base_path'>; projectRoot: string; threadAttachments?: readonly InboxAttachment[] },
): string | null {
  const { message } = place;
  const captured = message.inline_images?.find((image) => image.ref === look.src);
  if (captured) return captured.id;
  if (/^https?:\/\//i.test(look.src)) return null;
  return messageAttachmentForLink(look.src, { attachments: message.attachments ?? [], thread: place.threadAttachments, root: place.projectRoot, base: message.base_path ?? null })?.id ?? null;
}

export { QuestionLooksHost };

/** MessageBody's host for its question cards: the one given (Decision mode's), else the thread's. */
export function useLooksHost(given: QuestionLooksHostValue | undefined, openFile: string | null | undefined, place: Parameters<typeof lookAttachmentId>[1]): QuestionLooksHostValue {
  const { message, projectRoot, threadAttachments } = place;
  return useMemo(() => given ?? threadLooksHost(openFile, { message, projectRoot, threadAttachments }), [given, openFile, message, projectRoot, threadAttachments]);
}

/** The thread's host: no host of its own for opening (the row's link does it), and the open row. */
export function threadLooksHost(
  openFile: string | null | undefined,
  place: Parameters<typeof lookAttachmentId>[1],
): QuestionLooksHostValue {
  return {
    openIndex: (looks) => {
      if (!openFile) return null;
      const at = looks.findIndex((look) => lookAttachmentId(look, place) === openFile);
      return at >= 0 ? at : null;
    },
  };
}
