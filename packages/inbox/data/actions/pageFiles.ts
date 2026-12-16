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
    list: [...byName].map(([name, picture]) => ({ name, width: picture.width, height: picture.height, copies: picture.width && hasCopies(picture) ? VIEWER_COPY_WIDTHS.filter((copy) => copy < picture.width!) : [] })),
    keyOf(name, px) {
      const picture = byName.get(name);
      return picture ? `${picture.id}:${pageFileCopyWidth(picture, px) ?? 'whole'}` : `?${name}`;
    },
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

/** A picture's address as the frame guard names it (frame-guard.ts `nameOf`): `./a.png`, `a.png?v=2` → `a.png`; an address elsewhere → null. */
function drawnName(src: string): string | null {
  let name = src.trim();
  while (name.startsWith('./')) name = name.slice(2);
  if (name === '' || name.startsWith('#') || name.startsWith('?') || name.startsWith('//')) return null;
  if (name.startsWith('/')) name = name.slice(name.lastIndexOf('/') + 1);
  if (name === '') return null;
  const end = Math.min(...['/', '?', '#'].map((mark) => (name.indexOf(mark) < 0 ? name.length : name.indexOf(mark))));
  const colon = name.indexOf(':');
  if (colon >= 0 && colon < end) return null;
  name = name.replace(/[?#].*$/, '');
  try { return decodeURIComponent(name); } catch { return name; }
}

const IMG_SRC = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

/**
 * The ids of a message's pictures its own html blocks draw by name, read from the blocks' text (so known before
 * the first paint, never from what has loaded). A name a page builds in script is not seen: its picture stays laid
 * out under the message as before.
 */
export function pageDrawnIds(blocks: readonly { content: string }[], attachments: readonly Picture[] | undefined): ReadonlySet<string> {
  if (blocks.length === 0) return EMPTY;
  const byName = new Map<string, string>();
  for (const picture of attachments ?? []) {
    if (picture.kind !== 'image') continue;
    const parts = picture.path.split(/[\\/]/).filter(Boolean);
    for (const name of [picture.name, parts.slice(-2).join('/')]) if (name && !byName.has(name)) byName.set(name, picture.id);
  }
  const ids = new Set<string>();
  for (const block of blocks) {
    for (const match of block.content.matchAll(IMG_SRC)) {
      const raw = match[1] ?? match[2] ?? match[3] ?? '';
      const name = drawnName(raw.replace(/&amp;/g, '&'));
      const id = name === null ? undefined : byName.get(name);
      if (id) ids.add(id);
    }
  }
  return ids.size > 0 ? ids : EMPTY;
}
const EMPTY: ReadonlySet<string> = new Set();
