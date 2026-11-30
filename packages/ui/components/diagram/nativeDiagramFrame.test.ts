/**
 * A drawing shown in a message, beside a thread, on a phone or in a page sits in a frame that hugs it: the frame's
 * height follows the drawing's shape at the frame's width, and the drawing opens fitted to that width with a small
 * even margin, clear of the zoom strip and Ask AI in the bottom band. A frame at its maximum keeps that width and the
 * rest is a pan away.
 */
import { expect, test } from 'bun:test';
import { FRAME_FIT, FRAME_MIN_HEIGHT, frameFit, frameHeight } from './nativeDiagramFrame';
import { fitWidthInHost } from './useDiagramViewport';

const shapes = {
  harbor: { width: 1310, height: 640 },
  wide: { width: 2200, height: 560 },
  tall: { width: 900, height: 1500 },
};
// A message at 1440 px, the thread beside an open file, a phone.
const widths = [686, 372, 358];
const MESSAGE_MAX = 512;

test('the frame is as tall as the drawing at the frame’s width, plus the margin and the controls band', () => {
  for (const content of Object.values(shapes)) {
    for (const width of widths) {
      const scale = (width - FRAME_FIT.pad * 2) / content.width;
      const hug = Math.ceil(content.height * scale + FRAME_FIT.pad + FRAME_FIT.bottom);
      expect(frameFit(width, content).height).toBe(hug);
      expect(frameHeight(width, content, MESSAGE_MAX)).toBe(Math.max(FRAME_MIN_HEIGHT, Math.min(hug, MESSAGE_MAX)));
    }
  }
  // The old frame was a fixed 512 px whatever the shape: a wide drawing in a message now takes well under half of it.
  expect(frameHeight(686, shapes.wide, MESSAGE_MAX)).toBeLessThan(MESSAGE_MAX / 2);
});

test('the drawing opens fitted to the frame’s width, with the same margin at its sides and top, above the controls band', () => {
  for (const content of [shapes.harbor, shapes.wide]) {
    for (const width of widths) {
      const height = frameHeight(width, content, MESSAGE_MAX);
      const view = fitWidthInHost({ width, height }, content, FRAME_FIT);
      const right = width - (view.x + content.width * view.scale);
      expect(view.x).toBeCloseTo(FRAME_FIT.pad, 5);
      expect(right).toBeCloseTo(FRAME_FIT.pad, 5);
      expect(view.y).toBeGreaterThanOrEqual(FRAME_FIT.pad);
      // Nothing of the drawing reaches the band the zoom strip and Ask AI stand in.
      expect(view.y + content.height * view.scale).toBeLessThanOrEqual(height - FRAME_FIT.bottom + 0.5);
      // A frame at its minimum centres the drawing between the top margin and the band.
      if (height === FRAME_MIN_HEIGHT) expect(view.y - FRAME_FIT.pad).toBeCloseTo(height - FRAME_FIT.bottom - (view.y + content.height * view.scale), 5);
    }
  }
});

test('a drawing taller than the maximum keeps its width fit, starts at its top, and the rest is a pan away', () => {
  const height = frameHeight(686, shapes.tall, MESSAGE_MAX);
  expect(height).toBe(MESSAGE_MAX);
  const view = fitWidthInHost({ width: 686, height }, shapes.tall, FRAME_FIT);
  expect(view.x).toBeCloseTo(FRAME_FIT.pad, 5);
  expect(view.y).toBe(FRAME_FIT.pad);
  expect(view.y + shapes.tall.height * view.scale).toBeGreaterThan(height);
});

test('a drawing narrower than the frame stays at its own size, centred, and the frame hugs that', () => {
  const small = { width: 400, height: 300 };
  const height = frameHeight(686, small, MESSAGE_MAX);
  expect(height).toBe(300 + FRAME_FIT.pad + FRAME_FIT.bottom);
  const view = fitWidthInHost({ width: 686, height }, small, FRAME_FIT);
  expect(view.scale).toBe(1);
  expect(view.x).toBe((686 - 400) / 2);
});
