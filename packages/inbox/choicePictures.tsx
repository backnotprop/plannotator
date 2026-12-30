/**
 * The large viewer a picture or a film opens in (the person, 2026-12-19: "nine times out of ten I just want to open in a
 * lightbox"; films too since 2026-12-24): a question's choices, a card's pictures, a message's own, its files
 * (mediaLightbox.tsx), each with the Comment tool and, in ⋯, Open in viewer.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxAttachment, InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import { attachmentDownloadUrl, attachmentImageUrl, attachmentVideoUrl } from './attachments';
import type { QuestionPictureSet } from '@plannotator/ui/components/blocks/QuestionChange';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { ImageLightbox } from './viewerParts';
import { cloudMediaNotSent, inboxMessageImageUrl, namedImageUrl } from './images';
import { fileAwayOf, fileNowSha, useMarksVersion } from './data/artifactMarks';
import { mediaDraftOn, mediaDraftScope } from './boxDraftsReload';
import { inboxUrl, machineOf } from './inboxUrl';
import { choiceName } from './optionSets';
import { backBy } from './history';
import { singleKeysLive } from './shortcuts/guards';
import { pairOf } from './comparePair';
import { pictureKey, usePictureComments, type PictureFile } from './pictureComments';
import type { LightboxRegionComments } from '@plannotator/ui/components/ImageLightbox';
import type { LightboxAction, LightboxFilm } from '@plannotator/ui/components/lightboxImages';
import { readPlaybackRate, writePlaybackRate } from './components/PlaybackSpeed';

/** A picture the lightbox shows, with the name it is called by. */
export interface LightboxPicture {
  /** What it is, in a set that changes while it is open. */
  id?: string;
  name: string;
  src: string;
  /** The picture's own alt text, where its name is something else (a picture choice is named by its choice). */
  alt?: string;
  /** Today's picture: the lightbox compares it with `src`. */
  before?: string;
  /** Opens this picture in the file viewer, to annotate it (absent: a picture the Inbox has not kept). */
  open?: () => void;
  /** It is a film, played there. */
  film?: LightboxFilm;
  /** The small one it was opened from, and its own size. */
  from?: () => Element | null;
  size?: { width: number; height: number };
  /** Where its file downloads from. */
  download?: string;
  /** A file the agent asked to approve: its Approve or Send feedback. */
  verdict?: (sent: boolean) => ReactNode;
  /** Its file, where it takes comments (pictureComments.tsx); absent: no Comment tool. */
  file?: PictureFile;
}
/** Pictures to step through, and the place of the one opened. */
export interface LightboxPictures {
  pictures: LightboxPicture[];
  index: number;
}

/** The kept file of a picture whose thread takes comments. */
export const pictureFile = ({ id, name, ref, sent_sha256 }: Pick<InboxInlineImage, 'id' | 'name' | 'ref' | 'sent_sha256'>, threadId: string): PictureFile => ({ id, name, ref, sent_sha256, threadId });

/** The bytes of it on screen. */
const versionShown = (file: PictureFile): string | undefined => (file.sent ? file.sent_sha256 : (file.sha ?? fileNowSha(file.id, file.sent_sha256) ?? undefined));

/** It changed on disk under a comment half-written on the version sent, which is still there: that one opens. */
const opensAsSent = ({ file }: LightboxPicture): boolean =>
  !!file?.sent_sha256 && !file.readOnly && versionShown(file) !== file.sent_sha256 && mediaDraftOn(file.id, file.sent_sha256);

function asSent(p: LightboxPicture): LightboxPicture {
  const file = { ...p.file!, sent: true, sha: p.file!.sent_sha256 };
  const from = { id: file.id, sent_sha256: file.sent_sha256!, kind: 'video' };
  const src = p.film ? attachmentVideoUrl(from, 'sent') : attachmentImageUrl({ id: file.id, sent_sha256: file.sent_sha256 }, 'sent');
  return { ...p, file, src, size: undefined, film: p.film && { ...p.film, src, key: `${file.id}:${file.sent_sha256}` }, download: attachmentDownloadUrl(file, 'sent') };
}

/** The film of a kept file, as the lightbox plays it. */
export function pictureFilm(file: Pick<InboxAttachment, 'id' | 'kind' | 'sent_sha256' | 'duration_ms' | 'width' | 'height'>, version: 'current' | 'sent' = 'current'): LightboxFilm {
  return {
    src: attachmentVideoUrl(file, version),
    key: `${file.id}:${fileNowSha(file.id, file.sent_sha256) ?? ''}`,
    ...(file.duration_ms ? { span: file.duration_ms / 1000 } : {}),
    ...(file.width && file.height ? { ratio: file.width / file.height } : {}),
  };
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
  // As they opened, and until this closes: the version on screen never changes for a comment saved.
  const [sent] = useState(() => new Set(props.pictures.filter(opensAsSent).map((p) => p.file!.id)));
  const pictures = useMemo(() => (sent.size > 0 ? props.pictures.map((p) => (p.file && sent.has(p.file.id) ? asSent(p) : p)) : props.pictures), [props.pictures, sent]);
  // One that leaves the set, or changes, stays among them: the comment being written on it is saved there.
  const files = useRef(new Map<string, PictureFile>()).current;
  for (const { file } of pictures) if (file) files.set(pictureKey(file), file);
  const all = useMemo(() => [...files.values()], [pictures]); // eslint-disable-line react-hooks/exhaustive-deps
  return all.length > 0 ? <Commented {...props} pictures={pictures} files={all} /> : <Lightbox {...props} pictures={pictures} />;
}

function Commented({ files, ...props }: LightboxPictures & { onClose: () => void; files: readonly PictureFile[] }) {
  useMarksVersion();
  // One in the Trash or removed takes no new ones, as in the file viewer.
  const takes = (key: string) => !files.some((file) => pictureKey(file) === key && fileAwayOf(file.id));
  return <Lightbox {...props} regions={{ ...usePictureComments(files), takes }} />;
}

/** On a phone what is open large is a screen of its own: Back closes it, and its own close is that Back. */
function usePhoneBack(phone: boolean, onClose: () => void): (then?: () => void) => void {
  const close = useRef(onClose);
  close.current = onClose;
  const after = useRef<(() => void) | undefined>(undefined);
  const pushed = useRef(false);
  useEffect(() => {
    if (!phone) return;
    const { ibFrom: _, ...state } = (window.history.state ?? {}) as Record<string, unknown>;
    // One opened from another (a newer version) takes its entry.
    if (!state.ibPicture) window.history.pushState({ ...state, ibPicture: true }, '');
    pushed.current = true;
    const gone = () => {
      pushed.current = false;
      close.current();
      after.current?.();
    };
    window.addEventListener('popstate', gone);
    return () => window.removeEventListener('popstate', gone);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (then) => {
    after.current = then;
    if (pushed.current && backBy(1)) return;
    onClose();
    then?.();
  };
}

function Lightbox({ pictures, index, onClose, regions }: LightboxPictures & { onClose: () => void; regions?: LightboxRegionComments }) {
  const [shown] = useState(() => pictures[index]!);
  useMarksVersion();
  const phone = useIsMobile();
  const leave = usePhoneBack(phone, onClose);
  const actions = (p: LightboxPicture): LightboxAction[] => [
    ...(p.open
      ? [{
          label: 'Open in viewer',
          attributes: { 'data-lightbox-open-viewer': '' },
          onSelect: () => {
            // After the lightbox is gone: its unmount gives focus back to what opened it, which would take it from the viewer.
            leave(() => requestAnimationFrame(() => p.open!()));
          },
        }]
      : []),
    ...(p.download ? [{ label: 'Download', href: p.download, download: p.file?.name ?? p.name }] : []),
  ];
  return (
    <ImageLightbox
      src={shown.src}
      alt={shown.name}
      images={
        pictures.length > 1 || shown.before || shown.open || shown.file || shown.film || shown.download
          ? pictures.map((p) => ({
              id: p.id,
              src: p.src,
              alt: p.alt ?? p.name,
              name: p.name,
              from: p.from,
              size: p.size,
              verdict: p.verdict?.(!!p.file?.sent),
              actions: actions(p),
              ...(p.film ? { film: { rate: readPlaybackRate(), onRate: writePlaybackRate, from: p.from, ...p.film } } : {}),
              ...(p.file ? { writtenSrc: pictureKey(p.file), draftScope: mediaDraftScope(p.file.id), version: versionShown(p.file), blockId: p.film ? 'video' : 'image' } : {}),
              ...(p.before ? pairOf(p.before, p.src, p.name, phone) : {}),
            }))
          : undefined
      }
      regions={regions}
      isAway={(image) => {
        const id = image.id ?? pictures.find((p) => p.file && pictureKey(p.file) === image.writtenSrc)?.file?.id;
        return !!id && fileAwayOf(id) !== null;
      }}
      swipe
      singleKeys={singleKeysLive}
      closeBeside
      // The place opened, not the first picture with that URL: a picture two choices share opens as the one zoomed.
      at={index}
      onClose={() => leave()}
    />
  );
}
