/**
 * A comment made in the opened table (TablePopout) is stored against the inline table's same cell, so it comes
 * back on the same row after a reload, when the opened table is gone.
 *
 * What regresses if this fails: the highlighter stored the selection's positions inside the opened table; on
 * reload those name no element, the restore falls back to the first match of the words in the table, and a
 * comment on the second "pass" of a status column moves to the first row's "pass". Both highlighters (the default
 * one and the touch-offer trial, `pickAnnotationHighlighter`) store through the same CREATE handler shape.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { useCallback, useRef, useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Annotation } from '../../types';
import { exportAnnotations, parseMarkdownToBlocks } from '../../utils/parser';
import { TableBlock } from './TableBlock';
import { TablePopout } from './TablePopout';

const hasDom = typeof document !== 'undefined';
// web-highlighter reads `window` when it loads.
const plain = hasDom ? (await import('../../hooks/useAnnotationHighlighter')).useAnnotationHighlighter : null;
const touchOffer = hasDom ? (await import('../../hooks/useAnnotationHighlighterTouchOffer')).useAnnotationHighlighterTouchOffer : null;

const TABLE = [
  '| Check | **Result** |',
  '| --- | --- |',
  '| lint | pass |',
  '| unit | pass |',
  '| e2e | n/a |',
].join('\n');
const [BLOCK] = parseMarkdownToBlocks(TABLE);

interface Handle {
  highlightRange: (range: Range, mode?: 'redline' | 'selection' | 'comment') => void;
  handleCommentSubmit: (text: string) => void;
  applyAnnotations: (annotations: Annotation[]) => void;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let article: HTMLElement | null = null;
let hook: Handle | null = null;

function Harness({ which, open, annotations, onAdd }: { which: 'plain' | 'touchOffer'; open: boolean; annotations: Annotation[]; onAdd: (a: Annotation) => void }) {
  const ref = useRef<HTMLElement | null>(null);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const setArticle = useCallback((node: HTMLElement | null) => {
    ref.current = node;
    article = node;
    setEl(node);
  }, []);
  const use = (which === 'plain' ? plain : touchOffer)!;
  hook = use({ containerRef: ref as React.RefObject<HTMLElement>, annotations, selectedAnnotationId: null, mode: 'redline', onAddAnnotation: onAdd }) as unknown as Handle;
  return (
    <article ref={setArticle}>
      <p data-block-id="block-1">The checks on the upload change.</p>
      <TableBlock block={BLOCK} />
      {open && el && <TablePopout block={BLOCK} open onClose={() => {}} container={el} />}
    </article>
  );
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  article = null;
  hook = null;
});

async function mount(which: 'plain' | 'touchOffer', open: boolean, annotations: Annotation[] = []) {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  const added: Annotation[] = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness which={which} open={open} annotations={annotations} onAdd={(a) => added.push(a)} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return added;
}

const openedTable = () => article!.querySelector('[data-popout] table') as HTMLTableElement;
const inlineTable = () => article!.querySelector(':scope > [data-block-id] table') as HTMLTableElement;

/** A range over `words` in the `nth` (from 0) cell of `table` holding them. */
function rangeOver(table: HTMLTableElement, words: string, nth: number): Range {
  let seen = 0;
  const walk = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const at = n.nodeValue!.indexOf(words);
    if (at < 0 || seen++ < nth) continue;
    const range = document.createRange();
    range.setStart(n, at);
    range.setEnd(n, at + words.length);
    return range;
  }
  throw new Error(`no "${words}" #${nth}`);
}

/** Where each highlight of the inline table sits: its row's first cell and its words. */
const inlineMarks = () =>
  [...inlineTable().querySelectorAll('mark')].map((m) => {
    const row = m.closest('tr')!;
    return `${row.cells[0]!.textContent}:${m.textContent}`;
  });

describe.skipIf(!hasDom)('a comment made in the opened table, after a reload', () => {
  for (const which of ['plain', 'touchOffer'] as const) {
    test(`${which}: the second "pass" of the column stays on its row`, async () => {
      const added = await mount(which, true);
      await act(async () => hook!.highlightRange(rangeOver(openedTable(), 'pass', 1), 'comment'));
      await act(async () => hook!.handleCommentSubmit('Decided.'));
      expect(added).toHaveLength(1);
      expect(exportAnnotations([BLOCK], added)).toContain('(line 4) Feedback on: "pass"');
      // Reload: the same document, no opened table, the stored comment restored.
      await mount(which, false, added);
      await act(async () => { hook!.applyAnnotations(added); await new Promise((r) => setTimeout(r, 20)); });
      expect(inlineMarks()).toEqual(['unit:pass']);
    });
  }

  test('a sorted table exports the row’s line in the source', async () => {
    const added = await mount('plain', true);
    await act(async () => openedTable().querySelector('th')?.click());
    await act(async () => openedTable().querySelector('th')?.click());
    expect(openedTable().querySelector('tbody td')?.textContent).toBe('unit');
    await act(async () => hook?.highlightRange(rangeOver(openedTable(), 'pass', 0), 'comment'));
    await act(async () => hook?.handleCommentSubmit('Decided.'));
    expect(exportAnnotations([BLOCK], added)).toContain('(line 4) Feedback on: "pass"');
  });

  test('a selection across inline rows exports its source range', async () => {
    const added = await mount('plain', false);
    const start = rangeOver(inlineTable(), 'pass', 0);
    const end = rangeOver(inlineTable(), 'pass', 1);
    start.setEnd(end.endContainer, end.endOffset);
    await act(async () => hook?.highlightRange(start, 'comment'));
    await act(async () => hook?.handleCommentSubmit('Decided.'));
    expect(exportAnnotations([BLOCK], added)).toContain('(lines 3–4) Feedback on:');
  });
});
