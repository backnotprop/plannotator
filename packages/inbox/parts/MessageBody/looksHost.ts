/**
 * A question's things to look at in a thread (ui `QuestionLooks`): each row opens its thing the way its link opens
 * (beside the thread); the one open beside the thread now is marked as the open row. A sound or video the body
 * plays (its captured file, however it was written, `![clip](a.mp4)` too) opens in the viewer, as its Open button does.
 */
import type { InboxAttachment, InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionShows } from '@plannotator/core/question-block';
import { useMemo } from 'react';
import { lookKindOf, QuestionLooksHost, type QuestionLooksHostValue } from '@plannotator/ui/components/blocks/QuestionLooks';
import { messageAttachmentForLink } from '../../links';
import { holdVideoStart } from '../../components/videoStart';

type LookPlace = { message: Pick<InboxMessageWire, 'attachments' | 'inline_images' | 'base_path'>; projectRoot: string; threadAttachments?: readonly InboxAttachment[] };

/** The attachment a thing to look at names: a picture the body captured, else a file its link opens. */
export function lookAttachmentId(look: QuestionShows, place: LookPlace): string | null {
  const { message } = place;
  const captured = message.inline_images?.find((image) => image.ref === look.src);
  if (captured) return captured.id;
  if (/^https?:\/\//i.test(look.src)) return null;
  return messageAttachmentForLink(look.src, { attachments: message.attachments ?? [], thread: place.threadAttachments, root: place.projectRoot, base: message.base_path ?? null })?.id ?? null;
}

export { QuestionLooksHost };

/** MessageBody's host for its question cards: the one given (Decision mode's), else the thread's. */
export function useLooksHost(
  given: QuestionLooksHostValue | undefined,
  openFile: string | null | undefined,
  place: LookPlace & { onOpenInlineImage?: (image: InboxInlineImage) => void },
): QuestionLooksHostValue {
  const { message, projectRoot, threadAttachments, onOpenInlineImage } = place;
  return useMemo(
    () => given ?? threadLooksHost(openFile, { message, projectRoot, threadAttachments }, onOpenInlineImage),
    [given, openFile, message, projectRoot, threadAttachments, onOpenInlineImage],
  );
}

/** The thread's host: a captured recording opens in the viewer; anything else by the row's own link; and the open row. */
export function threadLooksHost(openFile: string | null | undefined, place: LookPlace, onOpenInlineImage?: (image: InboxInlineImage) => void): QuestionLooksHostValue {
  return {
    open: (index, looks) => {
      const look = looks[index];
      if (!look || !onOpenInlineImage || lookKindOf(look.src) !== 'recording') return null;
      const captured = place.message.inline_images?.find((image) => image.ref === look.src);
      if (!captured) return null;
      // At the moment its reason names ("at 0:42"), as Decision mode's viewer opens it.
      return () => {
        if (look.at) holdVideoStart(captured.id, look.at);
        onOpenInlineImage(captured);
      };
    },
    openIndex: (looks) => {
      if (!openFile) return null;
      const at = looks.findIndex((look) => lookAttachmentId(look, place) === openFile);
      return at >= 0 ? at : null;
    },
  };
}
