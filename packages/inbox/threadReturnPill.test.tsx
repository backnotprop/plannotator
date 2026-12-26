/**
 * Back to where you were, as the thread pane does it: after a link within the thread (a link to a message, a
 * replaced card's link), the "↓ N new" pill reads "↑ Back" / "↓ Back" and takes the person back to the place they
 * left. Only a message that came after the link takes the pill over ("N new"); pressing Back, "N new" or `n` forgets
 * the place, and so does another thread. Back waits for the link's own landing scroll to stop. happy-dom has no
 * layout, so the test lays the messages out in a column and scrolls the thread's body itself (a jump, and Back's
 * smooth scroll, land at once). The real browser proof, with the smooth landing, is
 * tests/e2e/inbox-thread-return-pill.spec.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../tests/helpers/focus';
import { LANDED_QUIET_MS } from './thread/pillWatch';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-05T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const ROOT = 'msg_A1';

function message(id: string, seq: number, body: string, extra: Partial<InboxMessageWire> = {}, threadId = ROOT): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: threadId,
    reply_to: id === threadId ? null : threadId,
    author: AGENT,
    subject: id === threadId ? 'Refund events' : null,
    body,
    created_at: `2026-12-05T10:${String(seq).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    seq,
    ...extra,
  };
}

/** Four agent messages, all read (the look covered seq 4) unless `lookAt` says less. */
function thread(options: { lookAt?: number; extra?: InboxMessageWire[]; root?: Partial<InboxMessageWire> } = {}): InboxThread {
  const messages = [
    message(ROOT, 1, 'The refund webhook is wired.', { person_seen_seq: options.lookAt ?? 4, ...options.root }),
    message('msg_A2', 2, 'Retries are on, three attempts.'),
    message('msg_A3', 3, 'The dashboard shows them.'),
    message('msg_A4', 4, 'Merged behind a flag.'),
    ...(options.extra ?? []),
  ];
  return { thread_id: ROOT, project: PROJECT, subject: 'Refund events', thread_name: null, resolved_at: null, messages };
}
const A5 = message('msg_A5', 5, 'The flag is on in staging.');

/** msg_A1 asks a question that msg_A4 replaced: msg_A4's card links back up to it (a jump within the thread). */
function replacedThread(): InboxThread {
  const body = ':::question\nWhich retry policy?\n\n- [ ] Three attempts\n- [ ] Five attempts\n:::';
  const [old] = parseInboxQuestionBlocks(body).map((q): InboxQuestion => ({
    key: q.key, position: q.position, kind: q.kind, prompt: q.prompt, context: q.parsed.context, choices: q.parsed.choices, recommendation: null, suggested_text: null,
    stopped: q.stopped, holds_up: q.holds_up, asked_by_agent_id: 'ses_a', orphaned: false, state: 'open', answer: null, revision: 0, sent_revision: 0,
    picked_by: null, picked_at: null, sent_reply_id: null, message_id: ROOT, superseded_by: null,
  }));
  const t = thread({ root: { body, questions: [{ ...old!, state: 'superseded', superseded_by: { message_id: 'msg_A4', key: old!.key } }] } });
  t.messages[3] = { ...t.messages[3]!, body, questions: [{ ...old!, message_id: 'msg_A4' }] };
  return t;
}

// ── the stand-in layout: a column of 700 px messages in an 800 px view the test scrolls ──

/** The view's height: 800 px, taller in a test whose reply box closes. */
let VIEW = 800;
const TALL = 700;
/** Messages drawn short (120 px), for a test that needs one. */
const SHORT = new Set<string>();
const heightOf = (id: string) => (SHORT.has(id) ? 120 : TALL);
const drawnIds = () => [...document.querySelectorAll('[data-message-article]')].map((a) => a.getAttribute('data-message-article')!);
/** Where each message starts in the column (absent: under the last one drawn). */
const tops = (): Record<string, number> => {
  let y = 0;
  return Object.fromEntries(drawnIds().map((id) => [id, (y += heightOf(id)) - heightOf(id)]));
};
/** The furthest the column scrolls. */
const columnEnd = () => Math.max(0, drawnIds().reduce((sum, id) => sum + heightOf(id), 0) - VIEW);
const scrollTops = new WeakMap<Element, number>();
const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top, toJSON() {} });
const bodyOf = () => document.querySelector<HTMLElement>('.ib-pbody')!;
const scrolled = () => scrollTops.get(bodyOf()) ?? 0;
/** The behavior of each scroll by, in order. */
let scrolledBy: string[] = [];

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
const restore: (() => void)[] = [];

function stub<T extends object>(target: T, key: string, descriptor: PropertyDescriptor) {
  const saved = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  restore.push(() => (saved ? Object.defineProperty(target, key, saved) : delete (target as Record<string, unknown>)[key]));
}

/** Scroll the thread to `top` (clamped to the column) and tell the pane, as a scroll does. */
function scrollTo(top: number) {
  const body = bodyOf();
  scrollTops.set(body, Math.max(0, Math.min(columnEnd(), top)));
  act(() => void body.dispatchEvent(new Event('scroll')));
}

beforeEach(() => {
  if (!hasDom) return;
  scrolledBy = [];
  SHORT.clear();
  VIEW = 800;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') return Response.json({ questions: [] });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ home: null, project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
  stub(HTMLElement.prototype, 'scrollTop', {
    get(this: HTMLElement) {
      return scrollTops.get(this) ?? 0;
    },
    set(this: HTMLElement, value: number) {
      const end = this.classList.contains('ib-pbody') ? columnEnd() : 0;
      scrollTops.set(this, Math.max(0, Math.min(end, value)));
    },
  });
  stub(HTMLElement.prototype, 'clientHeight', { get: (function (this: HTMLElement) { return this.classList.contains('ib-pbody') ? VIEW : 0; }) });
  stub(HTMLElement.prototype, 'scrollHeight', { get: (function (this: HTMLElement) { return this.classList.contains('ib-pbody') ? columnEnd() + VIEW : 0; }) });
  stub(HTMLElement.prototype, 'getBoundingClientRect', {
    value(this: HTMLElement) {
      if (this.classList.contains('ib-pbody')) return rect(0, VIEW);
      const article = this.closest<HTMLElement>('[data-message-article]');
      if (!article) return rect(0, 0);
      const id = article.getAttribute('data-message-article')!;
      const top = (tops()[id] ?? 0) - scrolled();
      if (this === article) return rect(top, heightOf(id));
      // A message's head row is its first 30 px; what is inside its body has no box of its own here.
      return this.matches('[data-fold-head], [data-open-head], .ib-fline') ? rect(top, 30) : { ...rect(top, 0), width: 0, right: 0 };
    },
  });
  stub(Element.prototype, 'getClientRects', { value: () => [rect(0, 1)] });
  // A jump lands at once: the element's message centred in the view (it is shorter than the view).
  stub(HTMLElement.prototype, 'scrollIntoView', {
    value(this: HTMLElement) {
      const id = this.closest<HTMLElement>('[data-message-article]')?.getAttribute('data-message-article');
      if (id) scrollTo((tops()[id] ?? 0) - (VIEW - heightOf(id)) / 2);
    },
  });
  // A scroll by (Back's, an arrival followed) lands at once too; its behavior is kept, so a test can tell smooth from instant.
  stub(HTMLElement.prototype, 'scrollBy', {
    value(this: HTMLElement, options: ScrollToOptions) {
      scrolledBy.push(options.behavior ?? 'auto');
      scrollTo(scrolled() + (options.top ?? 0));
    },
  });
  // What is drawn at a point: the message whose box holds it (its sender row), else the thread's body.
  stub(document, 'elementFromPoint', {
    value: (_x: number, y: number) => {
      const top = tops();
      const id = drawnIds().find((m) => y >= top[m]! - scrolled() && y < top[m]! - scrolled() + heightOf(m));
      return (id && document.querySelector(`[data-message-article="${id}"] .ib-fline`)) || document.querySelector(`[data-message-article="${id}"]`) || bodyOf();
    },
  });
  stub(document, 'hasFocus', { value: () => true });
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  for (const undo of restore.splice(0).reverse()) undo();
});

/** Waits inside act: a few frames by default (the landing waits a frame or two; a folded message opens first). */
async function frames(ms = 60) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
/** Long enough for a link's landing scroll to count as over: the view still LANDED_QUIET_MS. */
const landed = () => frames(LANDED_QUIET_MS * 2 + 80);

type Landing = { messageId: string; terms: readonly string[]; questionKey: string | null; focus?: 'prompt' } | null;

function pane(t: InboxThread, landing: Landing = null, lookSeq = 4, coordinatorChat = false) {
  return (
    <div className="pn-inbox">
      <ThreadPane coordinatorChat={coordinatorChat} thread={t} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} lookSeq={lookSeq} seenThrough={4} onSeen={() => {}} landing={landing} onLanded={() => {}} />
    </div>
  );
}

async function render(t: InboxThread, landing: Landing = null, lookSeq = 4, coordinatorChat = false) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(pane(t, landing, lookSeq, coordinatorChat));
  });
  await frames();
  return host;
}
const rerender = async (t: InboxThread, landing: Landing = null, lookSeq = 4, coordinatorChat = false) => {
  act(() => root!.render(pane(t, landing, lookSeq, coordinatorChat)));
  await frames();
};
/** A link to a message of this thread, as the window hands it to the pane (`msg=` in the address). */
const linkTo = (messageId: string): Landing => ({ messageId, terms: [], questionKey: null });

const pill = () => document.querySelector<HTMLButtonElement>('[data-new-pill]');
/** What the pill says, or null when it is not showing. */
const pillSays = () => {
  const p = pill();
  return p && !p.hasAttribute('data-off') ? `${p.getAttribute('data-back-pill') ?? 'new'}:${p.textContent}` : null;
};
const head = (id: string) => document.querySelector<HTMLElement>(`[data-message-article="${id}"] [data-fold-head]`);
const key = (k: string) => act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));

test.skipIf(!hasDom)('a link to a message in the thread: the pill reads "↑ Back", and pressing it puts the thread back where it was and forgets the place', async () => {
  const t = thread();
  await render(t);
  expect(scrolled()).toBe(0);
  expect(pillSays()).toBeNull();
  await rerender(t, linkTo('msg_A4'));
  await landed();
  expect(scrolled()).toBe(2000);
  // Deliberate words (SCOPE: "Back", the arrow toward the place; named "Back to where you were").
  expect(pillSays()).toBe('up:Back');
  expect(pill()!.getAttribute('aria-label')).toBe('Back to where you were');
  act(() => pill()!.click());
  expect(scrolled()).toBe(0);
  // Smooth, as "N new" and the link's landing scroll.
  expect(scrolledBy).toEqual(['smooth']);
  expect(pillSays()).toBeNull();
  expectFocusOn(head(ROOT), "msg_A1's head");
  // Forgotten: scrolling about never brings it back.
  scrollTo(1400);
  scrollTo(0);
  expect(pillSays()).toBeNull();
});

test.skipIf(!hasDom)('Back waits for the link\'s own landing scroll: none while the view still moves, "↑ Back" once it is still', async () => {
  const t = thread();
  await render(t);
  await rerender(t, linkTo('msg_A4'));
  // Landed a frame ago, and the smooth scroll still steps (each step within the quiet time): no Back yet.
  expect(scrolled()).toBe(2000);
  expect(pillSays()).toBeNull();
  for (const top of [1996, 1999, 2000]) {
    scrollTo(top);
    await frames(LANDED_QUIET_MS / 2);
    expect(pillSays()).toBeNull();
  }
  await landed();
  expect(pillSays()).toBe('up:Back');
});

test.skipIf(!hasDom)('Back shows after a landing the page was too busy to draw: a wait with no frame in it is not a view that is still', async () => {
  const t = thread();
  await render(t);
  const land = HTMLElement.prototype.scrollIntoView;
  // The smooth scroll's first step, then no frame for longer than the quiet time, then the rest of it.
  stub(HTMLElement.prototype, 'scrollIntoView', { value: () => scrollTo(10) });
  await rerender(t, linkTo('msg_A4'));
  await frames();
  const waiting: FrameRequestCallback[] = [];
  const real = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (run) => waiting.push(run);
  await frames(LANDED_QUIET_MS * 3);
  // Then slow frames, the first few with no scroll yet: a smooth scroll starts from the frame after its own.
  for (let i = 0; i < 4; i += 1) await act(async () => waiting.splice(0).forEach((run) => run(performance.now())));
  scrollTo(2000);
  globalThis.requestAnimationFrame = real;
  await act(async () => waiting.splice(0).forEach((run) => run(performance.now())));
  stub(HTMLElement.prototype, 'scrollIntoView', { value: land });
  await landed();
  expect(pillSays()).toBe('up:Back');
});

for (const [what, press] of [
  ['the wheel', () => new WheelEvent('wheel', { bubbles: true, deltaY: -100 })],
  ['a key', () => new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true })],
  ['the scrollbar', () => new PointerEvent('pointerdown', { bubbles: true })],
] as const) {
  test.skipIf(!hasDom)(`a link that did not move the thread leaves no Back once the person scrolls away with ${what}`, async () => {
    const t = thread();
    await render(t);
    scrollTo(2000);
    await rerender(t, linkTo('msg_A4'));
    await landed();
    act(() => void bodyOf().dispatchEvent(press()));
    scrollTo(1000);
    await landed();
    expect(pillSays()).toBeNull();
  });
}

/** The person's wheel as Chromium tells it: the view has scrolled already, and its scroll event comes after. */
function wheelTo(top: number) {
  scrollTops.set(bodyOf(), top);
  act(() => void bodyOf().dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 })));
  scrollTo(top);
}

test.skipIf(!hasDom)('a link that did not move the thread, then the wheel: the next link has a Back of its own, to where it was pressed', async () => {
  const t = thread();
  await render(t);
  await rerender(t, linkTo('msg_A1'));
  await landed();
  expect(scrolled()).toBe(0);
  wheelTo(2000);
  await landed();
  expect(pillSays()).toBeNull();
  await rerender(t);
  await rerender(t, linkTo('msg_A1'));
  await landed();
  expect(scrolled()).toBe(0);
  expect(pillSays()).toBe('down:Back');
  act(() => pill()!.click());
  expect(scrolled()).toBe(2000);
});

test.skipIf(!hasDom)('the wheel right after a second link keeps the first place: the view had left it before', async () => {
  const t = thread();
  await render(t);
  await rerender(t, linkTo('msg_A4'));
  await landed();
  const land = HTMLElement.prototype.scrollIntoView;
  stub(HTMLElement.prototype, 'scrollIntoView', { value: () => {} });
  await rerender(t, linkTo('msg_A2'));
  await frames();
  wheelTo(1400);
  stub(HTMLElement.prototype, 'scrollIntoView', { value: land });
  await landed();
  expect(pillSays()).toBe('up:Back');
});

test.skipIf(!hasDom)('a wheel made before the link and told after it does not take Back from it', async () => {
  const t = thread();
  await render(t);
  const before = new WheelEvent('wheel', { bubbles: true, deltaY: 100 });
  await frames(5);
  const land = HTMLElement.prototype.scrollIntoView;
  stub(HTMLElement.prototype, 'scrollIntoView', { value: () => {} });
  await rerender(t, linkTo('msg_A4'));
  act(() => void bodyOf().dispatchEvent(before));
  stub(HTMLElement.prototype, 'scrollIntoView', { value: land });
  await frames();
  scrollTo(2000);
  await landed();
  expect(pillSays()).toBe('up:Back');
});

test.skipIf(!hasDom)('the arrow points to the place: scrolled past it, "↑ Back" turns "↓ Back"; at the place it hides; scrolling never forgets it', async () => {
  const t = thread();
  await render(t);
  scrollTo(700);
  await rerender(t, linkTo('msg_A4'));
  await landed();
  expect(pillSays()).toBe('up:Back');
  scrollTo(0);
  expect(pillSays()).toBe('down:Back');
  // Scrolled back to about the place by hand (within 48 px): nowhere to go back to, until the view leaves it again.
  scrollTo(700);
  expect(pillSays()).toBeNull();
  scrollTo(740);
  expect(pillSays()).toBeNull();
  scrollTo(660);
  expect(pillSays()).toBeNull();
  scrollTo(0);
  expect(pillSays()).toBe('down:Back');
  act(() => pill()!.click());
  expect(scrolled()).toBe(700);
});

test.skipIf(!hasDom)('a link to a message already where it lands (the thread does not move) shows no Back', async () => {
  const t = thread();
  await render(t);
  scrollTo(2000);
  await rerender(t, linkTo('msg_A4'));
  await landed();
  expect(scrolled()).toBe(2000);
  expect(pillSays()).toBeNull();
  // The place is forgotten, not only hidden: scrolling away by hand shows no Back.
  scrollTo(1000);
  expect(pillSays()).toBeNull();
});

test.skipIf(!hasDom)('a jump that barely moves the thread (within 48 px of the place) forgets the place', async () => {
  const t = thread();
  await render(t);
  // msg_A2 lands centred at 650; the view was at 680.
  scrollTo(680);
  await rerender(t, linkTo('msg_A2'));
  await landed();
  expect(scrolled()).toBe(650);
  expect(pillSays()).toBeNull();
  scrollTo(0);
  expect(pillSays()).toBeNull();
});

test.skipIf(!hasDom)('decision mode\'s way into the thread (its landing focuses the prompt) saves no place: no Back', async () => {
  const t = thread();
  await render(t);
  await rerender(t, { ...linkTo('msg_A4')!, focus: 'prompt' });
  await landed();
  expect(scrolled()).toBe(2000);
  expect(pillSays()).toBeNull();
  expect(document.querySelector('[data-back-pill]')).toBeNull();
});

test.skipIf(!hasDom)('a second link waits for its own landing too: no Back while it scrolls, then Back to the first place', async () => {
  const t = thread();
  await render(t);
  await rerender(t, linkTo('msg_A4'));
  await landed();
  expect(pillSays()).toBe('up:Back');
  await rerender(t, linkTo('msg_A2'));
  expect(scrolled()).toBe(650);
  expect(pillSays()).toBeNull();
  scrollTo(652);
  await frames(LANDED_QUIET_MS / 2);
  expect(pillSays()).toBeNull();
  await landed();
  expect(pillSays()).toBe('up:Back');
  act(() => pill()!.click());
  expect(scrolled()).toBe(0);
});

test.skipIf(!hasDom)('the saved message folded while away: Back still lands on it and focuses its head', async () => {
  const t = thread();
  await render(t);
  // The place is msg_A4's open head.
  scrollTo(2000);
  await rerender(t, linkTo('msg_A1'));
  await landed();
  expect(pillSays()).toBe('down:Back');
  const before = document.querySelector('[data-message-article="msg_A4"] [data-fold-head]');
  act(() => head('msg_A4')!.click());
  await frames();
  // Folded: its head is another element now.
  expect(document.querySelector('[data-message-article="msg_A4"] [data-fold-head]')).not.toBe(before);
  act(() => head(ROOT)!.focus());
  scrollTo(0);
  act(() => pill()!.click());
  expect(scrolled()).toBe(2000);
  expectFocusOn(head('msg_A4'), "msg_A4's head");
});

test.skipIf(!hasDom)('an arrival not yet seen takes the pill from Back even when it came before the link', async () => {
  const t = thread();
  await render(t);
  // The agent writes while the view is at the top: it lands below, unseen.
  await rerender(thread({ extra: [A5] }));
  expect(pillSays()).toBe('new:1 new');
  await rerender(thread({ extra: [A5] }), linkTo('msg_A2'));
  await landed();
  expect(scrolled()).toBe(650);
  expect(pillSays()).toBe('new:1 new');
});

test.skipIf(!hasDom)('with Back up at the end of the thread, a short arrival under the pill\'s band is still seen on sight', async () => {
  SHORT.add('msg_A5');
  const t = thread();
  await render(t);
  await rerender(t, linkTo('msg_A4'));
  await landed();
  expect(scrolled()).toBe(2000);
  expect(pillSays()).toBe('up:Back');
  await rerender(thread({ extra: [A5] }));
  // At the end, the short arrival fills the bottom 120 px of the view: its first lines run into the band.
  scrollTo(columnEnd());
  await frames(1400);
  expect(document.querySelector('[data-message-article="msg_A5"]')!.hasAttribute('data-sighted')).toBe(true);
  // Seen, Back comes back.
  expect(pillSays()).toBe('up:Back');
});

test.skipIf(!hasDom)('an unseen arrival whose top is above the view does not keep Back off: only one whose top is in the view waits to be seen', async () => {
  const t = thread();
  await render(t);
  await rerender(t, linkTo('msg_A2'));
  await landed();
  expect(pillSays()).toBe('up:Back');
  const arrived = thread({ extra: [A5, message('msg_A6', 6, 'Production next.')] });
  await rerender(arrived);
  // At the end: msg_A5's first lines are above the view (only its tail shows), msg_A6's top is in the view.
  scrollTo(columnEnd());
  expect(pillSays()).toBeNull();
  await frames(1400);
  expect(document.querySelector('[data-message-article="msg_A6"]')!.hasAttribute('data-sighted')).toBe(true);
  // msg_A5 cannot be seen on sight here (its top is not in the view): it does not hold Back off.
  expect(document.querySelector('[data-message-article="msg_A5"]')!.hasAttribute('data-sighted')).toBe(false);
  expect(pillSays()).toBe('up:Back');
});

test.skipIf(!hasDom)('a place saved at the end before the view got taller is the end: there, no "↓ Back" that would scroll nowhere', async () => {
  const t = thread();
  await render(t);
  scrollTo(columnEnd());
  expect(scrolled()).toBe(2000);
  await rerender(t, linkTo('msg_A1'));
  await landed();
  expect(pillSays()).toBe('down:Back');
  // The reply box closes: the view is 200 px taller, and the thread's end is 200 px higher than the place was.
  VIEW = 1000;
  scrollTo(columnEnd());
  expect(scrolled()).toBe(1800);
  expect(pillSays()).toBeNull();
  // Away from it, Back takes the thread to the end.
  scrollTo(0);
  expect(pillSays()).toBe('down:Back');
  act(() => pill()!.click());
  expect(scrolled()).toBe(1800);
});

test.skipIf(!hasDom)('on a slow device the landing scrolls frames after the link: the place is kept until it has, and Back shows', async () => {
  const t = thread();
  await render(t);
  // Each frame takes 400 ms: the landing scrolls after the old 300 ms wait would have run out.
  const slow = (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 400) as unknown as number;
  stub(globalThis, 'requestAnimationFrame', { value: slow, writable: true });
  stub(globalThis, 'cancelAnimationFrame', { value: (id: number) => clearTimeout(id), writable: true });
  await rerender(t, linkTo('msg_A4'));
  await frames(1400);
  expect(scrolled()).toBe(2000);
  expect(pillSays()).toBe('up:Back');
});

test.skipIf(!hasDom)('a replaced card\'s link (a jump in the thread) saves the place too: "↓ Back" goes back down to it', async () => {
  await render(replacedThread());
  scrollTo(2000);
  const link = document.querySelector<HTMLButtonElement>('[data-message-article="msg_A4"] [data-replaces-line] .ib-q-link')!;
  act(() => link.click());
  await landed();
  expect(scrolled()).toBe(0);
  expect(pillSays()).toBe('down:Back');
  act(() => pill()!.click());
  expect(scrolled()).toBe(2000);
});

test.skipIf(!hasDom)('a message that arrives after the link takes the pill ("↓ 1 new"); pressing it forgets the place', async () => {
  const t = thread();
  await render(t);
  await rerender(t, linkTo('msg_A2'));
  await landed();
  expect(scrolled()).toBe(650);
  expect(pillSays()).toBe('up:Back');
  // The agent writes again: it lands below the view.
  await rerender(thread({ extra: [A5] }));
  expect(pillSays()).toBe('new:1 new');
  act(() => pill()!.click());
  await frames();
  // Taken down to the new message: nothing below, and no Back to the place before the link.
  scrollTo(2000);
  scrollTo(2800);
  expect(pillSays()).toBeNull();
});

test.skipIf(!hasDom)('n forgets the place, as "N new" does: after it, scrolling about shows no Back', async () => {
  // msg_A4 is new since the look (seq 3).
  const t = thread({ lookAt: 3 });
  await render(t, null, 3);
  await rerender(t, linkTo('msg_A2'), 3);
  await landed();
  expect(pillSays()).toBe('up:Back');
  key('n');
  await frames();
  // Taken to the first new message (its divider: the stand-in layout does not move for it), which is then seen.
  expectFocusOn(head('msg_A4'), "msg_A4's head");
  scrollTo(2000);
  // Away from the place before the link, with nothing new below: no Back.
  scrollTo(1000);
  expect(pillSays()).toBeNull();
});

test.skipIf(!hasDom)('messages already unread when the link was followed do not hide Back', async () => {
  // msg_A4 is new since the look (seq 3): below the view at the open, the pill counts it.
  const t = thread({ lookAt: 3 });
  await render(t, null, 3);
  expect(pillSays()).toBe('new:1 new');
  await rerender(t, linkTo('msg_A2'), 3);
  await landed();
  // Still unread and below, but there before the link: Back.
  expect(pillSays()).toBe('up:Back');
  act(() => pill()!.click());
  expect(scrolled()).toBe(0);
  // The place forgotten, the pill counts it again.
  expect(pillSays()).toBe('new:1 new');
});

test.skipIf(!hasDom)('a second link keeps the first place', async () => {
  const t = thread();
  await render(t);
  await rerender(t, linkTo('msg_A4'));
  await landed();
  expect(scrolled()).toBe(2000);
  await rerender(t, linkTo('msg_A2'));
  await landed();
  expect(scrolled()).toBe(650);
  expect(pillSays()).toBe('up:Back');
  act(() => pill()!.click());
  expect(scrolled()).toBe(0);
});

test.skipIf(!hasDom)('another thread forgets the place, also on coming back', async () => {
  const t = thread();
  await render(t);
  await rerender(t, linkTo('msg_A4'));
  await landed();
  expect(pillSays()).toBe('up:Back');
  const other: InboxThread = { ...t, thread_id: 'msg_B1', messages: t.messages.map((m, i) => message(i === 0 ? 'msg_B1' : `msg_B${i + 1}`, m.seq!, m.body, i === 0 ? { person_seen_seq: 4 } : {}, 'msg_B1')) };
  await rerender(other);
  expect(pillSays()).toBeNull();
  await rerender(t);
  scrollTo(1400);
  await landed();
  expect(pillSays()).toBeNull();
});

test.skipIf(!hasDom)('a thread opened from outside on a message (msg= on the first open) shows no Back: there was no place before', async () => {
  await render(thread(), linkTo('msg_A4'));
  await landed();
  expect(scrolled()).toBe(2000);
  expect(pillSays()).toBeNull();
  expect(document.querySelector('[data-back-pill]')).toBeNull();
});

test.skipIf(!hasDom)('back at the place by hand, messages already unread below show "1 new", as without a place', async () => {
  const t = thread({ lookAt: 3 });
  await render(t, null, 3);
  expect(pillSays()).toBe('new:1 new');
  await rerender(t, linkTo('msg_A2'), 3);
  await landed();
  expect(pillSays()).toBe('up:Back');
  scrollTo(0);
  expect(pillSays()).toBe('new:1 new');
});

test.skipIf(!hasDom)('a link that does not move the thread keeps the "1 new" it showed', async () => {
  const t = thread({ lookAt: 3 });
  await render(t, null, 3);
  expect(scrolled()).toBe(0);
  expect(pillSays()).toBe('new:1 new');
  await rerender(t, linkTo('msg_A1'), 3);
  expect(scrolled()).toBe(0);
  expect(pillSays()).toBe('new:1 new');
  await landed();
  expect(pillSays()).toBe('new:1 new');
});

test.skipIf(!hasDom)('after another thread in the same pane, a jump in this one still saves the place', async () => {
  const t = replacedThread();
  const other: InboxThread = { ...t, thread_id: 'msg_B1', messages: t.messages.map((m, i) => message(i === 0 ? 'msg_B1' : `msg_B${i + 1}`, m.seq!, 'Other.', i === 0 ? { person_seen_seq: 4 } : {}, 'msg_B1')) };
  await render(other);
  await rerender(t);
  scrollTo(2000);
  const link = document.querySelector<HTMLButtonElement>('[data-message-article="msg_A4"] [data-replaces-line] .ib-q-link')!;
  act(() => link.click());
  await landed();
  expect(scrolled()).toBe(0);
  expect(pillSays()).toBe('down:Back');
});

test.skipIf(!hasDom)('Back from a coordinator reply jump restores the preview and keyboard focus', async () => {
  const chat = thread({ root: { author: { kind: 'person' } } });
  for (const m of chat.messages) SHORT.add(m.id);
  const el = await render(chat, null, 4, true);
  // Follow a different preview first, without pressing Back. The next preview needs its own return place.
  act(() => el.querySelector<HTMLButtonElement>('[data-message-article="msg_A4"] [data-sent-quote]')!.click());
  // A burst of arrivals is on screen at the destination, not there since the jump.
  const burst = Array.from({ length: 12 }, (_, i) => message('msg_B' + i, 5 + i, 'Update ' + i));
  await rerender({ ...chat, messages: [...chat.messages, ...burst] }, null, 4, true);
  scrollTo(columnEnd());
  const start = scrolled();
  const quote = el.querySelector<HTMLButtonElement>('[data-message-article="msg_B11"] [data-sent-quote]')!;
  act(() => quote.click());
  await landed();
  expect(scrolled()).toBe(0);
  expect(pillSays()).toBe('down:Back');
  act(() => pill()!.click());
  expect(scrolled()).toBe(start);
  expectFocusOn(quote, 'the preview that opened the original');
});

test.skipIf(!hasDom)('Back to a folded batch in a coordinator chat opens the comments', async () => {
  const chat = thread();
  chat.messages[3] = message('msg_A4', 4, 'Check the totals.', { author: { kind: 'person' }, sent_annotations: 6 });
  const el = await render(chat, null, 4, true);
  const batch = el.querySelector<HTMLDetailsElement>('[data-message-article="msg_A4"] details')!;
  expect(batch.open).toBe(false);
  scrollTo(2000);
  await rerender(chat, linkTo(ROOT), 4, true);
  await landed();
  expect(pillSays()).toBe('down:Back');
  act(() => pill()!.click());
  expect(batch.open).toBe(true);
  expect(scrolled()).toBe(2000);
});
