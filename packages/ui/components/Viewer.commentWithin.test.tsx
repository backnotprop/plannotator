/**
 * `commentWithin` threaded through the REAL Viewer (DOM-gated).
 *
 * What these catch: a box that reaches only one of the viewer's two composers
 * (the text-selection one and the global one), so a host's composer leaves its
 * pane and the host has to move it by hand; and, for a host that passes
 * nothing, a composer that stops being placed against the window.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;

const MARKDOWN = '# Actions\n\nAnnotate this paragraph.\n';
const PANE = { left: 600, top: 40, width: 400, height: 700 };

let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  if (hasDom) {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
  }
});

async function mountViewer(withPane: boolean): Promise<HTMLElement> {
  const Viewer = viewerModule!.Viewer;
  const pane = document.createElement('div');
  pane.getBoundingClientRect = () => new DOMRect(PANE.left, PANE.top, PANE.width, PANE.height);
  const host = document.createElement('div');
  pane.appendChild(host);
  document.body.appendChild(pane);
  await act(async () => {
    root = createRoot(host);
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
        commentWithin={withPane ? pane : undefined}
      />,
    );
  });
  return host;
}

function keydown(target: HTMLElement, key: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

async function openSelectionComposer(container: HTMLElement): Promise<void> {
  const article = container.querySelector<HTMLElement>('[data-vim-mode="enabled"]');
  if (!article) throw new Error('Vim article missing');
  await act(async () => { article.focus(); });
  await act(async () => { keydown(article, 'm'); });
  await act(async () => { keydown(article, 'x'); });
}

async function openGlobalComposer(container: HTMLElement): Promise<void> {
  const button = container.querySelector<HTMLButtonElement>('button[title="Add global comment"]');
  if (!button) throw new Error('Global comment button missing');
  await act(async () => { button.click(); });
}

function composerBox(): { left: number; right: number } {
  const el = document.querySelector<HTMLElement>('[data-comment-popover]');
  if (!el) throw new Error('CommentPopover did not render');
  const left = parseFloat(el.style.left);
  return { left, right: left + parseFloat(el.style.width) };
}

describe.if(hasDom)('Viewer commentWithin', () => {
  for (const [name, open] of [['selection', openSelectionComposer], ['global', openGlobalComposer]] as const) {
    test(`the ${name} composer stays inside the box`, async () => {
      await open(await mountViewer(true));
      const box = composerBox();
      expect(box.left).toBeGreaterThanOrEqual(PANE.left);
      expect(box.right).toBeLessThanOrEqual(PANE.left + PANE.width);
    });

    test(`without it, the ${name} composer is placed in the window as before`, async () => {
      await open(await mountViewer(false));
      expect(composerBox().left).toBeLessThan(PANE.left);
    });
  }
});
