/**
 * A question's picture choices in the lightbox: what the zoom on one opens wherever the question is drawn (a thread, a
 * coordinator's chat, a worker's tab, a passed-up card, Decide), on this computer and for a linked one's thread. The
 * person, 2026-12-15, of the side panel it opened in a coordinator's chat: "it must open the light box mode, where again
 * it's left, right, I see the options, only the options".
 */
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionPictureSet } from '@plannotator/ui/components/blocks/QuestionChange';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { ImageLightbox } from '@plannotator/ui/components/ImageLightbox';
import { cloudMediaNotSent, inboxMessageImageUrl } from './images';
import { inboxUrl, machineOf } from './inboxUrl';
import { choiceName } from './optionSets';
import { pairOf } from './ComparePictures';

/** A picture the lightbox shows, with the name it is called by. */
export interface LightboxPicture {
  name: string;
  src: string;
  /** The picture's own alt text, where its name is something else (a picture choice is named by its choice). */
  alt?: string;
  /** Today's picture: the lightbox compares it with `src`. */
  before?: string;
}
/** Pictures to step through, and the place of the one opened. */
export interface LightboxPictures {
  pictures: LightboxPicture[];
  index: number;
}

/** Where an attached file's picture loads from. */
export function attachmentPictureUrl(attachmentId: string): string {
  return inboxUrl(`/attachments/${encodeURIComponent(attachmentId)}/image`, undefined, machineOf(attachmentId));
}

/**
 * The question's pictures in choice order, each named by its choice ("B · Quiet hover menu") and in the file the Inbox
 * kept of it, on the choice zoomed: by its place, as two choices may share a picture. Null when it has none.
 */
export function choicePictures(
  message: Pick<InboxMessageWire, 'id' | 'author' | 'coordinator_note' | 'inline_images'>,
  choices: readonly { label: string; image?: { alt: string; src: string } | null }[],
  zoomed: number,
): LightboxPictures | null {
  const labels = choices.map((c) => c.label);
  const pictures: LightboxPicture[] = [];
  let index = 0;
  choices.forEach((c, i) => {
    if (!c.image || cloudMediaNotSent(message, c.image.src)) return;
    if (i === zoomed) index = pictures.length;
    const { alt, src } = c.image;
    const kept = message.inline_images?.find((image) => image.ref === src);
    pictures.push({
      name: choiceName(c.label, i, labels),
      alt: alt || c.label,
      src: kept ? attachmentPictureUrl(kept.id) : /^(https?:|data:|blob:)/i.test(src) ? src : inboxMessageImageUrl(message.id, src),
    });
  });
  return pictures.length > 0 ? { pictures, index } : null;
}

/** The pictures of a card that shows a before and after, each pair one stop, named by its choice and its place. */
export function cardPictures({ steps, index, labels }: QuestionPictureSet): LightboxPictures {
  return {
    index,
    pictures: steps.map((s) => {
      const name = [s.choice >= 0 ? choiceName(labels[s.choice]!, s.choice, labels) : '', s.where].filter(Boolean).join(' · ') || s.alt || 'Picture';
      return { name, src: s.url, alt: s.before ? '' : s.alt, before: s.before };
    }),
  };
}

/** ui's lightbox over those pictures. A finger swipes through them (approval "inbox-image-swipe"). */
export function PicturesLightbox({ pictures, index, onClose }: LightboxPictures & { onClose: () => void }) {
  const shown = pictures[index]!;
  const phone = useIsMobile();
  return (
    <ImageLightbox
      src={shown.src}
      alt={shown.name}
      images={pictures.length > 1 || shown.before ? pictures.map((p) => ({ src: p.src, alt: p.alt ?? p.name, name: p.name, ...(p.before ? pairOf(p.before, p.src, p.name, phone) : {}) })) : undefined}
      swipe
      countUnder
      // The place opened, not the first picture with that URL: a picture two choices share opens as the one zoomed.
      at={index}
      onClose={onClose}
    />
  );
}
