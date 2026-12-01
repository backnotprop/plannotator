/**
 * Selecting a comment on a Mermaid diagram: by default the block scrolls into
 * view, as it always has; a host that passes `diagramScrollOnSelect={false}`
 * (`DiagramBlock`'s `scrollOnSelect`) keeps its page still. The comment's ring
 * is what `diagramMarksInContainer` finds, so a host can lay a card level with
 * it, and the selected ring pulses only where motion is welcome.
 * DOM-gated (DOM_TESTS=1). Outside act(), bounded waits.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation } from '../types';
import { drawMermaidFencesWithMermaid } from '../test-setup/mermaidEngine';

drawMermaidFencesWithMermaid();

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;
const diagramSvg = hasDom ? await import('../test-setup/diagramSvg') : null;
const mermaid = hasDom ? await import('../utils/mermaid') : null;
const diagramEntry = hasDom ? await import('./diagram') : null;

const FIXTURES = join(import.meta.dir, '..', 'test-setup', 'fixtures', 'diagrams');
const CAPTURE_ID = 'diagram-fixture';
const SVG = readFileSync(join(FIXTURES, '06-flowchart-review-decision.svg'), 'utf8');
const GEOMETRY = JSON.parse(readFileSync(join(FIXTURES, '06-flowchart-review-decision.geometry.json'), 'utf8')) as {
  elements: Record<string, { bbox: { x: number; y: number; width: number; height: number }; ctm: DOMMatrix }>;
};
const CAPTURED = Object.entries(GEOMETRY.elements).map(([id, entry]) => [id.slice(CAPTURE_ID.length), entry] as const);
const MARKDOWN = ['# Harbor rollout', '', '```mermaid', 'flowchart LR', '  U([Reviewer]) --> D{Approve?}', '  D -->|Yes| M[(Merge)]', '  D -->|No| R[Revise]', '```', '', 'After the diagram.'].join('\n');

const svgProto = (hasDom ? ((globalThis as { SVGGraphicsElement?: typeof SVGElement }).SVGGraphicsElement ?? SVGElement).prototype : {}) as unknown as Record<string, unknown>;
const elementProto = (hasDom ? Element.prototype : {}) as unknown as Record<string, unknown>;
const saved = { getBBox: svgProto['getBBox'], getScreenCTM: svgProto['getScreenCTM'], scrollIntoView: elementProto['scrollIntoView'] };
const actFlag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const savedActFlag = actFlag.IS_REACT_ACT_ENVIRONMENT;
const savedConsoleError = console.error;
let restoreParser: (() => void) | null = null;
const noop = (): void => {};
/** Every element `scrollIntoView` was called on. */
let scrolled: Element[] = [];

beforeAll(() => {
  if (!hasDom) return;
  restoreParser = diagramSvg!.installInertDiagramSvgParser();
  mermaid!.setMermaidRuntime(
    { initialize: noop, render: (id: string) => Promise.resolve({ svg: SVG.replaceAll(CAPTURE_ID, id) }) } as unknown as Parameters<typeof import('../utils/mermaid').setMermaidRuntime>[0],
    'host',
  );
  elementProto['setPointerCapture'] ??= noop;
  elementProto['releasePointerCapture'] ??= noop;
  elementProto['hasPointerCapture'] ??= () => false;
  elementProto['scrollIntoView'] = function (this: Element) { scrolled.push(this); };
  svgProto['getBBox'] = function (this: Element) {
    if (this.tagName.toLowerCase() === 'svg') return { x: 0, y: 0, width: 452, height: 182 };
    const found = CAPTURED.find(([suffix]) => this.id.endsWith(suffix));
    return found ? { ...found[1].bbox } : { x: 0, y: 0, width: 0, height: 0 };
  };
  svgProto['getScreenCTM'] = function (this: Element) {
    if (this.tagName.toLowerCase() === 'svg') return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    return CAPTURED.find(([suffix]) => this.id.endsWith(suffix))?.[1].ctm ?? null;
  };
  actFlag.IS_REACT_ACT_ENVIRONMENT = false;
  console.error = noop;
});

afterAll(() => {
  if (!hasDom) return;
  console.error = savedConsoleError;
  actFlag.IS_REACT_ACT_ENVIRONMENT = savedActFlag;
  svgProto['getBBox'] = saved.getBBox;
  svgProto['getScreenCTM'] = saved.getScreenCTM;
  elementProto['scrollIntoView'] = saved.scrollIntoView;
  mermaid!.__setMermaidRuntimeLoaderForTests(undefined);
  restoreParser?.();
});

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  root?.unmount();
  root = null;
  host?.remove();
  host = null;
  scrolled = [];
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if (read()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function draw(selected: string | null, scroll?: boolean) {
  const Viewer = viewerModule!.Viewer;
  const blocks = parserModule!.parseMarkdownToBlocks(MARKDOWN);
  const fenceId = blocks.find((b) => b.type === 'code')!.id;
  const comment: Annotation = {
    id: 'harbor-1', blockId: fenceId, startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT,
    text: 'Bob Tully: who approves at night?', originalText: 'Approve?', createdA: 1,
    diagramAnchor: { v: 1, family: 'flowchart', kind: 'node', id: 'D', label: 'Approve?', sourceLine: null },
  };
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  root!.render(
    <Viewer blocks={blocks} markdown={MARKDOWN} annotations={[comment]} onAddAnnotation={noop} onSelectAnnotation={noop}
      selectedAnnotationId={selected} mode="selection" taterMode={false} stickyActions={false} disableCodePathValidation
      diagramScrollOnSelect={scroll} />,
  );
}
/** The diagram block's own element: the one that holds the diagram canvas. */
const scrolledBlock = () => scrolled.filter((el) => el.querySelector('[data-diagram-overlay]') !== null);

describe.if(hasDom)('a diagram comment selected from outside the diagram', () => {
  test('scrolls the block into view by default, and not when the host turns that off', async () => {
    draw(null);
    await until(() => host!.querySelector('[data-diagram-badge="harbor-1"]') !== null, 'the badge');
    draw('harbor-1');
    await until(() => scrolledBlock().length > 0, 'the block scrolled into view');

    root!.unmount();
    host!.remove();
    host = null;
    scrolled = [];
    draw(null, false);
    await until(() => host!.querySelector('[data-diagram-badge="harbor-1"]') !== null, 'the badge');
    draw('harbor-1', false);
    await until(() => host!.querySelector('[data-diagram-mark="harbor-1"] > div')?.className.split(/\s+/).includes('border-primary') === true, 'the selected ring');
    await sleep(150);
    expect(scrolledBlock()).toHaveLength(0);
  });

  test('diagramMarksInContainer finds the comment’s ring, and its pulse waits for motion-safe', async () => {
    draw('harbor-1');
    await until(() => diagramEntry!.diagramMarksInContainer(host!, 'harbor-1').length > 0, 'the ring');
    const [ring] = diagramEntry!.diagramMarksInContainer(host!, 'harbor-1');
    // The ring sits on node D (see DiagramViewer.test.tsx for the numbers), so a card can be laid level with it.
    expect(Number.parseFloat(ring!.style.top)).toBeCloseTo(34.3 - 3, 0);
    expect(diagramEntry!.diagramMarksInContainer(host!, 'nobody')).toEqual([]);
    // Under prefers-reduced-motion the selected ring stays still: the pulse is the motion-safe variant only.
    const classes = ring!.className.split(/\s+/);
    expect(classes).toContain('motion-safe:animate-pulse');
    expect(classes).not.toContain('animate-pulse');
  });
});
