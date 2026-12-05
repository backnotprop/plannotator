import { describe, expect, test } from 'bun:test';
import { svgDimensions } from '@plannotator/shared/review-image';
import { imagePreviewHeight } from './previewHeight';

const svg = (source: string) => {
  const size = svgDimensions(new TextEncoder().encode(source));
  return { bytes: source.length, width: size.width, height: size.height };
};

const base = { width: 900, mode: 'side' as const, zoom: 'fit' as const, dpr: 2 };

describe('the reserved height of an SVG preview matches what it draws', () => {
  test('an SVG with its own width and height: one row, labels above the 64 px box, one caption line', () => {
    const icon = svg('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"></svg>');
    expect(imagePreviewHeight({ ...base, status: 'modified', sizes: { old: icon, new: icon } })).toBe(25 + 24 + 64 + 24);
  });

  test('an SVG with only a viewBox takes the viewBox size, then the tiny-image rule', () => {
    const glyph = svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect/></svg>');
    expect(glyph).toMatchObject({ width: 24, height: 24 });
    expect(imagePreviewHeight({ ...base, status: 'modified', sizes: { old: glyph, new: glyph } })).toBe(25 + 24 + 72 + 24);
  });

  test('an SVG with no size at all is the browser default 300 x 150', () => {
    const bare = svg('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
    expect(bare).toMatchObject({ width: 300, height: 150 });
    expect(imagePreviewHeight({ ...base, status: 'added', sizes: { new: bare } })).toBe(25 + 24 + 150 + 24);
  });

  test('a size known only in percent falls back to the default rather than to nothing', () => {
    expect(svg('<svg width="100%" height="100%"></svg>')).toMatchObject({ width: 300, height: 150 });
  });
});

describe('the reserved height of a picture card is what it becomes', () => {
  const chart = { bytes: 5000, width: 640, height: 300 };
  const card = { ...base, width: 1128, dpr: 1 };

  test('"contents unchanged" (a pure rename): one picture, not a Before and an After', () => {
    const same = imagePreviewHeight({ ...card, status: 'renamed', sizes: { old: chart, new: { ...chart, same: true } } });
    expect(same).toBe(25 + 300 + 24);
    // Narrow, where a changed pair would stack two figures, it is still one.
    expect(imagePreviewHeight({ ...card, width: 448, status: 'renamed', sizes: { old: chart, new: { ...chart, same: true } } })).toBe(25 + 24 + 210 + 24);
    expect(imagePreviewHeight({ ...card, width: 448, status: 'modified', sizes: { old: chart, new: chart } })).toBe(25 + 2 * (24 + 210 + 24) + 12);
  });

  test('a side the sizes say cannot be shown is its one-line reason, under the side that can', () => {
    // Before unreadable at this version: After's picture, then "Before: …".
    expect(imagePreviewHeight({ ...card, status: 'modified', sizes: { new: chart } })).toBe(25 + (300 + 24) + 12 + (64 + 24));
    // Over the preview limit (bytes only): the same.
    expect(imagePreviewHeight({ ...card, status: 'modified', sizes: { old: { bytes: 11 * 1024 * 1024 }, new: chart } })).toBe(25 + (300 + 24) + 12 + (64 + 24));
    // A side that will load but whose size is unknown: nothing can be said.
    expect(imagePreviewHeight({ ...card, status: 'modified', sizes: { old: { bytes: 900 }, new: chart } })).toBeUndefined();
  });

  test('Actual size wider than its column: the horizontal scrollbar counts where scrollbars take room', () => {
    const wide = { bytes: 5000, width: 900, height: 300 };
    const sizes = { old: wide, new: wide };
    // Side by side: two 556 px columns, each 900 px picture scrolls sideways.
    expect(imagePreviewHeight({ ...card, zoom: 'actual', status: 'modified', sizes, scrollbar: 15 })).toBe(25 + 300 + 15 + 24);
    // Overlay scrollbars take nothing; a capped (480 px) box holds its scrollbar inside.
    expect(imagePreviewHeight({ ...card, zoom: 'actual', status: 'modified', sizes, scrollbar: 0 })).toBe(25 + 300 + 24);
    const tall = { bytes: 5000, width: 900, height: 700 };
    expect(imagePreviewHeight({ ...card, zoom: 'actual', status: 'modified', sizes: { old: tall, new: tall }, scrollbar: 15 })).toBe(25 + 480 + 24);
  });
});
