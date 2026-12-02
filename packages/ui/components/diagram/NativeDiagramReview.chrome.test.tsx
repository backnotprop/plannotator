/**
 * The drawing's chrome and commenting (DOM_TESTS=1).
 *
 * Failures to catch: the zoom strip showing over a drawing at rest under a mouse, or hidden where nothing can hover,
 * on a touchscreen laptop or after a finger's press; its hidden buttons taking a tap; a bare part's editor raising a
 * phone's keyboard on the first tap, or not naming its part;
 * "Expand diagram" missing from the strip or out of the keyboard's reach, or its old row back above the frame; a
 * zoomed-out reference badge drawn at full size, or its count lost; a part with nothing to show still needing a card
 * and a Comment press; a host's part action missing, not given its part, or leaving the card open; Ask AI offered
 * where the host gave none, or gone where it did.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DiagramSpec } from '@plannotator/diagrams';
import { NativeDiagramReview, REF_DOT_SCALE, type NativeDiagramPartContext, type NativeDiagramReviewProps } from './NativeDiagramReview';
import { NativeDiagramBlock } from './NativeDiagramBlock';
import { NO_HOVER_QUERY } from './useFrameChrome';
import { expectFocusOn } from '../../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const file = { kind: 'file', title: 'Configuration', path: 'src/config.ts', start: 8 } as const;
const link = { kind: 'link', title: 'Protocol', url: 'https://example.org/protocol' } as const;
const spec: DiagramSpec = {
  id: 'route', title: 'Service route', columns: [
    { id: 'client', title: 'Client', refs: [file, link] },
    { id: 'server', title: 'Server' },
  ],
  links: [{ id: 'request', from: 'client', to: 'server', label: 'Request' }],
};
const source = JSON.stringify(spec);

describe.if(hasDom)('native diagram chrome and commenting', () => {
  let root: Root | null = null;
  let host: HTMLElement;
  // Zoom steps land at once under reduced motion (the ease has its own tests: DiagramCanvas.motion.test.tsx).
  let restoreMotion = () => {};
  beforeEach(() => {
    const device = (window as unknown as { happyDOM: { settings: { device: { prefersReducedMotion: string } } } }).happyDOM.settings.device;
    const was = device.prefersReducedMotion;
    device.prefersReducedMotion = 'reduce';
    restoreMotion = () => { device.prefersReducedMotion = was; };
  });
  afterEach(async () => {
    restoreMotion();
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    document.body.innerHTML = '';
  });
  async function render(element: ReactNode) {
    if (!root) {
      host = document.createElement('div'); document.body.appendChild(host);
      root = createRoot(host);
    }
    await act(async () => { root!.render(element); });
  }
  async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200 && !check(); i++) await act(() => new Promise(r => setTimeout(r, 10)));
    if (!check()) throw new Error(`timed out waiting for ${what}`);
  }
  async function review(props: Partial<NativeDiagramReviewProps> = {}) {
    await render(<NativeDiagramReview source={source} {...props} />);
    await until(() => !!host.querySelector('[data-native-focus]'), 'the drawing');
  }
  const buttonNamed = (name: string, within: ParentNode = host) =>
    [...within.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name);
  const surface = () => host.querySelector<HTMLElement>('.ndr-surface')!;
  const strip = () => host.querySelector<HTMLElement>('[data-diagram-zoom-strip]')!;
  const press = (name: string) => act(async () => buttonNamed(name)!.click());
  const pointer = (type: 'pointerover' | 'pointerout', pointerType = 'mouse') =>
    act(async () => { surface().dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType })); });

  test('the zoom strip rests hidden under a mouse and shows while the pointer is over the frame or the keyboard is in it', async () => {
    await review();
    expect(surface().dataset.chrome).toBe('rest');
    await pointer('pointerover');
    expect(surface().dataset.chrome).toBe('shown');
    await pointer('pointerout');
    expect(surface().dataset.chrome).toBe('rest');
    // A finger's touch never wakes it as a hover would.
    await pointer('pointerover', 'touch');
    expect(surface().dataset.chrome).toBe('rest');
    // Tab reaches the strip's buttons: focus by keyboard shows it, and leaving the frame hides it again.
    const zoomIn = buttonNamed('Zoom in', strip())!;
    await act(async () => zoomIn.focus());
    expect(surface().dataset.chrome).toBe('shown');
    await act(async () => zoomIn.blur());
    expect(surface().dataset.chrome).toBe('rest');
  });

  /** A device whose media features are `features`: a query list matches when one of its queries is among them. */
  async function onDevice(features: readonly string[], run: () => Promise<void>) {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.split(',').some(q => features.includes(q.trim())), media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      await run();
    } finally {
      window.matchMedia = original;
    }
  }

  test('where nothing can hover (a phone), the strip always shows', async () => {
    await onDevice(['(hover: none)', '(pointer: coarse)', '(any-pointer: coarse)'], async () => {
      await review();
      expect(surface().dataset.chrome).toBe('shown');
    });
  });

  test('a touchscreen laptop (a fine trackpad first, a finger too) shows the strip always', async () => {
    await onDevice(['(hover: hover)', '(pointer: fine)', '(any-pointer: coarse)'], async () => {
      expect(window.matchMedia(NO_HOVER_QUERY).matches).toBe(true);
      await review();
      expect(surface().dataset.chrome).toBe('shown');
    });
  });

  test('a finger’s press on the frame shows the strip where the device does not say it has one; a mouse press hides it again', async () => {
    await review();
    const down = (pointerType: string) => act(async () => { surface().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType })); });
    expect(surface().dataset.chrome).toBe('rest');
    await down('touch');
    expect(surface().dataset.chrome).toBe('shown');
    await down('mouse');
    expect(surface().dataset.chrome).toBe('rest');
  });

  test('the hidden strip takes no pointer but stays in the keyboard’s reach; shown, it takes one', async () => {
    // The stylesheet itself (happy-dom computes a style once per element, so each state is a fresh drawing).
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = readFileSync(join(import.meta.dir, 'nativeDiagramReview.css'), 'utf8');
    try {
      await review();
      expect(surface().dataset.chrome).toBe('rest');
      expect(getComputedStyle(strip()).pointerEvents).toBe('none');
      expect(getComputedStyle(strip()).opacity).toBe('0');
      const zoomIn = buttonNamed('Zoom in', strip())!;
      expect(zoomIn.tabIndex).toBe(0);
      await act(async () => zoomIn.focus());
      expectFocusOn(zoomIn);
      expect(surface().dataset.chrome).toBe('shown');
      await act(async () => root!.unmount());
      root = null;
      await onDevice(['(any-pointer: coarse)'], async () => {
        await review();
        expect(surface().dataset.chrome).toBe('shown');
        expect(getComputedStyle(strip()).pointerEvents).not.toBe('none');
        expect(getComputedStyle(strip()).opacity).not.toBe('0');
      });
    } finally {
      style.remove();
    }
  });

  test('"Expand diagram" is a button in the zoom strip, reached by the keyboard, and opens the drawing large', async () => {
    const block = { id: 'block-0', type: 'code' as const, content: source, order: 0, startLine: 1 };
    await render(<NativeDiagramBlock block={block} annotations={[]} />);
    await until(() => !!host.querySelector('[data-native-focus]'), 'the drawing');
    const expand = buttonNamed('Expand diagram', strip())!;
    expect(expand).toBeDefined();
    expect(expand.tabIndex).toBe(0);
    expect(expand.getAttribute('title')).toBe('Expand diagram');
    // No row of words above the frame any more.
    expect([...host.querySelectorAll('button')].filter(b => b.textContent === 'Expand diagram')).toHaveLength(0);
    await act(async () => expand.click());
    const popout = document.querySelector('[data-diagram-popout]');
    expect(popout).not.toBeNull();
    expect(buttonNamed('Expand diagram', popout!)).toBeUndefined();
  });

  test('zoomed out, a reference badge is a dot with its count in the part’s name and on hover', async () => {
    await review();
    const scale = () => Number(/scale\(([^)]+)\)/.exec(host.querySelector<HTMLElement>('[data-diagram-svg]')!.style.transform)?.[1]);
    const canvas = host.querySelector<HTMLElement>('[data-diagram-canvas]')!;
    const key = (k: string) => act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
    for (let i = 0; i < 12 && scale() >= REF_DOT_SCALE; i++) await key('-');
    expect(scale()).toBeLessThan(REF_DOT_SCALE);
    const dot = host.querySelector('[data-native-ref-dot]')!;
    expect(dot).not.toBeNull();
    expect(dot.querySelector('circle')?.getAttribute('r')).toBe('3');
    expect(dot.querySelector('title')?.textContent).toBe('2 references');
    expect(buttonNamed('panel Client, 2 references')).toBeDefined();
    for (let i = 0; i < 12 && scale() < REF_DOT_SCALE; i++) await key('+');
    expect(host.querySelector('[data-native-ref-dot]')).toBeNull();
    expect(host.querySelector('[data-native-ref-badge] text')?.textContent).toBe('2');
  });

  test('a part with no references and no summary opens its comment editor on one click; Cancel closes it', async () => {
    const parts: NativeDiagramPartContext[] = [];
    await review({ onCreateComment: () => {}, partActions: [{ label: 'Reply', icon: <svg />, onPart: c => parts.push(c) }] });
    await press('panel Server');
    const card = host.querySelector<HTMLElement>('.ndr-card')!;
    expect(card.getAttribute('aria-label')).toBe('Comment on Server');
    expect(card.querySelector('textarea')).not.toBeNull();
    expect(buttonNamed('Comment', card)).toBeUndefined();
    // The editor names its part, as the card did.
    expect(card.querySelector('.ndr-card-head strong')?.textContent).toBe('Server');
    await act(async () => buttonNamed('Cancel', card)!.click());
    expect(host.querySelector('.ndr-card')).toBeNull();
    // The part's other actions stay one press away, as icons in the editor's row; one runs and the editor closes.
    await press('panel Server');
    const reply = buttonNamed('Reply', host.querySelector('.ndr-card')!)!;
    expect(reply.getAttribute('title')).toBe('Reply');
    await act(async () => reply.click());
    expect(parts.map(c => c.part.id)).toEqual(['server']);
    expect(host.querySelector('.ndr-card')).toBeNull();
  });

  test('under a finger, a tap on a bare part shows its small card (no editor, no keyboard raised); Comment opens the editor', async () => {
    const parts: NativeDiagramPartContext[] = [];
    const props = { onCreateComment: () => {}, partActions: [{ label: 'Reply', icon: <svg />, onPart: (c: NativeDiagramPartContext) => parts.push(c) }] };
    await onDevice(['(hover: none)', '(pointer: coarse)', '(any-pointer: coarse)'], async () => {
      await review(props);
      await press('panel Server');
      const card = host.querySelector<HTMLElement>('.ndr-card')!;
      expect(card.getAttribute('aria-label')).toBe('Server');
      expect(card.querySelector('textarea')).toBeNull();
      expect([...card.querySelectorAll('.ndr-actions button')].map(b => b.textContent)).toEqual(['Comment', 'Reply']);
      await act(async () => buttonNamed('Comment', card)!.click());
      expect(host.querySelector('.ndr-card textarea')).not.toBeNull();
    });
    // A touchscreen laptop: a finger's tap shows the card; a mouse's click on the same part opens the editor.
    await act(async () => root!.unmount());
    root = null;
    await review(props);
    const down = (pointerType: string) => act(async () => { surface().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType })); });
    await down('touch');
    await press('panel Server');
    expect(host.querySelector('.ndr-card textarea')).toBeNull();
    expect(host.querySelector('.ndr-card')?.getAttribute('aria-label')).toBe('Server');
    await press('panel Server');
    expect(host.querySelector('.ndr-card')).toBeNull();
    await down('mouse');
    await press('panel Server');
    expect(host.querySelector('.ndr-card textarea')).not.toBeNull();
  });

  test('poster: the whole drawing as one picture, one button that opens it large; nothing else on it', async () => {
    const block = { id: 'block-0', type: 'code' as const, content: source, order: 0, startLine: 1 };
    await render(<NativeDiagramBlock block={block} annotations={[]} onAddAnnotation={() => {}} onAskAI={() => {}} poster compactCard />);
    await until(() => !!host.querySelector('.ndr-poster img'), 'the poster');
    const poster = host.querySelector<HTMLButtonElement>('.ndr-poster')!;
    expect(poster.tagName).toBe('BUTTON');
    expect(poster.type).toBe('button');
    expect(poster.getAttribute('aria-label')).toBe('Expand diagram');
    // Several posters share that name; each is described by its own drawing's title.
    expect(document.getElementById(poster.getAttribute('aria-describedby')!)?.textContent).toBe('Service route');
    expect(poster.textContent).toBe('');
    expect(poster.querySelector('img')!.getAttribute('src')).toStartWith('blob:');
    expect(host.querySelector('[data-native-focus], [data-diagram-zoom-strip], [data-native-ask], [data-native-ref-badge], .ndr-card')).toBeNull();
    expect(host.querySelectorAll('button')).toHaveLength(1);
    await act(async () => poster.click());
    const popout = document.querySelector('[data-diagram-popout]')!;
    await until(() => !!popout.querySelector('[data-native-focus]'), 'the drawing opened large');
    // Large, it is the working drawing: its parts, its strip, and Ask AI where the host gives it.
    expect(popout.querySelector('[data-diagram-zoom-strip]')).not.toBeNull();
    expect(popout.querySelector('[data-native-ask]')).not.toBeNull();
  });

  test('compact card: title, references as links, actions as icons; a bare part gets the card, not its editor', async () => {
    const parts: NativeDiagramPartContext[] = [];
    const opened: string[] = [];
    await review({ onCreateComment: () => {}, onOpenFile: ref => opened.push(ref.path), compactCard: true,
      partActions: [{ label: 'Reply', icon: <svg />, onPart: c => parts.push(c) }] });
    await press('panel Client, 2 references');
    const card = host.querySelector<HTMLElement>('.ndr-card[data-compact]')!;
    expect(card.querySelector('.ndr-compact-title')?.textContent).toBe('Client');
    // The title is cut with an ellipsis when long: the whole title stays the card's name and its hover title.
    expect(card.getAttribute('aria-label')).toBe('Client');
    expect(card.querySelector('.ndr-compact-title')?.getAttribute('title')).toBe('Client');
    const links = [...card.querySelectorAll<HTMLElement>('.ndr-compact-refs .ndr-link')];
    expect(links.map(l => [l.tagName, l.textContent])).toEqual([['BUTTON', 'Configuration'], ['A', 'Protocol']]);
    expect(links[1]!.getAttribute('href')).toBe('https://example.org/protocol');
    await act(async () => links[0]!.click());
    expect(opened).toEqual(['src/config.ts']);
    expect([...card.querySelectorAll('.ndr-compact-actions button')].map(b => [b.getAttribute('aria-label'), b.textContent])).toEqual([['Reply', ''], ['Comment', '']]);
    expect(card.querySelector('.ndr-card-head, .ndr-references, .ndr-actions, .ndr-close')).toBeNull();
    await press('panel Client, 2 references');
    await press('panel Server');
    const bare = host.querySelector<HTMLElement>('.ndr-card[data-compact]')!;
    expect(bare.querySelector('textarea')).toBeNull();
    await act(async () => buttonNamed('Comment', bare)!.click());
    expect(host.querySelector('.ndr-card textarea')).not.toBeNull();
    expect(host.querySelector('.ndr-card .ndr-card-head strong')?.textContent).toBe('Server');
  });

  test('a host’s part action sits in the card after Comment and gets its part; without onAskAI there is no Ask AI', async () => {
    const parts: NativeDiagramPartContext[] = [];
    await review({ onCreateComment: () => {}, partActions: [{ label: 'Reply', icon: <svg />, onPart: c => parts.push(c) }] });
    await press('panel Client, 2 references');
    const card = host.querySelector<HTMLElement>('.ndr-card')!;
    expect(card.getAttribute('aria-label')).toBe('Client');
    expect([...card.querySelectorAll('.ndr-actions button')].map(b => b.textContent)).toEqual(['Comment', 'Reply']);
    expect(buttonNamed('Ask AI')).toBeUndefined();
    await act(async () => buttonNamed('Reply', card)!.click());
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ title: 'Service route', assetId: 'route', part: { kind: 'panel', id: 'client', title: 'Client' } });
    expect(host.querySelector('.ndr-card')).toBeNull();
  });

  test('with onAskAI (plan review, annotate) Ask AI stays: over the frame, in the card, and beside a bare part’s editor', async () => {
    await review({ onCreateComment: () => {}, onAskAI: () => {} });
    expect(host.querySelector('[data-native-ask]')).not.toBeNull();
    await press('panel Client, 2 references');
    expect([...host.querySelectorAll('.ndr-card .ndr-actions button')].map(b => b.textContent)).toEqual(['Comment', 'Ask AI']);
    await press('panel Server');
    const ask = buttonNamed('Ask AI', host.querySelector('.ndr-card')!)!;
    await act(async () => ask.click());
    expect(host.querySelector('[role=dialog][aria-label="Ask AI"]')).not.toBeNull();
  });
});
