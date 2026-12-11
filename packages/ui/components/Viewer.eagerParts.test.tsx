/**
 * Only the share portal loads the Viewer's parts on first use. Every other
 * app (plan review, annotate, code review, the Inbox's document views) imports
 * them with the Viewer, so a part is drawn in the same render that asks for
 * it: the comment box is there, holding the first key, as soon as type-to-
 * comment has handled that key. A box that arrives one load later drops the
 * keys typed before it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;

const MARKDOWN = '# Harbor rollout\n\nMove the ledger cutover to Thursday.\n';

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
  }
});

function keydown(target: HTMLElement, key: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

describe.if(hasDom)('the Viewer outside the share portal', () => {
  test('draws the comment box, with the first key, in the render that asks for it', async () => {
    const Viewer = viewerModule!.Viewer;
    host = document.createElement('div');
    document.body.appendChild(host);
    act(() => {
      root = createRoot(host!);
      root.render(
        <Viewer
          blocks={parserModule!.parseMarkdownToBlocks(MARKDOWN)}
          markdown={MARKDOWN}
          annotations={[]}
          onAddAnnotation={() => {}}
          onSelectAnnotation={() => {}}
          selectedAnnotationId={null}
          mode="comment"
          inputMethod="drag"
          taterMode={false}
          stickyActions={false}
          disableCodePathValidation
          vimModeEnabled
          vimHudEnabled
        />,
      );
    });
    const article = host.querySelector<HTMLElement>('[data-vim-mode="enabled"]');
    if (!article) throw new Error('Vim article missing');

    act(() => article.focus());
    act(() => keydown(article, 'm'));
    act(() => keydown(article, 'x'));
    const box = document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea');
    expect(box?.value).toBe('x');
  });
});
