/**
 * How the diagram canvas moves, in a mounted drawing (NativeDiagramReview on DiagramCanvas): a drag re-renders nothing
 * until it lets go, a program-made move eases and any new hand on the drawing stops it, reduced motion lands it at
 * once, a throw coasts and stops on a touch, and a double click zooms to a part or fits.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, Profiler, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DiagramSpec } from '@plannotator/diagrams';
import { NativeDiagramReview } from './NativeDiagramReview';
import { DiagramCanvas, type DiagramCanvasHandle } from './DiagramCanvas';
import { NativeDiagramBlock } from './NativeDiagramBlock';
import type { Block, HostDraft } from '../../types';
import { axisRange, PART_ZOOM_MAX } from './diagramCamera';
import { expectFocusOn } from '../../../../tests/helpers/focus';

/** Reduced motion, as the person's system would ask for it (happy-dom's device setting). Returns the restore. */
function preferReducedMotion(): () => void {
  const device = (window as unknown as { happyDOM: { settings: { device: { prefersReducedMotion: string } } } }).happyDOM.settings.device;
  const was = device.prefersReducedMotion;
  device.prefersReducedMotion = 'reduce';
  return () => { device.prefersReducedMotion = was; };
}

const hasDom = typeof document !== 'undefined';
const spec: DiagramSpec = {
  id: 'route', title: 'Harbor route', columns: [
    { id: 'client', title: 'Client', tiles: ['Browser', 'Phone'] },
    { id: 'server', title: 'Server', tiles: ['API'] },
  ],
  links: [{ id: 'request', from: 'client', to: 'server', label: 'Request' }],
};
const source = JSON.stringify(spec);
const FRAME = { width: 1000, height: 600 };

describe.if(hasDom)('diagram canvas motion', () => {
  let root: Root | null = null;
  let host: HTMLElement;
  let commits = 0;
  const restore: (() => void)[] = [];
  // The canvas's size now (a test may resize it: `resize`).
  let frame = FRAME;
  beforeEach(() => {
    commits = 0;
    frame = FRAME;
    // The canvas laid out as a browser would: 1000 × 600 at the page's corner.
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return this.hasAttribute('data-diagram-canvas') ? DOMRect.fromRect({ x: 0, y: 0, ...frame }) : original.call(this);
    };
    restore.push(() => { Element.prototype.getBoundingClientRect = original; });
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    for (const undo of restore.splice(0).reverse()) undo();
  });
  /** Mounts `element` and waits for `ready` (default: a native drawing's parts). */
  async function render(element: ReactNode, ready = '[data-native-focus]') {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(<Profiler id="diagram" onRender={() => { commits++; }}>{element}</Profiler>); });
    for (let i = 0; i < 200 && !host.querySelector(ready); i++) await act(() => new Promise(r => setTimeout(r, 10)));
  }
  const review = () => render(<NativeDiagramReview source={source} onCreateComment={() => {}} />);
  const view = () => {
    const m = host.querySelector<HTMLElement>('[data-diagram-svg]')!.style.transform.match(/translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([-\d.e]+)\)/)!;
    return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
  };
  const canvas = () => host.querySelector<HTMLElement>('[data-diagram-canvas]')!;
  const empty = () => host.querySelector<HTMLElement>('[data-diagram-svg]')!;
  const part = (i: number) => host.querySelector(`[data-native-hit="${i}"] rect`)!;
  const pointer = (type: string, target: Element, x: number, y: number) =>
    target.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
  const key = (k: string) => act(async () => { canvas().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
  const wait = (ms: number) => act(() => new Promise(r => setTimeout(r, ms)));
  const click = (target: Element, x: number, y: number) => act(async () => { pointer('pointerdown', target, x, y); pointer('pointerup', target, x, y); });
  // At Fit the drawing fits the frame, so the bounds hold it still; zoomed in it is far larger than the frame and free
  // to move.
  const zoomIn = async () => {
    for (let i = 0; i < 8; i++) await key('+');
    await wait(300);
  };
  /** The frame (the surface, and the canvas a card is placed in) at its laid-out size, as a browser would give it. */
  const layOutFrame = () => {
    for (const el of [host.querySelector('.ndr-surface')!, canvas()]) {
      Object.defineProperty(el, 'clientWidth', { configurable: true, value: FRAME.width });
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: FRAME.height });
    }
  };

  test('a drag moves the drawing with no React render per move, and renders once it lets go', async () => {
    restore.push(preferReducedMotion());
    await review();
    await zoomIn();
    const start = view();
    const before = commits;
    await act(async () => {
      pointer('pointerdown', empty(), 500, 300);
      for (let i = 1; i <= 30; i++) pointer('pointermove', empty(), 500 - i * 3, 300 - i);
    });
    expect(view().x).toBeCloseTo(start.x - 90, 5);
    expect(view().y).toBeCloseTo(start.y - 30, 5);
    expect(commits - before).toBe(0);
    // The grabbing hand shows without a render.
    expect(canvas().hasAttribute('data-panning')).toBe(true);
    await act(async () => { pointer('pointerup', empty(), 410, 270); });
    expect(canvas().hasAttribute('data-panning')).toBe(false);
    expect(commits - before).toBeGreaterThan(0);
  });

  test('a zoom step eases, and a hand on the drawing stops it where it is', async () => {
    await review();
    const start = view();
    await key('+');
    await wait(40);
    const mid = view().scale;
    expect(mid).toBeGreaterThan(start.scale);
    expect(mid).toBeLessThan(start.scale * 1.25 - 1e-6);
    await act(async () => { pointer('pointerdown', empty(), 500, 300); });
    const stopped = view();
    await wait(250);
    expect(view()).toEqual(stopped);
    await act(async () => { pointer('pointerup', empty(), 500, 300); });
  });

  test('under reduced motion a zoom step and Fit land at once', async () => {
    restore.push(preferReducedMotion());
    await review();
    const fit = view();
    await key('+');
    expect(view().scale).toBeCloseTo(fit.scale * 1.25, 9);
    await key('0');
    expect(view()).toEqual(fit);
  });

  test('a throw coasts after it lets go, and stops at once on the next touch', async () => {
    await review();
    await zoomIn();
    await act(async () => { pointer('pointerdown', empty(), 600, 300); });
    for (let i = 1; i <= 8; i++) {
      await act(async () => { pointer('pointermove', empty(), 600 - i * 12, 300); });
      await act(() => new Promise(r => setTimeout(r, 6)));
    }
    const released = view();
    await act(async () => { pointer('pointerup', empty(), 504, 300); });
    await wait(50);
    const coasting = view();
    expect(coasting.x).toBeLessThan(released.x - 1);
    await act(async () => { pointer('pointerdown', empty(), 500, 300); });
    const caught = view();
    await wait(120);
    expect(view()).toEqual(caught);
    await act(async () => { pointer('pointerup', empty(), 500, 300); });
  });

  test('a double click on a part zooms to it, readable, and closes the card its first click opened; on empty space it fits', async () => {
    restore.push(preferReducedMotion());
    await review();
    const fit = view();
    const tile = part(1);
    await act(async () => { pointer('pointerdown', tile, 300, 200); pointer('pointerup', tile, 300, 200); });
    // One click: the card, as before.
    expect(host.querySelector('.ndr-card')).not.toBeNull();
    await act(async () => { pointer('pointerdown', tile, 301, 200); pointer('pointerup', tile, 301, 200); });
    expect(host.querySelector('.ndr-card')).toBeNull();
    const zoomed = view();
    expect(zoomed.scale).toBeGreaterThan(fit.scale);
    expect(zoomed.scale).toBeLessThanOrEqual(PART_ZOOM_MAX);
    // On empty space: back to Fit.
    await act(async () => { pointer('pointerdown', empty(), 5, 5); pointer('pointerup', empty(), 5, 5); });
    await act(async () => { pointer('pointerdown', empty(), 6, 5); pointer('pointerup', empty(), 6, 5); });
    expect(view()).toEqual(fit);
  });

  test('inline, a page scroll that drifts sideways scrolls the page and never moves the drawing; a sideways swipe stays a pan', async () => {
    await render(<NativeDiagramReview source={source} inline onCreateComment={() => {}} />);
    for (let i = 0; i < 200 && !host.querySelector('[data-native-focus]'); i++) await wait(10);
    const wheel = (deltaX: number, deltaY: number) => {
      const event = new WheelEvent('wheel', { deltaX, deltaY, bubbles: true, cancelable: true });
      canvas().dispatchEvent(event);
      return event.defaultPrevented;
    };
    const start = view();
    // A two-finger scroll down the page whose tail is more sideways than down.
    const held: boolean[] = [];
    await act(async () => { for (const [dx, dy] of [[6, 40], [14, 30], [18, 12], [9, 3]] as const) held.push(wheel(dx, dy)); });
    expect(held).toEqual([false, false, false, false]);
    expect(view()).toEqual(start);
    await wait(300);
    // A new gesture, sideways first: it pans, and its drift down still holds the page.
    await act(async () => { held.splice(0, 4, wheel(40, 2), wheel(4, 30)); });
    expect(held).toEqual([true, true]);
    expect(view().x).toBeLessThan(start.x);
    expect(view().y).toBe(start.y);
  });

  /** A quick sideways throw on the zoomed drawing, let go: it coasts. */
  const throwLeft = async () => {
    await act(async () => { pointer('pointerdown', empty(), 600, 300); });
    for (let i = 1; i <= 8; i++) {
      await act(async () => { pointer('pointermove', empty(), 600 - i * 12, 300); });
      await act(() => new Promise(r => setTimeout(r, 6)));
    }
    await act(async () => { pointer('pointerup', empty(), 504, 300); });
  };

  test('a wheel past a bound, then a click before the wheel’s end: the drawing still springs back within the bounds', async () => {
    await review();
    const fit = view();
    // At Fit the drawing fits the frame, so a sideways scroll stretches it past a bound.
    await act(async () => {
      canvas().dispatchEvent(new WheelEvent('wheel', { deltaX: -200, bubbles: true, cancelable: true }));
    });
    // Fit centres it, so its right-hand bound is twice Fit's left margin.
    const bound = fit.x * 2;
    expect(view().x).toBeGreaterThan(bound + 1);
    await act(async () => { pointer('pointerdown', empty(), 5, 5); pointer('pointerup', empty(), 5, 5); });
    await wait(400);
    expect(view().x).toBeCloseTo(bound, 5);
  });

  test('the press that catches a coasting drawing only stops it: it opens nothing, and is not half of a double click', async () => {
    await review();
    await zoomIn();
    const scale = view().scale;
    await throwLeft();
    await wait(30);
    await act(async () => { pointer('pointerdown', part(1), 300, 200); pointer('pointerup', part(1), 300, 200); });
    expect(host.querySelector('.ndr-card')).toBeNull();
    // The next click on the part is a click of its own: its editor opens, and nothing zooms.
    await act(async () => { pointer('pointerdown', part(1), 300, 200); pointer('pointerup', part(1), 300, 200); });
    expect(host.querySelector('.ndr-card')).not.toBeNull();
    await wait(250);
    expect(view().scale).toBe(scale);
  });

  /** A pointer event stamped at `t` (its own `timeStamp`, as a browser stamps it when the hand moved). */
  const pointerAt = (type: string, target: Element, x: number, y: number, t: number) => {
    const event = new PointerEvent(type, { pointerId: 7, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 });
    Object.defineProperty(event, 'timeStamp', { value: t });
    target.dispatchEvent(event);
  };
  /** A drag left at 1.5 px/ms, its moves stamped from `t0`, let go `hold` ms after its last move. */
  const dragStamped = async (t0: number, hold: number) => {
    await act(async () => {
      pointerAt('pointerdown', empty(), 600, 300, t0);
      for (let i = 1; i <= 8; i++) pointerAt('pointermove', empty(), 600 - i * 12, 300, t0 + i * 8);
      pointerAt('pointerup', empty(), 504, 300, t0 + 64 + hold);
    });
  };
  /**
   * A drag from `from` by `steps`, its moves stamped 8 ms apart, held still 200 ms and let go: a placement, whatever
   * the clock. (Unstamped, the moves carry the real time they were sent at: on a busy machine they span over 8 ms, the
   * lift reads as a throw and the drawing coasts on.)
   */
  const placeBy = (from: number, steps: number[]) => act(async () => {
    const t0 = performance.now();
    let x = from;
    let t = t0;
    pointerAt('pointerdown', empty(), x, 300, t);
    for (const step of steps) pointerAt('pointermove', empty(), (x += step), 300, (t += 8));
    pointerAt('pointerup', empty(), x, 300, t + 200);
  });

  test('a flick coasts even when the page was too busy to handle its lift at once', async () => {
    await review();
    await zoomIn();
    // The hand flicked and lifted half a second ago; the page only now gets to its events.
    await dragStamped(performance.now() - 500, 2);
    const released = view();
    await wait(60);
    expect(view().x).toBeLessThan(released.x - 1);
  });

  test('a drag held still before it lets go is a placement: it does not coast, however soon its lift is handled', async () => {
    await review();
    await zoomIn();
    await dragStamped(performance.now(), 200);
    const released = view();
    await wait(60);
    expect(view()).toEqual(released);
  });

  /** The canvas alone, with a 2000 × 1200 drawing: at Fit (scale .46) it is 920 px wide in the 1000 px frame, x 40. */
  async function bareCanvas() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 2000 1200');
    let handle: DiagramCanvasHandle | null = null;
    await render(<DiagramCanvas svgNode={svg} targetSelector="[data-part]" dimmed={false} onSvgRoot={() => {}} onHoverElement={() => {}}
      onClickElement={() => {}} onEscape={() => 'pass'} liveOverlay overlay={h => { handle = h; return null; }} />, '[data-diagram-svg] svg');
    return () => handle!;
  }

  test('the hardest flick coasts at most 400 px, a nudge on from where the hand let go', async () => {
    await bareCanvas();
    // Zoomed in, the drawing has thousands of pixels of room either way.
    await zoomIn();
    const t0 = performance.now();
    await act(async () => {
      pointerAt('pointerdown', empty(), 900, 300, t0);
      for (let i = 1; i <= 8; i++) pointerAt('pointermove', empty(), 900 - i * 80, 300, t0 + i * 8);
      pointerAt('pointerup', empty(), 260, 300, t0 + 66);
    });
    const released = view();
    await wait(1600);
    const travel = released.x - view().x;
    expect(travel).toBeGreaterThan(100);
    expect(travel).toBeLessThanOrEqual(400);
  });

  test('a drawing a program moved past a bound (a note making room) follows the hand back 1:1, and does not jump when let go', async () => {
    const handle = await bareCanvas();
    const fit = view();
    const bound = fit.x * 2;
    // A note makes room: the drawing goes 100 px past its right-hand bound.
    await act(async () => { handle().nudgeBy!(bound + 100 - fit.x, 0); });
    expect(view().x).toBeCloseTo(bound + 100, 5);
    // Half way back, let go: it rests where the hand left it.
    await placeBy(500, [-10, -10, -10, -10, -10]);
    expect(view().x).toBeCloseTo(bound + 50, 5);
    await wait(300);
    expect(view().x).toBeCloseTo(bound + 50, 5);
    // The rest of the way: 50 px of hand, 50 px of drawing, and nothing moves on the lift.
    await placeBy(500, [-10, -10, -10, -10, -10]);
    expect(view().x).toBeCloseTo(bound, 5);
    await wait(300);
    expect(view().x).toBeCloseTo(bound, 5);
  });

  test('a reveal far past a bound keeps the drawing in sight, and a drag back from there is 1:1 and rests where it lets go', async () => {
    const handle = await bareCanvas();
    const fit = view();
    // A part far off to the left asks to be shown: the drawing would go wholly out of the frame to the right.
    await act(async () => { handle().panIntoView({ left: -3000, top: 200, width: 40, height: 40 }); });
    await wait(300);
    // Held back: 120 px of the drawing still shows at the frame's right edge.
    expect(view().x).toBeCloseTo(FRAME.width - 120, 5);
    expect(view().scale).toBe(fit.scale);
    await placeBy(500, [-10, -10, -10, -10, -10]);
    expect(view().x).toBeCloseTo(FRAME.width - 170, 5);
    await wait(300);
    expect(view().x).toBeCloseTo(FRAME.width - 170, 5);
  });

  /** Fakes the page's `ResizeObserver` so a test can resize the canvas (`frame`) and tell its observers. */
  function observeResizes() {
    const callbacks = new Set<ResizeObserverCallback>();
    const was = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe() { callbacks.add(this.callback); }
      unobserve() {}
      disconnect() { callbacks.delete(this.callback); }
    } as unknown as typeof ResizeObserver;
    restore.push(() => { globalThis.ResizeObserver = was; });
    return (size: { width: number; height: number }) => act(async () => {
      frame = size;
      for (const callback of [...callbacks]) callback([], {} as ResizeObserver);
    });
  }
  /** The canvas alone with a `width` × `height` drawing, never fitted above its drawn size. */
  const drawingOf = (width: number, height: number) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    return <DiagramCanvas svgNode={svg} targetSelector="[data-part]" dimmed={false} onSvgRoot={() => {}} onHoverElement={() => {}}
      onClickElement={() => {}} onEscape={() => 'pass'} liveOverlay overlay={() => null} fitMaxScale={1} />;
  };
  const dragBy = (dx: number, lift = true) => act(async () => {
    pointer('pointerdown', empty(), 500, 300);
    for (let i = 1; i <= 10; i++) pointer('pointermove', empty(), 500 + (dx * i) / 10, 300);
    if (lift) pointer('pointerup', empty(), 500 + dx, 300);
  });

  test('a frame that narrows under a small drawing at its right bound brings it back inside (was: 0 px of it left in sight)', async () => {
    restore.push(preferReducedMotion());
    const resize = observeResizes();
    frame = { width: 1200, height: 800 };
    await render(drawingOf(300, 200), '[data-diagram-svg] svg');
    // Fit: drawn size, centred (x 450). Dragged to its right bound (x 900), 1:1 inside the bounds.
    expect(view()).toEqual({ x: 450, y: 300, scale: 1 });
    await dragBy(450);
    expect(view().x).toBeCloseTo(900, 5);
    // The Source pane opens: the frame halves.
    await resize({ width: 600, height: 800 });
    expect(view().x).toBeCloseTo(300, 5);
    // Nothing is left as room: a drag further right stretches and springs back to the bound.
    await dragBy(50);
    expect(view().x).toBeCloseTo(300, 5);
  });

  test('a resize while the hand holds the drawing does not move it under the hand; letting go brings it inside the bounds', async () => {
    const resize = observeResizes();
    frame = { width: 1200, height: 800 };
    await render(drawingOf(300, 200), '[data-diagram-svg] svg');
    await dragBy(450, false);
    const held = view();
    await resize({ width: 600, height: 800 });
    expect(view()).toEqual(held);
    await act(async () => { pointer('pointerup', empty(), 950, 300); });
    await wait(400);
    expect(view().x).toBeCloseTo(300, 5);
  });

  test('a drawing that gets narrower while zoomed to its right end comes back inside the bounds (was: 0 px in sight)', async () => {
    restore.push(preferReducedMotion());
    await render(drawingOf(1400, 200), '[data-diagram-svg] svg');
    for (let i = 0; i < 6; i++) await key('+');
    const { scale } = view();
    // To its right end: pushed far left and let go, it springs back to the bound.
    await dragBy(-6000);
    expect(view().x).toBeCloseTo(axisRange(1400 * scale, FRAME.width)[0], 5);
    // The draft preview draws it narrower.
    await act(async () => { root!.render(<Profiler id="diagram" onRender={() => { commits++; }}>{drawingOf(900, 200)}</Profiler>); });
    expect(view().scale).toBe(scale);
    expect(view().x).toBeCloseTo(axisRange(900 * scale, FRAME.width)[0], 5);
  });

  test('a reveal far past a bound, then a big zoom about the empty space beside the drawing: it comes to rest with the drawing in sight (was: 0 px of it)', async () => {
    frame = { width: 800, height: 600 };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 820 400');
    let handle: DiagramCanvasHandle | null = null;
    await render(<DiagramCanvas svgNode={svg} targetSelector="[data-part]" dimmed={false} onSvgRoot={() => {}} onHoverElement={() => {}}
      onClickElement={() => {}} onEscape={() => 'pass'} liveOverlay overlay={h => { handle = h; return null; }} fitMaxScale={1} />, '[data-diagram-svg] svg');
    const shown = () => { const v = view(); return Math.min(frame.width, v.x + 820 * v.scale) - Math.max(0, v.x); };
    // A part far off to the left asks to be shown: held back with 120 px of the drawing at the frame's right edge.
    await act(async () => { handle!.panIntoView({ left: -3000, top: 200, width: 40, height: 40 }); });
    await wait(300);
    expect(view().x).toBeCloseTo(frame.width - 120, 5);
    // A pinch about the frame's left edge, in the empty space left of the drawing, zooming in about four times.
    // (happy-dom's WheelEvent keeps neither the modifier keys nor the pointer: set as a browser sets them.)
    const pinch = () => {
      const event = new WheelEvent('wheel', { deltaY: -25, bubbles: true, cancelable: true });
      for (const [k, value] of Object.entries({ ctrlKey: true, clientX: 5, clientY: 300 })) Object.defineProperty(event, k, { value });
      canvas().dispatchEvent(event);
    };
    const before = view().scale;
    await act(async () => { for (let i = 0; i < 6; i++) pinch(); });
    expect(view().scale).toBeGreaterThan(before * 4);
    expect(shown()).toBeLessThan(120);
    // Once the pinch ends, the drawing comes to rest in sight again.
    await wait(600);
    expect(shown()).toBeGreaterThanOrEqual(120 - 1e-6);
  });

  test('a click in a coast’s slow tail, where the drawing looks still, stops it and is a click', async () => {
    const clicked: (Element | null)[] = [];
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 2000 1200');
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    node.setAttribute('data-part', '');
    svg.appendChild(node);
    await render(<DiagramCanvas svgNode={svg} targetSelector="[data-part]" dimmed={false} onSvgRoot={() => {}} onHoverElement={() => {}}
      onClickElement={(el) => { clicked.push(el); }} onEscape={() => 'pass'} liveOverlay overlay={() => null} />, '[data-diagram-svg] svg');
    await zoomIn();
    // A slow throw (0.375 px/ms): it coasts for about half a second, under 0.15 px/ms after about 180 ms.
    const t0 = performance.now();
    await act(async () => {
      pointerAt('pointerdown', empty(), 600, 300, t0);
      for (let i = 1; i <= 8; i++) pointerAt('pointermove', empty(), 600 - i * 3, 300, t0 + i * 8);
      pointerAt('pointerup', empty(), 576, 300, t0 + 66);
    });
    const released = view();
    await wait(300);
    const tail = view();
    expect(tail.x).toBeLessThan(released.x - 1);
    await act(async () => { pointer('pointerdown', node, 300, 200); pointer('pointerup', node, 300, 200); });
    expect(clicked).toHaveLength(1);
    expect(clicked[0] === node).toBe(true);
    // And it has stopped.
    const stopped = view();
    await wait(100);
    expect(view()).toEqual(stopped);
  });

  /** Unmounts the drawing, then counts the animation frames anything asks for over `ms`. */
  async function framesAfterUnmount(ms: number) {
    await act(async () => root!.unmount());
    root = null;
    let asked = 0;
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => { asked++; return raf(callback); }) as typeof raf;
    restore.push(() => { window.requestAnimationFrame = raf; });
    await new Promise(r => setTimeout(r, ms));
    return asked;
  }

  test('an unmount during an ease stops it: no frame runs after', async () => {
    await review();
    await key('+');
    expect(await framesAfterUnmount(120)).toBe(0);
  });

  test('an unmount during a coast stops it: no frame runs after', async () => {
    await review();
    await zoomIn();
    await act(async () => { pointer('pointerdown', empty(), 600, 300); });
    for (let i = 1; i <= 8; i++) {
      await act(async () => { pointer('pointermove', empty(), 600 - i * 12, 300); });
      await act(() => new Promise(r => setTimeout(r, 6)));
    }
    await act(async () => { pointer('pointerup', empty(), 504, 300); });
    expect(await framesAfterUnmount(150)).toBe(0);
  });

  test('a pin and the open card follow a drag with no render, and a render mid-drag (a comment arriving) keeps the live view', async () => {
    restore.push(preferReducedMotion());
    const comment = (id: string) => ({ id, text: id, anchor: { kind: 'panel' as const, id: 'client', title: 'Client', x: .5, y: .5 } });
    const drawing = (ids: string[]) => <NativeDiagramReview source={source} comments={ids.map(comment)} onCreateComment={() => {}} />;
    await render(drawing(['a']));
    // The frame laid out as a browser would, wide enough for a card that moves with its part.
    layOutFrame();
    await zoomIn();
    await act(async () => { pointer('pointerdown', part(1), 300, 200); pointer('pointerup', part(1), 300, 200); });
    const card = () => host.querySelector<HTMLElement>('.ndr-card')!;
    expect(card()).not.toBeNull();
    const pin = () => host.querySelector<HTMLElement>('[data-native-comment="a"]')!;
    const at = (el: HTMLElement) => ({ x: parseFloat(el.style.left), y: parseFloat(el.style.top) });
    const pin0 = at(pin());
    const start = view();
    await act(async () => { pointer('pointerdown', empty(), 500, 300); });
    const before = commits;
    await act(async () => { for (let i = 1; i <= 30; i++) pointer('pointermove', empty(), 500 + i * 3, 300 + i); });
    expect(commits - before).toBe(0);
    expect(view().x).toBeCloseTo(start.x + 90, 5);
    expect(at(pin()).x).toBeCloseTo(pin0.x + 90, 3);
    expect(at(pin()).y).toBeCloseTo(pin0.y + 30, 3);
    expect(card().style.translate).toBe('90px 30px');
    // A comment arrives mid-drag: the render puts nothing back where the camera last rested.
    const live = view();
    await act(async () => { root!.render(<Profiler id="diagram" onRender={() => { commits++; }}>{drawing(['a', 'b'])}</Profiler>); });
    expect(view()).toEqual(live);
    expect(at(pin()).x).toBeCloseTo(pin0.x + 90, 3);
    expect(host.querySelector('[data-native-comment="b"]')).not.toBeNull();
    await act(async () => { for (let i = 31; i <= 40; i++) pointer('pointermove', empty(), 500 + i * 3, 300 + i); });
    expect(view().x).toBeCloseTo(start.x + 120, 5);
    expect(at(pin()).x).toBeCloseTo(pin0.x + 120, 3);
    await act(async () => { pointer('pointerup', empty(), 620, 340); });
    // At rest React draws them where the camera is.
    expect(view().x).toBeCloseTo(start.x + 120, 5);
    expect(at(pin()).x).toBeCloseTo(pin0.x + 120, 3);
  });

  /** Cards laid out at `w` × `h` (happy-dom lays out nothing). */
  const sizeCards = (w: number, h: number) => {
    const proto = HTMLElement.prototype;
    const was = { width: Object.getOwnPropertyDescriptor(proto, 'offsetWidth')!, height: Object.getOwnPropertyDescriptor(proto, 'offsetHeight')! };
    Object.defineProperty(proto, 'offsetWidth', { configurable: true, get(this: HTMLElement) { return this.classList.contains('ndr-card') ? w : was.width.get!.call(this); } });
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('ndr-card') ? h : was.height.get!.call(this); } });
    restore.push(() => { Object.defineProperty(proto, 'offsetWidth', was.width); Object.defineProperty(proto, 'offsetHeight', was.height); });
  };
  /** The eases started on the open card: their keyframes. */
  const watchCardEases = () => {
    const eases: Keyframe[][] = [];
    const proto = Element.prototype as Element & { animate: Element['animate'] };
    const was = Object.getOwnPropertyDescriptor(proto, 'animate');
    proto.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null) {
      if (this.classList.contains('ndr-card')) eases.push(frames as Keyframe[]);
      return { cancel() {}, finish() {} } as unknown as Animation;
    };
    restore.push(() => { if (was) Object.defineProperty(proto, 'animate', was); });
    return eases;
  };
  const CARD = { width: 240, height: 120 };
  type Box = { left: number; top: number; width: number; height: number };
  /** The open card where it shows now: its place plus what the moving camera added. */
  const cardBox = (): Box => {
    const el = host.querySelector<HTMLElement>('.ndr-card')!;
    const [tx = 0, ty = 0] = (el.style.translate || '0px 0px').split(' ').map(parseFloat);
    return { left: parseFloat(el.style.left) + tx, top: parseFloat(el.style.top) + ty, ...CARD };
  };
  /** Part `i` on screen now. */
  const partBox = (i: number): Box => {
    const r = part(i), v = view();
    const n = (name: string) => Number(r.getAttribute(name));
    return { left: v.x + n('x') * v.scale, top: v.y + n('y') * v.scale, width: n('width') * v.scale, height: n('height') * v.scale };
  };
  /** How far the card lies over the part (0: clear of it). */
  const overlap = (a: Box, b: Box) => Math.max(0, Math.min(
    Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left),
    Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)));
  const sideOf = (c: Box, p: Box) => c.left >= p.left + p.width - 1 ? 'right' : c.left + c.width <= p.left + 1 ? 'left'
    : c.top >= p.top + p.height - 1 ? 'below' : c.top + c.height <= p.top + 1 ? 'above' : 'over';
  // (happy-dom's WheelEvent keeps neither the modifier keys nor the pointer: set as a browser sets them.)
  const ctrlWheel = (x: number, y: number) => act(async () => {
    const event = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    for (const [k, value] of Object.entries({ ctrlKey: true, clientX: x, clientY: y })) Object.defineProperty(event, k, { value });
    canvas().dispatchEvent(event);
  });
  /** Opens the card of the part on the left (it has room on its right), with the frame laid out. */
  const openLeftPartCard = async () => {
    sizeCards(CARD.width, CARD.height);
    await review();
    layOutFrame();
    const index = host.querySelector('[data-native-focus][aria-label="panel Client"]')!.getAttribute('data-native-focus')!;
    await click(part(Number(index)), 300, 380);
    expect(host.querySelector('.ndr-card')).not.toBeNull();
    return Number(index);
  };

  test('an open card stays beside its part, on one side, through a zoom and a pan, with no render per move and no jump at rest (was: it slid onto its part, then jumped)', async () => {
    const eases = watchCardEases();
    const i = await openLeftPartCard();
    const side = sideOf(cardBox(), partBox(i));
    expect(side).toBe('right');
    // Zoom about the middle of the part: it grows on both sides, and its card's side still has room.
    const p = partBox(i);
    const before = commits;
    let last = cardBox();
    for (let n = 0; n < 3; n++) {
      await ctrlWheel(p.left + p.width / 2, p.top + p.height / 2);
      last = cardBox();
      expect(overlap(last, partBox(i))).toBeLessThanOrEqual(1);
      expect(sideOf(last, partBox(i))).toBe(side);
    }
    expect(view().scale).toBeGreaterThan(2.5);
    expect(commits - before).toBe(0);
    await wait(400);
    // At rest: where the moving camera left it.
    expect(Math.hypot(cardBox().left - last.left, cardBox().top - last.top)).toBeLessThanOrEqual(2);
    // A pan with the hand.
    await act(async () => { pointer('pointerdown', empty(), 500, 300); });
    const panned = commits;
    for (let n = 1; n <= 10; n++) {
      await act(async () => { pointer('pointermove', empty(), 500 - n * 6, 300 + n * 4); });
      last = cardBox();
      expect(overlap(last, partBox(i))).toBeLessThanOrEqual(1);
      expect(sideOf(last, partBox(i))).toBe(side);
    }
    expect(commits - panned).toBe(0);
    await act(async () => { pointer('pointerup', empty(), 440, 340); });
    await wait(400);
    expect(Math.hypot(cardBox().left - last.left, cardBox().top - last.top)).toBeLessThanOrEqual(2);
    expect(eases).toHaveLength(0);
  });

  test('a zoom that leaves no room on its card’s side keeps the side while it moves, and at rest eases the card to its new side from where it was', async () => {
    const eases = watchCardEases();
    const i = await openLeftPartCard();
    // Zoom about the part's left edge: it grows to the right, past the room its card had there.
    const p = partBox(i);
    let last = cardBox();
    for (let n = 0; n < 3; n++) {
      await ctrlWheel(p.left + 1, p.top + p.height / 2);
      last = cardBox();
      expect(overlap(last, partBox(i))).toBeLessThanOrEqual(1);
      expect(sideOf(last, partBox(i))).toBe('right');
    }
    await wait(400);
    const rest = cardBox();
    expect(sideOf(rest, partBox(i))).not.toBe('right');
    expect(overlap(rest, partBox(i))).toBeLessThanOrEqual(1);
    // Eased from where the moving camera left it, never a jump.
    expect(eases).toHaveLength(1);
    const [dx = 0, dy = 0] = String(eases[0]![0]!.translate).split(' ').map(parseFloat);
    expect(Math.hypot(rest.left + dx - last.left, rest.top + dy - last.top)).toBeLessThanOrEqual(2);
    expect(String(eases[0]![1]!.translate)).toBe('0px 0px');
  });

  test('under reduced motion the card takes its new side at rest at once', async () => {
    restore.push(preferReducedMotion());
    const eases = watchCardEases();
    const i = await openLeftPartCard();
    const p = partBox(i);
    for (let n = 0; n < 3; n++) await ctrlWheel(p.left + 1, p.top + p.height / 2);
    await wait(400);
    expect(sideOf(cardBox(), partBox(i))).not.toBe('right');
    expect(eases).toHaveLength(0);
  });

  test('a drag let go past a bound springs back to it', async () => {
    await review();
    const fit = view();
    const bound = fit.x * 2;
    await act(async () => {
      pointer('pointerdown', empty(), 500, 300);
      for (let i = 1; i <= 20; i++) pointer('pointermove', empty(), 500 + i * 10, 300);
    });
    expect(view().x).toBeGreaterThan(bound + 10);
    await act(async () => { pointer('pointerup', empty(), 700, 300); });
    await wait(60);
    expect(view().x).toBeGreaterThan(bound);
    await wait(300);
    expect(view().x).toBeCloseTo(bound, 5);
  });

  test('under reduced motion a throw does not coast', async () => {
    restore.push(preferReducedMotion());
    await review();
    await zoomIn();
    // The same quick throw that coasts with motion on.
    await throwLeft();
    const released = view();
    await wait(100);
    expect(view()).toEqual(released);
  });


  test('a double click never closes an editor that holds words: the part still zooms, the words stay', async () => {
    restore.push(preferReducedMotion());
    await review();
    const fit = view();
    // A part with nothing to show: its click opens its comment editor.
    await click(part(1), 300, 200);
    const textarea = host.querySelector<HTMLTextAreaElement>('.ndr-card textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Retry here?');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(part(1), 301, 200);
    expect(host.querySelector<HTMLTextAreaElement>('.ndr-card textarea')?.value).toBe('Retry here?');
    expect(view().scale).toBeGreaterThan(fit.scale);
  });

  const type = (textarea: HTMLTextAreaElement, words: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, words);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const doubleClick = async (target: Element) => { await click(target, 300, 200); await click(target, 301, 200); };
  const editor = () => host.querySelector<HTMLTextAreaElement>('.ndr-card textarea');

  test('an editor with words written in it, then a double click on its part: it stays open with its words and the part zooms (was: its first click closed it)', async () => {
    restore.push(preferReducedMotion());
    await review();
    const fit = view();
    await click(part(1), 300, 200);
    await type(editor()!, 'Retry here?');
    await wait(400);
    await doubleClick(part(1));
    expect(editor()?.value).toBe('Retry here?');
    expectFocusOn(editor(), 'the comment editor');
    expect(view().scale).toBeGreaterThan(fit.scale);
  });

  test('an empty editor, then a double click on its part: it closes and the part zooms, as before', async () => {
    restore.push(preferReducedMotion());
    await review();
    const fit = view();
    await click(part(1), 300, 200);
    expect(editor()).not.toBeNull();
    await wait(400);
    await doubleClick(part(1));
    expect(host.querySelector('.ndr-card')).toBeNull();
    expect(view().scale).toBeGreaterThan(fit.scale);
  });

  test('an editor with words on one part, then a double click on another part: the editor stays closed, the other part zooms, the words wait for their part', async () => {
    restore.push(preferReducedMotion());
    const selected: (string | null)[] = [];
    await render(<NativeDiagramReview source={source} onCreateComment={() => {}} onSelectPart={p => { selected.push(p ? p.id : null); }} />);
    const fit = view();
    await click(part(1), 300, 200);
    const label = host.querySelector('.ndr-card')!.getAttribute('aria-label');
    await type(editor()!, 'Retry here?');
    await wait(400);
    const other = Number(host.querySelector('[data-native-focus][aria-label="panel Client"]')!.getAttribute('data-native-focus')!);
    expect(other).not.toBe(1);
    const first = part(1).closest('[data-native-hit]')!;
    const firstId = selected[selected.length - 1];
    expect(firstId).not.toBeNull();
    const before = selected.length;
    await doubleClick(part(other));
    expect(editor()).toBeNull();
    expect(selected.slice(before).includes(firstId)).toBe(false);
    expect(view().scale).toBeGreaterThan(fit.scale);
    expect(first.hasAttribute('data-selected')).toBe(false);
    // Its own part brings the editor back with the words.
    await wait(400);
    await click(part(1), 300, 200);
    expect(host.querySelector('.ndr-card')!.getAttribute('aria-label')).toBe(label);
    expect(editor()?.value).toBe('Retry here?');
  });

  test('a question with words written in it, then a double click on a part: the question stays open with its words and the part zooms', async () => {
    restore.push(preferReducedMotion());
    await render(<NativeDiagramReview source={source} onCreateComment={() => {}} onAskAI={() => {}} />);
    const fit = view();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-native-ask]')!.click(); });
    const question = () => host.querySelector<HTMLTextAreaElement>('.ndr-ask textarea');
    await type(question()!, 'Why two hops?');
    await wait(400);
    await doubleClick(part(1));
    expect(question()?.value).toBe('Why two hops?');
    expect(view().scale).toBeGreaterThan(fit.scale);
  });

  test('an edit of a saved comment, then a double click on its part: the edit stays open with its words and the part zooms', async () => {
    restore.push(preferReducedMotion());
    const saved = { id: 'c1', text: 'Check the retry', anchor: { kind: 'panel' as const, id: 'server', title: 'Server', x: .5, y: .5 } };
    await render(<NativeDiagramReview source={source} comments={[saved]} onCreateComment={() => {}} onEditComment={() => {}} />);
    const fit = view();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-native-comment="c1"]')!.click(); });
    const edit = [...host.querySelectorAll<HTMLButtonElement>('.ndr-card button')].find(b => b.textContent === 'Edit')!;
    await act(async () => { edit.click(); });
    await type(editor()!, 'Check the retry budget');
    await wait(400);
    const server = host.querySelector('[data-native-focus][aria-label="panel Server"]')!.getAttribute('data-native-focus')!;
    await doubleClick(part(Number(server)));
    expect(editor()?.value).toBe('Check the retry budget');
    expect(view().scale).toBeGreaterThan(fit.scale);
  });

  test('a host composer: a double click lets go of the empty draft its first click handed over, unlights the part and zooms', async () => {
    restore.push(preferReducedMotion());
    const drafts: (HostDraft | null)[] = [];
    const block: Block = { id: 'block-0', type: 'code', language: 'plannotator-diagram', content: source, order: 0, startLine: 1 };
    await render(<NativeDiagramBlock block={block} annotations={[]} notes="host" onHostDraft={d => { drafts.push(d); }} />);
    const fit = view();
    // A part with nothing to show, with no Ask AI and no host actions: its click hands it to the host's composer.
    await click(part(1), 300, 200);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.intent).toBe('compose');
    expect(part(1).closest('[data-native-hit]')!.getAttribute('data-selected')).toBe('pinned');
    await click(part(1), 301, 200);
    expect(drafts).toHaveLength(2);
    expect(drafts[1]).toBeNull();
    expect(part(1).closest('[data-native-hit]')!.hasAttribute('data-selected')).toBe(false);
    expect(view().scale).toBeGreaterThan(fit.scale);
  });

  test('a host composer: a double click never lets go of a draft of the part that was open before it, and still zooms', async () => {
    restore.push(preferReducedMotion());
    const drafts: (HostDraft | null)[] = [];
    const block: Block = { id: 'block-0', type: 'code', language: 'plannotator-diagram', content: source, order: 0, startLine: 1 };
    await render(<NativeDiagramBlock block={block} annotations={[]} notes="host" onHostDraft={d => { drafts.push(d); }} />);
    const fit = view();
    // Handed to the host's composer long before (the person may be writing in it)…
    await click(part(1), 300, 200);
    await wait(400);
    // …then a double click on the same part.
    await click(part(1), 300, 200);
    await click(part(1), 301, 200);
    expect(drafts.length).toBeGreaterThan(0);
    expect(drafts.includes(null)).toBe(false);
    expect(part(1).closest('[data-native-hit]')!.getAttribute('data-selected')).toBe('pinned');
    expect(view().scale).toBeGreaterThan(fit.scale);
  });

  test('a host composer: a double click on a part drafted from its card’s Comment closes the card its first click opened, lets go of nothing, and zooms', async () => {
    restore.push(preferReducedMotion());
    const withRefs = JSON.stringify({ ...spec, columns: [
      { id: 'client', title: 'Client', tiles: ['Browser', 'Phone'] },
      { id: 'server', title: 'Server', tiles: ['API'], refs: [{ kind: 'link', title: 'Runbook', url: 'https://example.org/runbook' }] },
    ] });
    const drafts: (HostDraft | null)[] = [];
    const block: Block = { id: 'block-0', type: 'code', language: 'plannotator-diagram', content: withRefs, order: 0, startLine: 1 };
    await render(<NativeDiagramBlock block={block} annotations={[]} notes="host" onHostDraft={d => { drafts.push(d); }} />);
    const fit = view();
    const index = host.querySelector('[data-native-focus][aria-label*="reference"]')!.getAttribute('data-native-focus')!;
    const server = () => host.querySelector(`[data-native-hit="${index}"] rect`)!;
    await click(server(), 300, 200);
    const comment = [...host.querySelectorAll<HTMLButtonElement>('.ndr-card button')].find(b => b.textContent?.trim() === 'Comment' || b.getAttribute('aria-label') === 'Comment')!;
    await act(async () => { comment.click(); });
    expect(drafts).toHaveLength(1);
    expect(host.querySelector('.ndr-card')).toBeNull();
    await wait(400);
    await click(server(), 300, 200);
    await click(server(), 301, 200);
    expect(drafts).toHaveLength(1);
    expect(host.querySelector('.ndr-card')).toBeNull();
    expect(view().scale).toBeGreaterThan(fit.scale);
  });

  test('a host composer with no way to let a draft go: a double click leaves the part with the host and does not zoom', async () => {
    restore.push(preferReducedMotion());
    const requested: string[] = [];
    await render(<NativeDiagramReview source={source} notes="host" onRequestComment={a => { requested.push(a.id); }} />);
    const fit = view();
    await click(part(1), 300, 200);
    await click(part(1), 301, 200);
    expect(requested).toHaveLength(1);
    expect(part(1).closest('[data-native-hit]')!.getAttribute('data-selected')).toBe('pinned');
    expect(view()).toEqual(fit);
  });

  test('on a touch screen a quick second tap on a part closes its card, as before: only a double tap on empty space zooms', async () => {
    restore.push(preferReducedMotion());
    await review();
    const fit = view();
    const tap = (target: Element, x: number, y: number) => act(async () => {
      for (const type of ['pointerdown', 'pointerup']) {
        target.dispatchEvent(new PointerEvent(type, { pointerId: 9, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, bubbles: true, button: 0 }));
      }
    });
    await tap(part(1), 300, 200);
    expect(host.querySelector('.ndr-card')).not.toBeNull();
    await tap(part(1), 301, 200);
    expect(host.querySelector('.ndr-card')).toBeNull();
    expect(view()).toEqual(fit);
  });

  test('two clicks far apart in time are two clicks, not a double click', async () => {
    restore.push(preferReducedMotion());
    await review();
    const fit = view();
    const tile = part(1);
    await act(async () => { pointer('pointerdown', tile, 300, 200); pointer('pointerup', tile, 300, 200); });
    await wait(400);
    await act(async () => { pointer('pointerdown', tile, 300, 200); pointer('pointerup', tile, 300, 200); });
    expect(view()).toEqual(fit);
  });
});
