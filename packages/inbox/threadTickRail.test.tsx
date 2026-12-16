/**
 * The thread's tick rail as the thread pane draws it (parts/ThreadTickRail.tsx): a tick per entry, each one's card,
 * a jump into the middle fold, where the Tab stop starts, the open questions' marks, the keys, and merging on a long thread. happy-dom has no layout, so
 * the thread's box gets sizes here and an IntersectionObserver the test drives stands in for the browser's.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { hover, unhover } from './testing/tooltip';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const pref = (hasDom ? await import('./thread/tickRailPref') : {}) as typeof import('./thread/tickRailPref');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-28T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const PERSON: InboxAuthor = { kind: 'person' };
const ROOT = 'msg_A1';
const block = (prompt: string, choices: string[]) => [':::question', prompt, '', ...choices.map((c) => `- [ ] ${c}`), ':::'].join('\n');
const CA = `Before I issue it, one call.\n\n${block('Which CA should issue the new edge cert?', ['Let’s Encrypt', 'The internal CA'])}`;
const KEEP = `One more call on the fallback.\n\n${block('Keep the old key on disk for 24 hours?', ['Yes, keep it', 'No, remove it'])}`;
const TELL = `While that waits, one more.\n\n${block('Tell the fern-api customers before the cutover?', ['Yes, a short note on Friday', 'No'])}`;

function questionsOf(messageId: string, body: string): InboxQuestion[] {
  return parseInboxQuestionBlocks(body).map((q) => ({
    key: q.key, position: q.position, kind: q.kind, prompt: q.prompt, context: q.parsed.context, choices: q.parsed.choices, recommendation: null, suggested_text: null,
    stopped: q.stopped, holds_up: q.holds_up, asked_by_agent_id: 'ses_a', orphaned: false, state: 'open', answer: null, revision: 0, sent_revision: 0,
    picked_by: null, picked_at: null, sent_reply_id: null, message_id: messageId, superseded_by: null,
  }));
}
const sentAs = (q: InboxQuestion, selected: string[], replyId: string): InboxQuestion => ({ ...q, state: 'sent', revision: 1, sent_revision: 1, sent_reply_id: replyId, answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected } });

function message(id: string, author: InboxAuthor, seq: number, body: string, extra: Partial<InboxMessageWire> = {}): InboxMessageWire {
  return {
    id, project_id: PROJECT.id, thread_id: ROOT, reply_to: id === ROOT ? null : ROOT, author, subject: id === ROOT ? 'Rotate the edge TLS cert' : null, body,
    created_at: `2026-11-28T${String(9 + Math.floor(seq / 6)).padStart(2, '0')}:${String(seq % 60).padStart(2, '0')}:00.000Z`,
    resolved_at: null, idempotency_key: null, seq, ...(author.kind === 'person' ? { sent_annotations: 0 } : {}), ...extra,
  };
}

/** Nine messages, all read but the last: the middle fold hides msg_A2 to msg_A3. */
function edgeTls(): InboxThread {
  const [ca] = questionsOf('msg_A2', CA);
  const [keep] = questionsOf('msg_A4', KEEP);
  const messages = [
    message(ROOT, AGENT, 1, 'I am starting on the edge TLS cert for harbor. The current one expires on Sunday.', { person_seen_seq: 16, agent_checked_seq: 17 }),
    message('msg_P1', PERSON, 2, 'Go ahead. It has to be live by Saturday noon.'),
    message('msg_A2', AGENT, 3, CA, { questions: [sentAs(ca!, ['Let’s Encrypt'], 'msg_P2')] }),
    message('msg_P2', PERSON, 4, 'Answered 1 question.\n\n## Answers to your questions\n\n1. **Which CA should issue the new edge cert?** Let’s Encrypt'),
    message('msg_A3', AGENT, 5, 'Issued a staging cert from Let’s Encrypt for edge.harbor.example.', { attachments: [{ id: 'att_1', path: '/work/harbor/handshake-steps.png', named_path: null, name: 'handshake-steps.png', kind: 'image', size: 10, sent_at: '2026-11-28T10:00:00.000Z', sent_mtime: '2026-11-28T10:00:00.000Z' } as never] }),
    message('msg_P3', PERSON, 6, 'Charlie Dunn owns the DNS side. Loop him in before you touch the CAA record.'),
    message('msg_A4', AGENT, 7, KEEP, { questions: [keep!] }),
    message('msg_A5', AGENT, 8, 'Noted. I drafted the CAA change and left it for Charlie Dunn.'),
    message('msg_A6', AGENT, 18, TELL, { questions: questionsOf('msg_A6', TELL) }),
  ];
  return { thread_id: ROOT, project: PROJECT, subject: 'Rotate the edge TLS cert', thread_name: null, resolved_at: null, messages };
}

/** A thread of `n` of the person's messages, an agent's answer after each. */
function long(n: number): InboxThread {
  const messages = [message(ROOT, AGENT, 0, 'Starting on the ledger import.', { person_seen_seq: 2 * n + 1 })];
  for (let i = 1; i <= n; i++) {
    messages.push(message(`msg_P${i}`, PERSON, 2 * i - 1, `Instruction ${i}: check batch ${i}.`));
    messages.push(message(`msg_R${i}`, AGENT, 2 * i, `Batch ${i} is fine.`));
  }
  return { thread_id: ROOT, project: PROJECT, subject: 'Ledger import', thread_name: null, resolved_at: null, messages };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
const restore: (() => void)[] = [];
/** The observers the rail made, so a test can say an entry's top passed the reading line. */
const watchers: { cb: IntersectionObserverCallback; seen: Set<Element> }[] = [];
/** The thread view's height (its `clientHeight`). */
let viewHeight = 600;

function stub<T extends object>(target: T, key: string, descriptor: PropertyDescriptor) {
  const saved = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  restore.push(() => (saved ? Object.defineProperty(target, key, saved) : delete (target as Record<string, unknown>)[key]));
}

beforeEach(() => {
  if (!hasDom) return;
  // The rail is off until the person shows it (thread/tickRailPref.ts): this browser's copy says they did.
  localStorage.setItem(pref.TICK_RAIL_SHOWN_KEY, '1');
  pref.resetTickRailForTests();
  restore.push(() => localStorage.removeItem(pref.TICK_RAIL_SHOWN_KEY));
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') return Response.json({ questions: [] });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ home: null, project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
  // The thread's view is 600 px tall in a 1000 px pane, with the window's 30 px right padding.
  const isBody = (el: Element) => el.classList.contains('ib-pbody');
  const proto = HTMLElement.prototype;
  const clientHeight = Object.getOwnPropertyDescriptor(proto, 'clientHeight') ?? Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight');
  viewHeight = 600;
  stub(proto, 'clientHeight', { get(this: HTMLElement) { return isBody(this) ? viewHeight : (clientHeight?.get?.call(this) ?? 0); } });
  stub(proto, 'offsetParent', { get(this: HTMLElement) { return this.parentElement; } });
  stub(proto, 'clientWidth', { get(this: HTMLElement) { return this.classList.contains('ib-pane') || isBody(this) ? 1000 : 0; } });
  stub(proto, 'offsetWidth', { get(this: HTMLElement) { return this.classList.contains('ib-pane') || isBody(this) ? 1000 : 0; } });
  const style = document.createElement('style');
  style.textContent = '.ib-pbody { padding-right: 30px; }';
  document.head.appendChild(style);
  restore.push(() => style.remove());
  watchers.length = 0;
  stub(globalThis, 'IntersectionObserver', {
    value: class {
      seen = new Set<Element>();
      constructor(cb: IntersectionObserverCallback) { watchers.push({ cb, seen: this.seen }); }
      observe(el: Element) { this.seen.add(el); }
      unobserve(el: Element) { this.seen.delete(el); }
      disconnect() { this.seen.clear(); }
      takeRecords() { return []; }
    },
  });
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

async function settle(ms = 0) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

async function render(thread: InboxThread) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  await settle();
  await settle();
  return host;
}

const ticks = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('[data-thread-ticks] > button')];
const card = (el: HTMLElement) => [...(el.querySelector('[data-thread-tick-card]')?.children ?? [])].map((line) => line.textContent);
/** The card's marks: which of the Inbox's icons, its name for a reader, and (on the first line) the state it is drawn in. */
const marks = (el: HTMLElement) => [...(el.querySelector('[data-thread-tick-card]')?.querySelectorAll<HTMLElement>('[role="img"]') ?? [])].map((m) => ({
  icon: m.querySelector('svg')?.getAttribute('data-icon'), name: m.getAttribute('aria-label'), ...(m.dataset.state ? { state: m.dataset.state } : {}),
}));
const described = (el: HTMLElement, tick: HTMLButtonElement) => el.ownerDocument.getElementById(tick.getAttribute('aria-describedby')!)?.textContent;
const tickOf = (el: HTMLElement, name: string) => ticks(el).find((t) => t.getAttribute('aria-label') === name)!;
const key = (target: Element, k: string) => act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));

test.skipIf(!hasDom)('a tick per entry, named by its first line; the card under the pointer says the one entry, per kind', async () => {
  const el = await render(edgeTls());
  const rail = el.querySelector('[data-thread-ticks]')!;
  expect(rail.getAttribute('role')).toBe('toolbar');
  expect(rail.getAttribute('aria-label')).toBe('Messages in this thread');
  expect(ticks(el).map((t) => t.getAttribute('aria-label'))).toEqual([
    'Go ahead. It has to be live by Saturday noon.',
    'Which CA should issue the new edge cert?',
    'Let’s Encrypt',
    'Charlie Dunn owns the DNS side. Loop him in before you touch the CAA record.',
    'Keep the old key on disk for 24 hours?',
    'Tell the fern-api customers before the cutover?',
  ]);
  // The person's message: how the agent's next reply starts, and the file that reply carried.
  // The person's message: how the agent's next reply starts, and that it carried one question (the row badge's mark and 1).
  hover(tickOf(el, 'Charlie Dunn owns the DNS side. Loop him in before you touch the CAA record.'));
  expect(card(el)).toEqual(['Charlie Dunn owns the DNS side. Loop him in before you touch the CAA record.', 'One more call on the fallback.', '1']);
  expect(marks(el)).toEqual([{ icon: 'questionBubble', name: '1 question' }]);
  hover(tickOf(el, 'Go ahead. It has to be live by Saturday noon.'));
  expect(card(el)).toEqual(['Go ahead. It has to be live by Saturday noon.', 'Before I issue it, one call.', '1']);
  // The reply that sent a pick: the pick and which question, never "Answered 1 question.".
  hover(tickOf(el, 'Let’s Encrypt'));
  expect(card(el)).toEqual(['Let’s Encrypt', 'Your pick for “Which CA should issue the new edge cert?”']);
  expect(marks(el)).toEqual([]);
  // A question answered: the muted question mark and the pick in words; the one still open: the mark alone, no "Open".
  hover(tickOf(el, 'Which CA should issue the new edge cert?'));
  expect(card(el)).toEqual(['Which CA should issue the new edge cert?', 'You picked: Let’s Encrypt']);
  expect(marks(el)).toEqual([{ icon: 'questionBubble', name: 'Question', state: 'settled' }]);
  hover(tickOf(el, 'Tell the fern-api customers before the cutover?'));
  expect(card(el)).toEqual(['Tell the fern-api customers before the cutover?']);
  expect(marks(el)).toEqual([{ icon: 'questionBubble', name: 'Question', state: 'open' }]);
  expect(described(el, tickOf(el, 'Tell the fern-api customers before the cutover?'))).toBe('Open question');  // Ticks grow inward around the one under the pointer: 16 on it, then 12, 9, 7, the rest at 6.
  expect(ticks(el).map((t) => (t.firstElementChild as HTMLElement).style.width)).toEqual(['6px', '6px', '7px', '9px', '12px', '16px']);
  // A reader hears the same lines on focus; the card goes when the pointer leaves the rail.
  expect(described(el, tickOf(el, 'Let’s Encrypt'))).toBe('Your pick for “Which CA should issue the new edge cert?”');
  unhover(rail);
  expect(el.querySelector('[data-thread-tick-card]')).toBeNull();
  expect(ticks(el).map((t) => (t.firstElementChild as HTMLElement).style.width)).toEqual(Array(6).fill('6px'));
});

test.skipIf(!hasDom)('a click on a tick inside the middle fold unfolds it, lands on the message, and makes its tick the Tab stop (no tick marked as "here")', async () => {
  const el = await render(edgeTls());
  expect(el.querySelector('[data-message-article="msg_A2"]')).toBeNull();
  act(() => tickOf(el, 'Which CA should issue the new edge cert?').click());
  await settle(30);
  const landed = el.querySelector<HTMLElement>('[data-message-article="msg_A2"]');
  expect(landed).not.toBeNull();
  expectFocusOn(landed, 'msg_A2');
  expect(ticks(el).filter((t) => t.tabIndex === 0)).toEqual([tickOf(el, 'Which CA should issue the new edge cert?')]);
  // The owner: no tick is coloured for where the person is, and none claims to be their location.
  expect(ticks(el).filter((t) => t.hasAttribute('aria-current') || t.hasAttribute('data-current'))).toEqual([]);
});

/** The rail's observer reporting, for each drawn message, whether its top passed the reading line. */
function observe(el: HTMLElement) {
  const watch = watchers.at(-1)!;
  const body = el.querySelector('.ib-pbody')!;
  return (passed: Record<string, boolean>) =>
    act(() => watch.cb(Object.entries(passed).map(([id, isIntersecting]) => ({ target: body.querySelector(`[data-message-article="${id}"]`)!, isIntersecting })) as unknown as IntersectionObserverEntry[], {} as IntersectionObserver));
}
const scrolledUp = () => stub(HTMLElement.prototype, 'scrollHeight', { get(this: HTMLElement) { return this.classList.contains('ib-pbody') ? 3000 : 0; } });
const tabStop = (el: HTMLElement) => ticks(el).findIndex((t) => t.tabIndex === 0);

test.skipIf(!hasDom)('the Tab stop starts at the tick nearest where the person reads: the entries whose tops passed the reading line', async () => {
  const el = await render(edgeTls());
  const pass = observe(el);
  // Only drawn entries are watched (the middle fold's are not in the page).
  expect([...watchers.at(-1)!.seen].map((a) => a.getAttribute('data-message-article'))).toEqual(['msg_A4', 'msg_A6']);
  // At the end of the thread the last entry (happy-dom's thread has no height: it is at its end).
  pass({ msg_A4: true });
  expect(tabStop(el)).toBe(5);
  // Scrolled up from the end: the last entry whose top passed the line.
  scrolledUp();
  pass({ msg_A4: true });
  expect(tabStop(el)).toBe(4);
});

test.skipIf(!hasDom)('opened at the top with the earlier messages folded: the Tab stop is the tick just above the first drawn one, never the first tick', async () => {
  // The owner's thread: the first message (no tick) folded, the middle fold, the rest below the reading line.
  const el = await render(edgeTls());
  scrolledUp();
  observe(el)({ msg_A4: false, msg_A6: false });
  // msg_P3, the last message in the fold, sits right above msg_A4: Down reaches the first drawn tick in one press.
  expect(tabStop(el)).toBe(3);
  expect(ticks(el)[3]!.getAttribute('aria-label')).toBe('Charlie Dunn owns the DNS side. Loop him in before you touch the CAA record.');
});

test.skipIf(!hasDom)('a tick whose message still asks an open question is marked; an answered one, a reply and an open action item are not', async () => {
  const thread = edgeTls();
  // An action item still open on msg_A5: not a question, so plain.
  thread.messages[7] = { ...thread.messages[7]!, actions: [{ ...questionsOf('msg_A5', TELL)[0]!, kind: 'action', prompt: 'Update the CAA record' } as InboxQuestion] };
  const el = await render(thread);
  expect(ticks(el).map((t) => [t.getAttribute('aria-label'), t.dataset.q ?? null])).toEqual([
    ['Go ahead. It has to be live by Saturday noon.', null],
    ['Which CA should issue the new edge cert?', null],
    ['Let’s Encrypt', null],
    ['Charlie Dunn owns the DNS side. Loop him in before you touch the CAA record.', null],
    ['Keep the old key on disk for 24 hours?', 'open'],
    ['Update the CAA record', null],
    ['Tell the fern-api customers before the cutover?', 'open'],
  ]);
  // Its own words say it to a reader; hovered it stays marked (its colour kept).
  const open = tickOf(el, 'Keep the old key on disk for 24 hours?');
  expect(described(el, open)).toBe('Open question');
  hover(open);
  expect([open.hasAttribute('data-shown'), open.dataset.q]).toEqual([true, 'open']);
});

test.skipIf(!hasDom)('a picked, unsent question is still open; a message whose first question was answered but whose second waits is marked, its card on the open one', async () => {
  const thread = edgeTls();
  const [keep] = questionsOf('msg_A4', KEEP);
  thread.messages[6] = { ...thread.messages[6]!, questions: [{ ...keep!, state: 'picked', answer: { v: 1, key: keep!.key, kind: 'single', prompt: keep!.prompt, selected: ['Yes, keep it'] } }] };
  const [ca] = questionsOf('msg_A2', CA);
  const [tell] = questionsOf('msg_A6', TELL);
  thread.messages[8] = { ...thread.messages[8]!, questions: [sentAs(ca!, ['Let’s Encrypt'], 'msg_P2'), { ...tell!, position: 1 }] };
  const el = await render(thread);
  expect(tickOf(el, 'Keep the old key on disk for 24 hours?').dataset.q).toBe('open');
  const both = ticks(el).at(-1)!;
  expect([both.getAttribute('aria-label'), both.dataset.q]).toEqual(['Tell the fern-api customers before the cutover?', 'open']);
  hover(both);
  expect(marks(el)[0]).toEqual({ icon: 'questionBubble', name: 'Question', state: 'open' });
});

test.skipIf(!hasDom)('merged ticks: one that holds an open question in any of its messages is marked, and its words say so', async () => {
  const thread = long(60);
  // 61 entries in 24 ticks: the second tick holds msg_P3, then msg_R3's open question, then msg_P4.
  const r3 = thread.messages.findIndex((m) => m.id === 'msg_R3');
  thread.messages[r3] = { ...thread.messages[r3]!, body: TELL, questions: questionsOf('msg_R3', TELL) };
  const el = await render(thread);
  expect(ticks(el)).toHaveLength(24);
  expect(ticks(el).map((t, i) => (t.dataset.q ? i : -1)).filter((i) => i >= 0)).toEqual([1]);
  expect(ticks(el)[1]!.getAttribute('aria-label')).toBe('Instruction 3: check batch 3.');
  expect(described(el, ticks(el)[1]!)).toBe('While that waits, one more. 1 question. 2 more messages. Open question');
  expect(described(el, ticks(el)[0]!)).toBe('Batch 1 is fine. 1 more message');
});

test.skipIf(!hasDom)('one Tab stop: plain Up and Down move between ticks and show each one\'s card; Escape hides it; other keys pass through', async () => {
  const el = await render(edgeTls());
  expect(ticks(el).filter((t) => t.tabIndex === 0)).toHaveLength(1);
  const first = ticks(el).find((t) => t.tabIndex === 0)!;
  act(() => first.focus());
  key(first, 'ArrowDown');
  expectFocusOn(tickOf(el, 'Which CA should issue the new edge cert?'), 'the second tick');
  expect(ticks(el).filter((t) => t.tabIndex === 0)).toEqual([ticks(el)[1]!]);
  expect(card(el)[0]).toBe('Which CA should issue the new edge cert?');
  key(document.activeElement!, 'ArrowUp');
  expectFocusOn(first, 'the first tick');
  key(document.activeElement!, 'ArrowUp');
  expectFocusOn(first, 'the first tick');
  // Not the rail's: Home, End, Left, Right, and an arrow with Alt, Ctrl, Cmd or Shift held (browser Back, selection).
  const passes = (k: string, mods: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });
    act(() => void document.activeElement!.dispatchEvent(event));
    return !event.defaultPrevented && document.activeElement === ticks(el)[0];
  };
  expect([passes('End'), passes('Home'), passes('ArrowRight'), passes('ArrowDown', { altKey: true }), passes('ArrowDown', { metaKey: true }), passes('ArrowDown', { ctrlKey: true }), passes('ArrowDown', { shiftKey: true })]).toEqual(Array(7).fill(true));
  key(document.activeElement!, 'Escape');
  expect(el.querySelector('[data-thread-tick-card]')).toBeNull();
});

test.skipIf(!hasDom)('every tick lands on its message: a routine\'s run dividers get none', async () => {
  const thread = edgeTls();
  const run = (id: string, seq: number, n: number) => message(id, PERSON, seq, 'Check the edge cert expiry and report.', { scheduled_run: { scheduled_id: 'sch_1', name: 'edge nightly', run: n, due_at: '2026-11-28T02:00:00.000Z', by: 'schedule' } });
  thread.messages.splice(1, 0, run('msg_R1', 2, 1));
  thread.messages.splice(6, 0, run('msg_R2', 6, 2));
  const el = await render(thread);
  expect(ticks(el)).toHaveLength(6);
  for (let i = 0; i < ticks(el).length; i++) {
    act(() => ticks(el)[i]!.click());
    await settle(30);
    expect((document.activeElement as HTMLElement | null)?.hasAttribute('data-message-article')).toBe(true);
    expect(tabStop(el)).toBe(i);
  }
});

test.skipIf(!hasDom)('another thread in the same pane starts a fresh rail: no Tab stop or open-question mark carried over', async () => {
  const el = await render(edgeTls());
  act(() => tickOf(el, 'Charlie Dunn owns the DNS side. Loop him in before you touch the CAA record.').click());
  await settle(30);
  expect(ticks(el).findIndex((t) => t.tabIndex === 0)).toBe(3);
  const other = long(8);
  const moved = { ...other, thread_id: 'msg_B1', messages: other.messages.map((m) => ({ ...m, thread_id: 'msg_B1' })) };
  act(() => root!.render(
    <div className="pn-inbox">
      <ThreadPane thread={moved} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
    </div>,
  ));
  await settle();
  await settle();
  expect(ticks(el)).toHaveLength(8);
  expect(ticks(el).findIndex((t) => t.tabIndex === 0)).toBe(0);
  // edgeTls marked its two open questions' ticks; this thread asks none.
  expect(ticks(el).filter((t) => t.hasAttribute('data-q'))).toEqual([]);
});

test.skipIf(!hasDom)('full screen: the rail sits at the window edge, as far from it as in the normal view, and its card opens to its left', async () => {
  /** Where the rail and its card sit, in px from the text's right edge, and the rail's gap to the band's outer edge. */
  const place = async (band: number) => {
    const el = await render(edgeTls());
    const rail = el.querySelector<HTMLElement>('[data-thread-ticks]')!;
    const from = Number(/^calc\(100% \+ (-?[\d.]+)px\)$/.exec(rail.style.left)?.[1]);
    hover(ticks(el)[2]!);
    const cardEnd = -parseFloat(el.querySelector<HTMLElement>('[data-thread-tick-card]')!.style.right);
    act(() => root!.unmount());
    host!.remove();
    return { from, outerGap: band - from - parseFloat(rail.style.width), cardEnd };
  };
  const normal = await place(30);
  // The full-screen thread's reading measure leaves a wide band on each side (inbox.css: .ib-pane[data-full]).
  const style = document.createElement('style');
  style.textContent = '.pn-inbox .ib-pbody { padding-right: 340px; }';
  document.head.appendChild(style);
  restore.push(() => style.remove());
  const full = await place(340);
  expect(normal.from).toBe(2);
  expect(full.from).toBe(312);
  expect(full.outerGap).toBe(normal.outerGap);
  // The card's right edge stays 8 px left of the ticks' hit area, over the margin toward the text.
  expect(normal.cardEnd).toBe(normal.from - 8);
  expect(full.cardEnd).toBe(full.from - 8);
});

test.skipIf(!hasDom)('keyboard focus stays with its entry when the ticks merge differently', async () => {
  const el = await render(long(60));
  // 60 entries in 24 ticks: the 21st starts at the 51st entry.
  expect(ticks(el)).toHaveLength(24);
  act(() => tickOf(el, 'Instruction 51: check batch 51.').focus());
  // The view gets short: 118 px of rail holds 14 ticks 8 px apart; the 21st tick is gone, and the 12th
  // (entries 48 to 51) now holds the 51st entry.
  viewHeight = 150;
  act(() => void window.dispatchEvent(new Event('resize')));
  await settle();
  expect(ticks(el)).toHaveLength(14);
  expectFocusOn(tickOf(el, 'Instruction 48: check batch 48.'), 'the tick holding entry 51');
  expect(ticks(el)[11]!.getAttribute('aria-label')).toBe('Instruction 48: check batch 48.');
});

test.skipIf(!hasDom)('a long thread: never more than 24 ticks, 12 px apart; neighbours merge, and a merged card says how many it stands for', async () => {
  let el = await render(long(20));
  expect(ticks(el)).toHaveLength(20);
  act(() => root!.unmount());
  host!.remove();
  el = await render(long(60));
  expect(ticks(el)).toHaveLength(24);
  expect(ticks(el)[0]!.style.height).toBe('12px');
  act(() => root!.unmount());
  host!.remove();
  // 200 in 24 ticks: eight or nine each.
  el = await render(long(200));
  expect(ticks(el)).toHaveLength(24);
  hover(ticks(el)[0]!);
  // The card says "+7" at the end of its last line; a reader hears "7 more messages".
  expect(card(el)).toEqual(['Instruction 1: check batch 1.', 'Batch 1 is fine.', '+7']);
  expect(el.querySelector('[data-thread-tick-card] .ib-tickcard-more')!.getAttribute('aria-label')).toBe('7 more messages');
  expect(described(el, ticks(el)[0]!)).toBe('Batch 1 is fine. 7 more messages');
  // Its jump goes to the first message it stands for.
  act(() => ticks(el)[0]!.click());
  await settle(30);
  expect((document.activeElement as HTMLElement | null)?.getAttribute('data-message-article')).toBe('msg_P1');
});
