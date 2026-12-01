import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The Spaces front page (/workspaces/) is static markup, src/components/spaces/r8/front.html,
// with its stylesheet, script, fonts and pictures under public/assets/spaces/r8/.
const here = import.meta.dir;
const R8 = '/assets/spaces/r8/';
const markup = readFileSync(join(here, 'src/components/spaces/r8/front.html'), 'utf8');
const css = readFileSync(join(here, 'public/assets/spaces/r8/front-r11.css'), 'utf8');
const script = readFileSync(join(here, 'public/assets/spaces/r8/front-r11.js'), 'utf8');
// The dot fields drawn over front-r11 on desktop; the script adds the agent marks it names.
const artCss = readFileSync(join(here, 'public/assets/spaces/r8/front-art.css'), 'utf8');
const artScript = readFileSync(join(here, 'public/assets/spaces/r8/front-art.js'), 'utf8');
// Every stylesheet and script still served from the folder, the older ones kept for cached pages.
const served = [
  'front.css',
  'front.js',
  'front-r10.css',
  'front-r10.js',
  'front-r10-1.css',
  'front-r10-1.js',
  'front-r10-2.css',
  'front-r10-2.js',
  'front-r10-3.css',
  'front-r11.css',
  'front-r11.js',
  'front-art.css',
  'front-art.js',
].map((name) =>
  readFileSync(join(here, 'public/assets/spaces/r8', name), 'utf8'),
);

function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  expect(bytes.subarray(1, 4).toString('latin1'), file).toBe('PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// A retaken picture with a new pixel size, left with the old width and height in the
// markup, is drawn stretched. Its markup size must keep its proportions, to within the
// rounding of a whole CSS pixel.
const pictures = [...markup.matchAll(/<img\b[^>]*\bsrc="(\/assets\/spaces\/r8\/[^"?]+\.png)"[^>]*>/g)].map(([tag, src]) => ({
  src,
  width: Number(/\bwidth="(\d+)"/.exec(tag)?.[1]),
  height: Number(/\bheight="(\d+)"/.exec(tag)?.[1]),
}));

describe('the Spaces front page pictures', () => {
  test('the page has app pictures to check, among them the pull request capture', () => {
    expect(pictures.length).toBeGreaterThan(0);
    expect(pictures.map((picture) => picture.src)).toContain(`${R8}pictures/pull-request-capture-dark-tokafor.png`);
  });

  for (const picture of pictures) {
    test(`${picture.src}: the markup width and height keep the picture's proportions`, () => {
      const pixels = pngSize(join(here, 'public', picture.src));
      const height = (picture.width * pixels.height) / pixels.width;
      expect(Math.abs(picture.height - height), `${picture.width}x${picture.height} for ${pixels.width}x${pixels.height}`).toBeLessThanOrEqual(1);
    });
  }

  test('every file the markup, stylesheet and script ask for is in public/', () => {
    const asked = new Set(
      [markup, css, script, artCss, artScript].flatMap((text) => [...text.matchAll(/\/assets\/spaces\/r8\/[A-Za-z0-9._\/-]+\.[a-z0-9]+/g)].map(([path]) => path)),
    );
    expect(asked.size).toBeGreaterThan(0);
    for (const path of asked) expect(existsSync(join(here, 'public', path)), path).toBe(true);
  });

  test('the Anthropic symbol is the approved file', () => {
    const bytes = readFileSync(join(here, 'public/assets/spaces/r8/marks/anthropic-symbol-ivory.svg'));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      '38fc06d8e9390654cc4e96aa53691e2e78d929667c0034805b6d1b3891ba22dd',
    );
  });
});

describe('the Spaces front page markup', () => {
  test('carries no private handle and no Sign in address', () => {
    expect(markup).not.toContain('btully');
    expect(markup).not.toContain('/auth/login');
  });

  test("asks nothing of another host: only visible links leave the site", () => {
    // The stylesheet and script make no request of their own.
    for (const text of served) {
      expect(text).not.toMatch(/https?:\/\/|\/\/cdn|@import|XMLHttpRequest|sendBeacon|WebSocket|\bfetch\(|\beval\(|new Function|document\.write/);
    }
    // The markup loads nothing from elsewhere: no script, frame or stylesheet, and every
    // picture, source and CSS url() is a path on this site.
    expect(markup).not.toMatch(/<(?:script|iframe|object|embed|link)\b/i);
    expect(markup).not.toMatch(/\s(?:src|srcset|poster|data)="\s*(?:https?:)?\/\//i);
    expect(markup).not.toMatch(/url\(\s*['"]?(?:https?:)?\/\//i);
    // The waitlist controls are buttons the dialog script opens, not links or forms.
    const joins = [...markup.matchAll(/<[a-z]+\b[^>]*\sdata-signup(?=[\s>])[^>]*>/g)].map(([tag]) => tag);
    expect(joins.length).toBeGreaterThanOrEqual(2);
    for (const tag of joins) {
      expect(tag).toStartWith('<button type="button"');
      expect(tag).toContain('aria-haspopup="dialog"');
    }
    expect(markup).not.toMatch(/<form\b/i);
  });
});
