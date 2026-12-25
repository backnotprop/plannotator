/**
 * The thread's panel (asks/): what its closed line says first, when it stands in the foot, and the person's mark.
 *
 * What regresses: a question that waits hidden behind an ask, a header over nothing, asks arriving that close the list
 * the person has open, a mark that is lost in silence, and a press on an ask with no message behind it.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAsk, InboxAskState, InboxAuthor, InboxMessageWire, InboxQuestion, InboxStepsWire, InboxThread } from '@plannotator/core/inbox-types';
import type { OpenQuestion } from '@plannotator/core/inbox-open-questions';
import { askOrder, footLineOf } from './asks/model';
import { createStepsBus } from './steps/useThreadSteps';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
const [M1, M2, M3] = [1, 2, 3].map((n) => `msg_01M5AS0000000000000000000${n}`) as [string, string, string];
const at = (minute: number) => new Date(Date.UTC(2026, 11, 25, 9, minute)).toISOString();
const ask = (key: string, state: InboxAskState, minute: number, more: Partial<InboxAsk> = {}): InboxAsk => ({ id: `ask_${key}`, project_id: 'prj_1', thread_id: M1, key, name: `Ask ${key}`, state, agent: AGENT, created_at: at(minute), updated_at: at(minute), ...more });
const checklist = (...statuses: InboxStepsWire['steps'][number]['status'][]): InboxStepsWire => ({ id: 'stp_a', project_id: 'prj_1', thread_id: M1, agent: AGENT, updated_at: at(30), presence: 'working', steps: statuses.map((status, i) => ({ step: `Step ${i + 1}`, status, note: null, at: at(i) })) });

describe('the closed line', () => {
  const question = (prompt: string, picked = false) => ({ prompt, picked }) as OpenQuestion;
  const asks = [ask('a', 'complete', 1), ask('b', 'open', 2), ask('c', 'in-progress', 3)];
  const line = (over: Partial<Parameters<typeof footLineOf>[0]>) => footLineOf({ asks, lists: [], questions: [], actions: [], ...over });

  test('what waits on the person, else the ask in hand, else the checklist under way, else all done', () => {
    expect(line({ questions: [question('Which one?'), question('And when?')], lists: [checklist('waiting')] })).toMatchObject({ mark: 'waiting', words: 'Which one?', more: 1, tab: 'questions' });
    expect(line({ questions: [question('Which one?', true)], lists: [checklist('done', 'waiting')] })).toMatchObject({ mark: 'waiting', words: 'Step 2', tab: 'checklist' });
    expect(line({ lists: [checklist('doing')] })).toMatchObject({ mark: 'doing', count: '1/3', words: 'Ask c', tab: 'asks' });
    const done = asks.map((one) => ({ ...one, state: 'complete' as const }));
    expect(line({ asks: done, lists: [checklist('done', 'doing')] })).toMatchObject({ mark: 'doing', count: '1/2', words: 'Step 2', tab: 'checklist' });
    expect(line({ asks: done, lists: [checklist('done')] })).toMatchObject({ mark: 'done', words: 'All 3 asks done' });
  });

  test('in hand first, the done ones last, the newest first', () => {
    expect(askOrder([ask('a', 'complete', 1), ask('b', 'complete', 9), ask('c', 'open', 2), ask('d', 'in-progress', 8)]).map((one) => one.key)).toEqual(['d', 'c', 'b', 'a']);
  });
});

describe.skipIf(!hasDom)('the panel', () => {
  let root: Root;
  let host: HTMLElement;
  const savedFetch = globalThis.fetch;
  let steps: { steps: InboxStepsWire[]; asks: InboxAsk[] };
  let marks: unknown[];
  let markAnswer: () => Response;
  const bus = createStepsBus();

  const message = (id: string, author: InboxAuthor, body: string, seq: number): InboxMessageWire => ({
    id, project_id: 'prj_1', thread_id: M1, reply_to: id === M1 ? null : M1, author, subject: id === M1 ? 'Harbor map' : null, body, created_at: at(seq), resolved_at: null, idempotency_key: null, wakes: true, seq, ...(id === M1 ? { person_seen_seq: 3 } : {}),
    questions: parseInboxQuestionBlocks(body).map((q) => ({ key: q.key, position: q.position, kind: q.kind, prompt: q.prompt, context: q.parsed.context, choices: q.parsed.choices, recommendation: null, suggested_text: null, stopped: q.stopped, holds_up: q.holds_up, asked_by_agent_id: 'ses_a', orphaned: false, state: 'open', answer: null, revision: 0, sent_revision: 0, picked_by: null, picked_at: null, sent_reply_id: null, message_id: id, superseded_by: null }) as InboxQuestion),
  });
  const THREAD: InboxThread = {
    thread_id: M1, project: { id: 'prj_1', key: 'harbor-a', name: 'harbor', root: '/work/harbor', created_at: at(0) }, subject: 'Harbor map', thread_name: null, resolved_at: null,
    messages: [message(M1, AGENT, 'The map is up.', 1), message(M2, { kind: 'person', name: null } as InboxAuthor, 'Print it on one page.', 2), message(M3, AGENT, ':::question\nHow should a late boat look?\n\n- [ ] A\n- [ ] B\n:::', 3)],
  };

  beforeEach(() => {
    marks = [];
    markAnswer = () => Response.json({ ask: { ...steps.asks[1]!, state: 'complete' } });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith('/asks')) {
        const { key, done } = JSON.parse(String(init!.body));
        marks.push({ key, done });
        return markAnswer();
      }
      if (path.endsWith('/steps') && !path.includes('/launch/')) return Response.json({ serverSession: 's', on: true, ...steps });
      if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
      if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: THREAD.project, sessions: [] });
      return Response.json({});
    }) as typeof fetch;
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    globalThis.fetch = savedFetch;
  });

  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));
  const until = async (check: () => boolean, what: string) => {
    for (let i = 0; i < 80; i += 1) {
      if (check()) return;
      await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const render = async () => {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<ThreadPane thread={THREAD} threadSteps={{ on: true, subscribe: bus.subscribe, boardCard: null }} sent={null} lookSeq={3} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />));
    await settle();
  };
  const press = async (el: Element) => {
    await act(async () => {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) el.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true, button: 0 }));
      (el as HTMLElement).click();
    });
    await settle();
  };
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
  const tabs = () => [...document.querySelectorAll('[data-ask-tab]')].map((el) => el.getAttribute('data-ask-tab'));
  const line = () => $('[data-asks-line]');

  test('one ask leaves the foot as it was; from the second the panel holds only the headers that have something', async () => {
    steps = { steps: [], asks: [ask('a', 'open', 1)] };
    await render();
    expect(line()).toBeNull();
    expect($('[data-open-questions]')).not.toBeNull();
    steps = { steps: [], asks: [ask('a', 'open', 1), ask('b', 'open', 2)] };
    act(() => bus.emit(M1));
    await until(() => !!line(), 'the panel');
    expect($('[data-open-questions]')).toBeNull();
    await press(line()!);
    expect(tabs()).toEqual(['asks', 'questions']);
    expect($('[data-ask-tab="questions"]')!.getAttribute('aria-selected')).toBe('true');
  });

  test('with no checklist under way the asks still have their line, and it opens', async () => {
    const asks = [ask('a', 'complete', 1), ask('b', 'open', 2)];
    for (const [lists, headers] of [[[], ['asks', 'questions']], [[checklist('done', 'done')], ['asks', 'checklist', 'questions']]] as const) {
      steps = { steps: [...lists], asks };
      await render();
      await until(() => !!line(), 'the panel');
      await press(line()!);
      expect(tabs()).toEqual([...headers]);
      await press($('[data-ask-tab="asks"]')!);
      expect(document.querySelectorAll('[data-ask]')).toHaveLength(2);
      if (!lists.length) {
        act(() => root.unmount());
        host.remove();
      }
    }
  });

  test('asks that arrive while the person has the questions open wait until they close them', async () => {
    steps = { steps: [], asks: [] };
    await render();
    await press($('[data-open-questions]')!);
    steps = { steps: [], asks: [ask('a', 'open', 1), ask('b', 'open', 2)] };
    act(() => bus.emit(M1));
    await settle();
    await settle();
    expect($('[data-open-questions-list]')).not.toBeNull();
    expect(line()).toBeNull();
    await press($('[data-open-questions]')!);
    await until(() => !!line(), 'the panel once the list is closed');
  });

  test('a mark shows at once, is taken back with words when it does not land, and an ask with no message is not a link', async () => {
    steps = { steps: [], asks: [ask('a', 'open', 1, { message_id: M2 }), ask('b', 'open', 2)] };
    await render();
    await until(() => !!line(), 'the panel');
    await press(line()!);
    const row = (key: string) => $(`[data-ask="${key}"]`)!;
    expect([row('a'), row('b')].map((el) => el.querySelector('.ib-ask-name')!.tagName)).toEqual(['BUTTON', 'DIV']);
    let answer = (_: Response) => {};
    markAnswer = () => new Promise<Response>((done) => (answer = done)) as unknown as Response;
    await press(row('b').querySelector('.ib-ask-mark')!);
    expect(row('b').dataset.askState).toBe('complete');
    await act(async () => answer(Response.json({ error: 'No.' }, { status: 503 })));
    await until(() => row('b').dataset.askState === 'open', 'the mark taken back');
    expect(host.textContent).toContain('The ask was not marked.');
    expect(marks).toEqual([{ key: 'b', done: true }]);
  });
});
