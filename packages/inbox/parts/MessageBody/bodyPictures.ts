import type { InboxInlineImage } from '@plannotator/core/inbox-types';
import { inboxInlineMediaKind } from '@plannotator/core/inbox-inline-media';
import { attachmentDownloadUrl } from '../../attachments';
import { attachmentPictureUrl, pictureFilm, type LightboxPicture, type LightboxPictures } from '../../choicePictures';
import type { PictureFile } from '../../pictureComments';

interface BodyMedia {
  refOf: (src: string) => string | null;
  imageOf: (src: string | null) => InboxInlineImage | null;
  viewOf: (image: InboxInlineImage | null) => (() => void) | undefined;
  fileOf: (image: InboxInlineImage | null) => PictureFile | undefined;
}

/** The message's own pictures and films, outside its question cards, in reading order, on the one opened. */
export function picturesOf(body: HTMLElement | null, src: string, alt: string, { refOf, imageOf, viewOf, fileOf }: BodyMedia): LightboxPictures {
  const one = (at: string, words: string, from?: Element): LightboxPicture => {
    const kept = imageOf(at);
    const film = kept && inboxInlineMediaKind(kept.ref) === 'video' ? pictureFilm({ ...kept, kind: 'video' }) : undefined;
    return {
      name: words || kept?.name || 'Picture',
      alt: words,
      // The kept file, not the text's copy (a wide picture shows a smaller one there).
      src: film?.src ?? (kept ? attachmentPictureUrl(kept.id) : at),
      film,
      from: from && (() => (from.isConnected ? from : null)),
      size: !film && kept?.width && kept.height ? { width: kept.width, height: kept.height } : undefined,
      open: viewOf(kept),
      download: kept ? attachmentDownloadUrl(kept) : undefined,
      file: fileOf(kept),
    };
  };
  const pictures: LightboxPicture[] = [];
  let index = -1;
  for (const media of body?.querySelectorAll<HTMLImageElement | HTMLVideoElement>('img, video[data-inline-media]') ?? []) {
    const at = media.getAttribute('src');
    if (!at || refOf(at) === null || media.hasAttribute('data-ib-broken') || media.closest('[data-question-key]')) continue;
    const film = media instanceof HTMLVideoElement;
    if (film ? !imageOf(at) || media.hidden : inboxInlineMediaKind(imageOf(at)?.ref ?? '') !== null) continue;
    if (index < 0 && at === src) index = pictures.length;
    pictures.push(one(at, film ? '' : (media as HTMLImageElement).alt, media));
  }
  return index >= 0 ? { pictures, index } : { pictures: [one(src, alt)], index: 0 };
}
