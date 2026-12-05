/**
 * `Viewer` `commentsReadOnly` on diagrams (DOM_TESTS=1), through the REAL Viewer: a Mermaid fence (the captured
 * Chromium svg of DiagramBlock.askAI.test.tsx's fixture, drawn by a stand-in runtime) and a native diagram under
 * `NativeDiagramProvider`.
 *
 * Failures to catch: a click on a diagram part opens a comment composer or a Comment action for a reader who may
 * not comment; a saved comment's note on a native diagram offers Edit or Delete; the saved comment's pin is lost
 * (the reader must still see and open it); with host-owned notes and a host composer, a part still sends the host a
 * draft, or a pin press no longer selects its comment.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation, type Block } from '../types';
import { drawMermaidFencesWithMermaid } from '../test-setup/mermaidEngine';

drawMermaidFencesWithMermaid();

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;
const diagramSvg = hasDom ? await import('../test-setup/diagramSvg') : null;
const mermaid = hasDom ? await import('../utils/mermaid') : null;
const nativeBlock = hasDom ? await import('./diagram/NativeDiagramBlock') : null;
const nativeProvider = hasDom ? await import('./diagram/NativeDiagramProvider') : null;

const FIXTURES = join(import.meta.dir, '..', 'test-setup', 'fixtures', 'diagrams');
const CAPTURE_ID = 'diagram-fixture';
const SVG = readFileSync(join(FIXTURES, '06-flowchart-review-decision.svg'), 'utf8');
const GEOMETRY = JSON.parse(readFileSync(join(FIXTURES, '06-flowchart-review-decision.geometry.json'), 'utf8')) as {
  elements: Record<string, { bbox: { x: number; y: number; width: number; height: number }; ctm: DOMMatrix }>;
};
const CAPTURED = Object.entries(GEOMETRY.elements).map(([id, entry]) => [id.slice(CAPTURE_ID.length), entry] as const);
const MERMAID = ['```mermaid', 'flowchart LR', '  U([Reviewer]) --> D{Approve?}', '  D -->|Yes| M[(Merge)]', '  D -->|No| R[Revise]', '```', ''].join('\n');

const NATIVE_SOURCE = JSON.stringify({
  id: 'review', title: 'Service route', columns: [
    // Summaries, so a click shows the part's card (a bare part opens its comment straight away).
    { id: 'client', title: 'Client', sub: 'Sends requests', sections: [{ id: 'queue', title: 'Queue', content: 'Requests' }] },
    { id: 'server', title: 'Server', sub: 'Answers requests' },
  ],
  links: [{ id: 'request', from: 'client', to: 'server', label: 'Request' }],
});
const NATIVE_BLOCK: Block = { id: 'diagram', type: 'code', language: 'plannotator-diagram', content: NATIVE_SOURCE, order: 0, startLine: 1 };

const svgProto = (hasDom ? ((globalThis as { SVGGraphicsElement?: typeof SVGElement }).SVGGraphicsElement ?? SVGElement).prototype : {}) as unknown as Record<string, unknown>;
const elementProto = (hasDom ? Element.prototype : {}) as unknown as Record<string, unknown>;
const savedProto = { getBBox: svgProto['getBBox'], getScreenCTM: svgProto['getScreenCTM'] };
let restoreParser: (() => void) | null = null;
const noop = (): void => {};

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
  svgProto['getBBox'] = function (this: Element) {
    if (this.tagName.toLowerCase() === 'svg') return { x: 0, y: 0, width: 452, height: 182 };
    const found = CAPTURED.find(([suffix]) => this.id.endsWith(suffix));
    return found ? { ...found[1].bbox } : { x: 0, y: 0, width: 0, height: 0 };
  };
  svgProto['getScreenCTM'] = function (this: Element) {
    if (this.tagName.toLowerCase() === 'svg') return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    return CAPTURED.find(([suffix]) => this.id.endsWith(suffix))?.[1].ctm ?? null;
  };
});

afterAll(() => {
  if (!hasDom) return;
  svgProto['getBBox'] = savedProto.getBBox;
  svgProto['getScreenCTM'] = savedProto.getScreenCTM;
  mermaid!.__setMermaidRuntimeLoaderForTests(undefined);
  restoreParser?.();
});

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

async function until<T>(read: () => T | null | undefined, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = read();
    if (value) return value;
    await settle();
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function render(element: React.ReactElement): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(element);
  });
  await settle();
  return host;
}

type HostOptions = Partial<Pick<React.ComponentProps<typeof import('./Viewer')['Viewer']>, 'nativeDiagramNotes' | 'onHostDraft' | 'onSelectAnnotation'>>;

function viewer(props: { commentsReadOnly?: boolean; markdown?: string; blocks?: Block[]; annotations?: Annotation[]; added: Annotation[]; host?: HostOptions }) {
  const Viewer = viewerModule!.Viewer;
  const markdown = props.markdown ?? '';
  return (
    <Viewer
      blocks={props.blocks ?? parserModule!.parseMarkdownToBlocks(markdown)}
      markdown={markdown}
      annotations={props.annotations ?? []}
      onAddAnnotation={(a) => props.added.push(a)}
      onEditAnnotation={() => {}}
      onDeleteAnnotation={() => {}}
      onSelectAnnotation={() => {}}
      selectedAnnotationId={null}
      mode="selection"
      taterMode={false}
      stickyActions={false}
      disableCodePathValidation
      commentsReadOnly={props.commentsReadOnly}
      {...props.host}
    />
  );
}

/** Press and release on node D of the captured Mermaid diagram. */
async function clickMermaidNode(el: HTMLElement): Promise<void> {
  const node = await until(() => el.querySelector('[id$="-flowchart-D-1"]'), 'the rendered diagram');
  const Ctor = (globalThis as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? MouseEvent;
  const fire = (kind: string) => node.dispatchEvent(new Ctor(kind, { bubbles: true, cancelable: true, clientX: 10, clientY: 10, button: 0, ...(Ctor !== MouseEvent ? { pointerId: 1 } : {}) } as MouseEventInit));
  await act(async () => {
    fire('pointerdown');
    fire('pointerup');
  });
  await settle();
}

const buttonNamed = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === name || b.textContent === name) ?? null;

/** A saved comment on the native diagram's Client panel. */
function nativeComment(): Annotation {
  return {
    id: 'saved-note', blockId: NATIVE_BLOCK.id, startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT,
    originalText: 'Client', text: 'Rename this part', createdA: 1,
    diagramAnchor: nativeBlock!.nativeReviewAnchor({ kind: 'panel', id: 'client', title: 'Client', x: 0.25, y: 0.75 }),
  };
}

async function mountNative(commentsReadOnly: boolean | undefined, added: Annotation[], host?: HostOptions): Promise<HTMLElement> {
  const { NativeDiagramProvider } = nativeProvider!;
  const el = await render(
    <NativeDiagramProvider>
      {viewer({ commentsReadOnly, blocks: [NATIVE_BLOCK], markdown: '```plannotator-diagram\n' + NATIVE_SOURCE + '\n```\n', annotations: [nativeComment()], added, host })}
    </NativeDiagramProvider>,
  );
  await until(() => el.querySelector('[data-diagram-block="plannotator-diagram"] [data-native-hit]'), 'the native diagram');
  return el;
}

async function openPart(el: HTMLElement, name: string): Promise<HTMLElement> {
  const part = await until(() => buttonNamed(el, name), `the part "${name}"`);
  await act(async () => part.click());
  await settle();
  return until(() => el.querySelector<HTMLElement>('.ndr-card'), 'the part card');
}

describe.if(hasDom)('commentsReadOnly on diagrams', () => {
  test('Mermaid: a click on a part opens no composer and adds nothing', async () => {
    const added: Annotation[] = [];
    const el = await render(viewer({ commentsReadOnly: true, markdown: MERMAID, added }));
    await clickMermaidNode(el);
    expect(el.querySelector('[data-diagram-composer]')).toBeNull();
    expect(added).toEqual([]);
  });

  test('Mermaid, without it: the same click opens the composer (the fixture can fail)', async () => {
    const added: Annotation[] = [];
    const el = await render(viewer({ markdown: MERMAID, added }));
    await clickMermaidNode(el);
    await until(() => el.querySelector('[data-diagram-composer]'), 'the composer');
  });

  test('native: a part offers no Comment; the saved note opens and offers no Edit or Delete', async () => {
    const added: Annotation[] = [];
    const el = await mountNative(true, added);
    const card = await openPart(el, 'panel Client');
    expect(buttonNamed(card, 'Comment')).toBeNull();
    expect(el.querySelector('.ndr-card textarea')).toBeNull();

    const pin = await until(() => buttonNamed(el, 'Comment 1 on Client'), 'the saved pin');
    await act(async () => pin.click());
    await settle();
    const note = await until(() => el.querySelector<HTMLElement>('.ndr-card'), 'the note');
    expect(note.textContent).toContain('Rename this part');
    expect(buttonNamed(note, 'Edit')).toBeNull();
    expect(buttonNamed(note, 'Delete')).toBeNull();
    expect(added).toEqual([]);
  });

  test('native, without it: the part offers Comment and the note Edit and Delete (the fixture can fail)', async () => {
    const added: Annotation[] = [];
    const el = await mountNative(undefined, added);
    const card = await openPart(el, 'panel Client');
    expect(buttonNamed(card, 'Comment')).not.toBeNull();
    await act(async () => card.querySelector<HTMLElement>('[aria-label="Close references"]')?.click());
    await settle();

    const pin = await until(() => buttonNamed(el, 'Comment 1 on Client'), 'the saved pin');
    await act(async () => pin.click());
    await settle();
    const note = await until(() => el.querySelector<HTMLElement>('.ndr-card'), 'the note');
    expect(buttonNamed(note, 'Edit')).not.toBeNull();
    expect(buttonNamed(note, 'Delete')).not.toBeNull();
  });

  test('native, with host-owned notes and a host composer: a part offers no Comment and sends no draft; a pin press still selects', async () => {
    const added: Annotation[] = [];
    const drafts: unknown[] = [];
    const selected: (string | null)[] = [];
    const el = await mountNative(true, added, {
      nativeDiagramNotes: 'host', onHostDraft: (d) => drafts.push(d), onSelectAnnotation: (id) => selected.push(id),
    });
    const card = await openPart(el, 'panel Client');
    expect(buttonNamed(card, 'Comment')).toBeNull();
    await act(async () => card.querySelector<HTMLElement>('[aria-label="Close references"]')?.click());
    await settle();

    const pin = await until(() => buttonNamed(el, 'Comment 1 on Client'), 'the saved pin');
    await act(async () => pin.click());
    await settle();
    expect(selected.at(-1)).toBe('saved-note');
    expect(pin.getAttribute('aria-pressed')).toBe('true');
    // Host-owned notes: the note is the host's to show, never one in the frame.
    expect(el.querySelector('.ndr-card')).toBeNull();
    // `null` only ever clears a draft; none is ever started.
    expect(drafts.filter((d) => d !== null)).toEqual([]);
    expect(added).toEqual([]);
  });

  test('native, the same host without it: the part’s Comment sends the host a draft (the fixture can fail)', async () => {
    const added: Annotation[] = [];
    const drafts: unknown[] = [];
    const el = await mountNative(undefined, added, { nativeDiagramNotes: 'host', onHostDraft: (d) => drafts.push(d) });
    const card = await openPart(el, 'panel Client');
    await act(async () => buttonNamed(card, 'Comment')!.click());
    await settle();
    expect(drafts.filter((d) => d !== null)).toHaveLength(1);
  });
});
