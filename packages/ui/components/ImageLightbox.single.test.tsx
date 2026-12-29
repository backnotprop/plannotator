/**
 * One picture alone in the viewer (no `images`, no comments), DOM-gated. happy-dom lays nothing out, so the stage's box
 * and the image's own size are given here. What regresses: no visible way out; a close button that eats Escape or the
 * press beside the picture; focus left nowhere after it closes.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const lightboxModule = hasDom ? await import('./ImageLightbox') : null;

const cleanups: Array<() => void> = [];
const originals: Array<{ target: object; prop: string; descriptor: PropertyDescriptor | undefined }> = [];

afterEach(async () => {
  if (!hasDom) return;
  await act(async () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  for (const { target, prop, descriptor } of originals.splice(0).reverse()) {
    if (descriptor) Object.defineProperty(target, prop, descriptor);
    else delete (target as Record<string, unknown>)[prop];
  }
  document.body.replaceChildren();
});

function stub(target: object, prop: string, value: unknown): void {
  originals.push({ target, prop, descriptor: Object.getOwnPropertyDescriptor(target, prop) });
  Object.defineProperty(target, prop, { configurable: true, writable: true, value });
}

/** A screen as wide as `width`, optionally asking for reduced motion. */
function screen(width: number, reducedMotion = false) {
  stub(window, 'innerWidth', width);
  stub(window, 'matchMedia', (query: string): MediaQueryList => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    const matches = query.includes('prefers-reduced-motion') ? reducedMotion : max ? width <= Number(max[1]) : false;
    return {
      matches, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
    } as unknown as MediaQueryList;
  });
}

function rect(width: number, height: number, top = 0, left = 0): () => DOMRect {
  return () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
}

/** The page's own button opens the overlay; closing unmounts it, as every host does. */
function Page({ onClose, swipe }: { onClose: () => void; swipe?: boolean }) {
  const { ImageLightbox } = lightboxModule!;
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-opener="" onClick={() => setOpen(true)}>Open the picture</button>
      {open && (
        <ImageLightbox
          src="/api/image?path=%2Fdocs%2Ftarget.png"
          alt="Target mark"
          swipe={swipe}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

async function open(onClose: () => void = () => {}, swipe?: boolean) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<Page onClose={onClose} swipe={swipe} />); });
  cleanups.push(() => root.unmount());
  const opener = host.querySelector<HTMLButtonElement>('[data-opener]')!;
  opener.focus();
  await act(async () => { opener.click(); });
  const dialog = host.querySelector<HTMLElement>('[data-image-lightbox]')!;
  const close = () => host.querySelector<HTMLButtonElement>('[data-lightbox-close]');
  return { host, opener, dialog, close };
}

/** Give the stage a box and the image its own size, then load it. */
async function load(host: HTMLElement, width: number, height: number, stage = { width: 1000, height: 600 }) {
  const el = host.querySelector<HTMLElement>('[data-lightbox-stage]')!;
  el.getBoundingClientRect = rect(stage.width, stage.height);
  const img = el.querySelector<HTMLImageElement>('[data-lightbox-image]')!;
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: width });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: height });
  await act(async () => { img.dispatchEvent(new Event('load')); });
  return { stage: el, img };
}

async function pointer(stage: HTMLElement, type: string, x: number, y: number) {
  await act(async () => {
    stage.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: 'mouse', bubbles: true, cancelable: true }));
  });
}

describe.if(hasDom)('ImageLightbox: one picture on a computer, its Close button', () => {
  test('the Close button closes it and focus goes back to the opener', async () => {
    screen(1280);
    let closed = 0;
    const { host, opener, dialog, close } = await open(() => { closed += 1; });
    expectFocusOn(dialog, 'the picture overlay');
    await act(async () => { close()!.click(); });
    expect(closed).toBe(1);
    expect(host.querySelector('[data-image-lightbox]')).toBeNull();
    expectFocusOn(opener, 'the opener');
  });

  test('Escape and a click beside the picture still close it; a click on the picture does not', async () => {
    screen(1280);
    let closed = 0;
    const first = await open(() => { closed += 1; });
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(closed).toBe(1);
    expectFocusOn(first.opener, 'the opener');

    const second = await open(() => { closed += 1; });
    const { stage, img } = await load(second.host, 64, 64);
    await act(async () => { img.click(); });
    expect(closed).toBe(1);
    await pointer(stage, 'pointerdown', 5, 5);
    await pointer(stage, 'pointerup', 5, 5);
    await act(async () => { stage.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(closed).toBe(2);
  });
});

describe.if(hasDom)('ImageLightbox: one picture on a phone, its Close button', () => {
  test('a phone has a Close button, it closes and focus goes back to the opener', async () => {
    screen(390);
    let closed = 0;
    const { host, opener, dialog, close } = await open(() => { closed += 1; });
    // Focus starts on the dialog, as it always did.
    expectFocusOn(dialog, 'the picture overlay');
    const button = close()!;
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('aria-label')).toBe('Close');
    await act(async () => { button.click(); });
    expect(closed).toBe(1);
    expect(host.querySelector('[data-image-lightbox]')).toBeNull();
    expectFocusOn(opener, 'the opener');
  });

  test('Escape and a tap beside the picture still close it on a phone', async () => {
    screen(390);
    let closed = 0;
    const first = await open(() => { closed += 1; });
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(closed).toBe(1);
    const second = await open(() => { closed += 1; });
    const { stage } = await load(second.host, 64, 64, { width: 390, height: 844 });
    await pointer(stage, 'pointerdown', 5, 5);
    await pointer(stage, 'pointerup', 5, 5);
    await act(async () => { stage.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(closed).toBe(2);
  });

  test('a tap on the phone\'s Close button closes it, with the swipe on too', async () => {
    screen(390);
    let closed = 0;
    const { close } = await open(() => { closed += 1; }, true);
    await act(async () => { close()!.click(); });
    expect(closed).toBe(1);
  });
});

/** Presses Escape in the commit that shows the overlay: after its layout effects, before any passive one. */
function EscapeOnCommit() {
  useLayoutEffect(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }, []);
  return null;
}

// Regresses: the picture is painted, an Escape lands before it listens, and the page under it closes instead.
describe.if(hasDom)('ImageLightbox: Escape from the first moment it shows', () => {
  test('an Escape in the very commit that shows it is its own, not the page’s', async () => {
    const { ImageLightbox } = lightboxModule!;
    let closed = 0;
    let underneath = 0;
    const page = (e: KeyboardEvent) => { if (e.key === 'Escape') underneath++; };
    window.addEventListener('keydown', page);
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    cleanups.push(() => { window.removeEventListener('keydown', page); root.unmount(); });
    await act(async () => {
      root.render(<><ImageLightbox src="/api/image?path=%2Fdocs%2Ftarget.png" alt="Target mark" onClose={() => { closed++; }} /><EscapeOnCommit /></>);
    });
    expect({ closed, underneath }).toEqual({ closed: 1, underneath: 0 });
  });
});
