/**
 * The pictures an agent's page may draw by name (experimental `views`; ui artifactPort.ts `PageFiles`): the pictures
 * attached to the page's own message, and nothing else. The page writes `<img src="harbor-001.png">`; its frame
 * guard asks for the bytes once the picture is near the screen, and the window fetches them here, through the
 * attachment route (on the machine that owns the message: `attachmentImageUrl`), as the bytes sent with the message.
 * A picture drawn smaller than it is comes from the Inbox's scaled copy that still covers it on this screen (the
 * viewer's copies, made when the picture was stored), else whole. The bytes go to the frame as a Blob and are not
 * kept here.
 */
import type { InboxAttachment } from '@plannotator/core/inbox-attachments';
import type { PageFiles } from '@plannotator/ui/components/html-viewer/artifactPort';
import { attachmentImageUrl } from '../../attachments';
import { hasCopies, VIEWER_COPY_WIDTHS } from '../../fittedImage';
import { scaledImageUrl } from '../../images';

type Picture = Pick<InboxAttachment, 'id' | 'name' | 'path' | 'kind' | 'width' | 'height' | 'sent_sha256'>;

/** The copy's width for a picture drawn `px` device pixels wide, or null for the whole picture. */
export function pageFileCopyWidth(picture: Pick<Picture, 'name' | 'width'>, px: number): number | null {
  if (!(px > 0) || !picture.width || !hasCopies(picture)) return null;
  return VIEWER_COPY_WIDTHS.find((copy) => copy >= px && copy < picture.width!) ?? null;
}

/** A message's pictures as its page may name them: the file's name, and its folder and name (`shots/a.png`). First wins. */
export function pageFilesOf(attachments: readonly Picture[] | undefined): PageFiles | undefined {
  const byName = new Map<string, Picture>();
  for (const picture of attachments ?? []) {
    if (picture.kind !== 'image') continue;
    const parts = picture.path.split(/[\\/]/).filter(Boolean);
    for (const name of [picture.name, parts.slice(-2).join('/')]) if (name && !byName.has(name)) byName.set(name, picture);
  }
  if (byName.size === 0) return undefined;
  return {
    list: [...byName].map(([name, picture]) => ({ name, width: picture.width, height: picture.height })),
    async load(name, px) {
      const picture = byName.get(name);
      if (!picture) return null;
      const whole = attachmentImageUrl(picture, 'sent');
      const copy = pageFileCopyWidth(picture, px);
      const response = await fetch(copy === null ? whole : `${scaledImageUrl(whole, copy)}&h=${picture.sent_sha256}`);
      return response.ok ? response.blob() : null;
    },
  };
}
