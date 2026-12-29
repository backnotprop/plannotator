/**
 * A linked .md opened from an attached document is a file, not a plan: its copy
 * control says "Copy file", as every other Inbox file pane does, never "Copy plan".
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
// The Viewer reads `window` at module-eval time.
const { LinkedMarkdown } = (hasDom ? await import('./components/LinkedMarkdown') : { LinkedMarkdown: null }) as typeof import('./components/LinkedMarkdown');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

test.skipIf(!hasDom)('a linked markdown page offers Copy file, never Copy plan', async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <LinkedMarkdown
        page={{ serverSession: 's1', path: '/work/harbor/docs/setup.md', name: 'setup.md', url: null, html: null, text: '# Setup\n\nRun it.\n', relative: 'docs/setup.md', hash: '' }}
        attachmentId="att_01K7AAAAAAAAAAAAAAAAAAAAAA"
        onOpenLink={() => {}}
      />,
    );
  });
  const labels = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
  const titles = [...host.querySelectorAll('button')].map((b) => b.getAttribute('title') ?? '');
  expect(labels).toContain('Copy file');
  expect(labels).not.toContain('Copy plan');
  expect(titles).not.toContain('Copy plan');
});

// Three screenshots in reading order, with different dimensions: the selected mode survives a step and a reopen.
test.skipIf(!hasDom)('a linked markdown document steps through its pictures and remembers whole-picture fit', async () => {
  const image = (n: number) => `data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='200'%20height='${800+n}'%3E%3C/svg%3E`;
  const text = `# Screens\n\n![First](${image(1)}) ![Second](${image(2)}) ![Third](${image(3)})\n`;
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<LinkedMarkdown page={{ serverSession: 's1', path: '/work/harbor/docs/setup.md', name: 'setup.md', url: null, html: null, text, relative: 'docs/setup.md', hash: '' }} attachmentId="att_01K7AAAAAAAAAAAAAAAAAAAAAA" onOpenLink={() => {}} />);
  });
  const clickImage = async (alt: string) => act(async () => host!.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)!.click());
  const box = () => document.querySelector<HTMLElement>('[data-image-lightbox]')!;
  const count = () => box().querySelector('[data-lightbox-count]')?.textContent;
  const press = async (key: string) => act(async () => box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  const load = async (width: number, height: number) => {
    const stage = box().querySelector<HTMLElement>('[data-lightbox-stage]')!;
    stage.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, toJSON() {} }) as DOMRect;
    const img = stage.querySelector<HTMLImageElement>('[data-lightbox-image]')!;
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: width });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: height });
    await act(async () => img.dispatchEvent(new Event('load')));
    return img;
  };
  const zoom = () => box().querySelector<HTMLButtonElement>('[data-lightbox-zoom]')!;
  const scale = (img: HTMLElement) => Number(/scale\(([\d.e-]+)\)/.exec(img.style.transform)?.[1]);
  await clickImage('Second');
  expect(count()).toBe('2 of 3');
  const second = await load(400, 2000);
  expect(zoom().getAttribute('aria-label')).toContain('fit the whole picture');
  const reading = second.style.transform;
  await act(async () => zoom().click());
  expect(zoom().getAttribute('aria-label')).toContain('back to reading size');
  expect(second.style.transform).not.toBe(reading);
  const secondScale = scale(second);
  expect(secondScale).toBeGreaterThan(0);
  await press('ArrowRight');
  expect(count()).toBe('3 of 3');
  const third = await load(400, 3000);
  expect(zoom().getAttribute('aria-label')).toContain('back to reading size');
  expect(scale(third)).toBeLessThan(secondScale);
  await press('Escape');
  expect(document.querySelector('[data-image-lightbox]')).toBeNull();
  await clickImage('First');
  expect(count()).toBe('1 of 3');
  const first = await load(400, 1500);
  expect(zoom().getAttribute('aria-label')).toContain('back to reading size');
  expect(scale(first)).toBeGreaterThan(secondScale);
  await act(async () => zoom().click());
  await press('Escape');
  await clickImage('Third');
  await load(400, 3000);
  expect(zoom().getAttribute('aria-label')).toContain('fit the whole picture');
});
