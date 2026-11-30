/**
 * The one-image overlay (no `images`, no region comments): its Close button
 * and where its caption sits (DOM-gated). happy-dom lays nothing out, so the
 * stage's box, the button's place and the image's own size are given here.
 *
 * What regresses: a phone with no way to close but Escape (there is none) or
 * a thin strip of dark ground beside a tall picture; a close button that
 * eats Escape or the click beside the picture; focus left nowhere after the
 * button closes the overlay; a small picture's caption far below it at the
 * window's foot; the caption under the close button on a phone; the caption
 * moving with motion under reduced motion.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';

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

function view(img: HTMLElement) {
  const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(img.style.transform);
  if (!m) throw new Error(`no transform: ${img.style.transform}`);
  return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
}

function captionTop(host: HTMLElement): number {
  const caption = host.querySelector<HTMLElement>('[data-lightbox-caption]')!;
  const m = /translateY\((-?[\d.]+)px\)/.exec(caption.style.transform);
  if (!m) throw new Error(`caption not placed: ${caption.style.transform}`);
  return Number(m[1]);
}

async function pointer(stage: HTMLElement, type: string, x: number, y: number) {
  await act(async () => {
    stage.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: 'mouse', bubbles: true, cancelable: true }));
  });
}

describe.if(hasDom)('ImageLightbox: one picture, its Close button', () => {
  test('one picture has a Close button, first in the tab order; it closes and focus goes back to the opener', async () => {
    screen(1280);
    let closed = 0;
    const { host, opener, dialog, close } = await open(() => { closed += 1; });
    // Focus starts on the dialog, as it always did.
    expect(document.activeElement).toBe(dialog);
    const button = close()!;
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('aria-label')).toBe('Close');
    expect(dialog.querySelector('button, [tabindex="0"]')).toBe(button);
    // With a pointer it sits in the top-right corner, as the framed viewer's does.
    expect(button.getAttribute('data-lightbox-close-at')).toBe('corner');
    await act(async () => { button.click(); });
    expect(closed).toBe(1);
    expect(host.querySelector('[data-image-lightbox]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  test('Escape and a click beside the picture still close it; a click on the picture does not', async () => {
    screen(1280);
    let closed = 0;
    const first = await open(() => { closed += 1; });
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(closed).toBe(1);
    expect(document.activeElement).toBe(first.opener);

    const second = await open(() => { closed += 1; });
    const { stage, img } = await load(second.host, 64, 64);
    await act(async () => { img.click(); });
    expect(closed).toBe(1);
    await pointer(stage, 'pointerdown', 5, 5);
    await pointer(stage, 'pointerup', 5, 5);
    await act(async () => { stage.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(closed).toBe(2);
  });

  test('on a phone it sits at the foot, and Fit keeps a tall picture and its caption above it', async () => {
    screen(390);
    const { host, dialog, close } = await open();
    const button = close()!;
    expect(button.getAttribute('data-lightbox-close-at')).toBe('foot');
    // The button 44 px tall, 16 px above the foot of an 844 px screen.
    dialog.getBoundingClientRect = rect(390, 844);
    button.getBoundingClientRect = rect(44, 44, 784, 173);
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    const row = 844 - 784 + 12;
    const caption = host.querySelector<HTMLElement>('[data-lightbox-caption]')!;
    // Still loading: the caption waits above the button, not behind it.
    expect(caption.style.bottom).toBe(`${row}px`);
    const { img } = await load(host, 600, 2400, { width: 390, height: 844 });
    const v = view(img);
    const bottom = v.y + 2400 * v.scale;
    expect(bottom).toBeLessThanOrEqual(844 - row);
    expect(captionTop(host)).toBeGreaterThan(bottom);
    expect(captionTop(host)).toBeLessThanOrEqual(844 - row);
  });

  test('a tap on the phone\'s Close button closes it, with the swipe on too', async () => {
    screen(390);
    let closed = 0;
    const { close } = await open(() => { closed += 1; }, true);
    await act(async () => { close()!.click(); });
    expect(closed).toBe(1);
  });
});

describe.if(hasDom)('ImageLightbox: one picture, its caption', () => {
  test('a small picture\'s caption sits just under it, not at the window\'s foot', async () => {
    screen(1280);
    const { host } = await open();
    expect(host.querySelector('[data-lightbox-caption]')!.getAttribute('data-lightbox-caption')).toBe('foot');
    const { img } = await load(host, 64, 64);
    const v = view(img);
    // Fit never enlarges it: 64 px in the middle of a 600 px stage.
    expect(v.scale).toBe(1);
    expect(host.querySelector('[data-lightbox-caption]')!.getAttribute('data-lightbox-caption')).toBe('under');
    expect(captionTop(host)).toBe(Math.round(v.y + 64 + 12));
    expect(captionTop(host)).toBeLessThan(600 / 2 + 64);
  });

  test('zoomed past the screen\'s foot, the caption stays at the foot of the stage', async () => {
    screen(1280);
    const { host } = await open();
    const { stage } = await load(host, 600, 2400);
    const atFit = captionTop(host);
    for (let i = 0; i < 6; i += 1) {
      const wheel = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
      Object.defineProperty(wheel, 'clientX', { value: 500 });
      Object.defineProperty(wheel, 'clientY', { value: 300 });
      Object.defineProperty(wheel, 'ctrlKey', { value: true });
      await act(async () => { stage.dispatchEvent(wheel); });
    }
    expect(captionTop(host)).toBeGreaterThanOrEqual(atFit);
    expect(captionTop(host)).toBeLessThanOrEqual(600 - 12);
  });

  test('the caption eases with a double click\'s zoom, and not at all under reduced motion', async () => {
    for (const reduced of [false, true]) {
      screen(1280, reduced);
      const { host } = await open();
      const { stage } = await load(host, 400, 300);
      const caption = host.querySelector<HTMLElement>('[data-lightbox-caption]')!;
      expect(caption.style.transition).toBe('none');
      for (let i = 0; i < 2; i += 1) {
        await pointer(stage, 'pointerdown', 500, 300);
        await pointer(stage, 'pointerup', 500, 300);
      }
      expect(caption.style.transition).toBe(reduced ? 'none' : 'transform 180ms cubic-bezier(0.2, 0, 0, 1)');
      await act(async () => { for (const cleanup of cleanups.splice(0)) cleanup(); });
      document.body.replaceChildren();
    }
  });
});
