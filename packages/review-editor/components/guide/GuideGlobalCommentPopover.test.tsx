/** A guide global comment that fails to add keeps its words for the next open; a pasted picture reaches the review (DOM_TESTS=1). */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ImageAttachment } from '@plannotator/ui/types';
import { GuideGlobalCommentPopover } from './GuideGlobalCommentPopover';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;

type OnAdd = (text: string, images?: ImageAttachment[]) => boolean | void;

function Harness({ onAdd, jobId }: { onAdd: OnAdd; jobId: string }) {
  const [open, setOpen] = React.useState(true);
  const anchor = React.useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} data-reopen onClick={() => setOpen(true)} />
      {open && anchor.current && (
        <GuideGlobalCommentPopover anchorEl={anchor.current} jobId={jobId} onAdd={onAdd} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

async function mount(onAdd: OnAdd, jobId: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  // First render mounts the anchor; the second shows the popover.
  await act(async () => root!.render(<Harness onAdd={onAdd} jobId={jobId} />));
  await act(async () => root!.render(<Harness onAdd={onAdd} jobId={jobId} />));
}

const box = () => document.querySelector<HTMLTextAreaElement>('textarea');

async function type(text: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(box()!, text);
    box()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
  });
}

function pasteImage() {
  const file = new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' });
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }], getData: () => '' },
  });
  box()!.dispatchEvent(event);
}

const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
let realFetch: typeof fetch;
beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  URL.createObjectURL = () => 'blob:pasted';
  URL.revokeObjectURL = () => {};
  // The picture screen reads the pasted file back from its blob URL; the upload answers with its path.
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input).includes('/api/upload')
      ? Response.json({ path: '/tmp/plannotator/pasted.png' })
      : new Response(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }))) as unknown as typeof fetch;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (!hasDom) return;
  globalThis.fetch = realFetch;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  document.body.replaceChildren();
});

describe.if(hasDom)('guide global comment popover', () => {
  test('an add that fails shows the words again on the next open', async () => {
    await mount(() => false, 'job-fail');
    await type('keep these words');
    await submit();
    expect(box()).toBeNull();

    await act(async () => document.querySelector<HTMLButtonElement>('[data-reopen]')!.click());
    expect(box()?.value).toBe('keep these words');
  });

  test('an add that works leaves the next open empty', async () => {
    await mount(() => true, 'job-ok');
    await type('saved words');
    await submit();

    await act(async () => document.querySelector<HTMLButtonElement>('[data-reopen]')!.click());
    expect(box()?.value ?? '').toBe('');
  });

  test('a picture added with no words is a comment that carries it', async () => {
    const added: { text: string; images?: ImageAttachment[] }[] = [];
    await mount((text, images) => { added.push({ text, images }); }, 'job-picture');
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Attachments"]')!.click());
    await act(async () => pasteImage());
    await act(() => Bun.sleep(30));
    const stage = document.querySelector('[data-pn-image-annotator-stage]')!;
    await act(async () => stage.querySelector('img')!.dispatchEvent(new Event('load')));
    await act(async () => document.querySelector<HTMLButtonElement>('[data-pn-image-annotator-toolbar] button[title^="Save"]')!.click());
    await act(() => Bun.sleep(30));
    await submit();

    expect(added.map(({ text, images }) => ({ text, paths: images?.map((image) => image.path) }))).toEqual([{ text: '', paths: ['/tmp/plannotator/pasted.png'] }]);
  });
});
