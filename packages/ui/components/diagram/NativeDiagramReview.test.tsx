import { placeNativeNote } from './nativeNotePlacement';
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderDiagram, type DiagramPart, type DiagramSpec } from '@plannotator/diagrams';
import { NativeDiagramReview, type NativeDiagramReviewProps, type NativeDiagramAnchor, type NativeDiagramAskContext } from './NativeDiagramReview';
import { NativeDiagramBlock } from './NativeDiagramBlock';
import { PIN_SIZE, partFace, partKey, placeCommentPins } from './nativeDiagramDrawing';
import { harbor } from '../../test-setup/harborDiagram';
import { FRAME_FIT, frameHeight } from './nativeDiagramFrame';
import { fitWidthInHost } from './useDiagramViewport';
import { getRefCardTransport, setRefCardTransport } from '../../utils/refCard';
import { expectFocusOn } from '../../../../tests/helpers/focus';

const file = { kind: 'file', title: 'Configuration', path: 'src/config.ts', start: 8, end: 12 } as const;
const link = { kind: 'link', title: 'Protocol', url: 'https://example.org/protocol' } as const;
const spec: DiagramSpec = {
  id: 'review', title: 'Service route', columns: [
    { id: 'client', title: 'Client', refs: [file, link], sections: [{ id: 'queue', title: 'Queue', content: 'Requests' }] },
    { id: 'server', title: 'Server', refs: [{ ...file, url: 'https://example.org/versions/a/src/config.ts' }] },
  ], groups: [{ id: 'cluster', label: 'Cluster', members: ['server'] }],
  links: [{ id: 'request', from: 'client', to: 'server', label: 'Request' }],
};
const source = JSON.stringify(spec);
const anchor: NativeDiagramAnchor = { kind: 'panel', id: 'client', title: 'Client', x: .25, y: .75 };

test('nearby comments remain reachable at every zoom and orphaned pins never land on a namesake of a different kind', async () => {
  const drawing = await renderDiagram(spec);
  const parts = new Map(drawing.parts.map(p => [partKey(p), p]));
  const comments = [
    { id: 'first', text: 'One', anchor }, { id: 'second', text: 'Two', anchor },
    { id: 'gone', text: 'Unresolved', anchor: { ...anchor, kind: 'section' as const } },
  ];
  for (const scale of [.1, 1, 3]) {
    const view = { x: 12, y: -2, scale };
    const pins = placeCommentPins(comments, parts, view);
    expect(pins.map(p => p.comment.id)).toEqual(['first', 'second']);
    expect(Math.abs(pins[1].x - pins[0].x)).toBeGreaterThanOrEqual(25);
  }
});

const pinBox = (p: { x: number; y: number }) => ({ left: p.x - PIN_SIZE / 2, top: p.y - PIN_SIZE / 2, width: PIN_SIZE, height: PIN_SIZE });
function overlapArea(a: { left: number; top: number; width: number; height: number }, b: typeof a) {
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}
// Where a part's words can be: a connection's label, else all of the part but its 3 px rim (stroke and rounded corner).
function wordsOf(part: DiagramPart, view: { x: number; y: number; scale: number }) {
  const face = partFace(part, view);
  if (part.kind === 'link') return part.labelBox ? face : { left: 0, top: 0, width: 0, height: 0 };
  return { left: face.left + 3, top: face.top + 3, width: face.width - 6, height: face.height - 6 };
}

test('a pin stands at its part’s corner, clear of that part’s words, wherever the comment was clicked', async () => {
  const drawing = await renderDiagram(spec);
  const parts = new Map(drawing.parts.map(p => [partKey(p), p]));
  for (const scale of [.25, .5, 1, 2]) {
    const view = { x: 20, y: 30, scale };
    for (const part of drawing.parts) {
      for (const at of [{ x: .5, y: .5 }, { x: .1, y: .9 }]) {
        const comment = { id: 'c', text: 'Note', anchor: { kind: part.kind, id: part.id, title: part.title, ...at } };
        const [pin] = placeCommentPins([comment], parts, view);
        expect(overlapArea(pinBox(pin), wordsOf(part, view))).toBe(0);
        // It stays on the part: within one pin's width of it.
        const face = partFace(part, view);
        expect(overlapArea(pinBox(pin), { left: face.left - PIN_SIZE, top: face.top - PIN_SIZE, width: face.width + PIN_SIZE * 2, height: face.height + PIN_SIZE * 2 })).toBeGreaterThan(0);
      }
    }
  }
});

test('the pins of two neighbouring parts, and of one part twice, never overlap', async () => {
  const drawing = await renderDiagram(harbor);
  const parts = new Map(drawing.parts.map(p => [partKey(p), p]));
  const at = (id: string, n: string) => {
    const part = drawing.parts.find(p => p.id === id)!;
    return { id: n, text: n, anchor: { kind: part.kind, id: part.id, title: part.title, x: .5, y: .5 } };
  };
  const comments = [at('canary', 'a'), at('schedule', 'b'), at('build', 'c'), at('canary', 'd')];
  for (const scale of [.24, .5, 1]) {
    const pins = placeCommentPins(comments, parts, { x: 12, y: 12, scale });
    for (const [i, a] of pins.entries()) for (const b of pins.slice(i + 1)) expect(overlapArea(pinBox(a), pinBox(b))).toBe(0);
  }
});

// The harbor drawing's frame and first view in a message (686 px), beside an open file (372 px) and on a phone (358 px).
const FRAMES = [686, 372, 358] as const;
function firstView(width: number, drawing: { width: number; height: number }) {
  const height = frameHeight(width, drawing);
  return { frame: { width, height }, view: fitWidthInHost({ width, height }, drawing, FRAME_FIT) };
}
function insideFrame(pin: { x: number; y: number }, frame: { width: number; height: number }) {
  const box = pinBox(pin);
  return box.left >= 0 && box.top >= 0 && box.left + box.width <= frame.width && box.top + box.height <= frame.height;
}

test('every pin on the rightmost part is wholly inside the frame at every width and zoom, off its words, apart', async () => {
  const drawing = await renderDiagram(harbor);
  const parts = new Map(drawing.parts.map(p => [partKey(p), p]));
  const fleet = drawing.parts.find(p => p.id === 'fleet')!;
  const on = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, text: 'Note', anchor: { kind: fleet.kind, id: fleet.id, title: fleet.title, x: .5, y: .5 } }));
  for (const width of FRAMES) {
    const { frame, view } = firstView(width, drawing);
    // The first view, then zoomed in about the part's top-right corner, as a person zooms toward it.
    const corner = { x: view.x + (fleet.x + fleet.w) * view.scale, y: view.y + fleet.y * view.scale };
    for (const zoom of [1, 1.25, 2, 4]) {
      const at = { scale: view.scale * zoom, x: corner.x - (corner.x - view.x) * zoom, y: corner.y - (corner.y - view.y) * zoom };
      for (const n of [2, 3]) {
        const pins = placeCommentPins(on(n), parts, at, frame);
        expect(pins).toHaveLength(n);
        for (const pin of pins) {
          expect(insideFrame(pin, frame)).toBe(true);
          expect(overlapArea(pinBox(pin), wordsOf(fleet, at))).toBe(0);
          const face = partFace(fleet, at);
          expect(overlapArea(pinBox(pin), { left: face.left - PIN_SIZE, top: face.top - PIN_SIZE, width: face.width + PIN_SIZE * 2, height: face.height + PIN_SIZE * 2 })).toBeGreaterThan(0);
        }
        for (const [i, a] of pins.entries()) for (const b of pins.slice(i + 1)) expect(overlapArea(pinBox(a), pinBox(b))).toBe(0);
      }
    }
  }
});

test('a pin on a part at the frame’s top edge stays inside the frame, beside the part, and goes no further than the pan', async () => {
  // While the part's top is at the frame's edge its pins are held there, over its title, rather than jumping to its side.
  const drawing = await renderDiagram(harbor);
  const parts = new Map(drawing.parts.map(p => [partKey(p), p]));
  for (const width of FRAMES) {
    const { frame, view } = firstView(width, drawing);
    for (const id of ['canary', 'gate', 'fleet']) {
      const part = drawing.parts.find(p => p.id === id)!;
      const comments = [1, 2].map(i => ({ id: `${id}${i}`, text: 'Note', anchor: { kind: part.kind, id: part.id, title: part.title, x: .5, y: .5 } }));
      // Panned up until the part's top is at the frame's top edge, then 2 px past it.
      const [atTop, past] = [0, -2].map(top => {
        const at = { ...view, y: top - part.y * view.scale };
        const pins = placeCommentPins(comments, parts, at, frame);
        const face = partFace(part, at);
        for (const pin of pins) {
          expect(insideFrame(pin, frame)).toBe(true);
          expect(pin.x).toBeGreaterThanOrEqual(face.left - PIN_SIZE);
          expect(pin.x).toBeLessThanOrEqual(face.left + face.width + PIN_SIZE);
        }
        expect(overlapArea(pinBox(pins[0]), pinBox(pins[1]))).toBe(0);
        return pins;
      });
      for (const [i, pin] of past.entries()) expect(Math.hypot(pin.x - atTop[i].x, pin.y - atTop[i].y)).toBeLessThanOrEqual(2.001);
    }
  }
});

test('a comment’s note opens beside its part, never over it or the controls, inside the frame; on a phone the drawing may move up to make room', async () => {
  const drawing = await renderDiagram(harbor);
  const parts = new Map(drawing.parts.map(p => [partKey(p), p]));
  // In a message (686 px), beside an open file (372 px) and on a phone (358 px): a frame under 640 px has full-width notes.
  for (const [width, cardWidth] of [[686, 316], [372, 356], [358, 342]] as const) {
    const view = { x: 12, y: 12, scale: (width - 24) / drawing.width };
    const height = Math.ceil(drawing.height * view.scale) + 72;
    const controls = [{ left: 16, top: height - 56, width: 128, height: 40 }, { left: width - 104, top: height - 56, width: 88, height: 40 }];
    for (const id of ['canary', 'schedule', 'gate']) {
      const part = drawing.parts.find(p => p.id === id)!;
      const comment = { id, text: id, anchor: { kind: part.kind, id: part.id, title: part.title, x: .5, y: .5 } };
      const [pin] = placeCommentPins([comment], parts, view);
      const face = partFace(part, view);
      const note = placeNativeNote(pinBox(pin), face, cardWidth, 90, width, Math.max(height, 192), [pinBox(pin)], controls);
      const card = { left: note.left, top: note.top, width: cardWidth, height: 90 };
      expect(note.left).toBeGreaterThanOrEqual(8);
      expect(note.left + cardWidth).toBeLessThanOrEqual(width - 8);
      expect(note.top).toBeGreaterThanOrEqual(8);
      expect(note.top + 90).toBeLessThanOrEqual(Math.max(height, 192) - 8);
      // Where the note asks the drawing to move (a phone), the part and its pin are judged where they then are.
      const dy = note.pan ?? 0;
      expect(overlapArea(card, { ...face, top: face.top + dy })).toBe(0);
      expect(overlapArea(card, { ...pinBox(pin), top: pinBox(pin).top + dy })).toBe(0);
      for (const control of controls) expect(overlapArea(card, control)).toBe(0);
    }
  }
});

test('a saved note leaves clustered pins, zoom, Ask, and the historical-revision control reachable', () => {
  for (const [width, height, cardWidth] of [[1200, 700, 300], [390, 680, 374]] as const) {
    const pins = [0, 27, -27, 54].map(dx => ({ left: width / 2 + dx, top: 165, width: 32, height: 32 }));
    const boxes = [...pins, { left: 8, top: height - 54, width: 128, height: 46 },
      { left: width - 95, top: height - 54, width: 87, height: 46 }, { left: 8, top: 8, width: 110, height: 42 }];
    for (const pin of pins) {
      const note = placeNativeNote(pin, { left: width / 2 - 60, top: 150, width: 150, height: 15 }, cardWidth, 96, width, height, pins, boxes.slice(pins.length));
      expect(note.left).toBeGreaterThanOrEqual(8);
      expect(note.left + cardWidth).toBeLessThanOrEqual(width - 8);
      expect(note.top + 96).toBeLessThanOrEqual(height - 8);
      for (const box of boxes) {
        expect(note.left + cardWidth <= box.left || box.left + box.width <= note.left ||
          note.top + 96 <= box.top || box.top + box.height <= note.top).toBe(true);
      }
    }
  }
});

const hasDom = typeof document !== 'undefined';
describe.if(hasDom)('native diagram review', () => {
  let root: Root;
  let host: HTMLElement;
  // These check where Fit, a zoom step or a reveal lands: at once under reduced motion (the ease has its own tests).
  let restoreMotion = () => {};
  beforeEach(() => {
    const device = (window as unknown as { happyDOM: { settings: { device: { prefersReducedMotion: string } } } }).happyDOM.settings.device;
    const was = device.prefersReducedMotion;
    device.prefersReducedMotion = 'reduce';
    restoreMotion = () => { device.prefersReducedMotion = was; };
  });
  afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); restoreMotion(); });
  async function render(element: ReactNode) {
    if (!host?.isConnected) {
      host = document.createElement('div'); document.body.appendChild(host);
      root = createRoot(host);
    }
    await act(async () => { root.render(element); });
  }
  function show(props: Partial<NativeDiagramReviewProps> = {}) {
    return render(<NativeDiagramReview source={source} {...props} />);
  }
  function button(text: string, within: Element = host) {
    const found = [...within.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === text || b.textContent === text);
    if (!found) throw new Error(`Missing button "${text}" in ${within.textContent}`);
    return found;
  }
  async function click(text: string, within?: Element) { await act(async () => button(text, within).click()); }
  async function type(text: string, within: Element = host) {
    const input = within.querySelector('textarea')!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { set.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  function pointer(type: string, target: Element, x: number, y: number) {
    target.dispatchEvent(new PointerEvent(type, { pointerId: 5, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
  }

  test('an expanded part hands an accepted question or a local file to the editor', async () => {
    const block = { id: 'block-0', type: 'code' as const, content: source, order: 0, startLine: 1 };
    let acceptAsk = false;
    function EditorHost() {
      const [surface, setSurface] = useState('');
      return <>
        <NativeDiagramBlock block={block} annotations={[]}
          onAskAI={(question, context) => {
            if (!acceptAsk) return false;
            setSurface(`${context.text}: ${question}`);
          }}
          onOpenFile={ref => setSurface(`${ref.path}:${ref.start}-${ref.end}`)} />
        {surface && <aside>{surface}</aside>}
      </>;
    }
    await render(<EditorHost />);
    await click('Expand diagram');
    const popout = () => document.querySelector('[data-diagram-popout]');
    const expanded = popout()!;
    await click('panel Client, 2 references', expanded);
    await click('Ask AI', expanded.querySelector('[role=dialog][aria-label=Client]')!);
    await type('What dispatches the request?', expanded);
    await click('Send question', expanded);
    expect(popout()?.querySelector('textarea')?.value).toBe('What dispatches the request?');
    acceptAsk = true;
    await click('Send question', expanded);
    expect(host.querySelector('aside')?.textContent).toBe('Client: What dispatches the request?');
    expect(document.querySelectorAll('[data-diagram-popout]')).toHaveLength(0);

    await click('Expand diagram');
    await click('Open file', popout()!);
    expect(host.querySelector('aside')?.textContent).toBe('src/config.ts:8-12');
    expect(document.querySelectorAll('[data-diagram-popout]')).toHaveLength(0);
  });

  test('Escape returns to the same references and keeps the comment draft until Cancel', async () => {
    await show({ onCreateComment: () => {} });
    await click('panel Client, 2 references');
    await click('Protocol');
    await click('Comment');
    await type('Does the client retry?');
    await act(async () => {
      host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('[role=dialog]')?.getAttribute('aria-label')).toBe('Client');
    expect(host.querySelector('a')?.href).toBe(link.url);
    await click('Comment');
    expect(host.querySelector('textarea')?.value).toBe('Does the client retry?');
    await click('Cancel');
    await click('Comment');
    expect(host.querySelector('textarea')?.value).toBe('');
  });

  test('dragging a part pans; a click there pins its real metadata. Comment replaces the card and reopens on the saved pin', async () => {
    const saved: { anchor: NativeDiagramAnchor; text: string }[] = [];
    const opened: typeof file[] = [];
    const props = { onCreateComment: (a: NativeDiagramAnchor, text: string) => { saved.push({ anchor: a, text }); }, onOpenFile: (ref: typeof file) => { opened.push(ref); } };
    await show(props);
    const hit = host.querySelector('[data-native-hit="'+button('panel Client, 2 references').dataset.nativeFocus+'"]')!;
    hit.getBoundingClientRect = () => new DOMRect(100, 50, 400, 200);
    await act(async () => { pointer('pointerdown', hit, 195, 190); pointer('pointermove', hit, 214, 198); pointer('pointerup', hit, 214, 198); });
    expect(host.querySelector('[role=dialog]')).toBeNull();
    await act(async () => { pointer('pointerdown', hit, 200, 200); pointer('pointerup', hit, 200, 200); });
    expect(host.textContent).toContain('Lines 8–12');
    await click('Open file'); expect(opened).toEqual([file]);
    await click('Protocol'); expect(host.querySelector('a')?.href).toBe(link.url);
    await click('Comment');
    expect(host.querySelector('[role=dialog]')?.textContent).not.toContain('Protocol');
    expect(host.querySelector('textarea')?.closest('form')).toBeNull();
    await type('Rename this part'); await click('Add comment');
    expect(saved).toEqual([{ anchor, text: 'Rename this part' }]);
    expect(host.querySelector('textarea')).toBeNull();
    let edited = '';
    await show({ ...props, comments: [{ id: 'annotation', ...saved[0] }], onEditComment: (id, text) => { edited = id + text; } });
    expectFocusOn(button('Comment 1 on Client'));
    await click('Comment 1 on Client');
    expect(host.querySelector('[role=dialog]')?.textContent).toContain('Rename this part');
    await click('Edit'); await type('New label'); await click('Save');
    expect(edited).toBe('annotationNew label');
  });

  test('a rejected or failed delete keeps the saved note available to retry', async () => {
    const ids: string[] = [];
    await show({ comments: [{ id: 'saved', anchor, text: 'Keep this note' }], onEditComment: () => {},
      onDeleteComment: async id => {
        ids.push(id);
        if (ids.length === 1) return false;
        throw new Error('offline');
      } });
    await click('Comment 1 on Client');
    await click('Delete');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Try again');
    expect(host.querySelector('[role=dialog]')?.textContent).toContain('Keep this note');
    await click('Delete');
    expect(ids).toEqual(['saved', 'saved']);
    expect(button('Edit').disabled).toBe(false);
    expect(button('Comment 1 on Client')).toBeDefined();
  });

  test('repaints the image when a scoped palette changes and retains the camera, pin, and editor', async () => {
    const revoke = spyOn(URL, 'revokeObjectURL');
    try {
      await show({ comments: [{ id: 'existing', anchor, text: 'Saved' }], onCreateComment: () => {} });
      const image = host.querySelector('[data-diagram-svg] image')!;
      const currentUrl = () => image.getAttribute('href');
      const oldUrl = currentUrl()!;
      await click('Zoom in');
      await click('panel Client, 2 references');
      await click('Comment');
      await type('Unsaved review');
      const wrapper = host.querySelector<HTMLElement>('[data-diagram-svg]')!;
      const transform = wrapper.style.transform;
      const input = host.querySelector('textarea')!;
      const pin = button('Comment 1 on Client');
      const position = pin.getAttribute('style');
      const surface = host.querySelector<HTMLElement>('.ndr')!;
      await act(async () => {
        surface.style.setProperty('--background', '#101820');
        surface.style.setProperty('--foreground', '#eaf0fa');
        surface.style.setProperty('--primary', '#80aaff');
        for (let i = 0; i < 30 && currentUrl() === oldUrl; i++) await new Promise(resolve => setTimeout(resolve, 5));
      });
      expect(currentUrl()).not.toBe(oldUrl);
      expect(revoke).toHaveBeenCalledWith(oldUrl);
      expect(host.querySelector('[data-diagram-svg] image')).toBe(image);
      expect(wrapper.style.transform).toBe(transform);
      expect(button('Comment 1 on Client')).toBe(pin);
      expect(pin.getAttribute('style')).toBe(position);
      expect(host.querySelector('textarea')).toBe(input);
      expect(input.value).toBe('Unsaved review');
      const newUrl = currentUrl()!;
      await show({ source: '{' });
      expect(revoke).toHaveBeenCalledWith(newUrl);
      expect(host.querySelector('[role=alert]')?.textContent).toContain('Couldn’t draw the diagram');
    } finally { revoke.mockRestore(); }
  });

  test('a failed palette can retry and a superseded decode cannot replace the visible image', async () => {
    const revoke = spyOn(URL, 'revokeObjectURL');
    const decode = spyOn(HTMLImageElement.prototype, 'decode');
    async function until(check: () => boolean) {
      for (let i = 0; i < 40 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5));
      expect(check()).toBe(true);
    }
    try {
      await show();
      const surface = host.querySelector<HTMLElement>('.ndr')!;
      const image = surface.querySelector('image')!;
      const current = () => image.getAttribute('href');
      const first = current();
      let failed = '';
      decode.mockImplementationOnce(function (this: HTMLImageElement) {
        failed = this.src;
        return Promise.reject(new Error('Could not decode'));
      });
      await act(async () => {
        surface.style.setProperty('--background', '#101820');
        surface.style.setProperty('--foreground', '#eaf0fa');
        await until(() => failed !== '' && revoke.mock.calls.some(([url]) => url === failed));
      });
      expect(current()).toBe(first);
      const captures: string[] = [];
      let complete = () => {};
      decode.mockImplementation(function (this: HTMLImageElement) {
        captures.push(this.src);
        return new Promise<void>(resolve => { complete = resolve; });
      });
      await act(async () => {
        surface.classList.add('retry');
        await until(() => captures.length === 1);
      });
      const finishOlder = complete;
      expect(current()).toBe(first);
      await act(async () => {
        surface.style.setProperty('--background', '#172331');
        surface.style.setProperty('--background', '#26354a');
        await until(() => captures.length === 2);
        complete();
        await until(() => current() === captures[1]);
        finishOlder();
      });
      expect(current()).toBe(captures[1]!);
      expect(revoke).toHaveBeenCalledWith(captures[0]!);
      expect(revoke).toHaveBeenCalledWith(first!);
      await act(async () => {
        surface.style.setProperty('--background', '#28425b');
        await until(() => captures.length === 3);
      });
      const finishUnmounted = complete;
      await show({ source: '{' });
      expect(revoke).toHaveBeenCalledWith(captures[1]!);
      expect(revoke).toHaveBeenCalledWith(captures[2]!);
      await act(async () => { finishUnmounted(); });
      expect(host.querySelector('image')).toBeNull();
    } finally {
      decode.mockRestore();
      revoke.mockRestore();
    }
  });

  test('a native host composer takes the selected part without drawing a second editor', async () => {
    let request: NativeDiagramAnchor | undefined;
    await show({ onRequestComment: a => { request = a; } });
    await click('panel Client, 2 references');
    await click('Comment');
    expect(request).toMatchObject({ kind: 'panel', id: 'client', title: 'Client' });
    expect(host.querySelector('.ndr-card')).toBeNull();
    // A part with nothing to show (no references, no summary) goes to the host's composer on its own click.
    request = undefined;
    await click('section Queue');
    expect(request).toMatchObject({ kind: 'section', id: 'queue', title: 'Queue' });
    expect(host.querySelector('.ndr-card')).toBeNull();
  });

  test('scoped Ask AI carries both link endpoints; a failed dispatch keeps the question for retry', async () => {
    const asks: NativeDiagramAskContext[] = [];
    await show({ onAskAI: ctx => { asks.push(ctx); return asks.length > 1; } });
    await click('link Request');
    const dialog = host.querySelector('[role=dialog]')!;
    await act(async () => [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Ask AI')!.click());
    await type('What happens on a timeout?'); await click('Send question');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Try again');
    expect(host.querySelector('textarea')?.value).toBe('What happens on a timeout?');
    await click('Send question');
    expect(asks[1]).toMatchObject({ assetId: 'review', question: 'What happens on a timeout?', part: { id: 'request', from: 'client', to: 'server' } });
    expect(host.querySelector('[role=dialog]')?.getAttribute('aria-label')).toBe('Request');
  });

  test('the thread destination is explicit and a rejected or failed delivery preserves the question', async () => {
    const asks: NativeDiagramAskContext[] = [];
    await show({ askDestination: 'thread', onAskAI: async ctx => {
      asks.push(ctx);
      if (asks.length === 1) return false;
      if (asks.length === 2) throw new Error('offline');
    } });
    await click('Ask AI');
    expect(host.querySelector('[role=dialog]')?.textContent).not.toContain('Replies appear in this thread.');
    const question = 'Can the owner confirm this route?';
    await type(question);
    for (let attempt = 0; attempt < 2; attempt++) {
      await click('Send question to thread');
      expect(host.querySelector('[role=alert]')?.textContent).toContain('Try again');
      expect(host.querySelector('textarea')?.value).toBe(question);
    }
    await click('Send question to thread');
    expect(host.querySelector('textarea')).toBeNull();
    expect(asks.map(ctx => ctx.question)).toEqual([question, question, question]);
  });

  test('an unavailable provider leaves the authored link usable; an invalid edit reports the existing pin unresolved', async () => {
    const previous = getRefCardTransport();
    const url = 'https://github.com/example/project/pull/42';
    try {
      setRefCardTransport(async () => ({ ok: false, error: 'signed_out', fetchedAt: Date.now() }));
      let found: boolean | undefined;
      const props = { comments: [{ id: 'placed', text: 'Check this', anchor }], onResolutionChange: (m: ReadonlyMap<string, boolean>) => { found = m.get('placed'); } };
      await show({ ...props, source: JSON.stringify({ title: 'Review', columns: [{ id: 'client', title: 'Client', refs: [{ kind: 'link', title: 'Proposed fix', url }] }] }) });
      await click('panel Client, 1 reference');
      expect(host.querySelector('.ndr-references')?.textContent).toContain('Proposed fix');
      expect(host.querySelector('.ndr-references a')?.getAttribute('href')).toBe(url);
      expect(host.querySelector('.ndr-references code')).toBeNull();
      expect(found).toBe(true);
      await show({ ...props, source: '{' });
      expect(found).toBe(false);
    } finally {
      setRefCardTransport(previous);
    }
  });

  test('keyboard targets cover every kind; a revision permalink opens the exact file and unavailable parts stay unresolved', async () => {
    let resolution = new Map<string, boolean>();
    await show({ onOpenFile: () => { throw new Error('Unversioned file opened'); },
      comments: [{ id: 'removed', text: 'Still here', anchor: { ...anchor, id: 'removed' } }],
      onResolutionChange: m => { resolution = new Map(m); } });
    expect(resolution.get('removed')).toBe(false);
    expect(host.querySelectorAll('[data-native-focus]').length).toBe(5);
    await click('panel Server, 1 reference');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('https://example.org/versions/a/src/config.ts');
    expect(host.querySelector('[data-diagram-svg] image')?.getAttribute('href')).toMatch(/^blob:/);
    expect(host.querySelector('[data-diagram-svg] [data-panel]')).toBeNull();
    await show({ source: '{' });
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Couldn’t draw the diagram');
    expect(host.querySelector('[data-native-focus]')).toBeNull();
  });

  // Geometry happy-dom does not lay out, on HTMLElement (and the window's height) only for one test: each own
  // property is restored after.
  function geometry() {
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    const restore: (() => void)[] = [];
    function stub(name: string, make: (base: (self: HTMLElement) => unknown) => PropertyDescriptor) {
      const own = Object.getOwnPropertyDescriptor(proto, name);
      const inherited = (self: HTMLElement) => own ? (own.get ? own.get.call(self) : own.value) : Reflect.get(Object.getPrototypeOf(proto), name, self);
      Object.defineProperty(proto, name, { configurable: true, ...make(inherited) });
      restore.push(() => own ? Object.defineProperty(proto, name, own) : delete proto[name]);
    }
    function windowHeight(get: () => number) {
      const own = Object.getOwnPropertyDescriptor(window, 'innerHeight');
      Object.defineProperty(window, 'innerHeight', { configurable: true, get });
      restore.push(() => own ? Object.defineProperty(window, 'innerHeight', own) : delete (window as unknown as Record<string, unknown>).innerHeight);
    }
    return { stub, windowHeight, restore: () => { for (const undo of restore.reverse()) undo(); } };
  }
  const tall: DiagramSpec = { title: 'Berth checks', columns: [['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, title: `Check ${id}`, tiles: ['Look', 'Log'] }))] };
  async function until(check: () => boolean) {
    for (let i = 0; i < 50 && !check(); i++) await act(() => new Promise(r => setTimeout(r, 10)));
    expect(check()).toBe(true);
  }
  function drawnView() {
    const m = host.querySelector<HTMLElement>('[data-diagram-svg]')!.style.transform.match(/translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([-\d.e]+)\)/)!;
    return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
  }

  test('in a frame that hugs the drawing, two and three pins on the rightmost part are drawn wholly inside it', async () => {
    const drawing = await renderDiagram(harbor);
    const fleet = drawing.parts.find(p => p.id === 'fleet')!;
    let width = 0;
    const height = () => frameHeight(width, drawing);
    const { stub, restore } = geometry();
    // The frame and its canvas as a browser lays them out at each width.
    stub('clientWidth', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface') ? width : base(this); } }));
    stub('clientHeight', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface') ? height() : base(this); } }));
    stub('getBoundingClientRect', base => ({ value(this: HTMLElement) {
      return this.hasAttribute('data-diagram-canvas') ? DOMRect.fromRect({ x: 0, y: 0, width, height: height() }) : (base(this) as () => DOMRect).call(this);
    } }));
    try {
      for (const w of FRAMES) {
        for (const n of [2, 3]) {
          width = w;
          const comments = Array.from({ length: n }, (_, i) => ({ id: `c${i}`, text: `Note ${i}`, anchor: { kind: fleet.kind, id: fleet.id, title: fleet.title, x: .5, y: .5 } }));
          await render(<NativeDiagramReview key={`${w}-${n}`} source={JSON.stringify(harbor)} inline frame="inline" comments={comments} />);
          await until(() => host.querySelectorAll('[data-native-pin]').length === n);
          const view = drawnView();
          // The drawing opens fitted to the frame's width.
          expect(view.x).toBeCloseTo(FRAME_FIT.pad, 3);
          const frame = { width: w, height: height() };
          const pins = [...host.querySelectorAll<HTMLElement>('[data-native-pin]')].map(b => ({ x: parseFloat(b.style.left), y: parseFloat(b.style.top) }));
          for (const pin of pins) {
            expect(insideFrame(pin, frame)).toBe(true);
            expect(overlapArea(pinBox(pin), wordsOf(fleet, view))).toBe(0);
          }
          for (const [i, a] of pins.entries()) for (const b of pins.slice(i + 1)) expect(overlapArea(pinBox(a), pinBox(b))).toBe(0);
        }
      }
    } finally {
      restore();
    }
  });

  test('in a frame that hugs the drawing, Fit and 0 show the whole of a drawing taller than the frame', async () => {
    const drawing = await renderDiagram(tall);
    // A message at 1440 px: 686 px wide, and the frame stops at its 512 px maximum (CSS, not laid out here).
    const W = 686, H = 512;
    const { stub, restore } = geometry();
    stub('clientWidth', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface') ? W : base(this); } }));
    stub('clientHeight', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface') ? H : base(this); } }));
    stub('getBoundingClientRect', base => ({ value(this: HTMLElement) {
      return this.hasAttribute('data-diagram-canvas') ? DOMRect.fromRect({ x: 0, y: 0, width: W, height: H }) : (base(this) as () => DOMRect).call(this);
    } }));
    const bottom = (v: { y: number; scale: number }) => v.y + drawing.height * v.scale;
    const whole = (v: { x: number; y: number; scale: number }) =>
      v.x >= FRAME_FIT.pad - .01 && v.y >= FRAME_FIT.pad - .01 && bottom(v) <= H - FRAME_FIT.bottom + .5 && v.x + drawing.width * v.scale <= W - FRAME_FIT.pad + .01;
    try {
      await show({ source: JSON.stringify(tall), inline: true, frame: 'inline' });
      await until(() => host.querySelector('[data-native-focus]') !== null);
      // The first view fits the width; the drawing runs on below the frame.
      expect(drawnView().scale).toBeCloseTo(Math.min(1, (W - FRAME_FIT.pad * 2) / drawing.width), 5);
      expect(bottom(drawnView())).toBeGreaterThan(H);
      await click('Fit diagram');
      const fitted = drawnView();
      expect(whole(fitted)).toBe(true);
      // Zoomed and panned, then 0: the whole drawing again, and it stays whole when the frame is laid out again.
      await click('Zoom in');
      const canvas = host.querySelector<HTMLElement>('[data-diagram-canvas]')!;
      await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
      expect(whole(drawnView())).toBe(false);
      await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true })); });
      expect(drawnView()).toEqual(fitted);
    } finally {
      restore();
    }
  });

  test('a drawing taller than its frame fades out at each edge it runs past, and not once all of it shows', async () => {
    const W = 686, H = 512;
    const { stub, restore } = geometry();
    stub('clientWidth', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface') ? W : base(this); } }));
    stub('clientHeight', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface') ? H : base(this); } }));
    stub('getBoundingClientRect', base => ({ value(this: HTMLElement) {
      return this.hasAttribute('data-diagram-canvas') ? DOMRect.fromRect({ x: 0, y: 0, width: W, height: H }) : (base(this) as () => DOMRect).call(this);
    } }));
    const edges = () => [...host.querySelectorAll('[data-native-more]')].map(e => e.getAttribute('data-native-more')).sort();
    try {
      await show({ source: JSON.stringify(tall), inline: true, frame: 'inline' });
      await until(() => host.querySelector('[data-native-focus]') !== null);
      // The first view shows the drawing's top; it runs on below the frame.
      expect(edges()).toEqual(['below']);
      const canvas = host.querySelector<HTMLElement>('[data-diagram-canvas]')!;
      for (let i = 0; i < 3; i++) await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
      expect(edges()).toEqual(['above', 'below']);
      await click('Fit diagram');
      expect(edges()).toEqual([]);
    } finally {
      restore();
    }
    // A drawing the frame holds whole, and a host with no frame, show none.
    await render(<NativeDiagramReview key="harbor" source={JSON.stringify(harbor)} inline frame="inline" />);
    await until(() => host.querySelector('[data-native-focus]') !== null);
    expect(edges()).toEqual([]);
    await render(<NativeDiagramReview key="tall-no-frame" source={JSON.stringify(tall)} inline />);
    await until(() => host.querySelector('[data-native-focus]') !== null);
    expect(edges()).toEqual([]);
  });

  test('on a phone, a tall note moves the drawing up so its part shows, with no fade over it, and back when it closes', async () => {
    // A phone: the frame is 358 x 270, the zoom strip 46 px tall 10 px from its foot, the note 342 x 140 (five lines):
    // too tall to sit at the frame's head clear of the part.
    const W = 358, H = 270;
    const drawing = await renderDiagram(harbor);
    const schedule = drawing.parts.find(p => p.id === 'schedule')!;
    const { stub, restore } = geometry();
    stub('clientWidth', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface, [data-diagram-canvas]') ? W : base(this); } }));
    stub('clientHeight', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface, [data-diagram-canvas]') ? H : base(this); } }));
    stub('offsetWidth', base => ({ get(this: HTMLElement) { return this.matches('.ndr-card') ? 342 : base(this); } }));
    stub('offsetHeight', base => ({ get(this: HTMLElement) { return this.matches('.ndr-card') ? 140 : base(this); } }));
    stub('getBoundingClientRect', base => ({ value(this: HTMLElement) {
      if (this.hasAttribute('data-diagram-canvas')) return DOMRect.fromRect({ x: 0, y: 0, width: W, height: H });
      if (this.hasAttribute('data-diagram-zoom-strip')) return DOMRect.fromRect({ x: 10, y: H - 56, width: 152, height: 46 });
      return (base(this) as () => DOMRect).call(this);
    } }));
    const comments = [{ id: 's1', text: 'Who reads the tide table at night, and where is it kept?', anchor: { kind: schedule.kind, id: schedule.id, title: schedule.title, x: .5, y: .5 } }];
    const above = () => host.querySelector('[data-native-more="above"]') !== null;
    async function open() {
      await act(async () => host.querySelector<HTMLButtonElement>('[data-native-pin]')!.click());
      await until(() => host.querySelector('.ndr-card') !== null);
    }
    async function close() {
      await act(async () => { host.querySelector('.ndr-card')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      await until(() => host.querySelector('.ndr-card') === null);
    }
    try {
      await render(<NativeDiagramReview key="phone" source={JSON.stringify(harbor)} inline frame="inline" comments={comments} />);
      await until(() => host.querySelectorAll('[data-native-pin]').length === 1);
      const first = drawnView();
      await open();
      await until(() => drawnView().y !== first.y);
      const moved = drawnView();
      const card = host.querySelector<HTMLElement>('.ndr-card')!;
      const face = partFace(schedule, moved);
      // The whole part shows above the note, and the top fade is not drawn over it.
      expect(face.top).toBeGreaterThanOrEqual(0);
      expect(face.top + face.height).toBeLessThanOrEqual(parseFloat(card.style.top));
      expect(above()).toBe(false);
      // Closing the note puts the drawing back where it was.
      await close();
      expect(drawnView()).toEqual(first);
      // If the person moves the drawing while the note is open, closing it leaves their view alone.
      await open();
      await until(() => drawnView().y !== first.y);
      const canvas = host.querySelector<HTMLElement>('[data-diagram-canvas]')!;
      await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
      const theirs = drawnView();
      await close();
      expect(drawnView()).toEqual(theirs);
    } finally {
      restore();
    }
  });

  test('on a short phone frame, a note over a bottom-row part moves the drawing as far as it asks, once (was: 11 px of the part left under the note, and the move undone and redone three times)', async () => {
    // The harbor drawing's own frame on a phone: 358 x 252, the zoom strip 46 px tall 10 px from its foot, a 342 x 140
    // note. A comment on the "plan" connection into the bottom-row panel: the note sits as a sheet just above the
    // strip, over the connection, so the drawing has to move up more than half its height.
    const W = 358, H = 252, NOTE = { width: 342, height: 140 };
    const STRIP = { left: 10, top: H - 56, width: 152, height: 46 };
    const drawing = await renderDiagram(harbor);
    const plan = drawing.parts.find(p => p.kind === 'link' && p.from === 'build' && p.to === 'schedule')!;
    const { stub, restore } = geometry();
    stub('clientWidth', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface, [data-diagram-canvas]') ? W : base(this); } }));
    stub('clientHeight', base => ({ get(this: HTMLElement) { return this.matches('.ndr, .ndr-surface, [data-diagram-canvas]') ? H : base(this); } }));
    stub('offsetWidth', base => ({ get(this: HTMLElement) { return this.matches('.ndr-card') ? NOTE.width : base(this); } }));
    stub('offsetHeight', base => ({ get(this: HTMLElement) { return this.matches('.ndr-card') ? NOTE.height : base(this); } }));
    stub('getBoundingClientRect', base => ({ value(this: HTMLElement) {
      if (this.hasAttribute('data-diagram-canvas')) return DOMRect.fromRect({ x: 0, y: 0, width: W, height: H });
      if (this.hasAttribute('data-diagram-zoom-strip')) return DOMRect.fromRect({ x: STRIP.left, y: STRIP.top, width: STRIP.width, height: STRIP.height });
      return (base(this) as () => DOMRect).call(this);
    } }));
    const comments = [{ id: 'p1', text: 'Is the tide window checked twice?', anchor: { kind: plan.kind, id: plan.id, title: plan.title, x: .5, y: .5 } }];
    // The pin as the note is placed against it (a 26 px box), and as other notes keep clear of it (32 px).
    const pinAt = (size = 26) => {
      const pin = host.querySelector<HTMLElement>('[data-native-pin]')!;
      return { left: parseFloat(pin.style.left) - size / 2, top: parseFloat(pin.style.top) - size / 2, width: size, height: size };
    };
    try {
      await render(<NativeDiagramReview key="short-phone" source={JSON.stringify(harbor)} inline frame="inline" comments={comments} />);
      await until(() => host.querySelectorAll('[data-native-pin]').length === 1);
      const first = drawnView();
      // What the note asks for, from where the drawing first stands.
      const asked = placeNativeNote(pinAt(), partFace(plan, first), NOTE.width, NOTE.height, W, H, [pinAt(32)], [STRIP]).pan!;
      expect(first.y + asked).toBeLessThan(-drawing.height * first.scale / 2);
      // Every view the drawing is shown at from here on, in order (each write's style before it, then the last).
      const svg = host.querySelector<HTMLElement>('[data-diagram-svg]')!;
      const before = svg.getAttribute('style');
      const styles: (string | null)[] = [];
      const watch = new MutationObserver(records => { for (const r of records) styles.push(r.oldValue); });
      watch.observe(svg, { attributes: true, attributeFilter: ['style'], attributeOldValue: true });
      await act(async () => host.querySelector<HTMLButtonElement>('[data-native-pin]')!.click());
      await until(() => host.querySelector('.ndr-card') !== null && drawnView().y !== first.y);
      await act(() => new Promise(r => setTimeout(r, 50)));
      for (const r of watch.takeRecords()) styles.push(r.oldValue);
      watch.disconnect();
      styles.push(svg.getAttribute('style'));
      const moved = drawnView();
      expect(moved.x).toBe(first.x);
      expect(moved.y).toBeCloseTo(first.y + asked, 5);
      // The connection and its pin show whole, above the note.
      const face = partFace(plan, moved);
      const top = parseFloat(host.querySelector<HTMLElement>('.ndr-card')!.style.top);
      expect(Math.min(face.top, pinAt().top)).toBeGreaterThanOrEqual(0);
      expect(Math.max(face.top + face.height, pinAt().top + pinAt().height)).toBeLessThanOrEqual(top);
      // One move, never undone and redone.
      expect(styles.filter((s, i) => i === 0 || s !== styles[i - 1])).toEqual([before, svg.getAttribute('style')]);
    } finally {
      restore();
    }
  });

  test('a file opened beside a thread in a short window ends above the window’s edge, so its zoom strip and Ask AI show', async () => {
    // The pane below the window's header; the frame starts under the file's own header rows, 628 px wide.
    const PANE_TOP = 54, FRAME_TOP = 208, WIDTH = 628;
    // What the page keeps under the frame: the block's bottom margin and the pane's padding.
    const MARGIN = 20, PADDING = 8;
    const { stub, windowHeight: innerHeight, restore } = geometry();
    let windowHeight = 700;
    innerHeight(() => windowHeight);
    const box = (top: number, w: number, h: number) => DOMRect.fromRect({ x: 0, y: top, width: w, height: h });
    stub('getBoundingClientRect', base => ({ value(this: HTMLElement) {
      if (this.hasAttribute('data-test-pane')) return box(PANE_TOP, 700, windowHeight - PANE_TOP);
      if (this.classList.contains('ndr')) return box(FRAME_TOP, WIDTH, parseFloat(this.style.height) || 0);
      return (base(this) as () => DOMRect).call(this);
    } }));
    stub('clientWidth', base => ({ get(this: HTMLElement) { return this.classList.contains('ndr') ? WIDTH : base(this); } }));
    stub('clientHeight', base => ({ get(this: HTMLElement) { return this.hasAttribute('data-test-pane') ? windowHeight - PANE_TOP : base(this); } }));
    try {
      for (const drawing of [harbor, tall]) {
        for (const h of [900, 700]) {
          windowHeight = h;
          await render(<div data-test-pane="" style={{ overflowY: 'auto', paddingBottom: PADDING }}>
            <div style={{ marginBottom: MARGIN }}>
              <NativeDiagramBlock key={`${drawing.title}${h}`} block={{ id: 'file', type: 'code', content: JSON.stringify(drawing), order: 0, startLine: 1, diagramSourceLineOffset: 0 }} annotations={[]} />
            </div>
          </div>);
          const frame = () => host.querySelector<HTMLElement>('.ndr')!;
          await until(() => !!frame().style.height);
          const frameHeight = parseFloat(frame().style.height);
          // The strip and Ask AI stand 16 px above the frame's bottom: the whole frame is on screen.
          expect(FRAME_TOP + frameHeight).toBeLessThanOrEqual(h - 16);
          expect(frameHeight).toBeGreaterThanOrEqual(192);
          // With the margin and padding under it, the pane's content ends at its bottom: nothing to scroll.
          expect(FRAME_TOP + frameHeight + MARGIN + PADDING).toBeLessThanOrEqual(h);
          if (drawing === tall) expect(FRAME_TOP + frameHeight + MARGIN + PADDING).toBe(h);
        }
      }
    } finally {
      restore();
    }
  });

  test('in a scroll area that grows with what it holds, the frame stops at the window’s bottom however often it is measured', async () => {
    const PANE_TOP = 54, FRAME_TOP = 208, WIDTH = 628, WINDOW = 700, AFTER = 40;
    const { stub, windowHeight, restore } = geometry();
    windowHeight(() => WINDOW);
    const box = (top: number, w: number, h: number) => DOMRect.fromRect({ x: 0, y: top, width: w, height: h });
    const frameNow = () => parseFloat(host.querySelector<HTMLElement>('.ndr')?.style.height ?? '') || 0;
    // No height of its own: the pane is as tall as the frame and what comes after it.
    const paneHeight = () => FRAME_TOP - PANE_TOP + frameNow() + AFTER;
    stub('getBoundingClientRect', base => ({ value(this: HTMLElement) {
      if (this.hasAttribute('data-test-pane')) return box(PANE_TOP, 700, paneHeight());
      if (this.classList.contains('ndr')) return box(FRAME_TOP, WIDTH, frameNow());
      return (base(this) as () => DOMRect).call(this);
    } }));
    stub('clientWidth', base => ({ get(this: HTMLElement) { return this.classList.contains('ndr') ? WIDTH : base(this); } }));
    stub('clientHeight', base => ({ get(this: HTMLElement) { return this.hasAttribute('data-test-pane') ? paneHeight() : base(this); } }));
    try {
      await render(<div data-test-pane="" style={{ overflowY: 'auto' }}>
        <NativeDiagramBlock block={{ id: 'file', type: 'code', content: JSON.stringify(tall), order: 0, startLine: 1, diagramSourceLineOffset: 0 }} annotations={[]} />
      </div>);
      await until(() => frameNow() > 0);
      const heights: number[] = [];
      for (let i = 0; i < 30; i++) {
        await act(async () => { window.dispatchEvent(new Event('resize')); });
        heights.push(frameNow());
      }
      expect(Math.max(...heights)).toBeLessThanOrEqual(WINDOW - FRAME_TOP - 16);
      expect(heights.at(-1)).toBe(heights.at(-2));
    } finally {
      restore();
    }
  });
});
