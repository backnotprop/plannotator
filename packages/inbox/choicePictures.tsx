/**
 * The lightbox a picture opens in on a computer (the person, 2026-12-19: "nine times out of ten I just want to open in a
 * lightbox"): a question's choices, a card's pictures or a message's own, each with Open in viewer for annotating. A
 * phone opens the full screen viewer instead (approval "inbox-image-swipe").
 */
import type { InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionPictureSet } from '@plannotator/ui/components/blocks/QuestionChange';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { ImageLightbox } from './viewerParts';
import { cloudMediaNotSent, inboxMessageImageUrl, namedImageUrl } from './images';
import { fileNowSha } from './data/artifactMarks';
import { inboxUrl, machineOf } from './inboxUrl';
import { choiceName } from './optionSets';
import { pairOf } from './comparePair';

/** A picture the lightbox shows, with the name it is called by. */
export interface LightboxPicture {
  name: string;
  src: string;
  /** The picture's own alt text, where its name is something else (a picture choice is named by its choice). */
  alt?: string;
  /** Today's picture: the lightbox compares it with `src`. */
  before?: string;
  /** Opens this picture in the file viewer, to annotate it (absent: a picture the Inbox has not kept). */
  open?: () => void;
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
  view?: (choice: number, kept: InboxInlineImage) => () => void,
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
      src: kept ? namedImageUrl(attachmentPictureUrl(kept.id), fileNowSha(kept.id, kept.sent_sha256), kept.id) : /^(https?:|data:|blob:)/i.test(src) ? src : inboxMessageImageUrl(message.id, src),
      open: kept && view ? view(i, kept) : undefined,
    });
  });
  return pictures.length > 0 ? { pictures, index } : null;
}

/** A card's pictures, a before and after one stop, named by its choice and its place. `fileOf`: the kept file, not the card's smaller copy. */
export function cardPictures({ steps, index, labels }: QuestionPictureSet, fileOf?: (url: string) => Pick<LightboxPicture, 'src' | 'open'> | null): LightboxPictures {
  return {
    index,
    pictures: steps.map((s) => {
      const name = [s.choice >= 0 ? choiceName(labels[s.choice]!, s.choice, labels) : '', s.where].filter(Boolean).join(' · ') || s.alt || 'Picture';
      const file = s.before ? null : fileOf?.(s.url);
      return { name, src: file?.src ?? s.url, alt: s.before ? '' : s.alt, before: s.before, open: file?.open };
    }),
  };
}

/** ui's lightbox over those pictures. A finger swipes through them (approval "inbox-image-swipe"). */
export function PicturesLightbox({ pictures, index, onClose }: LightboxPictures & { onClose: () => void }) {
  const shown = pictures[index]!;
  const phone = useIsMobile();
  const tools = (p: LightboxPicture) =>
    p.open && !phone ? (
      <button
        type="button"
        className="h-9 whitespace-nowrap rounded-md border border-border bg-card px-3 text-[13.5px] text-foreground shadow-sm hover:bg-muted"
        data-lightbox-open-viewer=""
        onClick={() => {
          onClose();
          // After the lightbox is gone: its unmount gives focus back to what opened it, which would take it from the viewer.
          requestAnimationFrame(() => p.open!());
        }}
      >
        Open in viewer
      </button>
    ) : undefined;
  return (
    <ImageLightbox
      src={shown.src}
      alt={shown.name}
      images={
        pictures.length > 1 || shown.before || shown.open
          ? pictures.map((p) => ({ src: p.src, alt: p.alt ?? p.name, name: p.name, tools: tools(p), ...(p.before ? pairOf(p.before, p.src, p.name, phone) : {}) }))
          : undefined
      }
      swipe
      closeBeside
      countUnder
      // The place opened, not the first picture with that URL: a picture two choices share opens as the one zoomed.
      at={index}
      onClose={onClose}
    />
  );
}
