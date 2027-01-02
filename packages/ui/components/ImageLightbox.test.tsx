/**
 * The image lightbox is keyboard-modal. The failures this guards: Escape
 * reaching the raw-HTML surface's Esc ladder (which would also drop the page
 * to Interact) instead of only closing the lightbox, and Mod+Enter submitting
 * a review decision behind an open lightbox. Both app-level handlers listen on
 * the window in the bubble phase, which is what the probe listener stands in
 * for.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const lightboxModule = hasDom ? await import('./ImageLightbox') : null;

const cleanups: Array<() => void> = [];

afterEach(async () => {
  if (!hasDom) return;
  await act(async () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  document.body.replaceChildren();
});

async function mount(onClose: () => void) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const { ImageLightbox } = lightboxModule!;
  await act(async () => {
    root.render(<ImageLightbox src="/api/html-assets/t/x.png" alt="x.png" onClose={onClose} />);
  });
  cleanups.push(() => root.unmount());
  return host;
}

function behindTheLightbox() {
  const seen: string[] = [];
  const listener = (e: KeyboardEvent) => seen.push(e.key);
  window.addEventListener('keydown', listener);
  cleanups.push(() => window.removeEventListener('keydown', listener));
  return seen;
}

function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe.if(hasDom)('ImageLightbox', () => {
  test('Escape closes it and never reaches the page behind', async () => {
    let closed = 0;
    await mount(() => { closed += 1; });
    const seen = behindTheLightbox();
    await act(async () => { press('Escape'); });
    expect(closed).toBe(1);
    expect(seen).toEqual([]);
  });

  test('Mod+Enter is swallowed so no decision submits behind it', async () => {
    await mount(() => {});
    const seen = behindTheLightbox();
    const meta = press('Enter', { metaKey: true });
    const ctrl = press('Enter', { ctrlKey: true });
    expect(seen).toEqual([]);
    expect(meta.defaultPrevented).toBe(true);
    expect(ctrl.defaultPrevented).toBe(true);
  });

  test('takes focus when it opens, so keys typed after an iframe click reach it', async () => {
    const host = await mount(() => {});
    expectFocusOn(host.querySelector('[data-image-lightbox]'), 'the lightbox');
  });

  test('once closed, keys reach the page again', async () => {
    await mount(() => {});
    await act(async () => { for (const cleanup of cleanups.splice(0)) cleanup(); });
    const seen = behindTheLightbox();
    press('Escape');
    expect(seen).toEqual(['Escape']);
  });
});

const IMAGES = [
  { src: '/api/image?path=%2Fdocs%2Fa.png', alt: 'A', section: 'Options' },
  { src: '/api/image?path=%2Fdocs%2Fb.png', alt: 'B', section: 'Options' },
  { src: '/api/image?path=%2Fdocs%2Fm.png', alt: 'M', section: 'Mobile' },
];

async function mountStepping(src: string, onClose: () => void) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const { ImageLightbox } = lightboxModule!;
  await act(async () => {
    root.render(<ImageLightbox src={src} alt="" images={IMAGES} onClose={onClose} />);
  });
  cleanups.push(() => root.unmount());
  return host;
}

describe.if(hasDom)('ImageLightbox: the light version (plan review and annotate)', () => {
  const count = (host: HTMLElement) => host.querySelector('[data-lightbox-count]')!.textContent;

  test("the host's single keys off: [ and ] do nothing, the arrows still step", async () => {
    const { ImageLightbox } = lightboxModule!;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    cleanups.push(() => root.unmount());
    let on = false;
    await act(async () => root.render(<ImageLightbox src={IMAGES[1]!.src} alt="" images={IMAGES} onClose={() => {}} singleKeys={() => on} />));
    await act(async () => { press('['); });
    await act(async () => { press(']'); });
    expect(count(host)).toBe('2 of 3');
    await act(async () => { press('ArrowRight'); });
    expect(count(host)).toBe('3 of 3');
    on = true;
    await act(async () => { press('['); });
    expect(count(host)).toBe('2 of 3');
  });

  test('opens on the clicked image with its section; ← → step and stop at the ends with a note; keys never reach the page', async () => {
    const host = await mountStepping(IMAGES[1]!.src, () => {});
    const seen = behindTheLightbox();
    expect(count(host)).toBe('2 of 3');
    expect(host.querySelector('[data-lightbox-pill]')!.textContent).toContain('b.png');
    await act(async () => { press('ArrowRight'); });
    expect(count(host)).toBe('3 of 3');
    await act(async () => { press('ArrowRight'); });
    expect(count(host)).toBe('3 of 3');
    expect(host.querySelector('[data-lightbox-end-note]')!.textContent).toBe('This is the last one');
    await act(async () => { press('['); });
    expect(count(host)).toBe('2 of 3');
    expect(seen).toEqual([]);
    // No pen and no comment box.
    expect(host.querySelector('textarea')).toBeNull();
  });

  test('the pill opens the peek (rows by section); its keys move and Enter opens; Esc closes the peek, then the viewer', async () => {
    let closed = 0;
    const host = await mountStepping(IMAGES[0]!.src, () => { closed += 1; });
    const pill = host.querySelector<HTMLButtonElement>('[data-lightbox-pill]')!;
    await act(async () => pill.click());
    const grid = host.querySelector('[role="grid"]')!;
    expect(grid.querySelectorAll('[role="row"]')).toHaveLength(2);
    expect(grid.querySelector('[aria-selected="true"]')!.getAttribute('data-peek-item')).toBe('0');
    await act(async () => { press('ArrowDown'); });
    expect(count(host)).toBe('1 of 3');
    await act(async () => { press('Enter'); });
    expect(host.querySelector('[role="grid"]')).toBeNull();
    expect(count(host)).toBe('3 of 3');
    expectFocusOn(pill, 'the count pill');
    await act(async () => pill.click());
    await act(async () => { press('Escape'); });
    expect(host.querySelector('[role="grid"]')).toBeNull();
    expect(closed).toBe(0);
    await act(async () => { press('Escape'); });
    expect(closed).toBe(1);
  });

  test('a list that changes under it: the picture open stays, its count and the arrows follow the list', async () => {
    const [a, b, m] = IMAGES as [typeof IMAGES[0], typeof IMAGES[0], typeof IMAGES[0]];
    const c = { src: '/api/image?path=%2Fdocs%2Fc.png', alt: 'C', section: 'Options' };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanups.push(() => root.unmount());
    const { ImageLightbox } = lightboxModule!;
    const draw = (images: typeof IMAGES) => act(async () => root.render(<ImageLightbox src={b.src} alt="" images={images} onClose={() => {}} />));
    const shown = () => host.querySelector('[data-lightbox-image]')!;
    await draw([a, b, m]);
    const drawn = shown();
    await draw([c, a, b, m]);
    expect([shown().getAttribute('src'), count(host)]).toEqual([b.src, '3 of 4']);
    await draw([b, m]);
    expect([shown().getAttribute('src'), count(host)]).toEqual([b.src, '1 of 2']);
    await draw([m, a, b]);
    expect([shown().getAttribute('src'), count(host)]).toEqual([b.src, '3 of 3']);
    // The one open leaves: it stays, between the neighbours it had.
    await draw([m, a]);
    expect(shown().getAttribute('src')).toBe(b.src);
    expect(host.querySelector('[data-lightbox-count]')).toBeNull();
    await draw([c, m, a]);
    expect(shown()).toBe(drawn);
    await act(async () => { press('ArrowRight'); });
    expect(host.querySelector('[data-lightbox-end-note]')!.textContent).toBe('This is the last one');
    await act(async () => { press('ArrowLeft'); });
    expect([shown().getAttribute('src'), count(host)]).toEqual([a.src, '3 of 3']);
    await draw([]);
    expect(shown().getAttribute('src')).toBe(a.src);
  });

  test('collectDocumentImages reads the zoomable images in order under their headings', () => {
    const article = document.createElement('article');
    article.innerHTML = '<h2>Options</h2><img class="cursor-zoom-in" src="a.png" alt="A"><img src="icon.svg"><h2>Mobile</h2><p><img class="cursor-zoom-in" src="m.png" alt="M"></p><img class="cursor-zoom-in" src="a.png">';
    expect(lightboxModule!.collectDocumentImages(article)).toMatchObject([
      { src: 'a.png', alt: 'A', section: 'Options' },
      { src: 'm.png', alt: 'M', section: 'Mobile' },
    ]);
  });
});

// A touch screen's swipe (`swipe`, approval "inbox-image-swipe": the Inbox's decision mode passes it, with each
// picture named by its choice). The swipe's numbers are the Inbox phone viewer's (useSwipeStep).
describe.if(hasDom)('ImageLightbox: names and the swipe', () => {
  const NAMED = [
    { src: '/api/inbox/messages/m/image?src=a', alt: 'Option A', name: 'A · Gmail-style ⋯' },
    { src: '/api/inbox/messages/m/image?src=b', alt: 'Option B', name: 'B · Quiet hover menu' },
  ];
  async function mountNamed(onClose: () => void, swipe = true, images: { src: string; alt: string; name: string }[] = NAMED) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const { ImageLightbox } = lightboxModule!;
    await act(async () => {
      root.render(<ImageLightbox src={images[0]!.src} alt={images[0]!.alt} images={images} onClose={onClose} swipe={swipe} />);
    });
    cleanups.push(() => root.unmount());
    // The area the swipe is heard on: the framed viewer's image area, or the one-image overlay.
    const area = host.querySelector<HTMLElement>('[data-lightbox-swipe]') ?? host.querySelector<HTMLElement>('[data-image-lightbox]')!;
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 600, right: 390, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    return { host, area };
  }
  const fire = (target: EventTarget, type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true, composed: true });
    const point = [{ identifier: 1, clientX: x, clientY: y, target }];
    Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : point });
    Object.defineProperty(event, 'changedTouches', { value: point });
    target.dispatchEvent(event);
  };
  const wait = (ms: number) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  async function finger(area: HTMLElement, dx: number, dy: number, { lift = true, rest = 260 } = {}) {
    const target = area.querySelector('[data-lightbox-stage]') ?? area;
    await act(async () => {
      fire(target, 'touchstart', 200, 300);
      for (let i = 1; i <= 6; i++) fire(target, 'touchmove', 200 + (dx * i) / 6, 300 + (dy * i) / 6);
      if (lift) fire(target, 'touchend', 200 + dx, 300 + dy);
    });
    if (lift) await wait(rest);
  }

  test('each picture is called by its name, not the last segment of its URL', async () => {
    const { host } = await mountNamed(() => {});
    const dialog = host.querySelector('[data-image-lightbox]')!;
    expect(dialog.getAttribute('aria-label')).toBe('A · Gmail-style ⋯, image 1 of 2');
    expect(host.querySelector('[data-lightbox-pill]')!.textContent).toContain('A · Gmail-style ⋯');
    expect(lightboxModule!.lightboxImageName({ src: '/x/image?src=a', alt: 'Option A' })).toBe('image');
  });

  test('a host that serves pictures at content-hashed addresses: the file name as written wins, else the alt text, never the hash', () => {
    const { lightboxImageName } = lightboxModule!;
    const HASH = '3f9c0a1b2c3d4e5f60718293a4b5c6d7';
    // The written file name wins over a hashed loaded segment.
    expect(lightboxImageName({ src: `/files/shot@${HASH}`, alt: 'Shot', writtenSrc: 'shots/shot.png' })).toBe('shot.png');
    expect(lightboxImageName({ src: `/files/${HASH}.png`, alt: 'Shot', writtenSrc: 'https://cdn.test/p/a%20b.png?v=2' })).toBe('a b.png');
    // No written src: a hashed segment falls to the alt text ...
    expect(lightboxImageName({ src: `/files/shot@${HASH}`, alt: 'Shot' })).toBe('Shot');
    expect(lightboxImageName({ src: `/files/${HASH}.webp`, alt: 'Shot' })).toBe('Shot');
    // ... and is still shown when there is no alt text to prefer.
    expect(lightboxImageName({ src: `/files/${HASH}`, alt: '' })).toBe(HASH);
    // A data: or blob: written src, or one that names no file, is ignored.
    expect(lightboxImageName({ src: `/files/shot@${HASH}`, alt: 'Shot', writtenSrc: 'data:image/png;base64,iVBORw0KGgo=' })).toBe('Shot');
    expect(lightboxImageName({ src: `/files/shot@${HASH}`, alt: 'Shot', writtenSrc: 'blob:http://localhost/1234' })).toBe('Shot');
    expect(lightboxImageName({ src: '/api/image?path=/abs/a.png', alt: 'A', writtenSrc: 'https://host.test/' })).toBe('a.png');
    // A host's own name still wins over everything.
    expect(lightboxImageName({ src: `/files/shot@${HASH}`, alt: 'Shot', writtenSrc: 'shots/shot.png', name: 'B · Quiet' })).toBe('B · Quiet');
  });

  test('ordinary pictures keep the names they had: a local path, a remote URL, a long run of digits', () => {
    const { lightboxImageName } = lightboxModule!;
    expect(lightboxImageName({ src: '/api/image?path=/abs/shots/a.png', alt: 'x' })).toBe('a.png');
    expect(lightboxImageName({ src: '/api/image?path=/abs/shots/a.png', alt: 'x', writtenSrc: 'shots/a.png' })).toBe('a.png');
    expect(lightboxImageName({ src: 'https://host.test/p/a.png', alt: 'x' })).toBe('a.png');
    expect(lightboxImageName({ src: 'https://host.test/p/a.png', alt: 'x', writtenSrc: 'https://host.test/p/a.png' })).toBe('a.png');
    expect(lightboxImageName({ src: '/api/image?path=/abs/20261130123456789.png', alt: 'x' })).toBe('20261130123456789.png');
    expect(lightboxImageName({ src: 'data:image/png;base64,iVBORw0KGgo=', alt: '' })).toBe('Image');
  });

  test('the header and the peek call a hashed picture by its written file name', async () => {
    const HASH = '3f9c0a1b2c3d4e5f60718293a4b5c6d7';
    const images = [
      { src: `/files/one@${HASH}`, alt: 'First', writtenSrc: 'shots/one.png' },
      { src: `/files/two@${HASH}`, alt: 'Second', writtenSrc: 'shots/two.png' },
    ];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const { ImageLightbox } = lightboxModule!;
    await act(async () => {
      root.render(<ImageLightbox src={images[0]!.src} alt={images[0]!.alt} images={images} onClose={() => {}} />);
    });
    cleanups.push(() => root.unmount());
    expect(host.querySelector('[data-image-lightbox]')!.getAttribute('aria-label')).toBe('one.png, image 1 of 2');
    expect(host.querySelector('[data-lightbox-pill]')!.textContent).toContain('one.png');
    expect(host.textContent).not.toContain(HASH);
  });

  test('`at` opens the place asked for when two pictures share a URL (one picture shown for two choices); absent, the first', async () => {
    const shared = [
      { src: '/api/inbox/attachments/att_strip/image', alt: 'Strip', name: 'A · Strip left' },
      { src: '/api/inbox/attachments/att_strip/image', alt: 'Strip', name: 'B · Strip right' },
      { src: '/api/inbox/attachments/att_bar/image', alt: 'Bar', name: 'C · Bar' },
    ];
    const { ImageLightbox } = lightboxModule!;
    const open = async (at?: number) => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => {
        root.render(<ImageLightbox src={shared[1]!.src} alt="Strip" images={shared} at={at} onClose={() => {}} />);
      });
      cleanups.push(() => root.unmount());
      return host.querySelector('[data-image-lightbox]')!.getAttribute('aria-label');
    };
    expect(await open(1)).toBe('B · Strip right, image 2 of 3');
    expect(await open()).toBe('A · Strip left, image 1 of 3');
    // A place that is not that picture is not taken at its word.
    expect(await open(2)).toBe('A · Strip left, image 1 of 3');
  });

  test('a finger steps to the next picture and stops at the last; a drag down at Fit closes', async () => {
    let closed = 0;
    const { host, area } = await mountNamed(() => closed++);
    const count = () => host.querySelector('[data-lightbox-count]')!.textContent;
    await finger(area, -200, 0);
    expect(count()).toBe('2 of 2');
    expect(host.querySelector('[data-image-lightbox]')!.getAttribute('aria-label')).toBe('B · Quiet hover menu, image 2 of 2');
    await finger(area, -200, 0);
    expect(count()).toBe('2 of 2');
    expect(host.querySelector('[data-lightbox-end-note]')!.textContent).toBe('This is the last one');
    await finger(area, 0, 220);
    expect(closed).toBe(1);
  });

  test('only the picture follows the finger: the image area (and the region strip over it) stays put', async () => {
    const { host, area } = await mountNamed(() => {});
    await finger(area, -120, 0, { lift: false });
    expect(host.querySelector<HTMLElement>('[data-lightbox-track]')!.style.transform).toBe('translateX(-120px)');
    expect(area.style.transform).toBe('');
    await act(async () => fire(area.querySelector('[data-lightbox-stage]')!, 'touchend', 80, 300));
    await wait(300);
    expect(host.querySelector<HTMLElement>('[data-lightbox-track]')!.style.transform).toBe('');
  });

  test('a second flick while the first is still sliding is not lost: two quick flicks step twice', async () => {
    const THREE = [...NAMED, { src: '/api/inbox/messages/m/image?src=c', alt: 'Option C', name: 'C · Header menu only' }];
    const { host, area } = await mountNamed(() => {}, true, THREE);
    const count = () => host.querySelector('[data-lightbox-count]')!.textContent;
    const flick = async () => {
      const target = area.querySelector('[data-lightbox-stage]')!;
      await act(async () => fire(target, 'touchstart', 200, 300));
      await act(async () => {
        fire(target, 'touchmove', 170, 300);
        fire(target, 'touchmove', 140, 300);
        fire(target, 'touchend', 140, 300);
      });
    };
    await flick();
    // Still sliding: nothing stepped yet.
    expect(count()).toBe('1 of 3');
    await flick();
    expect(count()).toBe('2 of 3');
    await wait(260);
    expect(count()).toBe('3 of 3');
  });

  test('one picture alone: a drag down still closes; a sideways drag is the picture\'s own', async () => {
    let closed = 0;
    const { host, area } = await mountNamed(() => closed++, true, [NAMED[0]!]);
    await finger(area, -200, 0, { lift: false });
    expect(host.querySelector<HTMLElement>('[data-lightbox-track]')!.style.transform).toBe('');
    await act(async () => fire(area.querySelector('[data-lightbox-stage]')!, 'touchend', 0, 300));
    await finger(area, 0, 220);
    expect(closed).toBe(1);
  });

  test('without `swipe` a finger does nothing (plan review and annotate keep their viewer)', async () => {
    let closed = 0;
    const { host, area } = await mountNamed(() => closed++, false);
    await finger(area, -200, 0);
    await finger(area, 0, 220);
    expect(host.querySelector('[data-lightbox-count]')!.textContent).toBe('1 of 2');
    expect(closed).toBe(0);
  });
});

// Zoom (#2067). happy-dom lays nothing out, so the stage's box and the image's
// own size are given here; tests/e2e/inbox-image-viewer.spec.ts measures the
// real thing in Chromium.
const STAGE = { left: 0, top: 0, width: 1000, height: 600 };

/** Give the stage a box and the image a natural size (2000 × 1000), then load it. Fit is then 50%. */
async function loadImage(host: HTMLElement, width = 2000, height = 1000) {
  const stage = host.querySelector<HTMLElement>('[data-lightbox-stage]')!;
  stage.getBoundingClientRect = () =>
    ({ ...STAGE, right: STAGE.left + STAGE.width, bottom: STAGE.top + STAGE.height, x: STAGE.left, y: STAGE.top, toJSON() {} }) as DOMRect;
  const img = stage.querySelector<HTMLImageElement>('[data-lightbox-image]')!;
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: width });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: height });
  await act(async () => { img.dispatchEvent(new Event('load')); });
  return { stage, img };
}

function view(img: HTMLElement) {
  const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(img.style.transform);
  if (!m) throw new Error(`no transform: ${img.style.transform}`);
  return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]) };
}

/** happy-dom's WheelEvent drops some of its init (the pointer, Shift), so they are set on the event. */
function wheelEvent(deltaY: number, init: WheelEventInit = {}) {
  const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, 'clientX', { value: init.clientX ?? 500 });
  Object.defineProperty(event, 'clientY', { value: init.clientY ?? 300 });
  for (const key of ['shiftKey', 'ctrlKey', 'metaKey'] as const) Object.defineProperty(event, key, { value: !!init[key] });
  return event;
}

async function wheel(stage: HTMLElement, deltaY: number, init: WheelEventInit = {}) {
  await act(async () => {
    stage.dispatchEvent(wheelEvent(deltaY, init));
  });
}

async function pointer(stage: HTMLElement, type: string, id: number, x: number, y: number, pointerType = 'mouse') {
  await act(async () => {
    stage.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, button: 0, pointerType, bubbles: true, cancelable: true }));
  });
}

describe.if(hasDom)('ImageLightbox: zoom (#2067)', () => {
  // A screen reader hears "Zoom 50%"; the number is what is drawn.
  const zoomText = (host: HTMLElement) => host.querySelector('[data-lightbox-zoom]')?.textContent?.replace(/^Zoom /, '') ?? null;
  const more = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('[data-lightbox-more] > button')!;
  /** The ⋯ menu's Actual size / Fit: what it says, then pressed. */
  const pressFit = async (host: HTMLElement) => {
    await act(async () => more(host).click());
    const row = host.querySelector<HTMLButtonElement>('[data-lightbox-fit]')!;
    const says = row.textContent;
    await act(async () => row.click());
    return says;
  };

  test('opens at Fit; Ctrl/⌘ + wheel (and a pinch) zooms about the pointer, and the header says how far', async () => {
    const host = await mountStepping(IMAGES[0]!.src, () => {});
    const { stage, img } = await loadImage(host);
    expect(view(img)).toEqual({ x: 60, y: 96, scale: 0.44 });
    expect(zoomText(host)).toBeNull();
    // The pixel under the pointer (500, 300) stays under it.
    const before = view(img);
    const imageX = (500 - before.x) / before.scale;
    await wheel(stage, -100, { ctrlKey: true });
    const after = view(img);
    expect(after.scale).toBeGreaterThan(0.5);
    expect(after.x + imageX * after.scale).toBeCloseTo(500, 5);
    expect(stage.getAttribute('data-lightbox-stage')).toBe('zoom');
    expect(zoomText(host)).toBe(`${Math.round(after.scale * 100)}%`);
    // ⌘ + wheel zooms too, and the event never reaches the browser's page zoom.
    const event = wheelEvent(-100, { metaKey: true });
    await act(async () => { stage.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(view(img).scale).toBeGreaterThan(after.scale);
  });

  test('zoom stops at Fit and at 800%', async () => {
    const host = await mountStepping(IMAGES[0]!.src, () => {});
    const { stage, img } = await loadImage(host);
    for (let i = 0; i < 10; i += 1) await wheel(stage, 100, { ctrlKey: true });
    expect(view(img).scale).toBe(0.44);
    expect(stage.getAttribute('data-lightbox-stage')).toBe('fit');
    for (let i = 0; i < 40; i += 1) await wheel(stage, -100, { ctrlKey: true });
    expect(view(img).scale).toBe(8);
    expect(zoomText(host)).toBe('800%');
  });

  test('a plain wheel zooms an image that fits, and scrolls one larger than the stage', async () => {
    const host = await mountStepping(IMAGES[0]!.src, () => {});
    const { stage, img } = await loadImage(host);
    await wheel(stage, -100);
    expect(view(img).scale).toBeGreaterThan(0.44);

    const other = await mountStepping(IMAGES[1]!.src, () => {});
    const loaded = await loadImage(other);
    await pressFit(other);
    expect(view(loaded.img)).toEqual({ x: 0, y: 72, scale: 1 });
    await wheel(loaded.stage, 100);
    expect(view(loaded.img)).toEqual({ x: 0, y: -28, scale: 1 });
    // Shift turns it sideways; the image never leaves the stage.
    await wheel(loaded.stage, 5000, { shiftKey: true });
    expect(view(loaded.img)).toEqual({ x: -1000, y: -28, scale: 1 });
    // With Ctrl it zooms even there.
    await wheel(loaded.stage, -100, { ctrlKey: true });
    expect(view(loaded.img).scale).toBeGreaterThan(1);
  });

  test('Fit and Actual size reset the zoom; drag pans; stepping to another image starts at Fit', async () => {
    const host = await mountStepping(IMAGES[0]!.src, () => {});
    const { stage, img } = await loadImage(host);
    await pressFit(host);
    // Actual size: its own pixels, read from the top-left where it is larger than the stage.
    expect(view(img)).toEqual({ x: 0, y: 72, scale: 1 });
    expect(stage.getAttribute('data-lightbox-stage')).toBe('actual');
    await pointer(stage, 'pointerdown', 1, 500, 300);
    await pointer(stage, 'pointermove', 1, 400, 250);
    await pointer(stage, 'pointerup', 1, 400, 250);
    expect(view(img)).toEqual({ x: -100, y: 22, scale: 1 });
    await pressFit(host);
    expect(view(img)).toEqual({ x: 60, y: 96, scale: 0.44 });
    await wheel(stage, -100, { ctrlKey: true });
    expect(view(img).scale).toBeGreaterThan(0.5);
    await act(async () => { press('ArrowRight'); });
    const next = await loadImage(host);
    expect(next.img).not.toBe(img);
    expect(view(next.img).scale).toBe(0.44);
    expect(next.stage.getAttribute('data-lightbox-stage')).toBe('fit');
    expect(await pressFit(host)).toBe('Actual size');
    expect(await pressFit(host)).toBe('Fit');
  });

  test('a double click toggles Fit and twice Fit at the point; two fingers pinch', async () => {
    const host = await mountStepping(IMAGES[0]!.src, () => {});
    const { stage, img } = await loadImage(host);
    for (let i = 0; i < 2; i += 1) {
      await pointer(stage, 'pointerdown', 1, 500, 300);
      await pointer(stage, 'pointerup', 1, 500, 300);
    }
    expect(view(img).scale).toBeCloseTo(0.88, 5);
    for (let i = 0; i < 2; i += 1) {
      await pointer(stage, 'pointerdown', 1, 500, 300);
      await pointer(stage, 'pointerup', 1, 500, 300);
    }
    expect(view(img).scale).toBe(0.44);
    // Two fingers 200 px apart spread to 400 px: twice the scale.
    await pointer(stage, 'pointerdown', 1, 400, 300, 'touch');
    await pointer(stage, 'pointerdown', 2, 600, 300, 'touch');
    await pointer(stage, 'pointermove', 1, 300, 300, 'touch');
    await pointer(stage, 'pointermove', 2, 700, 300, 'touch');
    await pointer(stage, 'pointerup', 1, 300, 300, 'touch');
    await pointer(stage, 'pointerup', 2, 700, 300, 'touch');
    expect(view(img).scale).toBeCloseTo(0.88, 5);
  });

  test('the single image overlay zooms too; a tap beside the image closes it from the click after it, on the image it does not', async () => {
    let closed = 0;
    const host = await mount(() => { closed += 1; });
    const { stage, img } = await loadImage(host, 400, 300);
    // Fit never enlarges a small image.
    expect(view(img).scale).toBe(1);
    await pointer(stage, 'pointerdown', 1, 500, 300);
    await pointer(stage, 'pointerup', 1, 500, 300);
    await act(async () => { img.click(); });
    expect(closed).toBe(0);
    await wheel(stage, -100, { ctrlKey: true });
    expect(view(img).scale).toBeGreaterThan(1);
    // The pointerup alone does not close: the overlay must still be there for
    // the click a touch synthesizes, or that click lands on the page beneath.
    await pointer(stage, 'pointerdown', 2, 5, 5);
    await pointer(stage, 'pointerup', 2, 5, 5);
    expect(closed).toBe(0);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => { stage.dispatchEvent(click); });
    expect(closed).toBe(1);
    expect(click.defaultPrevented).toBe(true);
  });

  test('a drag that starts beside the image, a cancelled press, or a click with no tap before it never closes', async () => {
    let closed = 0;
    const host = await mount(() => { closed += 1; });
    const { stage } = await loadImage(host, 400, 300);
    await pointer(stage, 'pointerdown', 1, 5, 5);
    await pointer(stage, 'pointermove', 1, 60, 40);
    await pointer(stage, 'pointerup', 1, 60, 40);
    await act(async () => { stage.click(); });
    await pointer(stage, 'pointerdown', 2, 5, 5, 'touch');
    await pointer(stage, 'pointercancel', 2, 5, 5, 'touch');
    await act(async () => { stage.click(); });
    expect(closed).toBe(0);
  });

  test('the focused stage scrolls with the browser\'s scroll keys; ← → still step; nothing reaches the page', async () => {
    const host = await mountStepping(IMAGES[0]!.src, () => {});
    const { stage, img } = await loadImage(host, 2000, 4000);
    expect(stage.tabIndex).toBe(0);
    expect(stage.getAttribute('aria-label')).toBe('Image: a.png');
    await pressFit(host);
    // Focus on the overlay (not the stage): ↓ does not pan.
    host.querySelector<HTMLElement>('[data-image-lightbox]')!.focus();
    await act(async () => { press('ArrowDown'); });
    expect(view(img)).toEqual({ x: 0, y: 72, scale: 1 });
    stage.focus();
    const seen = behindTheLightbox();
    let down!: KeyboardEvent;
    await act(async () => { down = press('ArrowDown'); });
    expect(down.defaultPrevented).toBe(true);
    expect(view(img)).toEqual({ x: 0, y: 32, scale: 1 });
    await act(async () => { press('PageDown'); });
    expect(view(img).y).toBe(32 - 488 * 0.875);
    await act(async () => { press(' ', { shiftKey: true }); });
    expect(view(img).y).toBe(32);
    await act(async () => { press('End'); });
    expect(view(img).y).toBe(72 + 488 - 4000);
    await act(async () => { press('Home'); });
    expect(view(img).y).toBe(72);
    await act(async () => { press(' '); });
    expect(view(img).y).toBe(72 - 488 * 0.875);
    expect(seen).toEqual([]);
    // ← → are still stepping, and focus stays on the new image's stage.
    await act(async () => { press('ArrowRight'); });
    expect(host.querySelector('[data-lightbox-count]')!.textContent).toBe('2 of 3');
    const next = host.querySelector<HTMLElement>('[data-lightbox-stage]')!;
    expect(next).not.toBe(stage);
    expectFocusOn(next, "the new image's stage");
    await act(async () => { press(']'); });
    expect(host.querySelector('[data-lightbox-count]')!.textContent).toBe('3 of 3');
  });

  test('the single overlay\'s focused stage takes ← → as sideways scrolling', async () => {
    const host = await mount(() => {});
    const { stage, img } = await loadImage(host, 3000, 300);
    await wheel(stage, -100, { ctrlKey: true });
    const before = view(img);
    stage.focus();
    await act(async () => { press('ArrowRight'); });
    expect(view(img).x).toBeCloseTo(before.x - 40, 5);
  });

  test('Safari\'s gesture events (a trackpad pinch) zoom the image and never the page', async () => {
    const host = await mountStepping(IMAGES[0]!.src, () => {});
    const { stage, img } = await loadImage(host);
    const gesture = (type: string, scale: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { scale, clientX: 500, clientY: 300 });
      return event;
    };
    const start = gesture('gesturestart', 1);
    await act(async () => { stage.dispatchEvent(start); });
    const change = gesture('gesturechange', 2);
    await act(async () => { stage.dispatchEvent(change); });
    await act(async () => { stage.dispatchEvent(gesture('gestureend', 2)); });
    expect(start.defaultPrevented).toBe(true);
    expect(change.defaultPrevented).toBe(true);
    expect(view(img).scale).toBeCloseTo(0.88, 5);
    // Over the header, too, the page does not zoom.
    const header = host.querySelector('[data-lightbox-count]')!;
    const overHeader = gesture('gesturechange', 3);
    await act(async () => { header.dispatchEvent(overHeader); });
    expect(overHeader.defaultPrevented).toBe(true);
    expect(view(img).scale).toBeCloseTo(0.88, 5);
  });

  test('Ctrl + wheel over the header or the buttons never zooms the page; a plain wheel there is left alone', async () => {
    const host = await mountStepping(IMAGES[0]!.src, () => {});
    await loadImage(host);
    const next = host.querySelector('[data-lightbox-next]')!;
    const ctrl = wheelEvent(-100, { ctrlKey: true });
    await act(async () => { next.dispatchEvent(ctrl); });
    expect(ctrl.defaultPrevented).toBe(true);
    const plain = wheelEvent(-100);
    await act(async () => { next.dispatchEvent(plain); });
    expect(plain.defaultPrevented).toBe(false);
  });

  test('stepping to an image with the same src still starts at Fit and shows its scale', async () => {
    const same = [IMAGES[0]!, { ...IMAGES[0]!, section: 'Again' }];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const { ImageLightbox } = lightboxModule!;
    await act(async () => { root.render(<ImageLightbox src={same[0]!.src} alt="" images={same} onClose={() => {}} />); });
    cleanups.push(() => root.unmount());
    const first = await loadImage(host);
    await wheel(first.stage, -100, { ctrlKey: true });
    await act(async () => { press('ArrowRight'); });
    expect(host.querySelector('[data-lightbox-count]')!.textContent).toBe('2 of 2');
    expect(zoomText(host)).toBeNull();
    const second = await loadImage(host);
    expect(view(second.img).scale).toBe(0.44);
    expect(second.stage.getAttribute('data-lightbox-stage')).toBe('fit');
  });
});

// Inbox's Markdown-only mode never mixes a question picture into the document's stepping sequence.
test.skipIf(!hasDom)('document-only collection excludes question card pictures but preserves the existing collector', () => {
  const article = document.createElement('article');
  article.innerHTML = `<img class="cursor-zoom-in" data-image-src="one.png" src="one.png"><div data-question-key="q1"><img data-question-picture data-zoomable data-image-src="choice.png" src="choice.png"><img class="cursor-zoom-in" data-image-src="inside.png" src="inside.png"></div><img class="cursor-zoom-in" data-image-src="two.png" src="two.png">`;
  article.insertAdjacentHTML('beforeend', '<h2>Again</h2><img class="cursor-zoom-in" data-image-src="one.png" src="one.png">');
  const occurrences = lightboxModule!.collectDocumentImages(article, true);
  expect(occurrences.map(i => i.src)).toEqual(['one.png', 'two.png', 'one.png']);
  expect(occurrences[2]?.section).toBe('Again');
  document.body.append(article);
  try { expect(occurrences[2]?.from?.()).toBe(article.lastElementChild); } finally { article.remove(); }
  expect(lightboxModule!.collectDocumentImages(article).map(i => i.src)).toEqual(['one.png', 'choice.png', 'inside.png', 'two.png']);
});
