/**
 * Picture comments a reader may see but not make (DOM_TESTS=1), through the REAL Viewer and picture viewer: a host
 * passes `imageRegionComments` with `imageRegionCreate={false}` (or with `readOnly`), and the large-picture view shows
 * the comment boxes and the list of comments, with no Region tool and nothing else that makes a comment.
 *
 * Failures to catch:
 * - such a reader gets the Move | Region switch, or a drag on the picture opens a comment box;
 * - the boxes or the list disappear for them (a host would have to withhold the whole prop);
 * - the list's cards cannot be picked, or a control a reader can reach with Tab does nothing;
 * - `imageRegionCreate={false}` takes anything else off the page: the marks on commented words, the selection
 *   toolbar, Copy;
 * - by default the Region tool is gone.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation } from '../types';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;

const PHRASE = 'keep their slot';
const MARKDOWN = ['# Status colors', '', `Paused jobs ${PHRASE} in the queue.`, '', '![Job status colors](figures/status-colors.png)', ''].join('\n');
const STAGE = { left: 0, top: 0, width: 1000, height: 600 };
const SAVED: Annotation[] = [
  {
    id: 'r1', blockId: 'b', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, text: 'the paused box should be grey',
    originalText: 'figures/status-colors.png', createdA: 1,
    imageRegion: { v: 1, src: 'figures/status-colors.png', sourceLine: 5, box: { x: 200, y: 200, w: 400, h: 200 }, naturalWidth: 2000, naturalHeight: 1000 },
  },
  {
    id: 'r2', blockId: 'b', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, text: 'legend still lists Blocked',
    originalText: 'figures/status-colors.png', createdA: 2,
    imageRegion: { v: 1, src: 'figures/status-colors.png', sourceLine: 5, box: { x: 1200, y: 600, w: 300, h: 150 }, naturalWidth: 2000, naturalHeight: 1000 },
  },
];

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function mount(props: { readOnly?: boolean; answerOnly?: boolean; imageRegionCreate?: boolean } = {}): Promise<Annotation[]> {
  const Viewer = viewerModule!.Viewer;
  const added: Annotation[] = [];
  function Host() {
    const [annotations, setAnnotations] = useState<Annotation[]>(SAVED);
    return (
      <Viewer
        blocks={parserModule!.parseMarkdownToBlocks(MARKDOWN)}
        markdown={MARKDOWN}
        annotations={annotations}
        onAddAnnotation={(a) => { added.push(a); setAnnotations((list) => [...list, a]); }}
        onDeleteAnnotation={() => {}}
        onEditAnnotation={() => {}}
        onSelectAnnotation={() => {}}
        selectedAnnotationId={null}
        mode="comment"
        inputMethod="drag"
        taterMode={false}
        stickyActions={false}
        disableCodePathValidation
        imageLightboxStepping
        imageRegionComments
        {...props}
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
  return added;
}

/** Open the large-picture view and give the stage a box and the image its own size (2000 × 1000; Fit is 50%). */
async function openViewer(): Promise<HTMLElement> {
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
  await settle();
  return stage;
}

async function pointer(target: HTMLElement, type: string, x: number, y: number) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: 'mouse', bubbles: true, cancelable: true }));
  });
}

/** What Tab reaches in the large-picture view. */
function tabStops(): HTMLElement[] {
  const viewer = document.querySelector<HTMLElement>('[data-image-lightbox]')!;
  return [...viewer.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]')]
    .filter((el) => el.tabIndex >= 0 && !el.closest('[inert], [hidden]'));
}

async function selectPhrase(): Promise<void> {
  const walker = document.createTreeWalker(document.querySelector('article')!, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.textContent?.includes(PHRASE)) { node = n as Text; break; }
  }
  const start = node!.textContent!.indexOf(PHRASE);
  const range = document.createRange();
  range.setStart(node!, start);
  range.setEnd(node!, start + PHRASE.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => { document.querySelector('article')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); });
  await settle();
}

/** The large-picture view lets the reader see and pick picture comments, and make none. */
async function expectSeeOnly(added: Annotation[], before: number): Promise<void> {
  const stage = await openViewer();
  const viewer = document.querySelector<HTMLElement>('[data-image-lightbox]')!;

  expect(viewer.querySelector('[data-region-tool]')).toBeNull();
  expect(viewer.querySelector('[role="radiogroup"]')).toBeNull();
  expect(viewer.querySelector('[data-region-box="r1"]')).not.toBeNull();
  expect(viewer.querySelector('[data-region-box="r2"]')).not.toBeNull();

  const count = viewer.querySelector<HTMLButtonElement>('[data-region-count]')!;
  expect(count.getAttribute('aria-label')).toBe('2 comments on this image');
  if (count.getAttribute('aria-expanded') !== 'true') {
    await act(async () => count.click());
    await settle();
  }
  const drawer = viewer.querySelector<HTMLElement>('[data-region-drawer]')!;
  const card = drawer.querySelector<HTMLElement>('[data-annotation-id="r2"]')!;
  expect(card).not.toBeNull();
  expect(drawer.querySelector('[data-annotation-id="r1"]')).not.toBeNull();
  await act(async () => card.click());
  await settle();
  expect(viewer.querySelector('[data-region-box="r2"]')!.hasAttribute('data-region-selected')).toBe(true);

  // No dead control: everything Tab reaches is enabled, and none of it is a way to make a comment.
  const stops = tabStops();
  expect(stops.length).toBeGreaterThan(0);
  for (const el of stops) {
    expect((el as HTMLButtonElement).disabled ?? false).toBe(false);
    expect(el.getAttribute('aria-disabled')).not.toBe('true');
    expect(el.hasAttribute('data-region-tool')).toBe(false);
  }

  await pointer(stage, 'pointerdown', 600, 300);
  await pointer(stage, 'pointermove', 650, 330);
  await pointer(stage, 'pointermove', 700, 360);
  await pointer(stage, 'pointerup', 700, 360);
  await settle();
  expect(document.querySelector('[data-comment-popover]')).toBeNull();
  expect(viewer.querySelector('[data-region-pending]')).toBeNull();
  expect(added).toHaveLength(before);
}

describe.if(hasDom)('picture comments a reader may see but not make', () => {
  test('imageRegionCreate={false}: comments on words still work, are marked, and Copy stays; the picture view has no Region tool', async () => {
    const added = await mount({ imageRegionCreate: false });
    const article = document.querySelector<HTMLElement>('article')!;
    expect(document.querySelector('button[title="Copy plan"]')).not.toBeNull();

    await selectPhrase();
    const field = document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea')!;
    expect(field).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(field, 'Say how long.');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    });
    await settle();
    expect(added.map((a) => a.text)).toEqual(['Say how long.']);
    expect([...article.querySelectorAll('mark.annotation-highlight')].map((m) => m.textContent).join('')).toBe(PHRASE);

    await expectSeeOnly(added, 1);
  });

  test('readOnly: the boxes and the list show and can be picked; no Region tool; a drag makes no comment', async () => {
    const added = await mount({ readOnly: true });
    await expectSeeOnly(added, 0);
  });

  test('answerOnly: the same, the boxes and the list without a Region tool', async () => {
    const added = await mount({ answerOnly: true });
    await expectSeeOnly(added, 0);
  });

  test('default: the Region tool is there, beside the boxes and the list', async () => {
    await mount();
    await openViewer();
    const viewer = document.querySelector<HTMLElement>('[data-image-lightbox]')!;
    expect(viewer.querySelector('[data-region-tool="region"]')).not.toBeNull();
    expect(viewer.querySelector('[data-region-box="r1"]')).not.toBeNull();
    expect(viewer.querySelector('[data-region-count]')).not.toBeNull();
  });
});
