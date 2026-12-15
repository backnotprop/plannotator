/**
 * The quiet list in a sent reply (parts/SentFeedback, drawn by MessageBody): a group of more than six folds to five
 * with "Show N more comments"; "What <agent> got" swaps everything drawn for the stored text, word for word, and back,
 * keeping focus on the link; a cut row's Tip holds the words whole; the phone mode wraps rows; the person's own words
 * come from `own_words` when stored; comments not drawn from records stay today's text; a plain reply is unchanged.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord, InboxMessageWire } from '@plannotator/core/inbox-types';
import { commentGroups, type SentRowJump } from './thread/sentFeedbackRows';
import type { SentComments } from './thread/useSentReplies';
import type { ActionRow } from './components/ReplyAnswers';
import type { SentAnswerGroup } from './sentReply';
import { expectFocusOn } from '../../tests/helpers/focus';
import { SKILL_TEXT, SKILLS_BLOCK } from './testing/skillsBlock';

const hasDom = typeof document !== 'undefined';
const { MessageBody } = (hasDom ? await import('./parts/MessageBody/MessageBody') : { MessageBody: null }) as typeof import('./parts/MessageBody/MessageBody');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realMatchMedia = hasDom ? window.matchMedia : undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  if (hasDom) window.matchMedia = realMatchMedia!;
  setSystemTime();
});

const AT = '2026-12-07T10:53:00.000Z';
const AGENT = { id: 'msg_a', thread_id: 'msg_a', project_id: 'p', reply_to: null, author: { kind: 'agent', host: 'claude-code', session: 's1', name: 'Claude Code' }, subject: 'Berth scheduler fix', body: 'The scheduler loads the tide table we load at startup.', created_at: AT, resolved_at: null, idempotency_key: null } as unknown as InboxMessageWire;
const FEEDBACK = ['# Feedback on your messages', '', 'The following feedback is on the text of your messages.', '', '## Feedback on your message from 10:53 AM (msg_a)', '', '### 1. Feedback on: "the tide table"', '> Which version?'].join('\n');
const reply = (body: string, extra: Partial<InboxMessageWire> = {}) =>
  ({ id: 'msg_r', thread_id: 'msg_a', project_id: 'p', reply_to: 'msg_a', author: { kind: 'person' }, subject: null, body, created_at: AT, resolved_at: null, idempotency_key: 'k', ...extra }) as unknown as InboxMessageWire;
const onText = (i: number, text: string): InboxAnnotationRecord => ({
  id: `c${i}`, project_id: 'p', thread_id: 'msg_a', message_id: 'msg_a', attachment_id: '', path: 'msg_a', version: 'current', message: { at: AT },
  annotation: { id: `c${i}`, type: 'COMMENT', originalText: `words ${i}`, text }, created_at: AT, updated_at: AT, removed_at: null, sent_reply_id: 'msg_r',
});
const comments = (n: number, text = (i: number) => `Comment ${i}`): SentComments => ({ groups: commentGroups(Array.from({ length: n }, (_, i) => onText(i, text(i))), [AGENT], []), agent: 'Claude Code' });

async function draw(message: InboxMessageWire, props: { sentComments?: SentComments; sentActions?: ActionRow[]; sentAnswers?: SentAnswerGroup[]; onOpenSentRow?: (jump: SentRowJump) => void } = {}, receipt: string | null = null) {
  const { ReceiptDetails } = await import('./parts/SentFeedback/SentFeedback');
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<ReceiptDetails.Provider value={receipt}><MessageBody message={message} projectRoot="/work/harbor" onOpenAttachment={() => {}} readOnly answers={new Map()} onPick={() => {}} footerFor={() => null} {...props} /></ReceiptDetails.Provider>);
  });
  return host;
}

const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const click = async (el: Element) => act(async () => (el as HTMLElement).click());

test.skipIf(!hasDom)('a group of seven shows five and "Show 2 more comments"; six show whole; the line opens the rest', async () => {
  // "Now" is the moment the agent's message came, so its time reads without a date on any day and in any time zone.
  setSystemTime(new Date(AT));
  const el = await draw(reply(`Patch it.\n\n${FEEDBACK}`), { sentComments: comments(7) });
  expect(el.querySelectorAll('[data-sent-row]').length).toBe(5);
  expect(text(el.querySelector('.ib-sf-title'))).toMatch(/^On Claude Code's message, \d/);
  expect(text(el.querySelector('.ib-sf-count'))).toBe('7 comments');
  const more = el.querySelector<HTMLButtonElement>('[data-sent-more]')!;
  expect(text(more)).toBe('Show 2 more comments');
  // No chevron before its words.
  expect(more.firstChild!.nodeType).toBe(Node.TEXT_NODE);
  more.focus();
  await click(more);
  expect(el.querySelectorAll('[data-sent-row]').length).toBe(7);
  expect(el.querySelector('[data-sent-more]')).toBeNull();
  // The line went away under focus: focus is on the first row it showed, not lost to the page.
  expectFocusOn(el.querySelectorAll('[data-sent-row]')[5]!, 'the first row "Show 2 more" showed');
  // The feedback text is not drawn as well: its comments are the rows.
  expect(el.querySelector('[data-reply-feedback]')).toBeNull();

  act(() => root?.unmount());
  host?.remove();
  const six = await draw(reply(`Patch it.\n\n${FEEDBACK}`), { sentComments: comments(6) });
  expect(six.querySelectorAll('[data-sent-row]').length).toBe(6);
  expect(six.querySelector('[data-sent-more]')).toBeNull();
});

test.skipIf(!hasDom)('"What Claude Code got" shows the stored text word for word, plain, and "Show as drawn" brings the rows back; focus stays on the link', async () => {
  const body = `Patch it.\n\n${FEEDBACK}`;
  const el = await draw(reply(body), { sentComments: comments(2) });
  const link = el.querySelector<HTMLButtonElement>('[data-sent-as-sent]')!;
  expect(text(link)).toBe('What Claude Code got');
  // Its label says which way it goes: no pressed state as well (a screen reader would hear the change twice).
  expect(link.hasAttribute('aria-pressed')).toBe(false);
  link.focus();
  await click(link);
  const raw = el.querySelector('pre[data-sent-raw]')!;
  expect(raw.textContent).toBe(body);
  expect(el.querySelector('[data-sent-feedback]')).toBeNull();
  expect(el.querySelector('.ib-body')!.textContent).not.toContain('Comment 0');
  const same = el.querySelector<HTMLButtonElement>('[data-sent-as-sent]')!;
  expect(same).toBe(link);
  expect(text(same)).toBe('Show as drawn');
  expect(same.hasAttribute('aria-pressed')).toBe(false);
  expectFocusOn(same, 'the link after the swap');
  await click(same);
  expect(el.querySelector('pre[data-sent-raw]')).toBeNull();
  expect(el.querySelectorAll('[data-sent-row]').length).toBe(2);
  expect(text(el.querySelector('.ib-body'))).toStartWith('Patch it.');
});

test.skipIf(!hasDom)("a cut row's Tip holds the person's words whole, line breaks and markdown as typed; no native title", async () => {
  const whole = `${'Use the actual arrival when there is one. '.repeat(30).trim()}\n\nSee \`berth.ts\` and [the rules](https://example.com/rules).`;
  const el = await draw(reply(`Patch it.\n\n${FEEDBACK}`), { sentComments: comments(1, () => whole) });
  const words = el.querySelector<HTMLElement>('[data-sent-row] .ib-sf-words')!;
  expect(words.textContent).not.toContain('\n');
  Object.defineProperty(words, 'scrollWidth', { configurable: true, get: () => 900 });
  Object.defineProperty(words, 'clientWidth', { configurable: true, get: () => 300 });
  act(() => {
    for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
      const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
      words.dispatchEvent(new Ctor(type, { bubbles: type !== 'pointerenter' && type !== 'mouseenter', cancelable: true, pointerType: 'mouse', clientX: 10, clientY: 10 } as PointerEventInit));
    }
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
  const tip = [...document.body.querySelectorAll('.ib-sf-tip')].find((n) => !el.contains(n));
  expect(tip?.textContent).toBe(whole);
  expect(el.querySelector('[data-sent-feedback] [title]')).toBeNull();
});

test.skipIf(!hasDom)('on a phone the rows take the wrapping layout', async () => {
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  const el = await draw(reply(`Patch it.\n\n${FEEDBACK}`), { sentComments: comments(2) });
  expect(el.querySelector('[data-sent-feedback]')!.classList.contains('ib-sf-phone')).toBe(true);
});

test.skipIf(!hasDom)('the own words stored at send are drawn as they are; without them the body is cut as before', async () => {
  const body = `Patch it.\n\n${FEEDBACK}`;
  const stored = await draw(reply(body, { own_words: 'Patch it, then show me the board.' }), { sentComments: comments(1) });
  expect(text(stored.querySelector('.ib-body'))).toStartWith('Patch it, then show me the board.');
  act(() => root?.unmount());
  host?.remove();
  const older = await draw(reply(body), { sentComments: comments(1) });
  expect(text(older.querySelector('.ib-body'))).toStartWith('Patch it.On ');
  expect(text(older.querySelector('.ib-body'))).not.toContain('show me the board');
});

test.skipIf(!hasDom)('comments without their records are drawn as today\'s text, with no link; a plain reply is unchanged', async () => {
  const legacy = await draw(reply(`Patch it.\n\n${FEEDBACK}`), { sentComments: { groups: null, agent: 'Claude Code' } });
  expect(legacy.querySelector('[data-reply-feedback]')).not.toBeNull();
  expect(legacy.querySelector('[data-sent-feedback]')).toBeNull();
  expect(legacy.querySelector('[data-sent-as-sent]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  const plain = await draw(reply('Good find. Patch the overlap check.', { own_words: 'Good find. Patch the overlap check.' }), { sentComments: { groups: null, agent: 'Claude Code' } });
  expect(text(plain.querySelector('.ib-body'))).toBe('Good find. Patch the overlap check.');
  expect(plain.querySelector('[data-sent-feedback], [data-sent-as-sent], [data-reply-feedback]')).toBeNull();
});

test.skipIf(!hasDom)("an ask whose words carried a skills block (Picture it, Guided review): the words, the folded skills line once, none of the skill's text", async () => {
  const words = 'Picture the berth board for Ada Novak.';
  const body = `${words}\n\n${SKILLS_BLOCK}`;
  // A record this branch wrote before the store took the block off its own words, and one written after.
  for (const own_words of [body, words]) {
    const el = await draw(reply(body, { own_words }));
    const shown = el.querySelector('.ib-body')!;
    expect(text(shown)).toStartWith(words);
    expect(shown.querySelectorAll('[data-skills-line]').length).toBe(1);
    expect(shown.textContent).not.toContain(SKILL_TEXT);
    act(() => root?.unmount());
    host?.remove();
  }
});

test.skipIf(!hasDom)('an answers section that names no question here, or a Re-ask: the whole body as before, never the own words alone', async () => {
  const section = ['## Answers to your questions', '', '1 of 1 question answered.', '', '### Q1. Which window should the overlap check use?', 'Answer: Padded'].join('\n');
  const body = `Answered 1 question.\n\nGo ahead.\n\n${section}`;
  const unlisted = await draw(reply(body, { own_words: 'Go ahead.' }));
  expect(text(unlisted.querySelector('.ib-body'))).toContain('Which window should the overlap check use?');
  expect(text(unlisted.querySelector('.ib-body'))).toContain('Padded');
  act(() => root?.unmount());
  host?.remove();

  const answers = [{ messageId: 'msg_a', name: "Claude Code's message", answers: [{ id: 'msg_a/q1', messageId: 'msg_a', key: 'q1', number: 1, prompt: 'Which window should the overlap check use?', answer: 'Padded', skipped: false }] }];
  const reasked = await draw(reply(body, { own_words: 'Go ahead.', reask: ['q_1'] }), { sentAnswers: answers });
  expect(text(reasked.querySelector('.ib-body'))).toContain('Which window should the overlap check use?');
  expect(text(reasked.querySelector('.ib-body'))).toContain('Padded');
});

test.skipIf(!hasDom)('a comment that is only a picture shows the picture in its row', async () => {
  const picture: InboxAnnotationRecord = { ...onText(0, ''), annotation: { id: 'c0', type: 'COMMENT', originalText: 'the tide table', text: '', images: [{ path: 'upl_1/halden-star.png', name: 'halden-star' }] } };
  const el = await draw(reply(`Patch it.\n\n${FEEDBACK}`), { sentComments: { groups: commentGroups([picture], [AGENT], []), agent: 'Claude Code' } });
  const row = el.querySelector('[data-sent-row]')!;
  expect(row.querySelector('.ib-sf-words')).toBeNull();
  // The comment cards' own thumbnail (ImageThumbnail), one per picture.
  const pictures = row.querySelector('[data-sent-pictures]')!;
  expect(pictures).not.toBeNull();
  expect(pictures.children.length).toBe(1);
  // Valid inside the row's button: phrasing content only, no div.
  expect(row.tagName).toBe('BUTTON');
  expect(row.querySelector('div')).toBeNull();
});

test.skipIf(!hasDom)("a reply whose only comments are on a running app's pages: the person's words and the comments, never the own words alone", async () => {
  const live = ['# Feedback on your running app', '', 'The following feedback is on the running app.', '', '## Prototype: berth board', '', '### 1. On the Save button', 'Make the Save button blue.'].join('\n');
  const el = await draw(reply(`Patch it.\n\n${live}`, { own_words: 'Patch it.' }), { sentComments: { groups: null, agent: 'Claude Code' } });
  const shown = text(el.querySelector('.ib-body'));
  expect(shown).toStartWith('Patch it.');
  expect(shown).toContain('Make the Save button blue.');
});

test.skipIf(!hasDom)("keyboard focus on a row opens the Tip of its cut words", async () => {
  const whole = 'Use the actual arrival when there is one, never the scheduled one. '.repeat(8).trim();
  const el = await draw(reply(`Patch it.\n\n${FEEDBACK}`), { sentComments: comments(1, () => whole) });
  const row = el.querySelector<HTMLButtonElement>('[data-sent-row]')!;
  const words = row.querySelector<HTMLElement>('.ib-sf-words')!;
  Object.defineProperty(words, 'scrollWidth', { configurable: true, get: () => 900 });
  Object.defineProperty(words, 'clientWidth', { configurable: true, get: () => 300 });
  // happy-dom matches `:focus-visible` for every focus: a plain focus() is the keyboard's.
  await act(async () => row.focus());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect([...document.body.querySelectorAll('.ib-sf-tip')].some((n) => !el.contains(n) && n.textContent === whole)).toBe(true);
  await act(async () => row.blur());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect([...document.body.querySelectorAll('.ib-sf-tip')].some((n) => !el.contains(n) && n.textContent === whole)).toBe(false);
});

test.skipIf(!hasDom)('an action item and comments both drawn; a row opens what it was on', async () => {
  const opened: SentRowJump[] = [];
  const actions: ActionRow[] = [{ id: 'msg_a/act-1', messageId: 'msg_a', number: 1, prompt: 'Restart the berth-sync worker', outcome: 'done', note: 'Restarted at 14:05.' }];
  const el = await draw(reply(`Patch it.\n\n${FEEDBACK}`), { sentComments: comments(1), sentActions: actions, onOpenSentRow: (jump) => opened.push(jump) });
  expect([...el.querySelectorAll('.ib-sf-title')].map((n) => text(n).replace(/, .*$/, ''))).toEqual(['Action items', "On Claude Code's message"]);
  const rows = el.querySelectorAll<HTMLButtonElement>('[data-sent-row]');
  expect(text(rows[0]!)).toBe('A1 Restart the berth-sync worker Done · Note: Restarted at 14:05.');
  await click(rows[0]!);
  await click(rows[1]!);
  expect(opened).toEqual([
    { kind: 'action', messageId: 'msg_a', key: 'act-1' },
    { kind: 'quote', messageId: 'msg_a', words: 'words 0' },
  ]);
});

test.skipIf(!hasDom)('a coordinator receipt and raw toggle share one closed disclosure, while the answer rows stay in view', async () => {
  const body = 'Review the copy.\n\n' + FEEDBACK;
  const el = await draw(reply(body), { sentComments: comments(2) }, 'Delivered to Claude Code');
  const details = el.querySelector('details')!;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain('Delivered to Claude Code');
  expect(details.querySelector('[data-sent-feedback]')).toBeNull();
  expect(el.querySelectorAll('[data-sent-row]')).toHaveLength(2);
  await act(async () => { details.open = true; });
  await click(details.querySelector('[data-sent-as-sent]')!);
  expect(el.querySelector('[data-sent-raw]')?.textContent).toBe(body);
  await act(async () => { details.open = false; });
  expect(el.querySelector('[data-sent-raw]')).toBeNull();
  expect(el.querySelectorAll('[data-sent-row]')).toHaveLength(2);
});
