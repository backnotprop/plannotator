/**
 * `Viewer` `nativeDiagramMatch` written inline (DOM_TESTS=1), through the REAL Viewer and native diagram block.
 *
 * Failure to catch: a host that passes its match function inline (a new function every render) and sets state
 * in `onRestoreReport` renders without end ("Maximum update depth exceeded", a frozen page) as soon as one native
 * comment matches no fence: each render made a new fence map, which re-ran the restore report, which re-rendered.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation, type Block } from '../types';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const nativeBlock = hasDom ? await import('./diagram/NativeDiagramBlock') : null;
const nativeProvider = hasDom ? await import('./diagram/NativeDiagramProvider') : null;
const marks = hasDom ? await import('./diagram/diagramMarks') : null;

const SOURCE = JSON.stringify({
  id: 'route', title: 'Service route', columns: [
    { id: 'client', title: 'Client', sections: [{ id: 'queue', title: 'Queue', content: 'Requests' }] },
    { id: 'server', title: 'Server' },
  ],
  links: [{ id: 'request', from: 'client', to: 'server', label: 'Request' }],
});
const BLOCKS: Block[] = [{ id: 'block-0', type: 'code', language: 'plannotator-diagram', content: SOURCE, order: 0, startLine: 1 }];

function comment(id: string): Annotation {
  return {
    id, blockId: 'block-0', startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, originalText: 'Client', text: `Note ${id}`, createdA: 1,
    diagramAnchor: nativeBlock!.nativeReviewAnchor({ kind: 'panel', id: 'client', title: 'Client', x: 0.25, y: 0.75 }),
  };
}
// 'placed' finds its fence; 'lost' finds none (its fence was deleted), so every report names it.
// Built only with a DOM: without one the modules above are not loaded and the suite skips.
const ANNOTATIONS = hasDom ? [comment('placed'), comment('lost')] : [];

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
});

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

describe.if(hasDom)('nativeDiagramMatch written inline', () => {
  test('a host that sets state in onRestoreReport renders a few times, not without end', async () => {
    const Viewer = viewerModule!.Viewer;
    const { NativeDiagramProvider } = nativeProvider!;
    let renders = 0;
    const unanchored = new Set<string>();
    function Host() {
      const [, setReport] = useState<object | null>(null);
      renders++;
      // A cap so a regression fails here instead of hanging the run.
      const capped = renders > 100;
      return (
        <NativeDiagramProvider>
          <Viewer
            markdown=""
            blocks={BLOCKS}
            annotations={ANNOTATIONS}
            onAddAnnotation={() => {}}
            onSelectAnnotation={() => {}}
            selectedAnnotationId={null}
            mode="comment"
            taterMode={false}
            disableCodePathValidation
            nativeDiagramMatch={({ annotation }, fences) => (annotation.id === 'lost' ? undefined : fences[0]?.blockId)}
            onRestoreReport={(report) => {
              report.unanchored.forEach((id) => unanchored.add(id));
              if (!capped) setReport({ ...report });
            }}
          />
        </NativeDiagramProvider>
      );
    }
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host!);
      root.render(<Host />);
    });
    for (let i = 0; i < 100 && !marks!.nativeDiagramPinInContainer(host, 'placed'); i++) await wait(10);
    expect(marks!.nativeDiagramPinInContainer(host, 'placed')).not.toBeNull();
    await wait(300);
    expect([...unanchored]).toEqual(['lost']);
    expect(renders).toBeLessThan(10);
  });
});
