import { describe, expect, test } from 'bun:test';
import { svgDimensions } from '@plannotator/shared/review-image';
import { imagePreviewHeight } from './previewHeight';

const svg = (source: string) => {
  const size = svgDimensions(new TextEncoder().encode(source));
  return { bytes: source.length, width: size.width, height: size.height };
};

const base = { width: 900, mode: 'side' as const, zoom: 'fit' as const, dpr: 2 };

/** A changed Git LFS image's patch: two pointers naming different objects of these sizes. */
const lfsPatch = (oldSize: number | null, newSize: number | null) => {
  const pointer = (sign: string, oid: string, size: number) => [`${sign}version https://git-lfs.github.com/spec/v1`, `${sign}oid sha256:${oid}`, `${sign}size ${size}`];
  return [
    'diff --git a/harbor/site.png b/harbor/site.png', '--- a/harbor/site.png', '+++ b/harbor/site.png',
    `@@ -${oldSize == null ? '0,0' : '1,3'} +${newSize == null ? '0,0' : '1,3'} @@`,
    ...(oldSize == null ? [] : pointer('-', 'a'.repeat(64), oldSize)),
    ...(newSize == null ? [] : pointer('+', 'b'.repeat(64), newSize)),
    '',
  ].join('\n');
};
const MB = 1024 * 1024;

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

describe('a Git LFS side the sizes answer marks unavailable is reserved as the reason line it becomes', () => {
  const after = { bytes: 6400, width: 640, height: 360 };
  const gone = { bytes: 6100, unavailable: true };

  test('Before unavailable: After at full size with its caption, the row gap, then the reason line with its caption (labels over a 360 px picture)', () => {
    expect(imagePreviewHeight({ ...base, width: 1128, status: 'modified', sizes: { old: gone, new: after } })).toBe(25 + (360 + 24) + 12 + (64 + 24));
  });

  test('every side unavailable: no card height at all (the card shows its pointer diff instead)', () => {
    expect(imagePreviewHeight({ ...base, width: 1128, status: 'modified', patch: lfsPatch(6100, 6100), lfs: true, sizes: { old: gone, new: gone } })).toBeUndefined();
  });

  test('both pointers naming one object: the card is its one caption line, with no sizes needed', () => {
    const oid = 'a'.repeat(64);
    const patch = ['diff --git a/assets/logo.png b/assets/logo.png', '--- a/assets/logo.png', '+++ b/assets/logo.png', '@@ -1,3 +1,3 @@',
      ' version https://git-lfs.github.com/spec/v1', ` oid sha256:${oid}`, '-size 7', '\\ No newline at end of file', '+size 7', ''].join('\n');
    expect(imagePreviewHeight({ ...base, width: 1128, status: 'modified', patch, lfs: true, sizes: undefined })).toBe(25 + 24);
    // Without the LFS capability it is an ordinary pointer diff: nothing to reserve.
    expect(imagePreviewHeight({ ...base, width: 1128, status: 'modified', patch, sizes: undefined })).toBeUndefined();
  });
});

describe('a Git LFS picture over the 10 MB preview limit is reserved as what its card draws', () => {
  const card = { ...base, width: 1128, lfs: true };
  const fine = { bytes: 6400, width: 640, height: 360 };
  const big = { bytes: 11 * MB };

  test('both sides over the limit: no card height (the card shows its pointer diff), with the sizes and before them', () => {
    const patch = lfsPatch(11 * MB, 12 * MB);
    expect(imagePreviewHeight({ ...card, status: 'modified', patch, sizes: { old: big, new: { bytes: 12 * MB } } })).toBeUndefined();
    // The pointers carry the sizes: no loading boxes while the sizes answer is on its way.
    expect(imagePreviewHeight({ ...card, status: 'modified', patch, sizes: undefined, pending: true })).toBeUndefined();
    expect(imagePreviewHeight({ ...card, status: 'added', patch: lfsPatch(null, 12 * MB), sizes: { new: { bytes: 12 * MB } } })).toBeUndefined();
  });

  test('one side over the limit and the other not in the local cache: no card height either', () => {
    expect(imagePreviewHeight({ ...card, status: 'modified', patch: lfsPatch(11 * MB, 6100), sizes: { old: big, new: { bytes: 6100, unavailable: true } } })).toBeUndefined();
  });

  test('one side over the limit and the other shown: the picture, the row gap, then the reason line', () => {
    expect(imagePreviewHeight({ ...card, status: 'modified', patch: lfsPatch(11 * MB, 6400), sizes: { old: big, new: fine } })).toBe(25 + (360 + 24) + 12 + (64 + 24));
    // Before the sizes: the reason line from the first frame (the pointer says so), and the other side's loading box.
    expect(imagePreviewHeight({ ...card, dpr: 1, status: 'modified', patch: lfsPatch(11 * MB, 6400), sizes: undefined, pending: true })).toBe(25 + (64 + 24) + 12 + (160 + 24));
  });

  test('a side the answer left out is still read by the card: its height cannot be said yet', () => {
    expect(imagePreviewHeight({ ...card, status: 'modified', patch: lfsPatch(6100, 6400), sizes: { old: { bytes: 6100, unavailable: true } } })).toBeUndefined();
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

describe('sizes still to come: a card is laid out at the loading boxes it draws, so its first frame does not grow it', () => {
  const card = { ...base, width: 1128, dpr: 1, pending: true };
  const stub = (sides: string) => ['diff --git a/harbor/photo.png b/harbor/photo.png', '#plannotator-oversized-file', `#plannotator-file-bytes ${sides}`, ''].join('\n');

  test('two sides: two 160 px loading boxes stacked, each with its caption line, and the row gap', () => {
    expect(imagePreviewHeight({ ...card, status: 'modified', sizes: undefined })).toBe(25 + 2 * (160 + 24) + 12);
    // The same at a narrow width: before the sizes nothing is side by side.
    expect(imagePreviewHeight({ ...card, width: 448, status: 'modified', sizes: undefined })).toBe(25 + 2 * (160 + 24) + 12);
  });

  test('one side (added or deleted): one loading box and its caption', () => {
    expect(imagePreviewHeight({ ...card, status: 'added', sizes: undefined })).toBe(25 + 160 + 24);
    expect(imagePreviewHeight({ ...card, status: 'deleted', sizes: undefined })).toBe(25 + 160 + 24);
  });

  test('a side the patch already says is over the limit is its reason line from the first frame; all sides over it is the notice, no preview', () => {
    expect(imagePreviewHeight({ ...card, status: 'modified', patch: stub(`old=900 new=${11 * 1024 * 1024}`), sizes: undefined })).toBe(25 + (64 + 24) + 12 + (160 + 24));
    expect(imagePreviewHeight({ ...card, status: 'modified', patch: stub(`old=${11 * 1024 * 1024} new=${12 * 1024 * 1024}`), sizes: undefined })).toBeUndefined();
  });

  test('known sizes win over the stand-in, and once the sizes have answered a card they left out has no height to reserve', () => {
    const chart = { bytes: 5000, width: 640, height: 300 };
    expect(imagePreviewHeight({ ...card, status: 'added', sizes: { new: chart } })).toBe(25 + 300 + 24);
    expect(imagePreviewHeight({ ...card, pending: false, status: 'modified', sizes: undefined })).toBeUndefined();
  });
});
