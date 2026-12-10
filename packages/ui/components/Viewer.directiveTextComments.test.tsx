/**
 * `Viewer` `directiveBlockTextComments` with `textComments` (the Plannotator Inbox's plan card, #4844), through the
 * REAL Viewer and web-highlighter (DOM-gated, DOM_TESTS=1).
 *
 * Failures to catch: the seam leaking to a host that does not pass it (a host card's words opening the toolbar there,
 * as plan review, annotate and Workspaces never expect); a host card it names not taking comments; the card's own
 * chrome (marked `annotation-exclude` by the card) taking them; a card it does not name unwrapped.
 */
import { afterEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Block } from '../types';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;

const MARKDOWN = ['The backup moves to 04:00.', '', ':::plan', 'Move the backup.', '1. Check the import window', ':::', '', ':::note', 'Kept as written.', ':::', ''].join('\n');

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

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

/** A host card for every directive: its words, and a chrome row the card itself marks out. */
const card = (block: Block) => (
  <div data-host-card={block.directiveKind ?? ''}>
    <div className="annotation-exclude" data-host-chrome>Waiting for you to start</div>
    <p>{block.directiveKind === 'plan' ? 'Check the import window' : 'Kept as written'}</p>
  </div>
);

async function mount(takes?: (block: Block) => boolean): Promise<HTMLElement> {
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
        mode="selection"
        taterMode={false}
        stickyActions={false}
        disableCodePathValidation
        answerOnly
        textComments
        renderDirectiveBlock={card}
        directiveBlockTextComments={takes}
      />,
    );
  });
  await settle();
  return host!;
}

async function select(scope: HTMLElement, phrase: string) {
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(phrase)) node = n as Text;
  const at = node!.textContent!.indexOf(phrase);
  const range = document.createRange();
  range.setStart(node!, at);
  range.setEnd(node!, at + phrase.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => {
    (node!.parentElement!.closest('article') ?? scope).dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  });
  await settle();
}

const toolbarNames = () => [...document.querySelectorAll<HTMLButtonElement>('.annotation-toolbar button')].map((b) => b.getAttribute('aria-label') ?? b.title);
const cancelToolbar = async () => {
  await act(async () => document.querySelector<HTMLButtonElement>('.annotation-toolbar button[aria-label="Cancel"], .annotation-toolbar button[title="Cancel"]')?.click());
  await settle();
};

test.skipIf(!hasDom)('without it (every other host): each host card stays out of selection', async () => {
  const el = await mount();
  const plan = el.querySelector<HTMLElement>('[data-host-card="plan"]')!;
  expect(plan.closest('.annotation-exclude')).not.toBeNull();
  await select(plan, 'Check the import');
  expect(toolbarNames()).toEqual([]);
});

test.skipIf(!hasDom)("with it: the named card's words take comments, its chrome does not, and a card it does not name stays out", async () => {
  const el = await mount((block) => block.directiveKind === 'plan');
  const plan = el.querySelector<HTMLElement>('[data-host-card="plan"]')!;
  expect(plan.closest('.annotation-exclude')).toBeNull();
  await select(plan, 'Check the import');
  expect(toolbarNames()).toContain('Comment');
  await cancelToolbar();
  await select(plan.querySelector<HTMLElement>('[data-host-chrome]')!, 'Waiting for you');
  expect(toolbarNames()).toEqual([]);
  expect(el.querySelector<HTMLElement>('[data-host-card="note"]')!.closest('.annotation-exclude')).not.toBeNull();
});
