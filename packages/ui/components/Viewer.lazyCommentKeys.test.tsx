/**
 * The share portal loads the comment box on its first opening (its build
 * points the Viewer's import of it at ./viewerLazyParts). Type-to-comment opens the box
 * with the first key; the keys a person types before the box has arrived must
 * end up in it, in order, and must not act on the page meanwhile (with vim
 * mode on, j and k would move it).
 *
 * Runs the real Viewer with the portal's comment box part; its chunk is held
 * back until the test lets it arrive.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expectFocusWithin } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';

let letBoxArrive!: () => void;
const boxArrives = new Promise<void>((resolve) => { letBoxArrive = resolve; });

if (hasDom) {
  // The share portal's configuration of the comment box (apps/portal/vite.config.ts
  // points the Viewer's import of it at ./viewerLazyParts), with its chunk held back.
  const real = await import('./CommentPopover');
  const RealBox = real.CommentPopover;
  const { lazyCommentPopover } = await import('./viewerLazyParts');
  mock.module('./CommentPopover', () => ({
    ...real,
    CommentPopover: lazyCommentPopover(async () => {
      await boxArrives;
      return { CommentPopover: RealBox };
    }),
  }));
}

const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;

const MARKDOWN = '# Harbor rollout\n\nMove the ledger cutover to Thursday.\n\nKeep the fern-api flag on.\n';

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

afterAll(() => {
  mock.restore();
});

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

/** A key as a browser delivers it: to the focused element, typed into it when it is a field and no handler took it. */
function typeKey(key: string): void {
  const target = document.activeElement ?? document.body;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  if (!event.defaultPrevented && target instanceof HTMLTextAreaElement) {
    target.value += key;
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

describe.if(hasDom)('type-to-comment while the comment box loads (share portal)', () => {
  test('every key typed before the box arrives lands in it, in order, and none acts on the page', async () => {
    const Viewer = viewerModule!.Viewer;
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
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
        />,
      );
    });
    // The vim overlay's chunk arrives.
    for (let i = 0; i < 10; i += 1) await settle();

    const article = host.querySelector<HTMLElement>('[data-vim-mode="enabled"]');
    if (!article) throw new Error('Vim article missing');
    await act(async () => { article.focus(); });
    // `m` opens the annotation toolbar on the vim target; a letter there is type-to-comment.
    await act(async () => { typeKey('m'); });
    await act(async () => { typeKey('x'); });
    await settle();
    expect(document.querySelector('[data-comment-popover]')).toBeNull();

    // The person keeps typing, j and k included, while the box is on its way.
    for (const key of ['y', 'j', 'k', 'z']) await act(async () => { typeKey(key); });

    await act(async () => { letBoxArrive(); });
    for (let i = 0; i < 20 && !document.querySelector('[data-comment-popover] textarea'); i += 1) await settle();
    await settle();

    const box = document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea');
    if (!box) throw new Error('The comment box did not open');
    expect(box.value).toBe('xyjkz');
    expectFocusWithin(document.querySelector('[data-comment-popover]'), 'the comment box');
  });
});
