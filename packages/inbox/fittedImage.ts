/**
 * The copy of a picture the viewer draws at Fit (and the read-ahead decodes, fileStage.ts): the smallest of the
 * Inbox's scaled widths that still covers the picture's drawn size on this screen (its CSS size at Fit times the
 * device's pixel ratio, at most 3: a 3x phone gets every device pixel it shows), so a 2880-wide screenshot shown 700
 * pixels wide decodes about 6 MB instead of 21 MB. The original when no copy is smaller than the picture, when the
 * copy would have to be larger than the picture (never upscaled), for a picture whose size is not known (not recorded,
 * or a file changed on disk the Inbox has not described yet: pictureNow.ts), and for anything but a PNG or a JPEG (an
 * SVG stays sharp at any size, a GIF moves). The viewer swaps to the original once a zoom asks for more pixels than the
 * copy has (ui's ImageZoomStage `preview`), so Actual size always shows the original's own pixels.
 */
import { useEffect, useMemo, useState } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { FitAxis, ZoomPreview } from '@plannotator/ui/components/ImageZoomStage';
import { imageFitAxis } from './attachments';
import { namedImageUrl, scaledImageUrl } from './images';
import { isPhone } from './phone';
import { askPicture, etagSha, pictureNow } from './pictureNow';

/** The Inbox's copy widths the viewer may draw (packages/server/inbox-image-scale.ts serves them; 1600 and 800 are made when a picture is stored). */
export const VIEWER_COPY_WIDTHS = [800, 1600] as const;
/** The pixel ratio a copy is chosen for, at most (a 3x phone's copy covers all its device pixels). */
export const MAX_COPY_RATIO = 3;

export interface FitBox {
  width: number;
  height: number;
}

type Picture = Pick<InboxAttachmentState, 'name' | 'width' | 'height'>;

/** This screen's pixel ratio for choosing a copy (1 to MAX_COPY_RATIO). */
export function copyRatio(): number {
  const ratio = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  return Math.min(MAX_COPY_RATIO, Math.max(1, Number.isFinite(ratio) && ratio > 0 ? ratio : 1));
}

/** Whether a picture of this name can be drawn from a smaller copy (a PNG or a JPEG: the kinds the Inbox scales). */
export function hasCopies(picture: Pick<Picture, 'name'>): boolean {
  return /\.(png|jpe?g)$/i.test(picture.name);
}

/**
 * The copy's width for a picture drawn at Fit in `box` (CSS pixels) at pixel ratio `ratio`, or null for the original.
 * `axis` is the viewer's Fit (imageFitAxis): a tall screenshot fits the box's width and a panorama its height, so
 * they are drawn larger than the whole picture fitted in the box, and the copy must cover that.
 */
export function fittedCopyWidth(picture: Picture, box: FitBox, ratio: number, axis: FitAxis = 'contain'): number | null {
  const { width, height } = picture;
  if (!width || !height || !hasCopies(picture) || box.width <= 0 || box.height <= 0) return null;
  const across = box.width / width;
  const down = box.height / height;
  const fit = Math.min(1, axis === 'width' ? across : axis === 'height' ? down : Math.min(across, down));
  const needed = width * fit * Math.min(MAX_COPY_RATIO, Math.max(1, ratio));
  return VIEWER_COPY_WIDTHS.find((copy) => copy >= needed && copy < width) ?? null;
}

/** The fitted copy's address (`?w=` and the bytes' hash, so it is cached for good), and its width; null: draw the original. */
export function fittedImage(url: string, picture: Picture, sha256: string | null | undefined, box: FitBox, ratio = copyRatio(), axis: FitAxis = 'contain'): { src: string; width: number } | null {
  const width = fittedCopyWidth(picture, box, ratio, axis);
  if (width === null) return null;
  const scaled = scaledImageUrl(url, width);
  if (scaled === url) return null;
  return { src: namedImageUrl(scaled, sha256), width };
}

function phoneNow(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && isPhone();
  } catch {
    return false;
  }
}

/**
 * The copy the viewer draws an attachment from at Fit (and the read-ahead decodes, and the swipe's neighbour picture
 * shows), or null for the original: chosen for the viewer's Fit axis from the bytes the version draws and their size
 * (pictureNow.ts: the recorded size while the file is the bytes sent, else what the Inbox last said of it). The
 * address names those bytes' hash (`h`).
 */
export function viewerCopy(url: string, attachment: InboxAttachmentState, version: 'current' | 'sent', box = viewerBox(), ratio = copyRatio(), phone = phoneNow()): { src: string; width: number } | null {
  const now = pictureNow(attachment, version);
  if (!now) return null;
  return fittedImage(url, { name: attachment.name, width: now.width, height: now.height }, now.sha256, box, ratio, imageFitAxis(now, phone));
}

/** Whether an image route's ETag (`"<sha256>"`) names these bytes. */
export function etagNames(etag: string | null, sha256: string): boolean {
  return etagSha(etag) === sha256;
}

/** What the viewer draws at Fit: the copy (ui's ImageZoomStage `preview`), or none; and the picture's own size when known. */
export interface ViewerDraw {
  preview: ZoomPreview | undefined;
  size: { width: number; height: number } | undefined;
}

/** Loads and decodes a picture before it is drawn (a failure is left to the viewer). */
function decoded(url: string): Promise<void> {
  if (typeof Image === 'undefined') return Promise.resolve();
  const img = new Image();
  img.src = url;
  return typeof img.decode === 'function' ? img.decode().catch(() => {}) : Promise.resolve();
}

/**
 * The viewer's copy for a picture, chosen once its stage is measured. The file as it is now may have changed on disk
 * without the window hearing (its record refreshes on a thread record or focus); a step to a neighbour the read-ahead
 * asked about already draws what the Inbox said (pictureNow.ts). Once the picture is `shown`, in idle time, one HEAD
 * of the original asks again; another hash is drawn only once its picture has decoded, and with its size, so the box
 * and the picture change in one frame (never the new picture in the old box). With no size in the answer, the copy
 * goes and the original draws at its own size. The step itself makes no request for it.
 */
export function useViewerCopy(src: string, attachment: InboxAttachmentState, version: 'current' | 'sent', measured: boolean, shown: boolean, phone: boolean): ViewerDraw {
  const [stale, setStale] = useState<string | null>(null);
  const [, heardMore] = useState(0);
  const now = pictureNow(attachment, version);
  const preview = useMemo<ZoomPreview | undefined>(() => {
    if (!measured || !now) return undefined;
    const copy = viewerCopy(src, attachment, version, viewerBox(), copyRatio(), phone);
    return copy ? { ...copy, size: { width: now.width, height: now.height }, ratio: copyRatio() } : undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, measured, now?.sha256, now?.width, now?.height]);
  const drawn = now?.sha256 ?? null;
  // An original draws the file as it is now by itself (its address is revalidated); a copy names a hash.
  const recheck = preview !== undefined && version === 'current' && shown;
  useEffect(() => {
    if (!recheck) return;
    const abort = new AbortController();
    const run = () =>
      askPicture(src, attachment, abort.signal)
        .then(async (answer) => {
          if (!answer || answer.sha256 === drawn || abort.signal.aborted) return;
          if (!answer.size) return setStale(src);
          await decoded(viewerCopy(src, attachment, version, viewerBox(), copyRatio(), phone)?.src ?? src);
          if (!abort.signal.aborted) heardMore((n) => n + 1);
        })
        .catch(() => {});
    const idle = typeof requestIdleCallback === 'function' ? requestIdleCallback(run, { timeout: 2000 }) : setTimeout(run, 200);
    return () => {
      abort.abort();
      if (typeof requestIdleCallback === 'function') cancelIdleCallback(idle as number);
      else clearTimeout(idle as ReturnType<typeof setTimeout>);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recheck, src, drawn]);
  if (stale === src) return { preview: undefined, size: undefined };
  return { preview, size: now ? { width: now.width, height: now.height } : undefined };
}

/**
 * The viewer's picture box (CSS pixels, its padding taken off), as it last measured it: the read-ahead chooses the
 * same copy the viewer will. Before any viewer has measured, a guess from the window (the pane is most of it).
 */
let lastBox: FitBox | null = null;
export function rememberViewerBox(box: FitBox): void {
  if (box.width > 0 && box.height > 0) lastBox = box;
}
export function viewerBox(): FitBox {
  if (lastBox) return lastBox;
  if (typeof window === 'undefined') return { width: 1024, height: 768 };
  return { width: Math.round(window.innerWidth * 0.6), height: Math.round(window.innerHeight * 0.8) };
}

/** The address the viewer draws an attachment from at Fit, in the viewer's last box: the copy, or the original. */
export function viewerImageUrl(url: string, attachment: InboxAttachmentState, version: 'current' | 'sent'): string {
  return viewerCopy(url, attachment, version)?.src ?? url;
}
