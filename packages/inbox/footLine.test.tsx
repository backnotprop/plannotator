/**
 * The thread's bottom bar, B1 (approval "inbox-reaction-tray", addendum 2026-11-07): its line shows only while
 * thread text scrolls under it. The thread all fits, or is scrolled to its end: no line. Scrolled anywhere above
 * the end, or grown past the view with no scroll (a message arrives, the reply box opens): the line. Also the
 * window's stylesheet: no line and no shadow without `data-under`, both with it, and what is open (the open
 * questions, the checklist) right after the actions, never pushed to the bar's far end.
 *
 * What regresses: a line drawn over nothing at the end of a thread, a line missing while text runs under the
 * bar, a line that never comes back after the thread grows, and the open things pushed away from Reply to the
 * bar's far end (the owner, 2026-11-08: "I want them next to the button").
 *
 * happy-dom has no layout: the thread's body gets its scroll sizes from the test, and a stand-in
 * ResizeObserver reports a size change when the test says so.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { textUnderFoot } from './footLine';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

describe('what counts as text under the bar', () => {
  test('below the view by more than a pixel; at the end, a fraction short of it, or all fitting, nothing', () => {
    expect(textUnderFoot({ scrollHeight: 600, clientHeight: 600, scrollTop: 0 })).toBe(false);
    expect(textUnderFoot({ scrollHeight: 3000, clientHeight: 600, scrollTop: 0 })).toBe(true);
    expect(textUnderFoot({ scrollHeight: 3000, clientHeight: 600, scrollTop: 1200 })).toBe(true);
    expect(textUnderFoot({ scrollHeight: 3000, clientHeight: 600, scrollTop: 2400 })).toBe(false);
    // A zoomed page stops a fraction short of the end.
    expect(textUnderFoot({ scrollHeight: 3000, clientHeight: 600, scrollTop: 2399.5 })).toBe(false);
    expect(textUnderFoot({ scrollHeight: 3000, clientHeight: 600, scrollTop: 2390 })).toBe(true);
    // With 54 px of blank end below the last words: under the bar only once more than that is below the view.
    expect(textUnderFoot({ scrollHeight: 3000, clientHeight: 600, scrollTop: 2370 }, 54)).toBe(false);
    expect(textUnderFoot({ scrollHeight: 3000, clientHeight: 600, scrollTop: 2346 }, 54)).toBe(false);
    expect(textUnderFoot({ scrollHeight: 3000, clientHeight: 600, scrollTop: 2340 }, 54)).toBe(true);
  });
});

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-11-07T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const ROOT = 'msg_A1';

function message(id: string, seq: number, body: string): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: ROOT,
    reply_to: id === ROOT ? null : ROOT,
    author: AGENT,
    subject: id === ROOT ? 'Migration dry run' : null,
    body,
    created_at: `2026-11-07T10:${String(10 + seq).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    seq,
  };
}

const threadOf = (...messages: InboxMessageWire[]): InboxThread => ({
  thread_id: ROOT,
  project: PROJECT,
  subject: 'Migration dry run',
  thread_name: null,
  resolved_at: null,
  messages,
});

/** The thread body's scroll sizes, as the test sets them. */
const view = { scrollHeight: 600, clientHeight: 600, scrollTop: 0 };
/** Each stand-in ResizeObserver and what it observes: a size change reaches only the observers of that element. */
const observers: { fire: () => void; observed: Set<Element> }[] = [];
const restore: (() => void)[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

/** On the thread's body only: every other element keeps happy-dom's own value. */
function stubOnBody(key: 'scrollHeight' | 'clientHeight' | 'scrollTop') {
  const saved = Object.getOwnPropertyDescriptor(Element.prototype, key) ?? Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
  const target = HTMLElement.prototype;
  const own = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList?.contains('ib-pbody')) return view[key];
      return saved?.get ? saved.get.call(this) : 0;
    },
    set(this: HTMLElement, value: number) {
      if (this.classList?.contains('ib-pbody')) {
        if (key === 'scrollTop') view.scrollTop = value;
        return;
      }
      saved?.set?.call(this, value);
    },
  });
  restore.push(() => (own ? Object.defineProperty(target, key, own) : delete (target as unknown as Record<string, unknown>)[key]));
}

beforeEach(() => {
  if (!hasDom) return;
  Object.assign(view, { scrollHeight: 600, clientHeight: 600, scrollTop: 0 });
  observers.length = 0;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
  for (const key of ['scrollHeight', 'clientHeight', 'scrollTop'] as const) stubOnBody(key);
  const savedRO = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: class {
      live = true;
      observed = new Set<Element>();
      constructor(callback: () => void) {
        observers.push({ fire: () => this.live && callback(), observed: this.observed });
      }
      observe(el: Element) {
        this.observed.add(el);
      }
      unobserve(el: Element) {
        this.observed.delete(el);
      }
      disconnect() {
        this.live = false;
        this.observed.clear();
      }
    },
  });
  restore.push(() => (savedRO ? Object.defineProperty(globalThis, 'ResizeObserver', savedRO) : delete (globalThis as Record<string, unknown>).ResizeObserver));
});

afterEach(() => {
  if (!hasDom) return;
  try {
    act(() => root?.unmount());
    host?.remove();
  } finally {
    root = null;
    host = null;
    globalThis.fetch = savedFetch;
    for (const undo of restore.splice(0).reverse()) undo();
  }
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(thread: InboxThread) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <ThreadPane
        thread={thread}
        onAck={() => {}}
        sent={null}
        lookSeq={9}
        onQuestions={() => {}}
        onChanged={async () => {}}
        onClose={() => {}}
        file={null}
        onOpenFile={() => {}}
        onOpenGuide={() => {}}
      />,
    );
  });
  await settle();
  return host;
}

const foot = () => document.querySelector<HTMLElement>('.ib-pfoot')!;
const lineShown = () => foot().hasAttribute('data-under');
const body = () => document.querySelector<HTMLElement>('.ib-pbody')!;

function scrollTo(top: number) {
  view.scrollTop = top;
  act(() => void body().dispatchEvent(new Event('scroll')));
}

/** `el` changed size (no scroll): the observers watching it hear of it, and no other. */
function resized(el: Element) {
  act(() => observers.filter((o) => o.observed.has(el)).forEach((o) => o.fire()));
}
/** What a message landing grows: the body's own box keeps its size, only its content (a child) gets taller. */
const content = () => body().lastElementChild!;

/**
 * A stand-in layout for the thread's body and its last message: the body's view 100 px from the window's
 * top, and the last message's words ending at `wordsEnd` (from the top of the thread's scrolled content),
 * its box 36 px lower (its own space under its last line). Every other element keeps happy-dom's (none).
 */
function withLayout(wordsEnd: number) {
  const saved = Element.prototype.getBoundingClientRect;
  const box = (top: number, height: number) => ({ x: 0, y: top, left: 0, right: 800, top, bottom: top + height, width: 800, height, toJSON() {} }) as DOMRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList.contains('ib-pbody')) return box(100, view.clientHeight);
    const articles = document.querySelectorAll('.ib-pbody > [data-message-article]');
    const last = articles[articles.length - 1];
    const end = 100 + wordsEnd - view.scrollTop;
    if (last && this === last) return box(end - 80, 80 + 36);
    if (last && this.parentElement === last && this.classList.contains('ib-msg')) return box(end - 40, 40);
    return saved.call(this);
  };
  restore.push(() => void (Element.prototype.getBoundingClientRect = saved));
}

describe.skipIf(!hasDom)('the bar in the thread pane', () => {
  test('a short thread that all fits: no line', async () => {
    await render(threadOf(message(ROOT, 1, 'The dry run passed.')));
    expect(foot().querySelector('[data-reply-button]')).not.toBeNull();
    expect(lineShown()).toBe(false);
  });

  test('a long thread: the line while text is under the bar (the top, mid way), none at the end, back on the way up', async () => {
    Object.assign(view, { scrollHeight: 3000, clientHeight: 600, scrollTop: 0 });
    await render(threadOf(message(ROOT, 1, 'The full log.'), message('msg_A2', 2, 'Step 1 of 40.')));
    expect(lineShown()).toBe(true);
    scrollTo(1200);
    expect(lineShown()).toBe(true);
    scrollTo(2400);
    expect(lineShown()).toBe(false);
    scrollTo(2000);
    expect(lineShown()).toBe(true);
  });

  test('at the end, the thread grows past the view with no scroll (a message lands, the reply box opens): the line comes back', async () => {
    Object.assign(view, { scrollHeight: 3000, clientHeight: 600 });
    await render(threadOf(message(ROOT, 1, 'The full log.')));
    scrollTo(2400);
    expect(lineShown()).toBe(false);
    // A message lands below the end.
    view.scrollHeight = 3400;
    resized(content());
    expect(lineShown()).toBe(true);
    scrollTo(2800);
    expect(lineShown()).toBe(false);
    // The reply box opens: the thread's view (the body's own box) gets shorter.
    view.clientHeight = 400;
    resized(body());
    expect(lineShown()).toBe(true);
  });

  test('a short thread that grows to fill the view and more: the line comes then', async () => {
    await render(threadOf(message(ROOT, 1, 'Starting.')));
    expect(lineShown()).toBe(false);
    view.scrollHeight = 900;
    resized(content());
    expect(lineShown()).toBe(true);
  });

  /**
   * The owner's case (2026-11-30): scrolled to within the blank end of a thread (the body's padding and the
   * last message's own space under its last line), nothing but empty space is under the bar, and the line
   * (with its shadow) must not show. Layout here: the last message's words end 54 px above the scroll end.
   */
  test('only the blank end under the bar: no line; words under it: the line, with the reply box open too', async () => {
    Object.assign(view, { scrollHeight: 3000, clientHeight: 600, scrollTop: 2400 });
    withLayout(3000 - 54);
    await render(threadOf(message(ROOT, 1, 'The full log.'), message('msg_A2', 2, 'Step 1 of 40.')));
    expect(lineShown()).toBe(false);
    // 30 px up from the end: only the blank end is below the view.
    scrollTo(2370);
    expect(lineShown()).toBe(false);
    // 100 px up: the last 46 px of words are under the bar.
    scrollTo(2300);
    expect(lineShown()).toBe(true);
    scrollTo(2400);
    expect(lineShown()).toBe(false);
    // The reply box opens (the view gets 86 px shorter): the last words are under the bar now.
    view.clientHeight = 514;
    resized(body());
    expect(lineShown()).toBe(true);
    // At the end with the box open, and in its blank end: no line.
    scrollTo(2486);
    expect(lineShown()).toBe(false);
    scrollTo(2456);
    expect(lineShown()).toBe(false);
    // A message lands at the end: its words reach below the view, and its blank end is measured anew.
    view.scrollHeight = 3200;
    withLayout(3200 - 54);
    resized(content());
    expect(lineShown()).toBe(true);
    scrollTo(3200 - 514 - 30);
    expect(lineShown()).toBe(false);
  });

  test('a thread that all fits, with layout: no line', async () => {
    Object.assign(view, { scrollHeight: 600, clientHeight: 600, scrollTop: 0 });
    withLayout(300);
    await render(threadOf(message(ROOT, 1, 'The dry run passed.')));
    expect(lineShown()).toBe(false);
  });

  test('a block added to the thread after it opened is watched too: its growing brings the line', async () => {
    await render(threadOf(message(ROOT, 1, 'Starting.')));
    const late = document.createElement('div');
    act(() => void body().appendChild(late));
    await settle();
    expect(lineShown()).toBe(false);
    view.scrollHeight = 900;
    resized(late);
    expect(lineShown()).toBe(true);
  });
});

// The window's stylesheet: happy-dom computes the cascade, not the layout.
test.skipIf(!hasDom)('the stylesheet: no line or shadow without text under the bar, both with it; the open things sit next to the actions', async () => {
  const css = await Bun.file(new URL('./inbox.css', import.meta.url)).text();
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  const box = document.createElement('div');
  box.className = 'pn-inbox';
  const row = (buttons: string) => `<div class="ib-acts ib-footrow" data-foot-row=""><div class="ib-footbtns" data-foot-buttons="">${buttons}</div></div>`;
  const reply = '<button class="ib-btn" data-reply-button="">Reply</button>';
  const react = '<span class="ib-react"><button class="ib-btn ib-ack" data-ack="">Looks good</button></span>';
  const oq = '<button class="ib-btn ib-oq-btn" data-open-questions="">2 open questions</button>';
  const steps = '<span class="ib-st-edge" data-steps-line=""><button class="ib-btn ib-st-line" data-steps-button="">Step 3 of 6</button></span>';
  box.innerHTML = [
    `<div class="ib-pfoot" data-k="end">${row(reply + react)}</div>`,
    `<div class="ib-pfoot" data-under="" data-k="under">${row(reply + react)}</div>`,
    `<div class="ib-pfoot" data-k="both">${row(reply + oq + steps)}</div>`,
    `<div class="ib-pfoot" data-k="steps">${row(reply + react + steps)}</div>`,
  ].join('');
  document.body.appendChild(box);
  try {
    const at = (k: string) => box.querySelector<HTMLElement>(`[data-k="${k}"]`)!;
    const end = getComputedStyle(at('end'));
    const under = getComputedStyle(at('under'));
    expect(end.borderTopColor).toBe('transparent');
    // (happy-dom leaves the theme's color-mix() uncomputed: what it can read is that it is not hidden.)
    expect(under.borderTopColor).not.toBe('transparent');
    expect(['', 'none']).toContain(end.boxShadow);
    // A quiet hint, not a wall (the owner, 2026-11-30: "a little too intense"): a small share of the theme's shadow ink.
    const ink = /(\d+(?:\.\d+)?)%/.exec(under.boxShadow);
    expect(ink).not.toBeNull();
    expect(Number(ink![1])).toBeLessThanOrEqual(15);
    // Nothing pushes the open questions away from the actions: the buttons do not stretch across the row on a computer,
    // and no auto margin opens a gap before them (the buttons' 8 px gap is the space). The checklist is the edge line
    // (the owner's pick, 2026-12-13): its slot takes the rest of the row, so the line sits at the right end.
    expect(getComputedStyle(at('end').querySelector('[data-foot-buttons]')!).flexGrow).not.toBe('1');
    const startOf = (k: string, sel: string) => getComputedStyle(at(k).querySelector(sel)!).marginInlineStart;
    expect(startOf('both', '[data-open-questions]')).not.toBe('auto');
    expect(getComputedStyle(at('both').querySelector('[data-open-questions]')!).marginLeft).not.toBe('auto');
    for (const k of ['both', 'steps']) {
      expect(getComputedStyle(at(k).querySelector('[data-foot-buttons]')!).flexGrow).toBe('1');
      expect(getComputedStyle(at(k).querySelector('[data-steps-line]')!).flexGrow).toBe('1');
    }
    expect(getComputedStyle(at('both').querySelector('[data-foot-buttons]')!).getPropertyValue('gap')).toBe('8px');
  } finally {
    box.remove();
    style.remove();
  }
});
