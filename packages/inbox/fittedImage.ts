/**
 * The copy of a picture the viewer draws at Fit (and the read-ahead decodes, fileStage.ts): the smallest of the
 * Inbox's scaled widths that still covers the picture's drawn size on this screen (its CSS size at Fit times the
 * device's pixel ratio, at most 2), so a 2880-wide screenshot shown 700 pixels wide decodes about 6 MB instead of
 * 21 MB. The original when no copy is smaller than the picture, when the copy would have to be larger than the
 * picture (never upscaled), for a picture whose size is not recorded, and for anything but a PNG or a JPEG (an SVG
 * stays sharp at any size, a GIF moves). The viewer swaps to the original once a zoom asks for more pixels than the
 * copy has (ui's ImageZoomStage `preview`), so Actual size always shows the original's own pixels.
 */
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { scaledImageUrl } from './images';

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

/** The copy's width for a picture drawn at Fit in `box` (CSS pixels) at pixel ratio `ratio`, or null for the original. */
export function fittedCopyWidth(picture: Picture, box: FitBox, ratio: number): number | null {
  const { width, height } = picture;
  if (!width || !height || !hasCopies(picture) || box.width <= 0 || box.height <= 0) return null;
  const fit = Math.min(1, box.width / width, box.height / height);
  const needed = width * fit * Math.min(MAX_COPY_RATIO, Math.max(1, ratio));
  return VIEWER_COPY_WIDTHS.find((copy) => copy >= needed && copy < width) ?? null;
}

/** The fitted copy's address (`?w=` and the bytes' hash, so it is cached for good), and its width; null: draw the original. */
export function fittedImage(url: string, picture: Picture, sha256: string | null | undefined, box: FitBox, ratio = copyRatio()): { src: string; width: number } | null {
  const width = fittedCopyWidth(picture, box, ratio);
  if (width === null) return null;
  const scaled = scaledImageUrl(url, width);
  if (scaled === url) return null;
  return { src: sha256 ? `${scaled}&h=${sha256}` : scaled, width };
}

/** The bytes' hash for a version of an attachment, when known. */
export function versionSha(attachment: Pick<InboxAttachmentState, 'sent_sha256' | 'current'>, version: 'current' | 'sent'): string | null {
  return version === 'sent' ? attachment.sent_sha256 : (attachment.current?.sha256 ?? null);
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
  return fittedImage(url, attachment, versionSha(attachment, version), viewerBox())?.src ?? url;
}
