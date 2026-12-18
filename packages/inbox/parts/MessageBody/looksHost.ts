/**
 * A question's things to look at in a thread (ui `QuestionLooks`): a picture opens in the card's picture viewer, a
 * file of the thread over the whole window (the person, 2026-12-17: "open up the light box viewer and not
 * artifacts"), a web address in its own tab; the open file's row is marked. A sound or video the body plays (its
 * captured file, however it was written, `![clip](a.mp4)` too) opens in the viewer, as its Open button does.
 */
import type { InboxAttachment, InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionShows } from '@plannotator/core/question-block';
import { useCallback, useMemo, useRef, type RefObject } from 'react';
import { lookIsPicture, lookKindOf, QuestionLooksHost, type QuestionLooksHostValue } from '@plannotator/ui/components/blocks/QuestionLooks';
import type { FileRef } from '../../fileRefs';
import { messageAttachmentForLink, projectFileOfLink } from '../../links';
import { holdVideoStart } from '../../components/videoStart';
import { prototypeStart } from '../../prototypes';
import type { MessageBodyProps } from './types';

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
  place: LookPlace & { onOpenInlineImage?: (image: InboxInlineImage) => void; onOpenFull?: OpenFull; onOpenNamed?: OpenNamed },
): QuestionLooksHostValue {
  const { message, projectRoot, threadAttachments, onOpenInlineImage, onOpenFull, onOpenNamed } = place;
  return useMemo(
    () => given ?? threadLooksHost(openFile, { message, projectRoot, threadAttachments }, onOpenInlineImage, onOpenFull, onOpenNamed),
    [given, openFile, message, projectRoot, threadAttachments, onOpenInlineImage, onOpenFull, onOpenNamed],
  );
}

type OpenFull = (attachment: InboxAttachment, start?: string) => void;
/** A project file the message only names: the same, read from the project. */
type OpenNamed = (ref: FileRef) => void;

/** How a card's files open over the whole window, the same functions from draw to draw: an attachment, and a project file where those can be read. */
export function useFullOpeners(
  onOpenAttachment: MessageBodyProps['onOpenAttachment'],
  openFileRef: RefObject<OpenNamed | undefined>,
  named: boolean,
): { onOpenFull: OpenFull; onOpenNamed?: OpenNamed } {
  const openRef = useRef(onOpenAttachment);
  openRef.current = onOpenAttachment;
  const onOpenFull = useCallback<OpenFull>((attachment, start) => openRef.current(attachment, start, 'full'), []);
  const openNamed = useCallback<OpenNamed>((ref) => openFileRef.current?.(ref), [openFileRef]);
  return { onOpenFull, onOpenNamed: named ? openNamed : undefined };
}

/** The thread's host: a captured recording opens in the viewer, a file over the window, the rest by the row's own way; and the open row. */
export function threadLooksHost(openFile: string | null | undefined, place: LookPlace, onOpenInlineImage?: (image: InboxInlineImage) => void, onOpenFull?: OpenFull, onOpenNamed?: OpenNamed): QuestionLooksHostValue {
  return {
    open: (index, looks) => {
      const look = looks[index];
      if (!look) return null;
      const captured = lookKindOf(look.src) === 'recording' && onOpenInlineImage ? place.message.inline_images?.find((image) => image.ref === look.src) : undefined;
      if (!captured) {
        if (!onOpenFull || lookIsPicture(look) || /^https?:\/\//i.test(look.src)) return null;
        const { message, projectRoot, threadAttachments } = place;
        const file = messageAttachmentForLink(look.src, { attachments: message.attachments ?? [], thread: threadAttachments, root: projectRoot, base: message.base_path ?? null });
        if (file) return () => onOpenFull(file, file.kind === 'html' ? prototypeStart(look.src) || undefined : undefined);
        const named = onOpenNamed ? projectFileOfLink(look.src) : null;
        return named ? () => onOpenNamed!({ ...named, full: true }) : null;
      }
      // At the moment its reason names ("at 0:42"), as Decision mode's viewer opens it.
      return () => {
        if (look.at) holdVideoStart(captured.id, look.at);
        onOpenInlineImage!(captured);
      };
    },
    openIndex: (looks) => {
      if (!openFile) return null;
      const at = looks.findIndex((look) => lookAttachmentId(look, place) === openFile);
      return at >= 0 ? at : null;
    },
  };
}
