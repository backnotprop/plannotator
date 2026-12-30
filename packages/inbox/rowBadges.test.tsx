/**
 * What waits on the person at a list row's end, and the hover card of a
 * blocked row (approvals "inbox-row-badges", 2026-10-25, card A; and
 * "inbox-question-mark", 2026-11-08, Take 3 "Fill steps"):
 *
 *  - One question mark, `?N` (open questions), and the action box (open
 *    action items), each in one of three fill steps in today's theme colours:
 *    open (unfilled `?N`, the neutral action pill), holding up work (the amber
 *    tint pill, `.ib-b-hold`), stopped on you (the red tint pill,
 *    `.ib-b-stop`). No triangle badge.
 *  - Each mark's words: "3 questions", "Holding up work: 5 questions",
 *    "Stopped on you: 1 action item"; the face draws 99+, the words keep the
 *    exact count.
 *  - The card opens on every row with something open, after the tooltip delay
 *    and while the row has keyboard focus: its questions and action items by
 *    name, what each stops or holds up, a footer with the agent and the time.
 *    The names are read when it opens, once per thread.
 *  - The row's name stays short; the card's words ride aria-describedby.
 *  - Beside a thread and on a phone the marks end line 3, after the preview;
 *    the agents' marks are on line 1. A phone draws the marks alone: no card.
 *
 * happy-dom matches `:focus-visible` for every focus, so a keyboard focus is
 * a plain `focus()` here; a click's focus is proved in Chromium
 * (tests/e2e/inbox-row-badges.spec.ts).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { adoptSavedRows, resetListLookForTests } from './listLook';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow, InboxListSection, InboxRowWait } from '@plannotator/core/inbox-types';
import { settle, tooltipOf, unhover } from './testing/tooltip';
import { inboxApi } from './api';
import { rowMarks } from './components/RowBadge';
import { openCardModel, openCardWords, type OpenCardModel } from './components/OpenCard';
import { resetOpenItemsForTests, type OpenItem } from './components/openItems';
import { expectFocusOn } from '../../tests/helpers/focus';

// The project-first look with a preview, which draws every part these tests read.
beforeEach(() => adoptSavedRows(['smallNames'], 1));
afterEach(resetListLookForTests);
const readDecisions = inboxApi.decisions;
beforeEach(() => void (inboxApi.decisions = async () => Promise.reject(new Error('no Inbox here'))));
afterEach(() => {
  inboxApi.decisions = readDecisions;
  resetOpenItemsForTests();
});

const hasDom = typeof document !== 'undefined';
/** Focus a row as Tab does: the key, then the focus. */
const tabTo = (el: HTMLElement) =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    el.focus();
  });
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');

function wait(key: string, position: number, stopped: string | null, holds_up: string[], message_id = 'msg_stop'): InboxRowWait {
  return { message_id, key, position, prompt: `Prompt ${key}`, stopped, holds_up };
}

function row(id: string, section: InboxListRow['section'], extra: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project_id: 'prj_a',
    subject: `Subject ${id}`,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null },
    created_at: '2026-10-10T10:00:00.000Z',
    last_at: '2026-10-10T10:00:00.000Z',
    last_author: 'agent',
    message_count: 1,
    resolved_at: null,
    questions: { open: 2, picked: 0, stopped: section === 'stopped', holds_up: [], prompt: null },
    waiting_on_person: true,
    project: { id: 'prj_a', name: 'billing-svc' },
    thread_name: null,
    section,
    unread: true,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
    ...extra,
  };
}

const STOP = row('msg_stop', 'stopped', {
  thread_name: 'retry-worker',
  questions: { open: 2, picked: 0, stopped: true, holds_up: ['the retry worker', 'the admin retry view'], prompt: null },
  waits: [wait('q-11111111', 0, 'the retry worker cannot ship without this.', []), wait('q-22222222', 1, null, ['the retry worker', 'the admin retry view.'])],
});
const HOLD = row('msg_hold', 'holding', {
  thread_name: 'install-page',
  author: { kind: 'agent', host: 'opencode', session: 'ses_b', name: null },
  questions: { open: 1, picked: 0, stopped: false, holds_up: ['the install page', 'the agent table', 'the screenshots'], prompt: null },
  waits: [wait('q-33333333', 0, null, ['the install page', 'the agent table', 'the screenshots'], 'msg_hold')],
});
const WAIT = row('msg_wait', 'waiting');
/** Two agents in one thread: their pair of marks. */
const PAIR = row('msg_pair', 'waiting', {
  participants: [
    { host: 'claude-code', session: 'ses_a' },
    { host: 'codex', session: 'ses_c' },
  ],
});
/** No badge, no thread name, no count: a phone's line under the subject holds the mark alone. */
const NEWS = row('msg_news', 'new', { questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null } });
const SECTIONS: InboxListSection[] = [
  { id: 'stopped', label: 'Stopped on you', threads: [STOP] },
  { id: 'holding', label: 'Holding up work', threads: [HOLD] },
  { id: 'waiting', label: 'Waiting on you', threads: [WAIT, PAIR] },
  { id: 'new', label: 'New since you looked', threads: [NEWS] },
];

/** Only an action item stops the agent: the action box carries it, there is no question mark. */
const ACT_STOP = row('msg_actstop', 'stopped', {
  thread_name: 'key-rotation',
  questions: { open: 1, picked: 0, stopped: true, holds_up: [], prompt: null, actions: 1 },
  waits: [wait('a-11111111', 0, 'the key rotation cannot run without a session', [], 'msg_actstop')],
});
/** An action item holds up work, the question does not: the box fills, the question mark stays open. */
const ACT_HOLD = row('msg_acthold', 'holding', {
  questions: { open: 3, picked: 0, stopped: false, holds_up: ['status-page'], prompt: null, actions: 2 },
  waits: [wait('a-22222222', 0, null, ['status-page'], 'msg_acthold')],
});
/** Two action items and a question, nothing held up. */
const ACT_OPEN = row('msg_actopen', 'waiting', { questions: { open: 3, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 2 } });
/** 104 questions, three hold up work: the face draws 99+. */
const MANY = row('msg_many', 'holding', {
  questions: { open: 104, picked: 0, stopped: false, holds_up: ['r1', 'r2', 'r3'], prompt: null },
  waits: [wait('q-1', 0, null, ['r1'], 'msg_many'), wait('q-2', 1, null, ['r2'], 'msg_many'), wait('q-3', 2, null, ['r3'], 'msg_many')],
});
const MANY_OPEN = row('msg_manyopen', 'waiting', { questions: { open: 104, picked: 0, stopped: false, holds_up: [], prompt: null } });
/** A blocked row with words in place of its counts ("Answered"): it keeps its filled mark. */
const ANSWERED = row('msg_answered', 'holding', {
  answered_not_sent: true,
  questions: { open: 2, picked: 0, stopped: false, holds_up: ['deploy'], prompt: null, actions: 1 },
  waits: [wait('q-1', 0, null, ['deploy'], 'msg_answered')],
});
const STEPS: InboxListSection[] = [
  { id: 'stopped', label: 'Stopped on you', threads: [STOP, ACT_STOP] },
  { id: 'holding', label: 'Holding up work', threads: [HOLD, ACT_HOLD, MANY, ANSWERED] },
  { id: 'waiting', label: 'Waiting on you', threads: [WAIT, ACT_OPEN, MANY_OPEN] },
];

describe('each mark\'s fill step', () => {
  test('from its own waits: a question stops, an action item holds; nothing blocked, both open', () => {
    expect(rowMarks(STOP)).toEqual({ questions: 2, question: 'stop', actions: 0, action: 'open' });
    expect(rowMarks(HOLD)).toEqual({ questions: 1, question: 'hold', actions: 0, action: 'open' });
    expect(rowMarks(ACT_STOP)).toEqual({ questions: 0, question: 'open', actions: 1, action: 'stop' });
    expect(rowMarks(ACT_HOLD)).toEqual({ questions: 1, question: 'open', actions: 2, action: 'hold' });
    expect(rowMarks(ACT_OPEN)).toEqual({ questions: 1, question: 'open', actions: 2, action: 'open' });
  });

  test("the row's state always shows on a mark: an older Inbox (no waits), and a Done still in the reply draft", () => {
    expect(rowMarks({ ...STOP, waits: undefined }).question).toBe('stop');
    expect(rowMarks({ ...ACT_STOP, waits: undefined })).toEqual({ questions: 0, question: 'open', actions: 1, action: 'stop' });
    // Nothing open: the staged action item keeps the agent stopped, so the box carries it.
    const staged = row('msg_staged', 'stopped', { questions: { open: 0, picked: 0, stopped: true, holds_up: [], prompt: null, staged: 1 }, waits: [] });
    expect(rowMarks(staged)).toEqual({ questions: 0, question: 'open', actions: 1, action: 'stop' });
  });
});

const item = (id: string, text: string, extra: Partial<OpenItem> = {}): OpenItem => ({ id, action: id.includes('/a-'), text, stopped: null, holds_up: [], ...extra });
const texts = (model: OpenCardModel | null) => model?.groups.map((g) => [g.kind, g.lines.map((line) => line.text), g.more]);

describe('the card model', () => {
  test("before the read it has every line it will have, those that stop or hold up work first, and they keep their place", () => {
    const before = openCardModel(ACT_HOLD, null)!;
    expect(before.title).toBe('Holds up 1');
    expect(texts(before)).toEqual([['question', [null], 0], ['action', ['Prompt a-22222222', null], 0]]);
    const read = [item('msg_acthold/q-1', 'Which page first?'), item('msg_acthold/a-1', 'Renew the certificate'), item('msg_acthold/a-22222222', 'Prompt a-22222222', { holds_up: ['status-page'] })];
    const after = openCardModel(ACT_HOLD, read)!;
    expect(texts(after)).toEqual([['question', ['Which page first?'], 0], ['action', ['Prompt a-22222222', 'Renew the certificate'], 0]]);
    expect(after.groups[1]!.lines[0]!.holds).toBe('Status-page');
  });

  test('five lines of each, then how many more; the count is the row\'s when the read brings fewer', () => {
    const read = Array.from({ length: 104 }, (_, n) => item(`msg_manyopen/q-${n}`, `Question ${n}`));
    expect(openCardModel(MANY_OPEN, read)!.groups.map((g) => [g.lines.length, g.more])).toEqual([[5, 99]]);
    expect(texts(openCardModel(WAIT, [item('msg_wait/q-1', 'One?')]))).toEqual([['question', ['One?'], 1]]);
  });

  test("a failed read keeps the row's own words", () => {
    expect(texts(openCardModel(WAIT, 'failed'))).toEqual([['question', ['2 questions'], 0]]);
    expect(openCardWords(openCardModel(STOP, 'failed')!)).toBe('Stopped. Questions: Prompt q-11111111. Stopped: The retry worker cannot ship without this. Prompt q-22222222. Holds up: The retry worker, The admin retry view.');
    // An older Inbox names no question for what is held up.
    expect(openCardModel({ ...HOLD, waits: undefined }, 'failed')!.rest).toBe('Holds up: The install page, The agent table, The screenshots');
    expect(openCardModel({ ...STOP, waits: undefined, questions: { ...STOP.questions, holds_up: [] } }, 'failed')!.rest).toBe('The agent cannot go on until you answer');
  });

  test("one kind's card names that kind alone, and says it is held up only when its own items hold work up", () => {
    expect(openCardModel(ACT_HOLD, null, 'question')).toMatchObject({ step: 'open', title: null, rest: null });
    expect(openCardModel(ACT_HOLD, null, 'action')).toMatchObject({ step: 'hold', title: 'Holds up 1' });
    expect(openCardModel(ACT_HOLD, null, 'action')!.groups.map((g) => g.kind)).toEqual(['action']);
  });

  test('files to approve are counted with the questions and named apart', () => {
    const files = { ...WAIT, questions: { ...WAIT.questions, open: 3, approvals: 2 } };
    expect(texts(openCardModel(files, null))).toEqual([['question', [null, '2 files to approve'], 0]]);
    expect(texts(openCardModel(files, [item('msg_wait/q-1', 'One?')]))).toEqual([['question', ['One?', '2 files to approve'], 0]]);
  });

  test('nothing open, no card', () => {
    expect(openCardModel(NEWS, null)).toBeNull();
  });
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function mount(opts: { narrow?: boolean; phone?: boolean; sections?: InboxListSection[] } = {}): HTMLElement {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  host.setAttribute('data-pn-tooltip-root', '');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <InboxList
          title="Inbox"
          path={null}
          sections={opts.sections ?? SECTIONS}
          filtered={false}
          narrow={opts.narrow ?? false}
          selectedThreadId={null}
          notice={null}
          onShowNew={() => {}}
          onOpen={() => {}}
          phone={opts.phone}
        />
      </SidebarProvider>,
    ),
  );
  return host;
}

/** The open card, or null (a closing one, its popup marked data-closed, does not count: happy-dom runs no exit animation). */
const card = () =>
  [...document.querySelectorAll<HTMLElement>('[data-wait-card]')].find((c) => {
    const pop = c.closest('[data-pn-tooltip]');
    return !pop?.hasAttribute('data-closed') && !pop?.hasAttribute('data-ending-style');
  }) ?? null;

const lines = (c: HTMLElement) => [...c.querySelectorAll('[data-open-line]')].map((line) => line.textContent);

/** A row's question mark and action box, by row id; `scope` picks the row's shape. */
const qmark = (el: HTMLElement, id: string, scope = '.ib-row') => el.querySelector<HTMLElement>(`${scope}[data-thread-id="${id}"] .ib-qn`);
const abox = (el: HTMLElement, id: string, scope = '.ib-row') => el.querySelector<HTMLElement>(`${scope}[data-thread-id="${id}"] [data-action-count]`);
const said = (mark: HTMLElement | null) => mark?.querySelector('.ib-sr')!.textContent!.trim();
const face = (mark: HTMLElement | null) => mark?.querySelector('.ib-bn')!.textContent;

describe.if(hasDom)('the marks in the list', () => {
  test('the question mark: unfilled when open, the amber tint pill holding up work, the red tint pill stopped', () => {
    for (const scope of ['.ib-row', '.ib-nrow', '.ib-mrow']) {
      const el = mount({ sections: STEPS, narrow: scope === '.ib-nrow', phone: scope === '.ib-mrow' });
      const open = qmark(el, 'msg_wait', scope)!;
      expect(open.dataset.waitStep).toBe('open');
      expect(open.className).toBe('ib-c ib-qn');
      expect(face(open)).toBe('2');
      expect(said(open)).toBe('2 questions');
      const hold = qmark(el, 'msg_hold', scope)!;
      expect(hold.dataset.waitStep).toBe('hold');
      expect(hold.classList.contains('ib-badge')).toBe(true);
      expect(hold.classList.contains('ib-b-hold')).toBe(true);
      expect(face(hold)).toBe('1');
      expect(said(hold)).toBe('Holding up work: 1 question');
      const stop = qmark(el, 'msg_stop', scope)!;
      expect(stop.dataset.waitStep).toBe('stop');
      expect(stop.classList.contains('ib-b-stop')).toBe(true);
      expect(said(stop)).toBe('Stopped on you: 2 questions');
      // One mark per row: no triangle badge, no second count.
      expect(el.querySelector('[data-row-badge], svg.ib-tri')).toBeNull();
      for (const id of ['msg_wait', 'msg_hold', 'msg_stop']) expect(el.querySelectorAll(`${scope}[data-thread-id="${id}"] .ib-qn`)).toHaveLength(1);
      act(() => root!.unmount());
      host!.remove();
      root = null;
    }
  });

  test('the action box: the same steps, its number the open action items; stopped only by an action item, no question mark', () => {
    for (const scope of ['.ib-row', '.ib-nrow', '.ib-mrow']) {
      const el = mount({ sections: STEPS, narrow: scope === '.ib-nrow', phone: scope === '.ib-mrow' });
      const open = abox(el, 'msg_actopen', scope)!;
      expect(open.dataset.waitStep).toBe('open');
      expect(open.classList.contains('ib-b-act')).toBe(true);
      expect(face(open)).toBe('2');
      expect(said(open)).toBe('2 actions to do');
      const hold = abox(el, 'msg_acthold', scope)!;
      expect(hold.dataset.waitStep).toBe('hold');
      expect(hold.classList.contains('ib-b-hold')).toBe(true);
      expect(hold.classList.contains('ib-b-act')).toBe(false);
      expect(said(hold)).toBe('Holding up work: 2 action items');
      // Its question holds nothing up: it stays open beside the filled box.
      expect(qmark(el, 'msg_acthold', scope)!.dataset.waitStep).toBe('open');
      const stop = abox(el, 'msg_actstop', scope)!;
      expect(stop.dataset.waitStep).toBe('stop');
      expect(stop.classList.contains('ib-b-stop')).toBe(true);
      expect(face(stop)).toBe('1');
      expect(said(stop)).toBe('Stopped on you: 1 action item');
      expect(qmark(el, 'msg_actstop', scope)).toBeNull();
      act(() => root!.unmount());
      host!.remove();
      root = null;
    }
  });

  test('past 99 the face draws 99+, the words keep the exact count', () => {
    const el = mount({ sections: STEPS });
    const many = qmark(el, 'msg_many')!;
    expect(face(many)).toBe('99+');
    expect(said(many)).toBe('Holding up work: 104 questions');
    const open = qmark(el, 'msg_manyopen')!;
    expect(face(open)).toBe('99+');
    expect(said(open)).toBe('104 questions');
  });

  test('a blocked row with words in place of its counts keeps its filled mark, and only that one', () => {
    for (const narrow of [false, true]) {
      const el = mount({ sections: STEPS, narrow });
      const scope = narrow ? '.ib-nrow' : '.ib-row';
      const r = el.querySelector<HTMLElement>(`${scope}[data-thread-id="msg_answered"]`)!;
      expect(r.querySelector('[data-count-words]')).toBeNull();
      expect(said(qmark(el, 'msg_answered', scope))).toBe('Holding up work: 1 question');
      // The open action box gives way to the words, as the counts did before.
      expect(abox(el, 'msg_answered', scope)).toBeNull();
      act(() => root!.unmount());
      host!.remove();
      root = null;
    }
  });

  test('a blocked row keeps its coloured mark and its number in every shape; only the full-width list says it in words too', () => {
    const several = { ...HOLD, thread_id: 'msg_several', questions: { ...HOLD.questions, open: 5 } } as InboxListRow;
    const sections = [{ id: several.section, label: 'Waiting', threads: [STOP, HOLD, several] }] as InboxListSection[];
    for (const look of [['smallNames'], ['smallNames', 'titleFirst', 'projectPicture'], ['smallNames', 'hidePreview', 'titleFirst', 'projectPicture'], ['hidePreview', 'titleFirst', 'compact']]) {
      act(() => adoptSavedRows(look, 1));
      for (const shape of [{}, { narrow: true }, { phone: true }]) {
        const el = mount({ ...shape, sections });
        for (const [id, words, step, spoken, n] of [['msg_stop', 'Stopped', 'stop', 'Stopped on you: ', STOP.questions.open], ['msg_hold', 'Holds up 3', 'hold', 'Holding up work: ', HOLD.questions.open], ['msg_several', 'Holds up 3', 'hold', 'Holding up work: ', 5]] as const) {
          const where = JSON.stringify([look, shape, id]);
          const r = el.querySelector<HTMLElement>(`[data-thread-id="${id}"]`)!;
          const mark = r.querySelector<HTMLElement>('.ib-qn');
          expect([mark?.dataset.waitStep, mark?.dataset.openCount, mark && said(mark)?.startsWith(spoken)], where).toEqual([step, String(n), true]);
          expect([...r.querySelectorAll('[data-wait-words]')].map((w) => [w.textContent, w.getAttribute('aria-hidden')]), where).toEqual('narrow' in shape || 'phone' in shape ? [] : [[words, 'true']]);
        }
        act(() => root?.unmount());
        host?.remove();
      }
    }
  });

  test("the row's name stays short; the card's words are its description", () => {
    const el = mount();
    const r = el.querySelector<HTMLElement>('[data-thread-id="msg_stop"]')!;
    // The card's words alone: this list has no row actions, so no drag and no drag help (listDrops.tsx).
    const id = r.getAttribute('aria-describedby')!;
    expect(id).toBeTruthy();
    expect(r.hasAttribute('aria-roledescription')).toBe(false);
    const words = document.getElementById(id)!;
    expect(words.hidden).toBe(true);
    expect(words.textContent).toBe(openCardWords(openCardModel(STOP, null)!));
    // The words sit beside the row, not in it: its name reads as before.
    expect(r.contains(words)).toBe(false);
    expect(r.textContent).not.toContain('cannot ship');
    expect(el.querySelector('[data-thread-id="msg_wait"]')!.hasAttribute('aria-describedby')).toBe(false);
  });

  test('card A on hover of a filled mark: the header (the bubble, no triangle), one row per item, the footer', async () => {
    const el = mount();
    const text = await tooltipOf(qmark(el, 'msg_stop')!);
    expect(text).not.toBeNull();
    const c = card()!;
    expect(c.dataset.waitCard).toBe('stop');
    expect(c.querySelector<HTMLElement>('.ib-wc-tri')!.dataset.waitCardGlyph).toBe('question');
    expect(c.querySelector('.ib-wc-tri svg.ib-qbub')).not.toBeNull();
    expect(c.querySelector('svg.ib-tri')).toBeNull();
    expect(c.querySelector('.ib-wc-h')!.textContent).toBe('Stopped');
    expect(c.querySelector('.ib-wc-chip')!.textContent).toBe('retry-worker');
    expect(lines(c)).toEqual(['Prompt q-11111111Stopped: The retry worker cannot ship without this', 'Prompt q-22222222Holds up: The retry worker, The admin retry view']);
    expect(c.querySelector('.ib-wc-foot')!.textContent).toContain('Claude Code');
    unhover(qmark(el, 'msg_stop')!);
    await settle();
    expect(card() === null).toBe(true);

    // The held-up count lives in the card now.
    await tooltipOf(qmark(el, 'msg_hold')!);
    expect(card()!.querySelector('.ib-wc-h')!.textContent).toBe('Holds up 3');
    expect(card()!.querySelector('.ib-wc-foot')!.textContent).toContain('OpenCode');
  });

  test("an action item's stop: the card opens on the action box, its header the box", async () => {
    const el = mount({ sections: STEPS });
    await tooltipOf(abox(el, 'msg_actstop')!);
    const c = card()!;
    expect(c.dataset.waitCard).toBe('stop');
    expect(c.querySelector<HTMLElement>('.ib-wc-tri')!.dataset.waitCardGlyph).toBe('action');
    expect(lines(c)).toEqual(['Prompt a-11111111Stopped: The key rotation cannot run without a session']);
  });

  test('keyboard focus on the row opens the card; leaving the row closes it', async () => {
    for (const narrow of [false, true]) {
      const el = mount({ narrow });
      const r = el.querySelector<HTMLElement>(`${narrow ? '.ib-nrow' : '.ib-row'}[data-thread-id="msg_hold"]`)!;
      tabTo(r);
      await settle(50);
      expect(card()!.dataset.waitCard).toBe('hold');
      // One card, not one per trigger (the wide row's words and its mark).
      expect([...document.querySelectorAll('[data-wait-card]')].filter((c) => !c.closest('[data-pn-tooltip]')?.hasAttribute('data-closed'))).toHaveLength(1);
      // Inside the window's root, where the Soft tokens reach it.
      expect(el.contains(card())).toBe(true);
      act(() => r.blur());
      await settle();
      expect(card() === null).toBe(true);
      // A row with nothing open opens nothing.
      tabTo(el.querySelector<HTMLElement>('[data-thread-id="msg_news"]')!);
      await settle(50);
      expect(card() === null).toBe(true);
      act(() => root!.unmount());
      host!.remove();
      root = null;
    }
  });

  test('Escape closes the card and keeps focus on the row, without reaching the window; the next Escape does', async () => {
    const el = mount();
    const r = el.querySelector<HTMLElement>('[data-thread-id="msg_stop"]')!;
    tabTo(r);
    await settle(50);
    expect(card()!.dataset.waitCard).toBe('stop');
    const seen: boolean[] = [];
    const onWindow = (e: KeyboardEvent) => seen.push(e.defaultPrevented);
    window.addEventListener('keydown', onWindow);
    try {
      act(() => {
        r.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      await settle();
      expect(card() === null).toBe(true);
      expectFocusOn(r, 'the row');
      // The window's Escape (closing a thread) skips an Escape that is already used.
      expect(seen).toEqual([true]);
      // With the card closed, Escape is the window's again.
      act(() => {
        r.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(seen).toEqual([true, false]);
    } finally {
      window.removeEventListener('keydown', onWindow);
    }
    // The card comes back with the next keyboard focus.
    act(() => r.blur());
    tabTo(r);
    await settle(50);
    expect(card()!.dataset.waitCard).toBe('stop');
  });

  test('beside a thread: the marks end line 3 after a preview, or line 2 with none; the agents are on line 1', () => {
    const el = mount({ narrow: true });
    const parts = (id: string, line: string) =>
      [...el.querySelector(`.ib-nrow[data-thread-id="${id}"] ${line}`)!.children].map((c) =>
        c.classList.contains('ib-qn') ? `?${face(c as HTMLElement)}:${(c as HTMLElement).dataset.waitStep}` : c.className.split(' ')[0],
      );
    // The preview first (a named thread's subject), then the mark last.
    expect(parts('msg_stop', '.ib-l3')).toEqual(['ib-pv', '?2:stop']);
    expect(parts('msg_hold', '.ib-l3')).toEqual(['ib-pv', '?1:hold']);
    // An unnamed thread's subject is its title: no preview, so two lines, the mark at the end of the title's line
    // (#4581); nothing to count: an empty end.
    for (const id of ['msg_wait', 'msg_news']) expect(el.querySelector(`.ib-nrow[data-thread-id="${id}"] .ib-l3`)).toBeNull();
    expect(parts('msg_wait', '.ib-l2 > .ib-lend')).toEqual(['?2:open']);
    expect(parts('msg_news', '.ib-l2 > .ib-lend')).toEqual([]);
    for (const id of ['msg_stop', 'msg_hold', 'msg_wait', 'msg_pair', 'msg_news']) {
      const l = el.querySelector(`.ib-nrow[data-thread-id="${id}"]`)!;
      expect(l.querySelector('.ib-l3 .ib-mk')).toBeNull();
      expect(l.querySelector('.ib-l1 .ib-from > .ib-atiles .ib-mk')).not.toBeNull();
    }
  });

  test('a phone: the marks alone, no card; they end line 3, after the preview', async () => {
    const el = mount({ phone: true });
    const r = el.querySelector<HTMLElement>('.ib-mrow[data-thread-id="msg_hold"]')!;
    const stop = el.querySelector<HTMLElement>('.ib-mrow[data-thread-id="msg_stop"]')!;
    expect([...stop.querySelector('.ib-m3')!.children].map((c) => (c as HTMLElement).dataset.waitStep ?? c.className.split(' ')[0])).toEqual(['ib-pv', 'stop']);
    expect(stop.querySelector('.ib-m3 .ib-mk')).toBeNull();
    tabTo(r);
    await tooltipOf(qmark(el, 'msg_hold', '.ib-mrow')!);
    expect(card() === null).toBe(true);
    expect(document.getElementById(r.getAttribute('aria-describedby')!)!.textContent).toBe(openCardWords(openCardModel(HOLD, null)!));
  });

  /** The read behind the card, held until the test lets it go. */
  function heldRead() {
    const calls: { threads: readonly string[] | undefined; fresh: boolean; signal: AbortSignal | undefined; answer: (items: OpenItem[]) => void }[] = [];
    inboxApi.decisions = ((_workers, threads, fresh = false, signal) =>
      new Promise((resolve) => {
        const answer = (items: OpenItem[]) =>
          resolve({ decisions: items.map(({ id, action, text, stopped, holds_up }) => ({ id, thread: { id: id.split('/')[0] }, question: { state: 'open', kind: action ? 'action' : 'question', prompt: text, stopped, holds_up } })) } as never);
        calls.push({ threads, fresh, signal, answer });
      })) as typeof inboxApi.decisions;
    return calls;
  }
  const ACT_OPEN_READ = [item('msg_actopen/q-1', 'Which page first?'), item('msg_actopen/a-1', 'Renew the certificate'), item('msg_actopen/a-2', 'Rotate the key')];

  test('the card of a row that blocks nothing: its lines at once, their words from one read, kept for its other mark', async () => {
    const calls = heldRead();
    const el = mount({ sections: STEPS });
    expect(calls).toHaveLength(0);
    await tooltipOf(qmark(el, 'msg_actopen')!);
    expect(lines(card()!)).toEqual(['']);
    expect([...card()!.querySelectorAll('.ib-wc-sub')].map((h) => h.textContent)).toEqual(['Questions']);
    expect(calls.map((c) => [c.threads, c.fresh])).toEqual([[['msg_actopen'], false]]);
    await act(async () => calls[0]!.answer(ACT_OPEN_READ));
    expect(lines(card()!)).toEqual(['Which page first?']);
    unhover(qmark(el, 'msg_actopen')!);
    await settle();
    await tooltipOf(abox(el, 'msg_actopen')!);
    expect(lines(card()!)).toEqual(['Renew the certificate', 'Rotate the key']);
    expect(calls).toHaveLength(1);
  });

  test('keyboard focus reads once for the card and the description, which say the same; leaving ends the read', async () => {
    const calls = heldRead();
    const el = mount({ sections: STEPS });
    const r = el.querySelector<HTMLElement>('[data-thread-id="msg_actopen"]')!;
    tabTo(r);
    await settle(50);
    expect(calls).toHaveLength(1);
    await act(async () => calls[0]!.answer(ACT_OPEN_READ));
    expect(document.getElementById(r.getAttribute('aria-describedby')!)!.textContent).toBe('Questions: Which page first? Action items: Renew the certificate. Rotate the key.');
    const other = el.querySelector<HTMLElement>('[data-thread-id="msg_manyopen"]')!;
    tabTo(other);
    await settle(50);
    expect(calls).toHaveLength(2);
    act(() => other.blur());
    await settle();
    expect(calls[1]!.signal!.aborted).toBe(true);
  });

  test('each mark opens the card of its own kind', async () => {
    const el = mount({ sections: STEPS });
    const heads = () => [...card()!.querySelectorAll('.ib-wc-sub')].map((h) => h.textContent);
    await tooltipOf(abox(el, 'msg_actopen')!);
    expect(heads()).toEqual(['Action items']);
    unhover(abox(el, 'msg_actopen')!);
    await settle();
    await tooltipOf(qmark(el, 'msg_actopen')!);
    expect(heads()).toEqual(['Questions']);
  });
});
