/**
 * Pinpoint input mode over links in the markdown Viewer.
 *
 * Same rule as the HTML viewer (owner's ruling `html-link-click`): a plain
 * click on a followable link follows it through the link's own handler (the
 * path Select mode takes), Cmd/Ctrl-click pins it, and a link that goes
 * nowhere (`#`, `""`, no href) pins on a plain click as before.
 *
 * What regresses if this fails: a plain click on a link in Pinpoint pins it
 * instead of opening it (the old `preventDefault` on every link), so a
 * reviewer cannot open the documents the plan links to without switching to
 * Select; or a Cmd-click pins the link AND opens the linked document; or a
 * followable link shows a pin outline a click would not make.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, jest, test } from 'bun:test';
import React, { useRef, useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseMarkdownToBlocks } from '../utils/parser';
import { BlockRenderer } from '../components/BlockRenderer';
import { LINK_HOLD_PIN_MS, LINK_HOLD_SLOP_PX } from '../utils/followableLink';

const hasDom = typeof document !== 'undefined';
const mod = hasDom ? await import('./usePinpoint') : null;
const usePinpoint = mod?.usePinpoint as typeof import('./usePinpoint')['usePinpoint'];
const linkMod = hasDom ? await import('../utils/followableLink') : null;

const DOC = `See [External](https://example.com/page) and [Other](./other.md) and [Notes](#notes) and [**Bold**](./bold.md) and [Save](#) here.
`;

let pinned: string[] = [];
let linkedDocs: string[] = [];
let anchors: string[] = [];

/** `disarmOnPin`: a pin opens the composer, which disarms Pinpoint, as in the Viewer. */
function Harness({ disarmOnPin = false }: { disarmOnPin?: boolean }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [enabled, setEnabled] = useState(true);
  const blocks = parseMarkdownToBlocks(DOC);
  usePinpoint({
    containerRef,
    inputMethod: 'pinpoint',
    enabled,
    onSelectRange: (range) => {
      pinned.push(range.toString());
      if (disarmOnPin) setEnabled(false);
    },
    onCodeBlockClick: () => {},
  });
  return (
    <div ref={containerRef}>
      {blocks.map((block) => (
        <BlockRenderer
          key={block.id}
          block={block}
          onOpenLinkedDoc={(path) => { linkedDocs.push(path); }}
          onNavigateAnchor={(hash) => { anchors.push(hash); }}
        />
      ))}
    </div>
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  jest.useRealTimers();
  window.getSelection()?.removeAllRanges();
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  pinned = [];
  linkedDocs = [];
  anchors = [];
});

async function mount(props: { disarmOnPin?: boolean } = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness {...props} />));
  return host;
}

const linkNamed = (el: HTMLElement, label: string) =>
  Array.from(el.querySelectorAll<HTMLAnchorElement>('a')).find((a) => a.textContent?.includes(label))!;

async function click(node: Element, init: MouseEventInit = {}) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, ...init });
  // Keep an external link's default from opening a window under happy-dom;
  // the test reads whether the pinpoint handler prevented it first.
  let preventedBeforeDefault: boolean | null = null;
  const watch = (e: Event) => { preventedBeforeDefault = e.defaultPrevented; e.preventDefault(); };
  window.addEventListener('click', watch);
  await act(async () => { node.dispatchEvent(event); });
  window.removeEventListener('click', watch);
  return { event, preventedBeforeDefault };
}

async function move(node: Element, init: MouseEventInit = {}) {
  await act(async () => {
    node.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, ...init }));
  });
}

describe('usePinpoint link navigation', () => {
  test.skipIf(!hasDom)('armed pinpoint: a plain click on an external link follows it and does not pin', async () => {
    const el = await mount();
    const { preventedBeforeDefault } = await click(linkNamed(el, 'External'));
    expect(preventedBeforeDefault).toBe(false);
    expect(pinned).toEqual([]);
  });

  test.skipIf(!hasDom)('armed pinpoint: a plain click on a .md link opens it as a linked document', async () => {
    const el = await mount();
    await click(linkNamed(el, 'Other'));
    expect(linkedDocs).toEqual(['./other.md']);
    expect(pinned).toEqual([]);
  });

  test.skipIf(!hasDom)('armed pinpoint: a plain click on an in-page anchor navigates to it', async () => {
    const el = await mount();
    await click(linkNamed(el, 'Notes'));
    expect(anchors).toEqual(['#notes']);
    expect(pinned).toEqual([]);
  });

  test.skipIf(!hasDom)('armed pinpoint: a plain click on a child of a link follows the link', async () => {
    const el = await mount();
    const link = linkNamed(el, 'Bold');
    const child = link.querySelector('strong')!;
    expect(child).not.toBeNull();
    await click(child);
    expect(linkedDocs).toEqual(['./bold.md']);
    expect(pinned).toEqual([]);
  });

  for (const modifier of ['metaKey', 'ctrlKey'] as const) {
    test.skipIf(!hasDom)(`armed pinpoint: ${modifier} click pins the link only and does not follow it`, async () => {
      const el = await mount();
      const { event } = await click(linkNamed(el, 'Other'), { [modifier]: true });
      expect(event.defaultPrevented).toBe(true);
      expect(pinned).toEqual(['Other']);
      expect(linkedDocs).toEqual([]);
    });
  }

  test.skipIf(!hasDom)('armed pinpoint: a link that goes nowhere (href="#") pins on a plain click, as before', async () => {
    const el = await mount();
    const { event } = await click(linkNamed(el, 'Save'));
    expect(event.defaultPrevented).toBe(true);
    expect(pinned).toEqual(['Save']);
    expect(anchors).toEqual([]);
  });

  for (const [label, attrs] of [['href=""', { href: '' }], ['no href', {}]] as const) {
    test.skipIf(!hasDom)(`armed pinpoint: a link that goes nowhere (${label}) pins on a plain click, as before`, async () => {
      const el = await mount();
      const paragraph = el.querySelector('p')!;
      const link = document.createElement('a');
      for (const [name, value] of Object.entries(attrs)) link.setAttribute(name, value);
      link.textContent = 'Nowhere';
      paragraph.appendChild(link);
      const { event } = await click(link);
      expect(event.defaultPrevented).toBe(true);
      expect(pinned).toEqual(['Nowhere']);
    });
  }

  test.skipIf(!hasDom)('armed pinpoint: a followable link shows no hover until Cmd/Ctrl is held', async () => {
    const el = await mount();
    const link = linkNamed(el, 'Other');
    await move(link);
    expect(el.querySelector('[data-pinpoint-hover]')).toBeNull();
    await move(link, { ctrlKey: true });
    expect(link.hasAttribute('data-pinpoint-hover')).toBe(true);
  });

  test.skipIf(!hasDom)('armed pinpoint: pressing Control over a followable link shows its hover, releasing hides it', async () => {
    const el = await mount();
    const link = linkNamed(el, 'Other');
    await move(link);
    expect(el.querySelector('[data-pinpoint-hover]')).toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }));
    });
    expect(link.hasAttribute('data-pinpoint-hover')).toBe(true);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', ctrlKey: false }));
    });
    expect(el.querySelector('[data-pinpoint-hover]')).toBeNull();
  });

  test.skipIf(!hasDom)('armed pinpoint: the click that ends a drag over a link neither follows nor pins', async () => {
    const el = await mount();
    const link = linkNamed(el, 'Other');
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('p')!);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const { event } = await click(link);
    expect(event.defaultPrevented).toBe(true);
    expect(linkedDocs).toEqual([]);
    expect(pinned).toEqual([]);
  });
});

// Touch has no Cmd/Ctrl. What regresses if these fail: on a phone a link in a
// Markdown document can never be pinned for a comment, or a press-and-hold
// pins the link AND opens it, or a tap or a scroll that starts on a link pins
// it, or a mouse press starts a hold.
type TouchType = 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel';
const AT = { x: 5, y: 5 };

/** One finger's touch event at `point`, as a browser sends it (touches empty once lifted). */
function touch(node: Element, type: TouchType, point = AT): Event {
  const event = new Event(type, { bubbles: true, cancelable: true, composed: true });
  const list = [{ identifier: 0, clientX: point.x, clientY: point.y, target: node }];
  const lifted = type === 'touchend' || type === 'touchcancel';
  Object.defineProperty(event, 'touches', { value: lifted ? [] : list });
  Object.defineProperty(event, 'changedTouches', { value: list });
  node.dispatchEvent(event);
  return event;
}

async function touchAct(node: Element, type: TouchType, point = AT): Promise<Event> {
  const sent: { event?: Event } = {};
  await act(async () => { sent.event = touch(node, type, point); });
  return sent.event!;
}

const wait = async (ms: number) => {
  await act(async () => { jest.advanceTimersByTime(ms); });
};

describe('usePinpoint links on touch: tap opens, press-and-hold pins', () => {
  test.skipIf(!hasDom)('a tap on a link opens it and does not pin it', async () => {
    const el = await mount();
    jest.useFakeTimers();
    const link = linkNamed(el, 'Other');
    await touchAct(link, 'touchstart');
    await wait(100);
    const end = await touchAct(link, 'touchend');
    expect(end.defaultPrevented).toBe(false);
    await click(link);
    await wait(LINK_HOLD_PIN_MS * 2);
    expect(linkedDocs).toEqual(['./other.md']);
    expect(pinned).toEqual([]);
  });

  test.skipIf(!hasDom)('a press-and-hold on a link pins it and its release does not open it', async () => {
    const el = await mount();
    jest.useFakeTimers();
    const link = linkNamed(el, 'Other');
    await touchAct(link, 'touchstart');
    // While the finger is down the link's callout and text selection are off (theme.css).
    expect(link.hasAttribute('data-pinpoint-link-hold')).toBe(true);
    await wait(LINK_HOLD_PIN_MS - 50);
    expect(pinned).toEqual([]);
    await wait(50);
    expect(pinned).toEqual(['Other']);
    const end = await touchAct(link, 'touchend');
    expect(end.defaultPrevented).toBe(true);
    expect(link.hasAttribute('data-pinpoint-link-hold')).toBe(false);
    // A browser that still sends the release's click: swallowed, not opened, not pinned twice.
    const { event } = await click(link);
    expect(event.defaultPrevented).toBe(true);
    expect(pinned).toEqual(['Other']);
    expect(linkedDocs).toEqual([]);
    // The next tap is its own: it opens the link.
    await touchAct(link, 'touchstart');
    await touchAct(link, 'touchend');
    await click(link);
    expect(linkedDocs).toEqual(['./other.md']);
    expect(pinned).toEqual(['Other']);
  });

  test.skipIf(!hasDom)('the release of a hold does not open the link when the pin disarmed Pinpoint', async () => {
    const el = await mount({ disarmOnPin: true });
    jest.useFakeTimers();
    const link = linkNamed(el, 'Other');
    await touchAct(link, 'touchstart');
    await wait(LINK_HOLD_PIN_MS);
    expect(pinned).toEqual(['Other']);
    const end = await touchAct(link, 'touchend');
    expect(end.defaultPrevented).toBe(true);
    await click(link);
    expect(linkedDocs).toEqual([]);
  });

  test.skipIf(!hasDom)('a finger that moves (a scroll) cancels the hold', async () => {
    const el = await mount();
    jest.useFakeTimers();
    const link = linkNamed(el, 'Other');
    await touchAct(link, 'touchstart');
    await touchAct(link, 'touchmove', { x: AT.x, y: AT.y + LINK_HOLD_SLOP_PX + 20 });
    await wait(LINK_HOLD_PIN_MS * 2);
    expect(pinned).toEqual([]);
    expect(link.hasAttribute('data-pinpoint-link-hold')).toBe(false);
    const end = await touchAct(link, 'touchend');
    expect(end.defaultPrevented).toBe(false);
    expect(linkedDocs).toEqual([]);
  });

  test.skipIf(!hasDom)('Android\'s long-press contextmenu during a hold pins at once and shows no menu', async () => {
    const el = await mount();
    jest.useFakeTimers();
    const link = linkNamed(el, 'Other');
    await touchAct(link, 'touchstart');
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: AT.x, clientY: AT.y });
    await act(async () => { link.dispatchEvent(menu); });
    expect(menu.defaultPrevented).toBe(true);
    expect(pinned).toEqual(['Other']);
    await wait(LINK_HOLD_PIN_MS * 2);
    expect(pinned).toEqual(['Other']);
  });

  test.skipIf(!hasDom)('a mouse is unaffected: a long press does not pin, right-click keeps its menu, a click opens', async () => {
    const el = await mount();
    jest.useFakeTimers();
    const link = linkNamed(el, 'Other');
    await act(async () => {
      link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: AT.x, clientY: AT.y }));
    });
    await wait(LINK_HOLD_PIN_MS * 2);
    expect(pinned).toEqual([]);
    expect(link.hasAttribute('data-pinpoint-link-hold')).toBe(false);
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: AT.x, clientY: AT.y });
    await act(async () => { link.dispatchEvent(menu); });
    expect(menu.defaultPrevented).toBe(false);
    await click(link);
    expect(linkedDocs).toEqual(['./other.md']);
    expect(pinned).toEqual([]);
  });
});

describe('followableLinkOf', () => {
  test.skipIf(!hasDom)('returns the link around a node when it has a real destination', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = '<a id="go" href="./a.md"><strong>A</strong></a><a id="no" href="#">B</a><svg><a id="svg" xlink:href="#x"><text>C</text></a></svg>';
    const strong = wrap.querySelector('strong')!;
    expect(linkMod!.followableLinkOf(strong.firstChild)).toBe(wrap.querySelector('#go'));
    expect(linkMod!.followableLinkOf(wrap.querySelector('#no'))).toBeNull();
    expect(linkMod!.followableLinkOf(wrap.querySelector('text'))).toBe(wrap.querySelector('#svg'));
    expect(linkMod!.followableLinkOf(wrap)).toBeNull();
  });
});
