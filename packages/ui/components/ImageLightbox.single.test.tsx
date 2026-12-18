/**
 * The one-image overlay (no `images`, no region comments): its Close button
 * at every width, and on a phone where its caption sits (DOM-gated). happy-dom
 * lays nothing out, so the stage's box, the button's place and the image's own
 * size are given here.
 *
 * What regresses: a computer with no visible way out (only Escape or a click
 * beside the picture); the computer's button moving the caption or fitting the
 * picture differently; a phone with no way to close but a
 * thin strip of dark ground beside a tall picture (no Escape on a phone); a
 * close button that eats Escape or the tap beside the picture; focus left
 * nowhere after the button closes the overlay; a small picture's caption far
 * below it on a phone; the caption under the close button on a phone; the
 * caption moving with motion under reduced motion.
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

/** origin/main's caption, byte for byte: at the window's foot, no inline style, no data attribute. */
const MAIN_CAPTION = '<div class="pointer-events-none absolute inset-x-0 bottom-[2.5vh] mx-auto max-w-[90vw] truncate text-center text-sm text-white/70">Target mark</div>';

describe.if(hasDom)('ImageLightbox: one picture on a computer, its Close button', () => {
  for (const swipe of [false, true]) {
    test(`a Close button first, the caption still at the window's foot, before and after the picture loads and zooms${swipe ? ' (swipe on)' : ''}`, async () => {
      screen(1280);
      const { host, dialog, close } = await open(() => {}, swipe);
      const same = () => {
        const button = close()!;
        expect(button.getAttribute('aria-label')).toBe('Close');
        expect(button.hasAttribute('title')).toBe(false);
        expect(dialog.firstElementChild).toBe(button);
        expect(dialog.querySelector('button, [tabindex="0"]')).toBe(button);
        expect(dialog.querySelectorAll('button')).toHaveLength(1);
        // The caption is the dialog's own last child, outside the stage and the swipe track, as on main.
        expect(dialog.lastElementChild!.outerHTML).toBe(MAIN_CAPTION);
        expect(dialog.querySelector('[data-lightbox-caption]')).toBeNull();
        expect(dialog.children.length).toBe(3);
        expect(dialog.children[1]!.hasAttribute(swipe ? 'data-lightbox-track' : 'data-lightbox-stage')).toBe(true);
      };
      same();
      const { stage, img } = await load(host, 600, 2400);
      same();
      // Fit as on main: nothing kept clear at the foot, so the picture fills 85% of the stage's height, centred.
      const v = view(img);
      expect(v.y).toBeCloseTo((600 - 600 * 0.85) / 2, 3);
      expect(v.y + 2400 * v.scale).toBeCloseTo(600 - (600 - 600 * 0.85) / 2, 3);
      const wheel = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
      Object.defineProperty(wheel, 'clientX', { value: 500 });
      Object.defineProperty(wheel, 'clientY', { value: 300 });
      Object.defineProperty(wheel, 'ctrlKey', { value: true });
      await act(async () => { stage.dispatchEvent(wheel); });
      same();
    });
  }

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
  test('a phone has a Close button, first in the tab order; it closes and focus goes back to the opener', async () => {
    screen(390);
    let closed = 0;
    const { host, opener, dialog, close } = await open(() => { closed += 1; });
    // Focus starts on the dialog, as it always did.
    expectFocusOn(dialog, 'the picture overlay');
    const button = close()!;
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('aria-label')).toBe('Close');
    expect(dialog.querySelector('button, [tabindex="0"]')).toBe(button);
    await act(async () => { button.click(); });
    expect(closed).toBe(1);
    expect(host.querySelector('[data-image-lightbox]')).toBeNull();
    expectFocusOn(opener, 'the opener');
  });

  test('just under the phone width (767 px) the button sits at the foot; at 768 px at the top right', async () => {
    screen(767);
    expect((await open()).close()!.className).toContain('bottom-[calc(16px+env(safe-area-inset-bottom))]');
    await act(async () => { for (const cleanup of cleanups.splice(0)) cleanup(); });
    document.body.replaceChildren();
    screen(768);
    const wide = (await open()).close()!.className;
    expect(wide).toContain('top-3');
    expect(wide).not.toContain('bottom-');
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

  test('on a phone it sits at the foot, and Fit keeps a tall picture and its caption above it', async () => {
    screen(390);
    const { host, dialog, close } = await open();
    const button = close()!;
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

describe.if(hasDom)('ImageLightbox: one picture on a phone, its caption', () => {
  const PHONE_STAGE = { width: 390, height: 844 };

  test('a small picture\'s caption sits just under it, not at the window\'s foot', async () => {
    screen(390);
    const { host } = await open();
    expect(host.querySelector('[data-lightbox-caption]')!.getAttribute('data-lightbox-caption')).toBe('foot');
    const { img } = await load(host, 64, 64, PHONE_STAGE);
    const v = view(img);
    // Fit never enlarges it: 64 px near the middle of an 844 px stage.
    expect(v.scale).toBe(1);
    expect(host.querySelector('[data-lightbox-caption]')!.getAttribute('data-lightbox-caption')).toBe('under');
    expect(captionTop(host)).toBe(Math.round(v.y + 64 + 12));
    expect(captionTop(host)).toBeLessThan(844 / 2 + 64);
  });

  test('zoomed past the screen\'s foot, the caption stays at the foot of the stage', async () => {
    screen(390);
    const { host } = await open();
    const { stage } = await load(host, 600, 2400, PHONE_STAGE);
    const atFit = captionTop(host);
    for (let i = 0; i < 6; i += 1) {
      const wheel = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
      Object.defineProperty(wheel, 'clientX', { value: 195 });
      Object.defineProperty(wheel, 'clientY', { value: 422 });
      Object.defineProperty(wheel, 'ctrlKey', { value: true });
      await act(async () => { stage.dispatchEvent(wheel); });
    }
    expect(captionTop(host)).toBeGreaterThanOrEqual(atFit);
    expect(captionTop(host)).toBeLessThanOrEqual(844 - 12);
  });

  test('the caption eases with a double tap\'s zoom, and not at all under reduced motion', async () => {
    for (const reduced of [false, true]) {
      screen(390, reduced);
      const { host } = await open();
      const { stage } = await load(host, 400, 300, PHONE_STAGE);
      const caption = host.querySelector<HTMLElement>('[data-lightbox-caption]')!;
      expect(caption.style.transition).toBe('none');
      for (let i = 0; i < 2; i += 1) {
        await pointer(stage, 'pointerdown', 195, 422);
        await pointer(stage, 'pointerup', 195, 422);
      }
      expect(caption.style.transition).toBe(reduced ? 'none' : 'transform 180ms cubic-bezier(0.2, 0, 0, 1)');
      await act(async () => { for (const cleanup of cleanups.splice(0)) cleanup(); });
      document.body.replaceChildren();
    }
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
