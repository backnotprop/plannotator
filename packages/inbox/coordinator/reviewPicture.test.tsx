/**
 * Closing Review's enlarged picture gives the focus back at once, never a frame later. What this catches: on a busy
 * computer that frame came after the person was in the words field already, and what they typed went nowhere. And a
 * picture whose file is in the trash or removed is drawn no more there, only its line, as everywhere else.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const realFrame = globalThis.requestAnimationFrame;
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  globalThis.requestAnimationFrame = realFrame;
});

async function shown() {
  const { ReviewItem } = await import('./ReviewItem');
  const file = { id: 'att_after', message_id: 'msg_after', name: 'after.png', kind: 'image', sent_sha256: 'a' } as unknown as InboxAttachmentState;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<ReviewItem
    item={{ id: 'msg_after', title: 'The date', status: '', words: '', summary: '', start: 0, waiting: false, ships: false, pictures: [{ label: 'After', file }] }}
    draft={{ words: 'Too low', marks: [] }} change={() => {}} thread={() => {}} send={() => {}} pending={false} />));
  const button = (name: string) => host!.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  return { button, host };
}

test.skipIf(!hasDom)('the words field keeps the focus a person gives it right after the enlarged picture closes', async () => {
  const { button, host } = await shown();
  await act(async () => button('Enlarge After').click());
  expect(host.querySelector('textarea[aria-label="Feedback"]')).toBeNull();
  // A busy computer: the next frame comes late.
  const late: FrameRequestCallback[] = [];
  globalThis.requestAnimationFrame = (frame) => late.push(frame);
  await act(async () => button('Close picture').click());
  const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Feedback"]')!;
  act(() => field.focus());
  act(() => late.splice(0).forEach((frame) => frame(0)));
  expectFocusOn(field);
});

test.skipIf(!hasDom)('closing the enlarged picture puts the focus on the button that opened it', async () => {
  const { button } = await shown();
  await act(async () => button('Enlarge After').click());
  await act(async () => button('Close picture').click());
  expectFocusOn(button('Enlarge After'));
});

test.skipIf(!hasDom)('a trashed picture reads In trash with Restore, a removed one its date; neither is drawn', async () => {
  const { noteThreadMarks } = await import('../data/artifactMarks');
  const { host } = await shown();
  const mark = { key: 'after.png', ids: ['att_after'], also: [] };
  expect(host.querySelector('[data-file-away]')).toBeNull();
  await act(async () => noteThreadMarks('thr_review', { artifact_marks: [{ ...mark, trashed_at: '2026-12-18T10:00:00.000Z' }] }));
  expect(host.querySelector('.ib-look-view img')).toBeNull();
  expect(host.querySelector('[data-file-away]')?.getAttribute('data-file-away')).toBe('trashed');
  expect(host.querySelector('[data-artifact-restore-line]')?.textContent).toBe('Restore');
  expect(host.querySelector('button[aria-label="Enlarge After"]')).toBeNull();
  await act(async () => noteThreadMarks('thr_review', { artifact_marks: [{ ...mark, trashed_at: '2026-12-18T10:00:00.000Z', removed_at: '2026-12-18T11:00:00.000Z' }] }));
  expect(host.querySelector('.ib-look-view img')).toBeNull();
  const removed = host.querySelector('[data-file-away="removed"] [data-removed-line]')!;
  expect(removed.querySelector('.ib-nm')?.textContent).toBe('after.png');
  expect(removed.querySelector('[data-file-mark]')?.textContent).toBe('Removed Dec 18');
  expect(host.querySelector('[data-artifact-restore-line]')).toBeNull();
  expect(host.querySelector('button[aria-label="Enlarge After"]')).toBeNull();
  await act(async () => noteThreadMarks('thr_review', { artifact_marks: [mark] }));
  expect(host.querySelector('[data-file-away]')).toBeNull();
});
