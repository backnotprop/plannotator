/**
 * A drawing shown in a message, beside a thread, on a phone or in a page sits in a frame that hugs it: the frame's
 * height follows the drawing's shape at the frame's width, and the drawing opens fitted to that width with a small
 * even margin, clear of the zoom strip and Ask AI in the bottom band. A frame at its maximum keeps that width and the
 * rest is a pan away.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FRAME_FIT, FRAME_MIN_HEIGHT, FRAME_NARROW_MAX, frameFit, frameFitAt, frameHeight } from './nativeDiagramFrame';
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
  // The harbor drawing as the renderer draws it (1353 x 721) and a wide one, in a message, beside a thread, on a phone.
  const harborDrawn = { width: 1353, height: 721 };
  // (Beside a thread and on a phone the band is the touch-sized strip's, 20 px taller.)
  expect(widths.map(w => frameFit(w, harborDrawn).height)).toEqual([405, 258, 250]);
  expect(widths.map(w => frameHeight(w, harborDrawn, MESSAGE_MAX))).toEqual([405, 258, 250]);
  expect(widths.map(w => frameFit(w, shapes.wide).height)).toEqual([221, 161, 158]);
  // Flatter than the minimum beside a thread and on a phone: the frame keeps room for a note.
  expect(widths.map(w => frameHeight(w, shapes.wide, MESSAGE_MAX))).toEqual([221, FRAME_MIN_HEIGHT, FRAME_MIN_HEIGHT]);
  // A tall drawing stops at the message's maximum.
  expect(frameHeight(686, shapes.tall, MESSAGE_MAX)).toBe(MESSAGE_MAX);
  // The old frame was a fixed 512 px whatever the shape: a wide drawing in a message now takes well under half of it.
  expect(frameHeight(686, shapes.wide, MESSAGE_MAX)).toBeLessThan(MESSAGE_MAX / 2);
});

test('the drawing opens fitted to the frame’s width, with the same margin at its sides and top, above the controls band', () => {
  for (const content of [shapes.harbor, shapes.wide]) {
    for (const width of widths) {
      const height = frameHeight(width, content, MESSAGE_MAX);
      const fit = frameFitAt(width);
      const view = fitWidthInHost({ width, height }, content, fit);
      const right = width - (view.x + content.width * view.scale);
      expect(view.x).toBeCloseTo(fit.pad, 5);
      expect(right).toBeCloseTo(fit.pad, 5);
      expect(view.y).toBeGreaterThanOrEqual(fit.pad);
      // Nothing of the drawing reaches the band the zoom strip and Ask AI stand in.
      expect(view.y + content.height * view.scale).toBeLessThanOrEqual(height - fit.bottom + 0.5);
      // A frame at its minimum centres the drawing between the top margin and the band.
      if (height === FRAME_MIN_HEIGHT) expect(view.y - fit.pad).toBeCloseTo(height - fit.bottom - (view.y + content.height * view.scale), 5);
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

test('Fit, once asked for, shows the whole of a drawing taller than its frame, in the room above the controls band', () => {
  for (const width of widths) {
    const height = frameHeight(width, shapes.tall, MESSAGE_MAX);
    const fit = frameFitAt(width);
    const first = fitWidthInHost({ width, height }, shapes.tall, fit);
    const whole = fitWidthInHost({ width, height }, shapes.tall, fit, true);
    expect(first.y + shapes.tall.height * first.scale).toBeGreaterThan(height - fit.bottom);
    expect(whole.y).toBeGreaterThanOrEqual(fit.pad);
    expect(whole.y + shapes.tall.height * whole.scale).toBeLessThanOrEqual(height - fit.bottom + 0.5);
    expect(whole.x).toBeGreaterThanOrEqual(fit.pad);
  }
  // A drawing the frame already hugs looks the same either way: Fit does not jump.
  for (const width of widths) {
    const height = frameHeight(width, shapes.harbor, MESSAGE_MAX);
    const fit = frameFitAt(width);
    expect(fitWidthInHost({ width, height }, shapes.harbor, fit, true)).toEqual(fitWidthInHost({ width, height }, shapes.harbor, fit));
  }
});

test('a drawing narrower than the frame stays at its own size, centred, and the frame hugs that', () => {
  const small = { width: 400, height: 300 };
  const height = frameHeight(686, small, MESSAGE_MAX);
  expect(height).toBe(300 + FRAME_FIT.pad + FRAME_FIT.bottom);
  const view = fitWidthInHost({ width: 686, height }, small, FRAME_FIT);
  expect(view.scale).toBe(1);
  expect(view.x).toBe((686 - 400) / 2);
});

test('a narrow frame keeps the drawing clear of its touch-sized zoom strip, as the stylesheet draws the strip', () => {
  // The strip's real size, read from the stylesheet: its height and its gap from the frame's bottom.
  const css = readFileSync(join(import.meta.dir, 'nativeDiagramReview.css'), 'utf8');
  const band = (rule: string) => {
    const m = /height: (\d+)px;[^}]*?bottom: max\((\d+)px|bottom: max\((\d+)px[^}]*?height: (\d+)px;/.exec(rule)!;
    return m[1] ? +m[1] + +m[2]! : +m[3]! + +m[4]!;
  };
  const wide = band(css.slice(css.indexOf('.ndr [data-diagram-zoom-strip], .ndr .ndr-ask-button {')));
  const narrowAt = css.indexOf(`@container (max-width: ${FRAME_NARROW_MAX}px)`);
  expect(narrowAt).toBeGreaterThan(-1);
  const narrow = band(css.slice(css.indexOf('.ndr [data-diagram-zoom-strip], .ndr .ndr-ask-button {', narrowAt)));
  expect(narrow).toBeGreaterThan(wide);
  expect(frameFitAt(FRAME_NARROW_MAX + 1).bottom).toBeGreaterThanOrEqual(wide);
  for (const width of [FRAME_NARROW_MAX, 390, 358]) {
    const fit = frameFitAt(width);
    expect(fit.bottom).toBeGreaterThanOrEqual(narrow);
    for (const content of [shapes.harbor, shapes.wide, { width: 300, height: 200 }]) {
      const height = frameHeight(width, content, MESSAGE_MAX);
      const view = fitWidthInHost({ width, height }, content, fit);
      // The drawing's lower edge stays above the strip's top.
      expect(view.y + content.height * view.scale).toBeLessThanOrEqual(height - narrow + 0.5);
    }
  }
});

test('the compact card’s icons and links take the old card’s 44px touch size under a finger and in a narrow frame', () => {
  const css = readFileSync(join(import.meta.dir, 'nativeDiagramReview.css'), 'utf8');
  // The rule inside the block that starts at `at` naming the compact card's icons: its selectors and declarations.
  const rule = (at: number) => {
    expect(at).toBeGreaterThan(-1);
    const start = css.indexOf('.ndr-compact-actions .ndr-icon-action,', at);
    expect(start).toBeGreaterThan(at);
    return css.slice(Math.max(css.lastIndexOf('}', start), css.lastIndexOf('{', start)) + 1, css.indexOf('}', start) + 1);
  };
  const coarse = rule(css.indexOf('@media (any-pointer: coarse)'));
  const narrow = rule(css.indexOf(`@container (max-width: ${FRAME_NARROW_MAX}px)`));
  for (const r of [coarse, narrow]) {
    expect(r).toContain('.ndr-compact-refs .ndr-link');
    expect(r).toContain('min-width: 44px; min-height: 44px;');
  }
  // In a narrow frame it is the old card's own rule.
  expect(narrow).toContain('.ndr-actions button');
});
