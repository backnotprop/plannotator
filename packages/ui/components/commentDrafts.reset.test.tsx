/**
 * `resetCommentDrafts()` (DOM_TESTS=1): a host that ends one person's session and starts another's in the same window
 * forgets every unsent comment, through the REAL Viewer, highlighter, picture viewer and diagram card.
 *
 * Failures to catch:
 * - the next person opens a box on the same words, the same picture region or the same diagram part and sees the
 *   last person's words;
 * - a "Draft" mark from the last session is painted on the next mount;
 * - a box left open across the reset writes the last person's words back when it closes.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Annotation } from '../types';
import { resetCommentCardPolicy, setCommentCardEnabled, setVisibleCommentDrafts } from '../utils/commentCardPolicy';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;
const popoverModule = hasDom ? await import('./CommentPopover') : null;
const { DiagramComposer } = hasDom ? await import('./diagram/DiagramComposer') : ({} as typeof import('./diagram/DiagramComposer'));
const { CommentDraftScopeContext } = await import('../utils/commentDraftScope');

const PHRASE = 'waits for an event';
const MARKDOWN = [
  '# Routines',
  '',
  `The routine ${PHRASE} that only fires on a refund.`,
  '',
  '![Job status colors](figures/status-colors.png)',
  '',
].join('\n');
const STAGE = { left: 0, top: 0, width: 1000, height: 600 };

let root: Root | null = null;
let host: HTMLElement | null = null;
let originalRects: typeof HTMLElement.prototype.getClientRects | undefined;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

beforeEach(() => {
  if (!hasDom) return;
  originalRects = HTMLElement.prototype.getClientRects;
  HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
    if (this.tagName === 'MARK') return [new DOMRect(120, 40, 140, 20)] as unknown as DOMRectList;
    return originalRects!.call(this);
  };
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  resetCommentCardPolicy();
  if (hasDom) {
    if (originalRects) HTMLElement.prototype.getClientRects = originalRects;
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
  }
});

let docs = 0;
async function mountViewer(again = false): Promise<HTMLElement> {
  if (!again) docs += 1;
  const Viewer = viewerModule!.Viewer;
  function Host() {
    const [annotations, setAnnotations] = useState<Annotation[]>([]);
    return (
      <Viewer
        blocks={parserModule!.parseMarkdownToBlocks(MARKDOWN)}
        markdown={MARKDOWN}
        annotations={annotations}
        onAddAnnotation={(a) => setAnnotations((list) => [...list, a])}
        onSelectAnnotation={() => {}}
        selectedAnnotationId={null}
        mode="comment"
        inputMethod="drag"
        taterMode={false}
        stickyActions={false}
        disableCodePathValidation
        imageLightboxStepping
        imageRegionComments
        sourceInfo={`/docs/reset-${docs}.md`}
      />
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Host />);
  });
  await settle();
  return host!;
}

async function unmountViewer(): Promise<void> {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
}

async function selectPhrase(container: HTMLElement): Promise<void> {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.textContent?.includes(PHRASE)) { node = n as Text; break; }
  }
  if (!node) throw new Error('phrase not found');
  const start = node.textContent!.indexOf(PHRASE);
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + PHRASE.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const article = node.parentElement!.closest('article') ?? container;
  await act(async () => { article.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); });
  await settle();
}

const popover = () => document.querySelector<HTMLElement>('[data-comment-popover]');
const badges = () => [...document.querySelectorAll('[data-comment-draft-badge]')];
const draftMarks = (container: HTMLElement) => [...container.querySelectorAll('mark.annotation-highlight.comment-draft')];

async function typeInto(field: HTMLTextAreaElement, words: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function closeBox(): Promise<void> {
  const chevron = popover()!.querySelector<HTMLButtonElement>('[data-comment-card-close]')
    ?? popover()!.querySelector<HTMLButtonElement>('button[title="Close"]');
  await act(async () => chevron!.click());
  await settle();
}

async function press(el: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  });
  await settle();
}

async function pointer(target: HTMLElement, type: string, x: number, y: number) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: 'mouse', bubbles: true, cancelable: true }));
  });
}

/** Open the picture viewer, give the stage a box and the image its own size, turn on Region. */
async function openRegionTool(): Promise<HTMLElement> {
  const image = document.querySelector<HTMLImageElement>('article img.cursor-zoom-in')!;
  await act(async () => image.click());
  await settle();
  const stage = document.querySelector<HTMLElement>('[data-lightbox-stage]')!;
  stage.getBoundingClientRect = () =>
    ({ ...STAGE, right: STAGE.width, bottom: STAGE.height, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const img = stage.querySelector<HTMLImageElement>('[data-lightbox-image]')!;
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 2000 });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 1000 });
  await act(async () => { img.dispatchEvent(new Event('load')); });
  const region = document.querySelector<HTMLButtonElement>('[data-region-tool="region"]')!;
  await act(async () => region.click());
  return stage;
}

async function drawBox(stage: HTMLElement, from: [number, number], to: [number, number]): Promise<HTMLTextAreaElement> {
  await pointer(stage, 'pointerdown', from[0], from[1]);
  await pointer(stage, 'pointermove', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  await pointer(stage, 'pointermove', to[0], to[1]);
  await pointer(stage, 'pointerup', to[0], to[1]);
  await settle();
  const el = document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea');
  if (!el) throw new Error('region composer missing');
  return el;
}

async function showDiagramCard(scope: string, label: string): Promise<HTMLTextAreaElement> {
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  if (!root) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(
    <CommentDraftScopeContext.Provider value={scope}>
      <DiagramComposer
        draft={{ primary: { element, target: { family: 'flowchart', kind: 'node', id: 'A', label } }, additional: [], sourceLine: [3, 3] }}
        anchorRect={{ left: 10, top: 10, width: 20, height: 20 }}
        hostWidth={800}
        sourceDirty={false}
        submitting={false}
        error={null}
        onSubmit={() => {}}
        onCancel={() => {}}
      />
    </CommentDraftScopeContext.Provider>,
  ));
  return document.querySelector<HTMLTextAreaElement>('[data-comment-card] textarea')!;
}

describe.if(hasDom)('resetCommentDrafts', () => {
  test('words on a selection: after the reset no Draft mark comes back and the same words open an empty box', async () => {
    setCommentCardEnabled(true);
    setVisibleCommentDrafts(true);
    let container = await mountViewer();
    await selectPhrase(container);
    await typeInto(popover()!.querySelector('textarea')!, 'Say which plans.');
    await closeBox();
    expect(badges()).toHaveLength(1);

    await unmountViewer();
    popoverModule!.resetCommentDrafts();
    container = await mountViewer(true);
    expect(badges()).toHaveLength(0);
    expect(draftMarks(container)).toHaveLength(0);
    await selectPhrase(container);
    expect(popover()!.querySelector('textarea')!.value).toBe('');
  });

  test('a box left open across the reset does not write its words back when it closes', async () => {
    let container = await mountViewer();
    await selectPhrase(container);
    await typeInto(popover()!.querySelector('textarea')!, 'Half a thought');
    popoverModule!.resetCommentDrafts();
    await closeBox();
    await unmountViewer();

    container = await mountViewer(true);
    await selectPhrase(container);
    expect(popover()!.querySelector('textarea')!.value).toBe('');
  });

  test('a picture region: after the reset the same box opens empty', async () => {
    await mountViewer();
    let stage = await openRegionTool();
    const first = await drawBox(stage, [100, 150], [300, 250]);
    await typeInto(first, 'the paused box should be grey');
    await press(first, 'Escape');
    // Kept, before the reset (the same box gives the words back).
    const kept = await drawBox(stage, [100, 150], [300, 250]);
    expect(kept.value).toBe('the paused box should be grey');
    await press(kept, 'Escape');

    await unmountViewer();
    popoverModule!.resetCommentDrafts();
    await mountViewer(true);
    stage = await openRegionTool();
    expect((await drawBox(stage, [100, 150], [300, 250])).value).toBe('');
  });

  test('a diagram part: after the reset its card opens empty', async () => {
    setCommentCardEnabled(true);
    await typeInto(await showDiagramCard('reset/plan.md', 'Start'), 'Start sooner.');
    await act(async () => root!.render(<></>));
    expect((await showDiagramCard('reset/plan.md', 'Start')).value).toBe('Start sooner.');
    await act(async () => root!.render(<></>));

    popoverModule!.resetCommentDrafts();
    expect((await showDiagramCard('reset/plan.md', 'Start')).value).toBe('');
  });
});
