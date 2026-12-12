/**
 * The copy the viewer draws a picture from at Fit (fittedImage.ts). What regresses without it: a screenshot drawn
 * 700 pixels wide decoded at 2880 (memory grows step after step), or the other way, a copy drawn soft because it
 * is smaller than the screen's pixels, an upscaled "copy" bigger than the picture, a moving GIF frozen, an SVG
 * rasterised.
 */
import { expect, test } from 'bun:test';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { etagNames, fittedCopyWidth, fittedImage, viewerCopy, viewerImageUrl } from './fittedImage';

const picture = (name: string, width?: number, height?: number) => ({ name, width, height }) as Pick<InboxAttachmentState, 'name' | 'width' | 'height'>;
const screenshot = picture('checkout.png', 2880, 1800);

const SENT = 's'.repeat(64);
/** An attachment as the window holds it: sent as `SENT`, and the file on disk now hashed `now` (null: gone). */
const attached = (now: string | null, width = 2880, height = 1800) =>
  ({ id: 'att_1', name: 'checkout.png', width, height, sent_sha256: SENT, current: now === null ? null : { sha256: now, size: 1, mtime: '' } }) as InboxAttachmentState;
const URL_NOW = '/api/inbox/attachments/att_1/image';

test('a copy only while the recorded size describes the bytes drawn: the sent version, or the file still those bytes', () => {
  const box = { width: 700, height: 600 };
  expect(viewerCopy(URL_NOW, attached(SENT), 'current', box, 2, false)?.src).toBe(`${URL_NOW}?w=1600&h=${SENT}`);
  // Changed on disk (an overwritten screenshot may be another size) and its size not heard: drawn as itself, laid out at its own size.
  expect(viewerCopy(URL_NOW, attached('c'.repeat(64)), 'current', box, 2, false)).toBeNull();
  expect(viewerImageUrl(URL_NOW, attached('c'.repeat(64)), 'current')).toBe(URL_NOW);
  // Its sent version is still the bytes the size was read from.
  expect(viewerCopy(`${URL_NOW}?version=sent`, attached('c'.repeat(64)), 'sent', box, 2, false)?.src).toBe(`${URL_NOW}?version=sent&w=1600&h=${SENT}`);
  expect(viewerCopy(URL_NOW, attached(null), 'current', box, 2, false)).toBeNull();
});

test('a tall screenshot fitted to its width and a panorama fitted to its height get a copy that covers the size they are drawn at', () => {
  const box = { width: 700, height: 600 };
  // 1800 x 6000: fitted whole it would be 180 wide (an 800 copy at 2x); the viewer fits its width, 700 wide, so 1400 at 2x.
  const tall = picture('feed.png', 1800, 6000);
  expect(fittedCopyWidth(tall, box, 2)).toBe(800);
  expect(fittedCopyWidth(tall, box, 2, 'width')).toBe(1600);
  expect(viewerCopy(URL_NOW, attached(SENT, 1800, 6000), 'current', box, 2, false)?.width).toBe(1600);
  // 9000 x 1000: fitted to the height (600) it is drawn 5400 wide: no copy covers it, the original draws.
  expect(fittedCopyWidth(picture('pano.jpg', 9000, 1000), box, 1, 'height')).toBeNull();
  expect(viewerCopy(URL_NOW, attached(SENT, 9000, 1000), 'current', box, 1, false)).toBeNull();
  // On a phone a panorama fits whole: a copy again.
  expect(viewerCopy(URL_NOW, attached(SENT, 9000, 1000), 'current', { width: 366, height: 600 }, 2, true)?.width).toBe(800);
});

test("the image route's ETag names the bytes' hash, weak or strong", () => {
  expect(etagNames(`"${SENT}"`, SENT)).toBe(true);
  expect(etagNames(`W/"${SENT}"`, SENT)).toBe(true);
  expect(etagNames(`"${'c'.repeat(64)}"`, SENT)).toBe(false);
  expect(etagNames(null, SENT)).toBe(false);
});

test('the smallest copy that covers the drawn size times the pixel ratio', () => {
  // A desktop pane 700 CSS wide: 700 at 1x needs 800; at 2x needs 1400, so 1600.
  expect(fittedCopyWidth(screenshot, { width: 700, height: 600 }, 1)).toBe(800);
  expect(fittedCopyWidth(screenshot, { width: 700, height: 600 }, 2)).toBe(1600);
  // A phone 366 CSS wide at 3x covers 1098 device pixels: the 1600 copy, never the 800 upscaled.
  expect(fittedCopyWidth(screenshot, { width: 366, height: 700 }, 3)).toBe(1600);
  // Fit is bound by the height too: a short box draws the picture narrower.
  expect(fittedCopyWidth(screenshot, { width: 2000, height: 200 }, 2)).toBe(800);
});

test('a copy is never smaller than the device pixels it covers, up to a pixel ratio of 3', () => {
  const wide = picture('page.png', 4000, 1000);
  const box = (width: number) => ({ width, height: 2000 });
  // At 3x: 266 CSS pixels are 798 device pixels (the 800 copy); 267 are 801 (the 1600); 533 are 1599, 534 are 1602 (the original).
  expect(fittedCopyWidth(wide, box(266), 3)).toBe(800);
  expect(fittedCopyWidth(wide, box(267), 3)).toBe(1600);
  expect(fittedCopyWidth(wide, box(533), 3)).toBe(1600);
  expect(fittedCopyWidth(wide, box(534), 3)).toBeNull();
  // A ratio past 3 is chosen for 3: 450 CSS pixels at 4x pick the copy 3x needs (1350: the 1600), not the original.
  expect(fittedCopyWidth(wide, box(450), 4)).toBe(1600);
  // A copy as wide as the picture or wider is never asked for: a 1500-wide picture at 3x x 366 draws the original.
  expect(fittedCopyWidth(picture('narrow.png', 1500, 3000), { width: 366, height: 6000 }, 3)).toBeNull();
});

test('the original when no copy covers the drawn size, and never a copy as wide as the picture or wider', () => {
  // Drawn 1000 wide at 2x needs 2000: no copy is that wide.
  expect(fittedCopyWidth(screenshot, { width: 1000, height: 900 }, 2)).toBeNull();
  // A picture 1200 wide drawn 700 at 2x would need 1400: the 1600 copy would be an upscale.
  expect(fittedCopyWidth(picture('small.png', 1200, 800), { width: 700, height: 600 }, 2)).toBeNull();
  // A picture 800 wide is never asked as an 800 copy of itself.
  expect(fittedCopyWidth(picture('icon.png', 800, 600), { width: 300, height: 300 }, 1)).toBeNull();
});

test('an SVG, a GIF, a WebP and a picture of unknown size keep the original', () => {
  const box = { width: 700, height: 600 };
  expect(fittedCopyWidth(picture('diagram.svg', 2880, 1800), box, 2)).toBeNull();
  expect(fittedCopyWidth(picture('loading.gif', 2880, 1800), box, 2)).toBeNull();
  expect(fittedCopyWidth(picture('photo.webp', 2880, 1800), box, 2)).toBeNull();
  expect(fittedCopyWidth(picture('checkout.png'), box, 2)).toBeNull();
  expect(fittedCopyWidth(picture('photo.JPG', 4000, 3000), box, 2)).toBe(1600);
});

test('the address asks the Inbox for that width and names the bytes, so it is cached for good', () => {
  const sha = 'b'.repeat(64);
  expect(fittedImage('/api/inbox/attachments/att_1/image', screenshot, sha, { width: 700, height: 600 }, 2)).toEqual({
    src: `/api/inbox/attachments/att_1/image?w=1600&h=${sha}`,
    width: 1600,
  });
  expect(fittedImage('/api/inbox/attachments/att_1/image?version=sent', screenshot, null, { width: 700, height: 600 }, 2)?.src).toBe(
    '/api/inbox/attachments/att_1/image?version=sent&w=1600',
  );
  // Not an Inbox image route (a tour's asset): drawn as it is.
  expect(fittedImage('/tour/checkout.png', screenshot, sha, { width: 700, height: 600 }, 2)).toBeNull();
});
