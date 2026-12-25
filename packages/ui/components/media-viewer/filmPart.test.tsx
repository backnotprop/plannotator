/**
 * The film's part of the large viewer when its script cannot arrive (DOM-gated). What regresses: a dropped line leaves
 * the viewer on its waiting ring for good, with no word and no way on, also once the line is back.
 */
import { afterEach, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
let down = true;
mock.module('./film', () => {
  if (down) throw new Error('Importing a module script failed.');
  return { FilmStage: () => <div data-film-here="" /> };
});
const { ImageLightbox } = (hasDom ? await import('../ImageLightbox') : {}) as typeof import('../ImageLightbox');

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  if (hasDom) document.body.replaceChildren();
});
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

test.skipIf(!hasDom)('a film whose part cannot arrive says so with Reload, and plays by itself once the line is back', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  await act(async () => {
    root = createRoot(host);
    root.render(<ImageLightbox src="/clip.webm" alt="clip.webm" images={[{ src: '/clip.webm', alt: 'clip.webm', section: null, film: { src: '/clip.webm' } }]} onClose={() => {}} />);
  });
  for (let i = 0; i < 50 && !host.querySelector('[data-lazy-load-failed]'); i += 1) await settle();
  expect(host.querySelector('[data-lazy-load-failed]')?.textContent).toContain('Reload');
  expect(host.querySelector('[data-media-waiting]')).toBeNull();
  down = false;
  await act(async () => { window.dispatchEvent(new Event('online')); });
  for (let i = 0; i < 100 && !host.querySelector('[data-film-here]'); i += 1) await settle();
  expect(host.querySelector('[data-film-here]')).not.toBeNull();
  expect(host.querySelector('[data-lazy-load-failed]')).toBeNull();
});
