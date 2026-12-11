/**
 * `Viewer` `hideDocumentActions` (DOM_TESTS=1): a host with its own whole-file comment entry and no toolbar.
 * Failures to catch: Global comment or Copy (or their empty lane) still drawn; a selection comment or the
 * host's `openGlobalComment` stops opening the comment box.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ViewerHandle } from './Viewer';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;

const MARKDOWN = '# Release notes\n\nPaused jobs keep their slot in the queue.\n';

let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  if (hasDom) {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
  }
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const article = () => document.querySelector<HTMLElement>('article')!;
const composer = () => document.querySelector('[data-comment-popover]');

async function mount(): Promise<React.RefObject<ViewerHandle | null>> {
  const Viewer = viewerModule!.Viewer;
  const ref = React.createRef<ViewerHandle>();
  const host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <Viewer ref={ref} blocks={parserModule!.parseMarkdownToBlocks(MARKDOWN)} markdown={MARKDOWN} annotations={[]}
        onAddAnnotation={() => {}} onSelectAnnotation={() => {}} selectedAnnotationId={null} mode="selection"
        inputMethod="drag" taterMode={false} stickyActions={false} disableCodePathValidation hideDocumentActions />,
    );
  });
  await settle();
  return ref;
}

describe.if(hasDom)('hideDocumentActions', () => {
  test('leaves out Global comment and Copy; selection comments and openGlobalComment still open the box', async () => {
    const ref = await mount();
    expect(document.querySelector('button[title="Add global comment"]')).toBeNull();
    expect(document.querySelector('button[title="Copy plan"]')).toBeNull();
    expect(document.querySelector('[data-sticky-actions]')).toBeNull();

    const text = [...article().querySelectorAll('p')].find((p) => p.textContent?.includes('Paused'))!.firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 6);
    window.getSelection()!.addRange(range);
    await act(async () => { article().dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); });
    await settle();
    const comment = [...document.querySelectorAll<HTMLButtonElement>('.annotation-toolbar button')]
      .find((b) => (b.getAttribute('aria-label') ?? b.title) === 'Comment');
    expect(comment).toBeDefined();
    await act(async () => comment!.click());
    await settle();
    expect(composer()).not.toBeNull();

    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await settle();
    window.getSelection()?.removeAllRanges();
    let opened = false;
    await act(async () => { opened = ref.current!.openGlobalComment!(article()); });
    await settle();
    expect(opened).toBe(true);
    expect(composer()).not.toBeNull();
  });
});
