/**
 * `configurePlannotatorUI({ commentCard: { bounds } })` reaching the card (DOM_TESTS=1). What would regress: the
 * selector not being looked up around the words, so a card under words at the left of an inset column still lands at
 * the window's left edge; or a host with only `pane` (the Plannotator Inbox) seeing its card move.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { COMMENT_CARD_WITHIN_INSET, CommentPopover } from './CommentPopover';
import { configurePlannotatorUI } from '../configure';
import { resetCommentCardPolicy } from '../utils/commentCardPolicy';

const hasDom = typeof document !== 'undefined';

let root: Root | null = null;
let host: HTMLElement | null = null;
let originalWidth = 0;
let originalHeight = 0;
let originalMatchMedia: typeof window.matchMedia | undefined;

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}

/** happy-dom lays nothing out: a fixed box. */
function box(el: HTMLElement, left: number, top: number, width: number, height: number): void {
  el.getBoundingClientRect = () => new DOMRect(left, top, width, height);
}

/** A column inset from the window's left edge (x 155 to 900), the words at its left (x 155 to 440). */
async function mountInColumn(): Promise<void> {
  host = document.createElement('div');
  const column = document.createElement('div');
  column.className = 'host-column';
  box(column, 155, 0, 745, 800);
  const words = document.createElement('mark');
  words.textContent = 'the words';
  box(words, 155, 300, 285, 20);
  column.appendChild(words);
  document.body.append(column, host);
  root = createRoot(host);
  await act(async () => root?.render(<CommentPopover anchorEl={words} contextText="the words" isGlobal={false} onSubmit={() => {}} onClose={() => {}} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const cardLeft = () => parseFloat(document.querySelector<HTMLElement>('[data-comment-card]')!.style.left);

beforeEach(() => {
  if (!hasDom) return;
  originalWidth = window.innerWidth;
  originalHeight = window.innerHeight;
  originalMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
  })) as unknown as typeof window.matchMedia;
  setViewport(1200, 800);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host = null;
  resetCommentCardPolicy();
  if (hasDom) {
    document.body.replaceChildren();
    if (originalMatchMedia) window.matchMedia = originalMatchMedia;
    setViewport(originalWidth, originalHeight);
  }
});

describe.if(hasDom)('comment card bounds through configurePlannotatorUI', () => {
  test('with `bounds`, the card under words at the column’s left starts inside the column', async () => {
    configurePlannotatorUI({ commentCard: { bounds: '.host-column' } });
    await mountInColumn();
    expect(cardLeft()).toBe(155 + COMMENT_CARD_WITHIN_INSET);
  });

  test('with only `pane` (as the Inbox passes), the card is placed as before: centred on the words, in the window', async () => {
    configurePlannotatorUI({ commentCard: { pane: '.host-column' } });
    await mountInColumn();
    expect(cardLeft()).toBe(121.5);
  });
});
