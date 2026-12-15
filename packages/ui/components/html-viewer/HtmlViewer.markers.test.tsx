/**
 * HtmlViewer `markerStates` and `onMarkerLayout` (DOM-gated): a host that draws its own cards by the page's markers.
 *
 * What regresses: a host whose comment added after the page loaded never gets a marker (it had to call
 * `applySharedAnnotations` itself), or a removed one that keeps its marker; the states or the host's colours not
 * reaching the page; a forged layout report from the page reaching the host, or one naming a comment the host never
 * gave; and, for every host that passes neither (Plannotator), any new message to the page.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Annotation } from '../../types';
import type { HtmlMarkerLayout, HtmlViewerProps } from './HtmlViewer';

const hasDom = typeof document !== 'undefined';
const htmlViewerModule = hasDom ? await import('./HtmlViewer') : null;
const bridgeModule = hasDom ? await import('./bridge-script') : null;

const PAGE = '<html><head><title>t</title></head><body><p id="one">One</p><p id="two">Two</p></body></html>';

const pin = (id: string): Annotation => ({
  id,
  blockId: '',
  startOffset: 0,
  endOffset: 0,
  type: 'COMMENT' as Annotation['type'],
  text: id,
  originalText: '',
  createdA: 0,
  htmlAnchor: { selector: `#${id}`, tagName: 'p' },
});

const roots: Array<{ unmount: () => void }> = [];

afterEach(async () => {
  if (!hasDom) return;
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

async function mount(props: Partial<HtmlViewerProps>) {
  const HtmlViewer = htmlViewerModule!.HtmlViewer;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  const draw = (next: Partial<HtmlViewerProps>) => (
    <HtmlViewer
      rawHtml={PAGE}
      annotations={[]}
      onAddAnnotation={() => {}}
      onSelectAnnotation={() => {}}
      selectedAnnotationId={null}
      mode="selection"
      inputMethod="pinpoint"
      {...next}
    />
  );
  await act(async () => root.render(draw(props)));
  const frame = host.querySelector('iframe')!;
  // A host's colour, as the frame inherits it in a browser (happy-dom does not inherit custom properties).
  frame.style.setProperty('--pn-marker-selected', 'rgb(1, 2, 3)');
  // happy-dom lays nothing out: a 800 × 600 frame.
  Object.defineProperty(frame, 'clientWidth', { configurable: true, value: 800 });
  Object.defineProperty(frame, 'clientHeight', { configurable: true, value: 600 });
  const posted: Record<string, unknown>[] = [];
  frame.contentWindow!.postMessage = ((message: Record<string, unknown>) => void posted.push(message)) as never;
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'plannotator-bridge-ready', protocolVersion: bridgeModule!.BRIDGE_PROTOCOL_VERSION } }));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return {
    posted,
    ofType: (type: string) => posted.filter((message) => message.type === `plannotator-bridge-${type}`),
    rerender: (next: Partial<HtmlViewerProps>) => act(async () => root.render(draw(next))),
    fromPage: (...reports: unknown[]) => act(async () => {
      for (const data of reports) window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data }));
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    }),
  };
}

describe.if(hasDom)('HtmlViewer markerStates', () => {
  test('a host that passes neither posts nothing new, and a comment added later is left to the host as before', async () => {
    const viewer = await mount({ annotations: [pin('one')] });
    await viewer.rerender({ annotations: [pin('one'), pin('two')] });
    expect(viewer.ofType('set-marker-states')).toEqual([]);
    expect(viewer.ofType('set-marker-layout')).toEqual([]);
    expect(viewer.ofType('find-and-mark').map((m) => m.id)).toEqual(['one']);
    const theme = viewer.ofType('theme').at(-1)!;
    expect(Object.keys(theme.tokens as object).filter((key) => key.startsWith('--pn-marker'))).toEqual([]);
  });

  test('the states and the host’s colours reach the page; comments added or removed after load are drawn or taken away', async () => {
    const viewer = await mount({ annotations: [pin('one')], markerStates: { one: 'selected' } });
    expect(viewer.ofType('set-marker-states').at(-1)).toEqual({ type: 'plannotator-bridge-set-marker-states', states: { one: 'selected' } });
    expect((viewer.ofType('theme').at(-1)!.tokens as Record<string, string>)['--pn-marker-selected']).toBe('rgb(1, 2, 3)');

    await viewer.rerender({ annotations: [pin('one'), pin('two')], markerStates: { two: 'resolved' } });
    expect(viewer.ofType('find-and-mark').map((m) => m.id)).toEqual(['one', 'two']);
    expect(viewer.ofType('set-marker-states').at(-1)!.states).toEqual({ two: 'resolved' });

    await viewer.rerender({ annotations: [pin('two')], markerStates: {} });
    expect(viewer.ofType('remove-mark').map((m) => m.id)).toEqual(['one']);
    expect(viewer.ofType('find-and-mark').map((m) => m.id)).toEqual(['one', 'two']);
  });
});

describe.if(hasDom)('HtmlViewer onMarkerLayout', () => {
  test('asks the page once, and hands the host only its own comments, by id', async () => {
    const layouts: HtmlMarkerLayout[] = [];
    const viewer = await mount({ annotations: [pin('one'), pin('two')], onMarkerLayout: (layout) => void layouts.push(layout) });
    expect(viewer.ofType('set-marker-layout')).toEqual([{ type: 'plannotator-bridge-set-marker-layout', active: true }]);

    await viewer.fromPage({
      type: 'plannotator-bridge-marker-layout',
      markers: [['one', 200, 120], ['stranger', 5, 5]],
      selected: { left: 100, top: 100, width: 200, height: 40 },
    });
    expect(layouts.length).toBe(1);
    expect([...layouts[0]!.markers]).toEqual([['one', { x: 200, y: 120 }]]);
    expect(layouts[0]!.selected).toEqual({ left: 100, top: 100, width: 200, height: 40 });
  });

  test('a report out of contract is dropped whole', async () => {
    const layouts: HtmlMarkerLayout[] = [];
    const viewer = await mount({ annotations: [pin('one')], onMarkerLayout: (layout) => void layouts.push(layout) });
    const forged = [
      { markers: [['one', Number.NaN, 0]], selected: null },
      { markers: [['one', 1, 2, 3]], selected: null },
      { markers: Array.from({ length: 513 }, () => ['one', 1, 1]), selected: null },
      { markers: [['one', 1, 1]], selected: { left: 0, top: 0, width: 'wide', height: 1 } },
      { markers: [['x'.repeat(257), 1, 1]], selected: null },
    ];
    for (const report of forged) await viewer.fromPage({ type: 'plannotator-bridge-marker-layout', ...report });
    expect(layouts).toEqual([]);
  });

  test('a page cannot place the host\'s card outside the frame: markers out of it are dropped, the box is cut to it', async () => {
    const layouts: HtmlMarkerLayout[] = [];
    const viewer = await mount({ annotations: [pin('one'), pin('two')], onMarkerLayout: (layout) => void layouts.push(layout) });
    await viewer.fromPage({
      type: 'plannotator-bridge-marker-layout',
      markers: [['one', 5000, 10], ['two', 400, -300]],
      selected: { left: -900, top: 500, width: 99999, height: -40 },
    });
    expect([...layouts.at(-1)!.markers]).toEqual([]);
    expect(layouts.at(-1)!.selected).toBeNull();
    await viewer.fromPage({
      type: 'plannotator-bridge-marker-layout',
      markers: [['one', 799, 599]],
      selected: { left: -900, top: 500, width: 99999, height: 400 },
    });
    expect([...layouts.at(-1)!.markers]).toEqual([['one', { x: 799, y: 599 }]]);
    expect(layouts.at(-1)!.selected).toEqual({ left: 0, top: 500, width: 800, height: 100 });
  });

  test('a burst of reports reaches the host once a frame, as the last one', async () => {
    const layouts: HtmlMarkerLayout[] = [];
    const viewer = await mount({ annotations: [pin('one')], onMarkerLayout: (layout) => void layouts.push(layout) });
    await viewer.fromPage(...Array.from({ length: 200 }, (_, i) => ({ type: 'plannotator-bridge-marker-layout', markers: [['one', i, 10]], selected: null })));
    expect(layouts.length).toBe(1);
    expect(layouts[0]!.markers.get('one')).toEqual({ x: 199, y: 10 });
  });
});
