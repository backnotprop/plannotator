/**
 * A long file name is cut in its middle, never at its end (the stress test of
 * 2026-10-12, rows 16 to 20, 49 and 74, and the owner's own screenshot of a
 * tile): the end tells two files apart, so it is what stays.
 */
import { describe, expect, test } from 'bun:test';
import { cutNameToFit, fitOnWidthChange, fittedNameOf } from '@plannotator/ui/components/inbox-thread/fileNameFit';
import { splitFileExt, splitFileName } from './components/FileName';

describe('splitFileExt (a narrow tile: the start reads as far as it fits, then the extension)', () => {
  test('the cut keeps the start and the extension, never the stem\'s last few letters', () => {
    expect(splitFileExt('credentials-migration.sql')).toEqual(['credentials-migration', '.sql']);
    expect(splitFileExt('load-test-results.png')).toEqual(['load-test-results', '.png']);
    expect(splitFileExt('README')).toEqual(['README', '']);
    expect(splitFileExt('.env')).toEqual(['.env', '']);
  });
});

describe('cutNameToFit (a plan tile: the cut drawn as one run, no blank before the extension)', () => {
  // A fixed-width font: 7 px a character, 7 for "…".
  const measure = (text: string) => Array.from(text).length * 7;

  test('a name that fits is whole; one that does not keeps as much of its start as fits beside "…" and the extension', () => {
    expect(cutNameToFit('credentials-migration', '.sql', 25 * 7, measure)).toBe('credentials-migration.sql');
    expect(cutNameToFit('credentials-migration', '.sql', 19 * 7, measure)).toBe('credentials-mi….sql');
    // A fraction short of a character: that character goes, never a half-drawn one.
    expect(cutNameToFit('credentials-migration', '.sql', 19 * 7 - 0.5, measure)).toBe('credentials-m….sql');
  });

  test('no space is left before "…", and a box too narrow for any of the start still shows the extension', () => {
    expect(cutNameToFit('checkout flow final', '.png', 14 * 7, measure)).toBe('checkout….png');
    expect(cutNameToFit('credentials-migration', '.sql', 3 * 7, measure)).toBe('….sql');
  });

  test('a character outside the basic plane is kept or dropped whole', () => {
    expect(cutNameToFit('😀😀😀😀😀😀-notes', '.md', 7 * 7, measure)).toBe('😀😀😀….md');
  });

  test('a tile sized to its name draws no overlay; only a name the CSS really cuts gets one, measured in the fractional width', () => {
    // A tile exactly as wide as "passkeys-plan.md" (16 characters, 112.4 px): its box rounds to 112, which once read as cut.
    expect(fittedNameOf('passkeys-plan', '.md', { cut: false, width: 16 * 7 + 0.4 }, measure)).toBeNull();
    expect(fittedNameOf('passkeys-plan', '.md', { cut: false, width: 40 }, measure)).toBeNull();
    expect(fittedNameOf('passkeys-plan', '.md', { cut: true, width: 12 * 7 + 0.6 }, measure)).toBe('passkeys….md');
    // Cut, but nothing to measure with: the CSS cut shows.
    expect(fittedNameOf('passkeys-plan', '.md', { cut: true, width: 84 }, null)).toBeNull();
    expect(fittedNameOf('passkeys-plan', '.md', { cut: true, width: 0 }, measure)).toBeNull();
  });
});

describe('fitOnWidthChange (a plan tile refits after a resize without a ResizeObserver loop)', () => {
  function rig(start: number) {
    let width = start;
    let fits = 0;
    const frames: Array<() => void> = [];
    const when = fitOnWidthChange(
      () => width,
      () => void (fits += 1),
      (run) => frames.push(run),
      () => void frames.splice(0),
    );
    const flush = () => frames.splice(0).forEach((run) => run());
    return { when, flush, fits: () => fits, frames: () => frames.length, setWidth: (w: number) => void (width = w) };
  }

  test('the first fit is at once; a resize writes nothing inside the observer, only on the next frame', () => {
    const r = rig(120);
    r.when.first();
    expect(r.fits()).toBe(1);
    r.setWidth(90);
    r.when.resized();
    expect(r.fits()).toBe(1);
    r.flush();
    expect(r.fits()).toBe(2);
  });

  test('no write while the rounded width is unchanged', () => {
    const r = rig(120);
    r.when.first();
    r.when.resized();
    r.flush();
    r.setWidth(120.3);
    r.when.resized();
    r.flush();
    expect(r.fits()).toBe(1);
  });

  test('one write per width change, however many resizes land in a frame', () => {
    const r = rig(120);
    r.when.first();
    r.setWidth(100);
    r.when.resized();
    r.when.resized();
    r.when.resized();
    expect(r.frames()).toBe(1);
    r.flush();
    r.setWidth(80);
    r.when.resized();
    r.flush();
    expect(r.fits()).toBe(3);
  });

  test('a frame still pending when the name goes away writes nothing', () => {
    const r = rig(120);
    r.when.first();
    r.setWidth(60);
    r.when.resized();
    r.when.stop();
    r.flush();
    expect(r.fits()).toBe(1);
  });
});

describe('splitFileName', () => {
  test('a short name is never split', () => {
    expect(splitFileName('notes.md')).toEqual(['notes.md', '']);
    expect(splitFileName('retry-policy.md')).toEqual(['retry-policy.md', '']);
  });

  test('the end keeps the extension and the last part of the stem', () => {
    expect(splitFileName('SPIKE-claude-code-mobile-annotations-20261012.md')).toEqual(['SPIKE-claude-code-mobile-annotations', '-20261012.md']);
    expect(splitFileName('checkout flow screenshot final v3.png')).toEqual(['checkout flow screenshot final', ' v3.png']);
  });

  test('two names that differ only at the end stay different where they are cut', () => {
    const [, a] = splitFileName('quarterly-revenue-forecast-model-2026-10-11.csv');
    const [, b] = splitFileName('quarterly-revenue-forecast-model-2026-10-12.csv');
    expect(a).not.toBe(b);
  });

  test('a stem with no separator near its end keeps its last characters', () => {
    expect(splitFileName('averyveryverylongfilenamewithoutanyseparators.tar')).toEqual(['averyveryverylongfilenamewithoutanysepa', 'rators.tar']);
  });

  test('the parts always make the name again, and never split a character', () => {
    for (const name of ['تقرير-المبيعات-الربعي-للمنطقة-الشمالية-٢٠٢٦.md', '設計レビューの議事録と次のアクション項目.txt', 'photo-of-the-team-🎉🎉🎉-offsite.jpg', 'x'.repeat(300)]) {
      const [head, tail] = splitFileName(name);
      expect(head + tail).toBe(name);
      expect(head).not.toMatch(/[\ud800-\udbff]$/);
    }
  });
});
