import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The Spaces page (/workspaces/): src/pages/workspaces/index.astro with its stylesheet, teaser.css.
const here = import.meta.dir;
const page = readFileSync(join(here, 'src/pages/workspaces/index.astro'), 'utf8');
const css = readFileSync(join(here, 'src/styles/spaces/teaser.css'), 'utf8');
const ticker = readFileSync(join(here, 'src/components/spaces/SpacesQuoteTicker.astro'), 'utf8');

const images = [...page.matchAll(/<img\b[^>]*>/g)].map(([tag]) => ({
  src: /\bsrc="([^"]+)"/.exec(tag)?.[1] ?? '',
  width: Number(/\bwidth="(\d+)"/.exec(tag)?.[1]),
  height: Number(/\bheight="(\d+)"/.exec(tag)?.[1]),
}));

describe('the Spaces page files', () => {
  // A picture without its size moves the page when it arrives; one sized against its file's shape is drawn stretched.
  test('every picture is on this site, sized, in its own proportions', () => {
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      expect(image.src, image.src).toStartWith('/assets/');
      expect(image.width > 0 && image.height > 0, image.src).toBe(true);
      const svg = readFileSync(join(here, 'public', image.src), 'utf8');
      const box = /viewBox="[\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+)"/.exec(svg);
      expect(box, image.src).not.toBeNull();
      const height = (image.width * Number(box![2])) / Number(box![1]);
      expect(Math.abs(image.height - height), image.src).toBeLessThanOrEqual(1);
    }
  });

  test('every file the page and its stylesheet ask for is in public/', () => {
    const asked = new Set([page, ticker, css].flatMap((text) => [...text.matchAll(/\/assets\/[A-Za-z0-9._\/-]+\.[a-z0-9]+/g)].map(([path]) => path)));
    expect(asked.size).toBeGreaterThan(0);
    for (const path of asked) expect(existsSync(join(here, 'public', path)), path).toBe(true);
  });

  test('asks nothing of another host: only visible links leave the site', () => {
    expect(css).not.toMatch(/https?:\/\/|\/\/cdn|@import/);
    expect(page).not.toMatch(/<(?:iframe|object|embed)\b/i);
    expect(page).not.toMatch(/\s(?:src|srcset|poster|data)="\s*(?:https?:)?\/\//i);
    expect(page).not.toMatch(/<script\b[^>]*\bsrc=/i);
    expect(page).not.toContain('btully');
    expect(page).not.toContain('/auth/login');
  });
});
