/** What a picture choice's zoom and Open in viewer open (useBodyImages.ts). */
import { useCallback, useRef, type MutableRefObject } from 'react';
import type { QuestionPictureSet } from '@plannotator/ui/components/blocks/QuestionChange';
import type { InboxInlineImage } from '@plannotator/core/inbox-types';
import { attachmentPictureUrl, cardPictures, choicePictures, type LightboxPictures } from '../../choicePictures';
import type { PictureFile } from '../../pictureComments';
import type { MessageBodyProps } from './types';

export function useChoicePictureOpeners({
  message,
  pictureComments,
  imageOf,
  viewOf,
  fileOf,
  show,
  onImageRef,
  onImageClick,
  openImageRef,
  onOpenOptionSet,
  onOpenChoiceFile,
}: Pick<MessageBodyProps, 'message' | 'pictureComments' | 'onOpenOptionSet' | 'onOpenChoiceFile'> & {
  imageOf: (src: string | null) => InboxInlineImage | null;
  viewOf: (image: InboxInlineImage | null) => (() => void) | undefined;
  /** The picture's file where it takes comments (choicePictures.tsx `pictureFile`). */
  fileOf: (image: InboxInlineImage | null) => PictureFile | undefined;
  show: (set: LightboxPictures) => void;
  onImageRef: MutableRefObject<MessageBodyProps['onImage']>;
  onImageClick: (src: string, alt: string) => void;
  openImageRef: MutableRefObject<MessageBodyProps['onOpenInlineImage']>;
}) {
  const openSetRef = useRef(onOpenOptionSet);
  openSetRef.current = onOpenOptionSet;
  const openFileRef = useRef(onOpenChoiceFile);
  openFileRef.current = onOpenChoiceFile;
  const messageRef = useRef(message);
  messageRef.current = message;
  const threadId = pictureComments ? message.thread_id : undefined;
  const cardFile = useCallback(
    (url: string) => {
      const kept = imageOf(url);
      return kept && { src: attachmentPictureUrl(kept.id), open: viewOf(kept), file: fileOf(kept) };
    },
    [fileOf, imageOf, viewOf],
  );
  /** A picture choice in the file viewer, over its question's choices where the host has that. */
  const viewChoice = useCallback(
    (key: string, choice: number, kept: InboxInlineImage) => {
      if (openSetRef.current) return openSetRef.current(key, choice);
      if (openFileRef.current) return openFileRef.current(key, kept, choice);
      openImageRef.current?.(kept);
    },
    [],
  );
  const canView = () => !!(openSetRef.current || openFileRef.current || openImageRef.current);
  /** A picture choice's Open in viewer, on its tile's hover (a computer's). */
  const onViewChoice = useCallback(
    (key: string, index: number, src: string) => {
      const kept = imageOf(src);
      if (kept) viewChoice(key, index, kept);
    },
    [imageOf, viewChoice],
  );
  /** A picture choice's zoom: the lightbox over its question's choices or its card's pictures (a host's own `onImage` opens it its way). */
  const onZoomChoice = useCallback(
    (key: string, index: number, src: string, alt: string, card?: QuestionPictureSet) => {
      if (onImageRef.current) return onImageClick(src, alt);
      if (card) return show(cardPictures(card, cardFile));
      const question = messageRef.current.questions?.find((q) => q.key === key);
      const set = question && choicePictures(messageRef.current, question.choices, index, canView() ? (choice, kept) => () => viewChoice(key, choice, kept) : undefined, threadId);
      return set ? show(set) : onImageClick(src, alt);
    },
    [onImageClick, show, viewChoice, cardFile, threadId],
  );
  return { onZoomChoice, onViewChoice };
}
