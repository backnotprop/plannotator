/**
 * The copy of a picture the viewer draws at Fit (and the read-ahead decodes, fileStage.ts): the smallest of the
 * Inbox's scaled widths that still covers the picture's drawn size on this screen (its CSS size at Fit times the
 * device's pixel ratio, at most 2), so a 2880-wide screenshot shown 700 pixels wide decodes about 6 MB instead of
 * 21 MB. The original when no copy is smaller than the picture, when the copy would have to be larger than the
 * picture (never upscaled), for a picture whose size is not recorded or no longer describes the bytes drawn (a file
 * changed on disk since it was sent: recordedSizeHolds), and for anything but a PNG or a JPEG (an SVG
 * stays sharp at any size, a GIF moves). The viewer swaps to the original once a zoom asks for more pixels than the
 * copy has (ui's ImageZoomStage `preview`), so Actual size always shows the original's own pixels.
 */
import { useEffect, useMemo, useState } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { FitAxis, ZoomPreview } from '@plannotator/ui/components/ImageZoomStage';
import { imageFitAxis } from './attachments';
import { scaledImageUrl } from './images';
import { isPhone } from './phone';

/** The Inbox's copy widths the viewer may draw (packages/server/inbox-image-scale.ts serves them; 1600 and 800 are made when a picture is stored). */
export const VIEWER_COPY_WIDTHS = [800, 1600] as const;
/** The pixel ratio a copy is chosen for, at most (a 3x phone draws a 2x copy). */
export const MAX_COPY_RATIO = 2;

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
  return { src: sha256 ? `${scaled}&h=${sha256}` : scaled, width };
}

/**
 * Whether the bytes a version draws are the bytes the recorded width and height describe (read when the picture was
 * sent): the version sent, or the file as it is now while it is still those bytes. A file changed on disk may be
 * another size, so it is drawn as itself, never a copy laid out at the old size.
 */
export function recordedSizeHolds(attachment: Pick<InboxAttachmentState, 'sent_sha256' | 'current'>, version: 'current' | 'sent'): boolean {
  return version === 'sent' || (attachment.current !== null && attachment.current.sha256 === attachment.sent_sha256);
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
 * shows), or null for the original: only while the recorded size holds (recordedSizeHolds), chosen for the viewer's
 * Fit axis. The address names the sent bytes' hash (`h`), which are the bytes drawn.
 */
export function viewerCopy(url: string, attachment: InboxAttachmentState, version: 'current' | 'sent', box = viewerBox(), ratio = copyRatio(), phone = phoneNow()): { src: string; width: number } | null {
  const { width, height } = attachment;
  if (!width || !height || !recordedSizeHolds(attachment, version)) return null;
  return fittedImage(url, attachment, attachment.sent_sha256, box, ratio, imageFitAxis({ width, height }, phone));
}

/** Whether an image route's ETag (`"<sha256>"`) names these bytes. */
export function etagNames(etag: string | null, sha256: string): boolean {
  return etag !== null && etag.replace(/^W\//, '').replace(/"/g, '') === sha256;
}

/**
 * The viewer's preview (ui's ImageZoomStage `preview`) for a picture, chosen once its stage is measured. The file as
 * it is now may have changed on disk without the window hearing (its record refreshes on a thread record or focus,
 * and the copy's address is cached for good): once the picture is `shown`, in idle time, one HEAD of the original
 * asks the Inbox for its hash, and a hash that is not the sent bytes' drops the copy, so the original draws, at its
 * own size. The step itself makes no request for it.
 */
export function useViewerCopy(src: string, attachment: InboxAttachmentState, version: 'current' | 'sent', measured: boolean, shown: boolean, phone: boolean): ZoomPreview | undefined {
  const [stale, setStale] = useState<string | null>(null);
  const holds = recordedSizeHolds(attachment, version);
  const preview = useMemo<ZoomPreview | undefined>(() => {
    if (!measured || !attachment.width || !attachment.height) return undefined;
    const copy = viewerCopy(src, attachment, version, viewerBox(), copyRatio(), phone);
    return copy ? { ...copy, size: { width: attachment.width, height: attachment.height }, ratio: copyRatio() } : undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, measured, holds]);
  const recheck = preview !== undefined && version === 'current' && shown;
  useEffect(() => {
    if (!recheck || typeof fetch !== 'function') return;
    const abort = new AbortController();
    const run = () =>
      fetch(src, { method: 'HEAD', cache: 'no-store', signal: abort.signal })
        .then((answer) => {
          if (answer.ok && answer.headers.get('etag') && !etagNames(answer.headers.get('etag'), attachment.sent_sha256)) setStale(src);
        })
        .catch(() => {});
    const idle = typeof requestIdleCallback === 'function' ? requestIdleCallback(run, { timeout: 2000 }) : setTimeout(run, 200);
    return () => {
      abort.abort();
      if (typeof requestIdleCallback === 'function') cancelIdleCallback(idle as number);
      else clearTimeout(idle as ReturnType<typeof setTimeout>);
    };
  }, [recheck, src, attachment.sent_sha256]);
  return stale === src ? undefined : preview;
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
