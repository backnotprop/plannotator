/**
 * A question a page in the same message answers starts folded to one line (parts/MessageBody/pageQuestions.tsx).
 * What regresses here: the choices drawn twice (card and page); a page that names nothing folding a question; the
 * line losing the question's words or the answer; a press on the line not opening the card; a page that did not draw,
 * or a press in it that answered nothing, leaving the question folded.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxMessageWire, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { MessageBody } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { useViewsOnFromSettings } = (hasDom ? await import('./views/viewsOn') : {}) as typeof import('./views/viewsOn');
const { withPressesOnAnswers } = (hasDom ? await import('./thread/pagePress') : {}) as typeof import('./thread/pagePress');

const realFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  globalThis.fetch = realFetch;
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const ASK = 'Which picture goes on the harbor page?';
const OTHER = 'Which font goes with it?';
const page = (named: string) =>
  ['```html', `<button data-pn-action="pick" data-pn-answers='${JSON.stringify({ question: named, pick: 'Gulls' })}'>Gulls</button>`, '```'].join('\n');
const BODY = [`:::question\n${ASK}\n- [ ] Gulls\n- [ ] Lighthouse\n:::`, `:::question\n${OTHER}\n- [ ] Serif\n- [ ] Sans\n:::`, page(ASK)].join('\n\n');
const KEYS = parseInboxQuestionBlocks(BODY).map((q) => q.key);

const message = (questions: Partial<InboxQuestion>[] = [{}, {}]) =>
  ({
    id: 'msg_01M7PAGEPAGEPAGEPAGEPAGEPA',
    project_id: 'prj_01M7PPPPPPPPPPPPPPPPPPPPPP',
    thread_id: 'msg_01M7PAGEPAGEPAGEPAGEPAGEPA',
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude' },
    subject: 'Harbor header pictures',
    body: BODY,
    created_at: '2026-12-15T09:41:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    questions: questions.map((q, i) => ({ key: KEYS[i]!, kind: 'single', prompt: i === 0 ? ASK : OTHER, state: 'open', answer: null, choices: [], ...q })),
  }) as unknown as InboxMessageWire;

function Body({ of }: { of: InboxMessageWire }) {
  useViewsOnFromSettings({ experimental: { views: { on: true } } } as never);
  return <MessageBody message={of} projectRoot="/work/harbor" onOpenAttachment={() => {}} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null} />;
}

/** The page's frame never loads (`fail`: the Inbox refuses it, so its code shows). */
async function mount(of: InboxMessageWire, fail = false) {
  globalThis.fetch = (() => (fail ? Promise.reject(new Error('refused')) : new Promise(() => {}))) as unknown as typeof fetch;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Body of={of} />);
  });
  await act(async () => new Promise((r) => setTimeout(r, 50)));
}
const line = () => host!.querySelector<HTMLElement>('[data-page-question]');
const card = (key: string) => host!.querySelector(`fieldset[data-question-key="${key}"]`);

test.skipIf(!hasDom)('the question its page answers is one line with its words, the other keeps its card; a press opens it', async () => {
  await mount(message());
  expect(line()?.textContent).toContain(ASK);
  expect(card(KEYS[0]!)).toBeNull();
  expect(host!.textContent).not.toContain('Lighthouse');
  expect(card(KEYS[1]!)).not.toBeNull();
  await act(async () => line()!.querySelector('button')!.click());
  expect(line()).toBeNull();
  expect(card(KEYS[0]!)?.textContent).toContain('Lighthouse');
});

test.skipIf(!hasDom)('answered, the line says the answer and its note', async () => {
  await mount(message([{ state: 'sent', answer: { v: 1, key: KEYS[0]!, kind: 'single', prompt: ASK, selected: ['Gulls'], note: 'Only for the blog' } }, {}]));
  expect(line()?.textContent).toContain(ASK);
  expect(line()?.textContent).toContain('Gulls · Only for the blog');
});

test.skipIf(!hasDom)('a page that did not draw leaves the card open', async () => {
  // On screen at once (no observer), and the Inbox refuses the page: its code shows.
  const observer = globalThis.IntersectionObserver;
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
  try {
    await mount(message(), true);
    await act(async () => new Promise((r) => setTimeout(r, 50)));
  } finally {
    globalThis.IntersectionObserver = observer;
  }
  expect(host!.querySelector('[data-html-embed]')?.getAttribute('data-html-embed-phase')).toBe('failed');
  expect(line()).toBeNull();
  expect(card(KEYS[0]!)).not.toBeNull();
});

test.skipIf(!hasDom)('a press in the page that answered nothing opens the card while the question waits', async () => {
  const m = message();
  const row = { id: 'msg_row', thread_id: m.thread_id, reply_to: m.id, author: { kind: 'person' }, body: '', created_at: m.created_at, page_actions: { actions: [{ v: 1, id: 'act_1', action: 'pick', label: 'Gulls', gesture: 'click', at: m.created_at, answers: { question: ASK, pick: 'Gull' }, answered: { missed: 'unknown_choice' } }], settled_at: m.created_at } } as unknown as InboxMessageWire;
  const read = withPressesOnAnswers({ thread_id: m.thread_id, messages: [m, row] } as unknown as InboxThread);
  await mount(read.messages[0]!);
  expect(line()).toBeNull();
  expect(card(KEYS[0]!)).not.toBeNull();
});

test.skipIf(!hasDom)('a page that names no question folds none', async () => {
  await mount({ ...message(), body: BODY.replace(page(ASK), page('Which colour?')) } as InboxMessageWire);
  expect(line()).toBeNull();
  expect(card(KEYS[0]!)).not.toBeNull();
});
