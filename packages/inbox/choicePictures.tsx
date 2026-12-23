/**
 * The lightbox a picture opens in on a computer (the person, 2026-12-19: "nine times out of ten I just want to open in a
 * lightbox"): a question's choices, a card's pictures or a message's own, each with the Comment tool and Open in viewer. A
 * phone opens the full screen viewer instead (approval "inbox-image-swipe").
 */
import { useMemo } from 'react';
import type { InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionPictureSet } from '@plannotator/ui/components/blocks/QuestionChange';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { ImageLightbox } from './viewerParts';
import { cloudMediaNotSent, inboxMessageImageUrl, namedImageUrl } from './images';
import { fileAwayOf, fileNowSha, useMarksVersion } from './data/artifactMarks';
import { inboxUrl, machineOf } from './inboxUrl';
import { choiceName } from './optionSets';
import { pairOf } from './comparePair';
import { pictureKey, usePictureComments, type PictureFile } from './pictureComments';
import type { LightboxRegionComments } from '@plannotator/ui/components/ImageLightbox';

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
  /** Its file, where it takes comments (pictureComments.tsx); absent: no Comment tool. */
  file?: PictureFile;
}
/** Pictures to step through, and the place of the one opened. */
export interface LightboxPictures {
  pictures: LightboxPicture[];
  index: number;
}

/** The kept file of a picture whose thread takes comments. */
export const pictureFile = ({ id, name, ref }: Pick<InboxInlineImage, 'id' | 'name' | 'ref'>, threadId: string): PictureFile => ({ id, name, ref, threadId });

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
  /** The thread its pictures' comments go to; absent: they take none. */
  threadId?: string,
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
      file: kept && threadId ? pictureFile(kept, threadId) : undefined,
    });
  });
  return pictures.length > 0 ? { pictures, index } : null;
}

/** A card's pictures, a before and after one stop, named by its choice and its place. `fileOf`: the kept file, not the card's smaller copy. */
export function cardPictures({ steps, index, labels }: QuestionPictureSet, fileOf: (url: string) => Pick<LightboxPicture, 'src' | 'open' | 'file'> | null): LightboxPictures {
  return {
    index,
    pictures: steps.map((s) => {
      const name = [s.choice >= 0 ? choiceName(labels[s.choice]!, s.choice, labels) : '', s.where].filter(Boolean).join(' · ') || s.alt || 'Picture';
      const kept = s.before ? null : fileOf(s.url);
      return { name, src: kept?.src ?? s.url, alt: s.before ? '' : s.alt, before: s.before, open: kept?.open, file: kept?.file };
    }),
  };
}

/** ui's lightbox over those pictures. A finger swipes through them (approval "inbox-image-swipe"). */
export function PicturesLightbox(props: LightboxPictures & { onClose: () => void }) {
  // One in the Trash or removed takes no comments, as in the file viewer.
  const marks = useMarksVersion();
  const pictures = useMemo(() => props.pictures.map((p) => (p.file && fileAwayOf(p.file.id) ? { ...p, file: undefined } : p)), [props.pictures, marks]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = useMemo(() => [...new Map(pictures.flatMap((p) => (p.file ? [[pictureKey(p.file), p.file] as const] : []))).values()], [pictures]);
  return files.length > 0 ? <Commented {...props} pictures={pictures} files={files} /> : <Lightbox {...props} pictures={pictures} />;
}

function Commented({ files, ...props }: LightboxPictures & { onClose: () => void; files: readonly PictureFile[] }) {
  return <Lightbox {...props} regions={usePictureComments(files)} />;
}

function Lightbox({ pictures, index, onClose, regions }: LightboxPictures & { onClose: () => void; regions?: LightboxRegionComments }) {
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
        pictures.length > 1 || shown.before || shown.open || shown.file
          ? pictures.map((p) => ({ src: p.src, alt: p.alt ?? p.name, name: p.name, tools: tools(p), ...(p.file ? { writtenSrc: pictureKey(p.file), blockId: 'image' } : {}), ...(p.before ? pairOf(p.before, p.src, p.name, phone) : {}) }))
          : undefined
      }
      regions={regions}
      swipe
      closeBeside
      countUnder
      // The place opened, not the first picture with that URL: a picture two choices share opens as the one zoomed.
      at={index}
      onClose={onClose}
    />
  );
}
