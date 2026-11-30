/**
 * Picture comments for a reader who may only look (DOM_TESTS=1), through the REAL Viewer and picture viewer: a host
 * passes `imageRegionComments` with `readOnly` (or `answerOnly`), and the large-picture view shows the comment boxes
 * and the list of comments, with no Region tool and nothing else that makes a comment.
 *
 * Failures to catch:
 * - a read-only reader gets the Move | Region switch, or a drag on the picture opens a comment box;
 * - the boxes or the list disappear for a read-only reader (a host would have to withhold the whole prop);
 * - the list's cards cannot be picked, or a control a reader can reach with Tab does nothing;
 * - without `readOnly` the Region tool is gone.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation } from '../types';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;

const MARKDOWN = ['# Status colors', '', '![Job status colors](figures/status-colors.png)', ''].join('\n');
const STAGE = { left: 0, top: 0, width: 1000, height: 600 };
const SAVED: Annotation[] = [
  {
    id: 'r1', blockId: 'b', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, text: 'the paused box should be grey',
    originalText: 'figures/status-colors.png', createdA: 1,
    imageRegion: { v: 1, src: 'figures/status-colors.png', sourceLine: 3, box: { x: 200, y: 200, w: 400, h: 200 }, naturalWidth: 2000, naturalHeight: 1000 },
  },
  {
    id: 'r2', blockId: 'b', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, text: 'legend still lists Blocked',
    originalText: 'figures/status-colors.png', createdA: 2,
    imageRegion: { v: 1, src: 'figures/status-colors.png', sourceLine: 3, box: { x: 1200, y: 600, w: 300, h: 150 }, naturalWidth: 2000, naturalHeight: 1000 },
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

async function mount(readOnly: boolean): Promise<Annotation[]> {
  const Viewer = viewerModule!.Viewer;
  const added: Annotation[] = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <Viewer
        blocks={parserModule!.parseMarkdownToBlocks(MARKDOWN)}
        markdown={MARKDOWN}
        annotations={SAVED}
        onAddAnnotation={(a) => added.push(a)}
        onDeleteAnnotation={() => {}}
        onEditAnnotation={() => {}}
        onSelectAnnotation={() => {}}
        selectedAnnotationId={null}
        mode="selection"
        taterMode={false}
        stickyActions={false}
        disableCodePathValidation
        imageLightboxStepping
        imageRegionComments
        readOnly={readOnly}
      />,
    );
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

describe.if(hasDom)('picture comments for a reader who may only look', () => {
  test('readOnly: the boxes and the list show and can be picked; no Region tool; a drag makes no comment', async () => {
    const added = await mount(true);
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
    expect(added).toHaveLength(0);
  });

  test('default: the Region tool is there, beside the boxes and the list', async () => {
    await mount(false);
    await openViewer();
    const viewer = document.querySelector<HTMLElement>('[data-image-lightbox]')!;
    expect(viewer.querySelector('[data-region-tool="region"]')).not.toBeNull();
    expect(viewer.querySelector('[data-region-box="r1"]')).not.toBeNull();
    expect(viewer.querySelector('[data-region-count]')).not.toBeNull();
  });
});
