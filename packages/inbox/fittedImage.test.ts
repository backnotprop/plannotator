/**
 * The copy the viewer draws a picture from at Fit (fittedImage.ts). What regresses without it: a screenshot drawn
 * 700 pixels wide decoded at 2880 (memory grows step after step), or the other way, a copy drawn soft because it
 * is smaller than the screen's pixels, an upscaled "copy" bigger than the picture, a moving GIF frozen, an SVG
 * rasterised.
 */
import { expect, test } from 'bun:test';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { fittedCopyWidth, fittedImage } from './fittedImage';

const picture = (name: string, width?: number, height?: number) => ({ name, width, height }) as Pick<InboxAttachmentState, 'name' | 'width' | 'height'>;
const screenshot = picture('checkout.png', 2880, 1800);

test('the smallest copy that covers the drawn size times the pixel ratio', () => {
  // A desktop pane 700 CSS wide: 700 at 1x needs 800; at 2x needs 1400, so 1600.
  expect(fittedCopyWidth(screenshot, { width: 700, height: 600 }, 1)).toBe(800);
  expect(fittedCopyWidth(screenshot, { width: 700, height: 600 }, 2)).toBe(1600);
  // A phone 366 CSS wide at 3x is chosen for 2x: 732, so 800.
  expect(fittedCopyWidth(screenshot, { width: 366, height: 700 }, 3)).toBe(800);
  // Fit is bound by the height too: a short box draws the picture narrower.
  expect(fittedCopyWidth(screenshot, { width: 2000, height: 200 }, 2)).toBe(800);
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
