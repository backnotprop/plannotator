/**
 * A comment box with only a picture in it (owner, 2026-11-29: "I shouldn't have
 * to actually write text for it to actually work"): the picture attached through
 * the paperclip lights the box's primary button, and the press sends the
 * picture with no words. Covers the text comment (Save), the global comment
 * (Add) and the card the Inbox uses (Comment). DOM only.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CommentPopover } from './CommentPopover';
import { CommentUploadContext, type UploadTransport } from '../utils/upload';
import { resetCommentCardPolicy, setCommentCardEnabled } from '../utils/commentCardPolicy';
import type { ImageAttachment } from '../types';

const hasDom = typeof document !== 'undefined';
const ANCHOR = { top: 120, bottom: 140, left: 300, right: 420, width: 120 } as DOMRect;
let root: Root | null = null;
let mounted: HTMLElement | null = null;
let opened = 0;

const settle = (ms = 30) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-comment-popover] button')];
const named = (name: string) => buttons().find((b) => b.textContent?.trim() === name) ?? null;

const upload: UploadTransport = { upload: async (file) => ({ path: `upl_1/${file.name}`, originalName: file.name }) };

async function open(props: { isGlobal?: boolean }, onSubmit: (text: string, images?: ImageAttachment[]) => void) {
  mounted = document.createElement('div');
  document.body.appendChild(mounted);
  root = createRoot(mounted);
  await act(async () =>
    root!.render(
      <CommentUploadContext.Provider value={upload}>
        <CommentPopover
          anchorRect={ANCHOR}
          contextText={props.isGlobal ? '' : 'Deploy window'}
          isGlobal={props.isGlobal}
          draftKey={`picture-only:${(opened += 1)}`}
          onSubmit={onSubmit}
          onClose={() => {}}
        />
      </CommentUploadContext.Provider>,
    ),
  );
  await settle();
}

/** Pick a PNG with the paperclip and keep it as it is (the picture screen's ✓ with nothing drawn). */
async function attachPicture() {
  const clip = buttons().find((b) => b.getAttribute('aria-label') === 'Attachments')!;
  expect(clip).toBeDefined();
  await act(async () => clip.click());
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([new Uint8Array([137, 80, 78, 71])], 'harbor-header.png', { type: 'image/png' })] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await settle();
  const stage = document.querySelector('[data-pn-image-annotator-stage]')!;
  expect(stage).not.toBeNull();
  await act(async () => stage.querySelector('img')!.dispatchEvent(new Event('load')));
  await act(async () => document.querySelector<HTMLButtonElement>('[data-pn-image-annotator-toolbar] button[title^="Save"]')!.click());
  await settle();
  expect(document.querySelector('[data-pn-image-annotator-stage]')).toBeNull();
}

let realFetch: typeof fetch;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  // The picture screen reads the picked file back from its blob URL.
  URL.createObjectURL = () => 'blob:picked';
  URL.revokeObjectURL = () => {};
  globalThis.fetch = (async () => new Response(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }))) as unknown as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  if (root) await act(async () => root!.unmount());
  root = null;
  mounted?.remove();
  mounted = null;
  globalThis.fetch = realFetch;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  resetCommentCardPolicy();
  document.body.replaceChildren();
});

describe.if(hasDom)('a comment box with only a picture', () => {
  for (const [label, isGlobal, card, button] of [
    ['a text comment', false, false, 'Save'],
    ['a global comment', true, false, 'Add'],
    ['the comment card (the Inbox’s)', false, true, 'Comment'],
    ['the global comment card', true, true, 'Comment'],
  ] as const) {
    test(`${label}: the picture alone lights ${button}, and it sends the picture with no words`, async () => {
      setCommentCardEnabled(card);
      const sent: { text: string; images?: ImageAttachment[] }[] = [];
      await open({ isGlobal }, (text, images) => sent.push({ text, images }));
      expect(named(button)!.disabled).toBe(true);
      await attachPicture();
      const primary = named(button)!;
      expect(primary.disabled).toBe(false);
      await act(async () => primary.click());
      expect(sent).toHaveLength(1);
      expect(sent[0]!.text).toBe('');
      expect(sent[0]!.images?.map((image) => image.path)).toEqual(['upl_1/harbor-header.png']);
    });
  }
});
