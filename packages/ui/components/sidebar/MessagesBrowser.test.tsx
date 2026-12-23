import { afterEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MessagesBrowser } from './MessagesBrowser';
import { resetStorageBackend, setStorageBackend } from '../../utils/storage';

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  resetStorageBackend();
});

test.skipIf(typeof document === 'undefined')('reverses messages, preserves newest marker and selection, and remembers the order', async () => {
  const stored = new Map<string, string>();
  setStorageBackend({
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => { stored.set(key, value); },
    removeItem: key => { stored.delete(key); },
  });
  const messages = [
    { messageId: 'new', text: 'Newest answer' },
    { messageId: 'old', text: 'Earlier answer' },
  ];
  let selected = '';
  host = document.createElement('div');
  document.body.append(host);
  const mount = async () => {
    root = createRoot(host!);
    await act(async () => root!.render(<MessagesBrowser messages={messages}
      selectedMessageId="old" onSelect={id => { selected = id; }}
      annotationCounts={new Map([['new', 2]])} />));
  };
  const rows = () => Array.from(host!.querySelectorAll<HTMLButtonElement>('button')).filter(b => b.textContent?.includes('answer'));
  const orderToggle = () => Array.from(host!.querySelectorAll<HTMLButtonElement>('button')).find(b => /^(Newest|Oldest) first$/.test(b.textContent ?? ''));
  await mount();
  expect(rows().map(b => b.textContent?.includes('Newest'))).toEqual([true, false]);
  expect(orderToggle()?.textContent).toBe('Newest first');
  await act(async () => orderToggle()!.click());
  expect(orderToggle()?.textContent).toBe('Oldest first');
  expect(rows().map(b => b.textContent?.includes('Newest'))).toEqual([false, true]);
  expect(rows()[0].textContent).not.toContain('★');
  expect(rows()[1].textContent).toContain('★');
  // Each message keeps its number in either order (the "Message N of M"
  // control above the document counts from the newest).
  expect(rows()[0].textContent).toMatch(/^#2(?!\d)/);
  expect(rows()[1].textContent).toMatch(/^#1(?!\d)/);
  expect(rows()[1].querySelector('[title="2 annotations"]')).not.toBeNull();
  await act(async () => rows()[0].click());
  expect(selected).toBe('old');
  expect(messages.map(m => m.messageId)).toEqual(['new', 'old']);
  await act(async () => root!.unmount());
  root = null;
  await mount();
  expect(rows()[0].textContent).toContain('Earlier');
  await act(async () => orderToggle()!.click());
  expect(rows()[0].textContent).toContain('Newest');
});
