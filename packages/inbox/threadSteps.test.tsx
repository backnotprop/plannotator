/**
 * Thread steps in the window (approval "inbox-thread-steps", 2026-11-03, A1 "Linear"):
 *
 *  - the rules (steps/model.ts): what a row says at its right (a done step's time, a note, "Waiting on you"),
 *    "3/6" counting no dropped step, "as of" only once the session ended, where "Waiting on you ›" goes (that
 *    session's open question, else its action item, else any), and the pie's wedge;
 *  - the thread's foot (ThreadPane): no button while the switch is off (and no read), "◑ 3/6" beside the open
 *    questions while it is on, the popover's rows in their states, the presence class that turns the in-progress
 *    mark, "Waiting on you ›" closing the list and ringing the question, a phone's sheet with its close;
 *  - live: a steps change for this thread (or every thread) reads again; another thread's does not, and an older
 *    answer never lands over a newer one;
 *  - the wire: `event: capabilities` reaches the window's handler.
 *
 * What regresses: steps shown (or read) with the switch off, a dropped step counted, a dead session's mark still
 * turning or no "as of", the waiting row going nowhere or to another agent's question, a list that never updates,
 * and a window that misses another window's switch.
 */
import { afterEach, beforeEach, describe, expect, jest, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAuthor, InboxListRow, InboxMessageWire, InboxProject, InboxQuestion, InboxRun, InboxStepsWire, InboxThread } from '@plannotator/core/inbox-types';
import type { OpenActionItem, OpenQuestion } from '@plannotator/core/inbox-open-questions';
import { dispatchInboxFrame, type InboxEventHandlers } from './api';
import { pieGeometry } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { stepMeta, stepsAsOf, stepsButtonList, stepsButtonMark, stepsButtonSig, stepsCount, stepsListLabels, stepsListWaits, stepsName, stepsWaitTarget, threadBoardCard } from './steps/model';
import { createStepsBus } from './steps/useThreadSteps';
import { stepsEdgeLine } from './steps/edgeLine';
import { drawOpenQuestionsForm, drawStepsFit, markFootClose } from './footFit';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { StepsButton } = (hasDom ? await import('./steps/StepsButton') : {}) as typeof import('./steps/StepsButton');
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');

const PROJECT: InboxProject = { id: 'prj_1', key: 'billing-abcdef', name: 'billing-svc', root: '/work/billing', created_at: '2026-10-22T09:00:00.000Z' };
const A: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
const B: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'codex', session: 'ses_b', name: null };
const id = (n: number) => `msg_01M5ST0000000000000000000${n}`;
const [M1, M2, M3] = [1, 2, 3].map(id) as [string, string, string];
const block = (prompt: string) => [':::question', prompt, '', '- [ ] Yes', '- [ ] No', ':::'].join('\n');

function message(n: number, author: InboxAuthor, body: string): InboxMessageWire {
  const messageId = id(n);
  const questions: InboxQuestion[] = parseInboxQuestionBlocks(body).map((q) => ({
    key: q.key,
    position: q.position,
    kind: q.kind,
    prompt: q.prompt,
    context: q.parsed.context,
    choices: q.parsed.choices,
    recommendation: null,
    suggested_text: null,
    stopped: q.stopped,
    holds_up: q.holds_up,
    asked_by_agent_id: author.kind === 'agent' ? author.session : null,
    orphaned: false,
    state: 'open',
    answer: null,
    revision: 0,
    sent_revision: 0,
    picked_by: null,
    picked_at: null,
    sent_reply_id: null,
    message_id: messageId,
    superseded_by: null,
  }));
  return {
    id: messageId,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: n === 1 ? null : M1,
    author,
    subject: n === 1 ? 'Retry worker for failed Stripe charges' : null,
    body,
    created_at: `2026-10-22T${String(9 + n).padStart(2, '0')}:15:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
    seq: n,
    ...(n === 1 ? { person_seen_seq: 3 } : {}),
    ...(questions.length > 0 ? { questions } : {}),
  };
}

/** Codex asks first (M2), Claude Code asks last (M3): "Waiting on you" from Claude Code's list must go to M3. */
const THREAD: InboxThread = {
  thread_id: M1,
  project: PROJECT,
  subject: 'Retry worker for failed Stripe charges',
  thread_name: null,
  resolved_at: null,
  messages: [message(1, A, 'Starting the retry worker.'), message(2, B, `Codex here.\n\n${block('Which region first?')}`), message(3, A, `Replay is running.\n\n${block('Ship the retry worker behind a flag?')}`)],
};

const NOW = new Date('2026-11-03T14:50:00');
const at = (h: number, m: number) => new Date(2026, 10, 3, h, m).toISOString();
function list(presence: InboxStepsWire['presence'], author = A): InboxStepsWire {
  return {
    id: `stp_${author.session}`,
    project_id: PROJECT.id,
    thread_id: M1,
    agent: author,
    updated_at: at(14, 40),
    presence,
    steps: [
      { step: 'Classify 30 days of failed charges', status: 'done', note: null, at: at(11, 5) },
      { step: 'Retry worker on pg-boss', status: 'done', note: null, at: at(13, 12) },
      { step: 'Replay the failures in staging', status: 'done', note: null, at: at(14, 44) },
      { step: 'Ship it behind a flag', status: 'waiting', note: null, at: at(14, 40) },
      { step: 'Admin retry view', status: 'doing', note: 'Starting the table', at: at(14, 44) },
      { step: 'On-call runbook entry', status: 'todo', note: null, at: at(9, 12) },
      { step: 'Retry Stripe 409s', status: 'dropped', note: 'Stripe settles them', at: at(14, 40) },
    ],
  };
}

/** The same list with the given statuses, in order (fewer steps than the list's seven). */
function withStatuses(statuses: InboxStepsWire['steps'][number]['status'][], presence: InboxStepsWire['presence'] = 'working'): InboxStepsWire {
  const base = list(presence);
  return { ...base, steps: statuses.map((status, i) => ({ ...base.steps[i]!, status })) };
}

describe('the rules (steps/model.ts)', () => {
  test('a row\'s right side: a done step\'s time, a note for the others, "Waiting on you" for a waiting one', () => {
    const steps = list('working').steps;
    expect(steps.map((s) => stepMeta(s, NOW))).toEqual([
      { kind: 'time', text: '11:05 AM', title: '11:05 AM' },
      { kind: 'time', text: '1:12 PM', title: '1:12 PM' },
      { kind: 'time', text: '2:44 PM', title: '2:44 PM' },
      { kind: 'waiting' },
      { kind: 'note', text: 'Starting the table' },
      null,
      { kind: 'note', text: 'Stripe settles them' },
    ]);
  });

  test('the head\'s Board icon opens a card that links the thread, never a cancelled one', () => {
    const cards = [
      { id: 'crd_dropped', column: 'dropped', threads: [M1], heard_at: at(10, 0), agent: A },
      { id: 'crd_live', column: 'in_progress', threads: ['msg_other', M1], heard_at: at(9, 0), agent: null },
    ];
    expect(threadBoardCard(cards, M1, 'ses_a')?.id).toBe('crd_live');
    expect(threadBoardCard(cards.slice(0, 1), M1, 'ses_a')).toBeNull();
  });

  // #3113: one thread linked to several cards; the icon opened the first card in the Board's order, another task's.
  test('the head\'s Board icon opens the card of the checklist\'s session, never another task\'s card that links the thread', () => {
    const herdr = { id: 'crd_herdr', column: 'your_review', threads: [M1], heard_at: at(9, 0), agent: B };
    const handbook = { id: 'crd_handbook', column: 'done', threads: [M1], heard_at: at(8, 0), agent: A };
    expect(threadBoardCard([herdr, handbook], M1, 'ses_a')?.id).toBe('crd_handbook');
    expect(threadBoardCard([herdr, handbook], M1, 'ses_b')?.id).toBe('crd_herdr');
    // One session with two cards on the thread: the one it wrote to last.
    const older = { ...herdr, agent: A, heard_at: at(7, 0) };
    expect(threadBoardCard([older, handbook], M1, 'ses_a')?.id).toBe('crd_handbook');
    // No card of the checklist's session: the only card on the thread, else none (no guessing between tasks).
    expect(threadBoardCard([herdr], M1, 'ses_c')?.id).toBe('crd_herdr');
    expect(threadBoardCard([herdr, handbook], M1, 'ses_c')).toBeNull();
    expect(threadBoardCard([herdr, handbook], M1, null)).toBeNull();
  });

  // Review of #2571, finding 2: two sessions of one agent must not read the same.
  test('heads: each agent\'s name; two sessions of one agent numbered in the order their lists began, kept as they tick', () => {
    const second = { ...list('working'), id: 'stp_02', agent: { ...A, session: 'ses_a2' } };
    const first = { ...list('idle'), id: 'stp_01' };
    const codex = { ...list('idle', B), id: 'stp_03' };
    expect(stepsListLabels([second, first, codex])).toEqual(['Claude Code · 2', 'Claude Code · 1', 'Codex']);
    expect(stepsListLabels([first, second])).toEqual(['Claude Code · 1', 'Claude Code · 2']);
    expect(stepsListLabels([first, codex])).toEqual(['Claude Code', 'Codex']);
  });

  test('"3/6": a dropped step is not counted; the name says whose and how far', () => {
    expect(stepsCount(list('working'))).toEqual({ done: 3, total: 6, text: '3/6' });
    expect(stepsName('Claude Code', list('working'))).toBe("Claude Code's checklist: 3 of 6 steps done");
  });

  test('"as of" only once the session ended, at the list\'s last word', () => {
    expect(stepsAsOf(list('working'), NOW)).toBeNull();
    expect(stepsAsOf(list('idle'), NOW)).toBeNull();
    expect(stepsAsOf(list('ended'), NOW)).toBe('2:40 PM');
  });

  test('"Waiting on you" goes to that session\'s open question, else its action item, else any open ask, else nowhere', () => {
    const q = (messageId: string, key: string) => ({ messageId, key }) as OpenQuestion;
    const a = (messageId: string, key: string) => ({ messageId, key }) as OpenActionItem;
    const sessionOf = (messageId: string) => (messageId === M2 ? 'ses_b' : 'ses_a');
    expect(stepsWaitTarget(null, 'ses_a', [q(M2, 'q-b'), q(M3, 'q-a')], [], sessionOf)).toEqual({ kind: 'question', messageId: M3, key: 'q-a' });
    expect(stepsWaitTarget(null, 'ses_a', [q(M2, 'q-b')], [a(M3, 'a-a')], sessionOf)).toEqual({ kind: 'action', messageId: M3, key: 'a-a' });
    expect(stepsWaitTarget(null, 'ses_a', [q(M2, 'q-b')], [], sessionOf)).toEqual({ kind: 'question', messageId: M2, key: 'q-b' });
    expect(stepsWaitTarget(null, 'ses_a', [], [], sessionOf)).toBeNull();
  });

  test('"Waiting on you" goes to the open ask the step names, while it is open; else as before', () => {
    const q = (messageId: string, key: string) => ({ id: `${messageId}/${key}`, messageId, key }) as OpenQuestion;
    const a = (messageId: string, key: string) => ({ id: `${messageId}/${key}`, messageId, key }) as OpenActionItem;
    const sessionOf = (messageId: string) => (messageId === M2 ? 'ses_b' : 'ses_a');
    const questions = [q(M3, 'q-11111111'), q(M2, 'q-22222222')];
    // Another session's question, named by the step, wins over the session's own.
    expect(stepsWaitTarget({ question: `${M2}/q-22222222` }, 'ses_a', questions, [], sessionOf)).toEqual({ kind: 'question', messageId: M2, key: 'q-22222222' });
    // An action item named by the step wins over the session's open question.
    expect(stepsWaitTarget({ question: `${M2}/a-33333333` }, 'ses_a', questions, [a(M2, 'a-33333333')], sessionOf)).toEqual({ kind: 'action', messageId: M2, key: 'a-33333333' });
    // The named ask is answered (no longer open): the session's own open question, as before.
    expect(stepsWaitTarget({ question: `${M2}/q-44444444` }, 'ses_a', questions, [], sessionOf)).toEqual({ kind: 'question', messageId: M3, key: 'q-11111111' });
    expect(stepsWaitTarget({}, 'ses_a', questions, [], sessionOf)).toEqual({ kind: 'question', messageId: M3, key: 'q-11111111' });
  });

  test('the pie: no wedge at none, a wedge past the half takes the large arc, a full disc at all', () => {
    expect(pieGeometry(0, 6, 13)).toMatchObject({ path: null, full: false });
    expect(pieGeometry(6, 6, 13)).toMatchObject({ path: null, full: true });
    expect(pieGeometry(2, 6, 13).path).toMatch(/A[\d.]+ [\d.]+ 0 0 1 /);
    expect(pieGeometry(4, 6, 13).path).toMatch(/A[\d.]+ [\d.]+ 0 1 1 /);
  });
});

// The foot button's mark (approval "inbox-checklist-spinners-2026-11-07", mock 1 and its 11:25Z addendum).
describe('the button (steps/model.ts)', () => {
  test('its mark: the amber pause while a step waits, else the spinner while one is worked on, else the pie (fresh, all done); a dropped step never counts', () => {
    expect(stepsButtonMark(withStatuses(['todo', 'todo', 'todo']))).toBeNull();
    expect(stepsButtonMark(withStatuses(['done', 'doing', 'todo']))).toBe('doing');
    expect(stepsButtonMark(withStatuses(['done', 'doing', 'waiting']))).toBe('waiting');
    expect(stepsButtonMark(withStatuses(['done', 'dropped', 'done']))).toBeNull();
    expect(stepsCount(withStatuses(['done', 'dropped', 'doing'])).text).toBe('1/2');
  });

  test('it shows a list that waits on the person first, else the newest', () => {
    const working = withStatuses(['done', 'doing']);
    const waiting = { ...withStatuses(['waiting']), id: 'stp_w' };
    expect(stepsButtonList([working, waiting])?.id).toBe('stp_w');
    expect(stepsButtonList([working])).toBe(working);
    expect(stepsButtonList([])).toBeNull();
  });

  // Review 2 of #2847: the button waits by the server's rule (`inboxStepsWaitOnPerson`).
  test('the waiting rule: never an ended session\'s list, never once the person answered (a reply or a 👍) since the list was written', () => {
    const waiting = withStatuses(['done', 'waiting', 'doing']);
    const answered = (when: string) => (since: string) => Date.parse(when) >= Date.parse(since);
    expect(stepsListWaits(waiting)).toBe(true);
    expect(stepsListWaits({ ...waiting, presence: 'ended' })).toBe(false);
    expect(stepsListWaits(waiting, answered(at(14, 45)))).toBe(false);
    expect(stepsListWaits(waiting, answered(at(14, 40)))).toBe(false);
    expect(stepsListWaits(waiting, answered(at(14, 30)))).toBe(true);
    // Answered: the step still worked on, and no "waits on you" on the line.
    expect(stepsButtonMark(waiting, answered(at(14, 45)))).toBe('doing');
    expect(stepsEdgeLine(waiting).said).toBe('Step 2 of 3 waits on you: Retry worker on pg-boss.');
    expect(stepsEdgeLine(waiting, { answeredSince: answered(at(14, 45)) }).said).toBe('Step 3 of 3 in progress: Replay the failures in staging.');
    expect(stepsButtonMark({ ...waiting, presence: 'ended' })).toBe('doing');
  });

  test('an ended session\'s old waiting list never beats a live one on the button', () => {
    const live = { ...withStatuses(['done', 'waiting']), id: 'stp_live', agent: B };
    const stale = { ...withStatuses(['waiting', 'todo'], 'ended'), id: 'stp_ended' };
    expect(stepsButtonList([stale, live])?.id).toBe('stp_live');
    expect(stepsButtonMark(stepsButtonList([stale, live])!)).toBe('waiting');
    // Only the ended one: the newest shows, with no amber.
    expect(stepsButtonList([stale])?.id).toBe('stp_ended');
    expect(stepsButtonMark(stale)).toBeNull();
  });

  test('the button\'s key changes with what it shows: another list winning, the count, the mark, "as of", "+1"', () => {
    const one = withStatuses(['done', 'doing', 'todo']);
    const other = { ...withStatuses(['waiting']), id: 'stp_w' };
    const sig = stepsButtonSig([one]);
    expect(stepsButtonSig([one])).toBe(sig);
    expect(stepsButtonSig([])).toBe('');
    expect(stepsButtonSig([one, other])).not.toBe(sig);
    expect(stepsButtonSig([one, { ...other, presence: 'ended' }])).not.toBe(sig);
    expect(stepsButtonSig([{ ...one, presence: 'ended' }])).not.toBe(sig);
    expect(stepsButtonSig([withStatuses(['done', 'done', 'doing'])])).not.toBe(sig);
    expect(stepsButtonSig([withStatuses(['done', 'waiting', 'todo'])])).not.toBe(sig);
  });
});

// The edge line (the owner's pick "D · Edge line", 2026-12-13): what each state says, from the data the window has.
describe('the edge line (steps/edgeLine.ts)', () => {
  const shown = (l: ReturnType<typeof stepsEdgeLine>) => [l.mark, l.position, l.words, l.tail];
  const doing = (presence: InboxStepsWire['presence']) => ({ ...withStatuses(['done', 'done', 'done', 'done', 'doing', 'todo', 'dropped'], presence), updated_at: at(12, 50) });

  test('each state: working on a step, waiting on the person, idle ("quiet"), ended ("as of"), all done; dropped steps not counted', () => {
    expect(shown(stepsEdgeLine(doing('working'), { now: NOW }))).toEqual(['working', 'Step 5 of 6', 'Admin retry view', '6 min']);
    expect(shown(stepsEdgeLine(list('working'), { now: NOW }))).toEqual(['waiting', 'Step 4 of 6', 'Ship it behind a flag', 'Waiting on you']);
    // Quiet counts from the later of the list's last write and the session's last message in the thread.
    expect(shown(stepsEdgeLine(doing('idle'), { now: NOW }))).toEqual(['idle', 'Step 5 of 6', 'Admin retry view', 'quiet 2 hours']);
    expect(stepsEdgeLine(doing('idle'), { now: NOW, lastHeard: at(14, 20) }).tail).toBe('quiet 30 min');
    // The Inbox's age units (core inbox-delivery-line.ts `inboxAge`): days from 24 hours; spelled out in the name.
    expect(stepsEdgeLine(doing('idle'), { now: new Date(2026, 10, 4, 13, 0) }).tail).toBe('quiet 1 day');
    expect(stepsEdgeLine(doing('idle'), { now: NOW }).spokenTail).toBe('Quiet 2 hours.');
    expect(stepsEdgeLine(doing('working'), { now: NOW }).spokenTail).toBe('6 minutes on this step.');
    // Under a minute: no time (as everywhere in the Inbox), nothing invented.
    expect(stepsEdgeLine(doing('working'), { now: new Date(2026, 10, 3, 14, 44, 30) }).tail).toBeNull();
    expect(stepsEdgeLine(doing('idle'), { now: new Date(2026, 10, 3, 14, 20, 30), lastHeard: at(14, 20) }).tail).toBe('quiet');
    expect(shown(stepsEdgeLine(doing('ended'), { now: NOW }))).toEqual(['ended', 'Step 5 of 6', 'Admin retry view', 'as of 12:50 PM']);
    expect(shown(stepsEdgeLine(withStatuses(['done', 'done', 'dropped']), { now: NOW }))).toEqual(['done', null, 'All 2 steps done', '1:12 PM']);
    // Nothing in progress: the first step not done, with no time on it.
    expect(shown(stepsEdgeLine(withStatuses(['done', 'todo', 'todo']), { now: NOW }))).toEqual(['working', 'Step 2 of 3', 'Retry worker on pg-boss', null]);
  });

  test('the live words name the step and never the time; the key moves with the step, not with time or presence', () => {
    const working = stepsEdgeLine(doing('working'), { now: NOW });
    expect(working.said).toBe('Step 5 of 6 in progress: Admin retry view.');
    expect(stepsEdgeLine(list('working'), { now: NOW }).said).toBe('Step 4 of 6 waits on you: Ship it behind a flag.');
    expect(stepsEdgeLine(doing('idle'), { now: new Date(NOW.getTime() + 3_600_000) }).key).toBe(working.key);
    const next = doing('working');
    next.steps = next.steps.map((s, i) => (i === 4 ? { ...s, status: 'done' } : i === 5 ? { ...s, status: 'doing' } : s));
    expect(stepsEdgeLine(next, { now: NOW }).key).not.toBe(working.key);
  });
});

describe('the wire', () => {
  test('`event: capabilities` reaches the window with the switch; a malformed one says nothing about it', () => {
    const heard: unknown[] = [];
    const handlers: InboxEventHandlers = { onRecord: () => {}, onStatus: () => {}, onCapabilities: (c) => void heard.push(c) };
    dispatchInboxFrame({ name: 'capabilities', id: null, data: JSON.stringify({ steps: { on: true } }) }, handlers);
    dispatchInboxFrame({ name: 'capabilities', id: null, data: JSON.stringify({ steps: { on: 'yes' } }) }, handlers);
    dispatchInboxFrame({ name: 'capabilities', id: null, data: '{' }, handlers);
    expect(heard).toEqual([{ steps: { on: true } }, {}]);
  });
});

// ── The window ──

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** What the steps read answers, and how many times it was asked. */
let answer: () => Promise<Response>;
let stepsReads = 0;

beforeEach(() => {
  if (!hasDom) return;
  stepsReads = 0;
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [list('working')] });
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    // The checklist's, not the rolling lines of an agent's work (`/launch/:id/steps`).
    if (path.endsWith('/steps') && !path.includes('/launch/')) {
      stepsReads += 1;
      return answer();
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  document.querySelectorAll('[data-steps-panel]').forEach((n) => n.closest('.ib-st-pos')?.remove());
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 80; i += 1) {
    if (check()) return;
    await settle();
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function render(options: { on?: boolean; phone?: boolean; bus?: ReturnType<typeof createStepsBus>; boardCard?: ((session: string | null) => { title: string; onOpen: () => void } | null) | null; thread?: InboxThread; run?: InboxRun | null; onAck?: () => void } = {}) {
  const bus = options.bus ?? createStepsBus();
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const draw = (run = options.run) => act(() => {
    root!.render(
      <ThreadPane
        thread={options.thread ?? THREAD}
        run={run}
        onAck={options.onAck}
        threadSteps={{ on: options.on ?? true, subscribe: bus.subscribe, boardCard: options.boardCard ?? null }}
        sent={null}
        lookSeq={3}
        phone={options.phone === true}
        onQuestions={() => {}}
        onChanged={async () => {}}
        onClose={() => {}}
        file={null}
        onOpenFile={() => {}}
        onOpenGuide={() => {}}
      />,
    );
  });
  draw();
  await settle();
  return { el: host, bus, draw };
}

const button = () => document.querySelector<HTMLButtonElement>('[data-steps-button]');
const panel = () => document.querySelector<HTMLElement>('[data-steps-panel]');
const rows = () => [...(panel()?.querySelectorAll<HTMLElement>('.ib-st-row') ?? [])];

async function press(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    el.click();
  });
}

async function openPanel() {
  await press(button()!);
  await until(() => !!panel(), 'the steps panel');
}

test.skipIf(!hasDom)('off: no button, and the steps are never read', async () => {
  await render({ on: false });
  await settle();
  expect(button()).toBeNull();
  expect(stepsReads).toBe(0);
});

// The Inbox wakes a stopped Codex itself, so its session never reads ended: only the thread's run says it stopped.
test.skipIf(!hasDom)('a stopped agent\'s unfinished checklist leaves the foot, another session\'s stays, and it is back when the agent starts again', async () => {
  const run = (state: InboxRun['state']) => ({ state, launch_id: 'lch_b', agent: 'codex', project: 'billing-svc', folder: '/work/billing', since: NOW.toISOString(), again: false, stopped_by_person: state === 'stopped', cause: null, untrusted: false, attach_command: null }) as InboxRun;
  const started = { ...message(1, { kind: 'person' } as InboxAuthor, 'Retry the failed charges.'), started_by_person: true, to: { host: 'codex', session: 'ses_b' }, launch: { id: 'lch_b', agent: 'codex', session: 'ses_b', session_ref: 'ses_b', folder: '/work/billing', scratch: false, started_at: at(14, 0) } } as unknown as InboxMessageWire;
  const steps = (...lists: InboxStepsWire[]) => async () => Response.json({ serverSession: 's', on: true, steps: lists });
  answer = steps({ ...withStatuses(['done', 'doing', 'todo'], 'idle'), id: 'stp_b', agent: B });
  const bus = createStepsBus();
  const { draw } = await render({ bus, thread: { ...THREAD, messages: [started] }, run: run('working') });
  await until(() => !!button(), 'the checklist');
  draw(run('stopped'));
  expect(button()).toBeNull();
  draw(run('starting'));
  expect(button()).not.toBeNull();
  draw(run('stopped'));
  answer = steps({ ...withStatuses(['done', 'doing', 'todo'], 'idle'), id: 'stp_b', agent: B }, withStatuses(['done', 'doing', 'todo'], 'working'));
  act(() => bus.emit('*'));
  await until(() => !!button(), 'the other session\'s checklist');
  expect(button()!.getAttribute('aria-label')).toStartWith("Claude Code's checklist");
});

const lineText = () => [...button()!.querySelectorAll('.ib-st-at:not(.ib-st-dot), .ib-st-name, [data-steps-tail]')].map((n) => n.textContent);
const said = () => document.querySelector('[data-steps-said]')!.textContent;

test.skipIf(!hasDom)('on: the edge line after the open questions, named for whose steps and which step, with the amber pause while a step waits; a list cleared to nothing shows nothing', async () => {
  const { el } = await render();
  await until(() => !!button(), 'the steps button');
  const foot = [...el.querySelectorAll<HTMLElement>('[data-foot-buttons] > *')];
  const oq = foot.findIndex((n) => n.hasAttribute('data-open-questions'));
  expect(oq).toBeGreaterThanOrEqual(0);
  expect(foot[oq + 1]).toBe(button()!.closest<HTMLElement>('[data-steps-line]')!);
  expect(lineText()).toEqual(['Step 4 of 6', 'Ship it behind a flag', 'Waiting on you']);
  expect(button()!.getAttribute('aria-label')).toBe("Claude Code's checklist: 3 of 6 steps done. Step 4 of 6 waits on you: Ship it behind a flag.");
  expect(button()!.querySelector('[data-step-mark]')!.getAttribute('data-step-mark')).toBe('waiting');
  // Opening the thread is not a change: nothing moves and nothing is said.
  expect(button()!.querySelector('[data-moved]')).toBeNull();
  expect(said()).toBe('');
  act(() => root?.unmount());
  host?.remove();
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [{ ...list('working'), steps: [] }] });
  await render();
  await until(() => stepsReads >= 2, 'the second read');
  await settle();
  expect(button()).toBeNull();
  expect(document.querySelector('[data-steps-line]')).toBeNull();
});

test.skipIf(!hasDom)('a new step: the words move once and the live region says the step; time and presence alone say nothing; idle is still', async () => {
  const first = withStatuses(['done', 'doing', 'todo']);
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [first] });
  const { bus } = await render();
  await until(() => !!button(), 'the steps button');
  expect(said()).toBe('');
  // The session stops: the dot empties (a class, no animation), and the step is the same, so nothing is said.
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [{ ...first, presence: 'idle' }] });
  act(() => bus.emit(M1));
  await until(() => button()!.getAttribute('data-steps-state') === 'idle', 'idle');
  expect(button()!.querySelector('[data-moved], .ib-stg-spin')).toBeNull();
  expect(button()!.querySelector('[data-steps-tail]')!.textContent).toMatch(/^quiet /);
  expect(said()).toBe('');
  // The next step starts.
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [withStatuses(['done', 'done', 'doing'])] });
  act(() => bus.emit(M1));
  await until(() => said() !== '', 'the step said');
  expect(said()).toBe('Step 3 of 3 in progress: Replay the failures in staging.');
  expect(button()!.querySelector('[data-moved]')).not.toBeNull();
  expect(button()!.getAttribute('aria-label')).toStartWith("Claude Code's checklist: 2 of 3 steps done. Step 3 of 3 in progress: Replay the failures in staging.");
  // Back to the step it first showed: a change too, so it is said again.
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [first] });
  act(() => bus.emit(M1));
  await until(() => said() === 'Step 2 of 3 in progress: Retry worker on pg-boss.', 'the first step said again');
  expect(button()!.querySelector('[data-moved]')).not.toBeNull();
});

test.skipIf(!hasDom)('the name shimmers only while the session works on that step: never waiting, next or idle; never in what is said', () => {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => void (root = createRoot(host!)));
  const live = (list: InboxStepsWire) => {
    act(() => root!.render(<StepsButton lists={[list]} phone={false} onWaiting={() => null} />));
    return [...button()!.querySelectorAll('[data-steps-live]')].map((n) => n.textContent);
  };
  expect(live(withStatuses(['done', 'doing', 'todo']))).toEqual(['Retry worker on pg-boss']);
  expect(said()).toBe('');
  expect(live(list('working'))).toEqual([]);
  expect(live(withStatuses(['done', 'todo', 'todo']))).toEqual([]);
  expect(live(withStatuses(['done', 'doing', 'todo'], 'idle'))).toEqual([]);
});

test.skipIf(!hasDom)("each waiting step's link goes by its own step, in a thread's checklist and in the coordinator's chat", () => {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const two = withStatuses(['waiting', 'waiting', 'todo']);
  two.steps = two.steps.map((step, i) => (i < 2 ? { ...step, question: `${M1}/q-${i}1111111` } : step));
  for (const chat of [false, true]) {
    const went: (string | undefined)[] = [];
    act(() => void (root = createRoot(host!)));
    act(() => root!.render(<StepsButton lists={[two]} chat={chat} phone={false} onWaiting={(_list, step) => () => void went.push(step?.question)} />));
    for (const i of [0, 1]) {
      act(() => button()!.click());
      act(() => document.querySelectorAll<HTMLElement>('[data-steps-waiting]')[i]!.click());
    }
    expect(went).toEqual([`${M1}/q-01111111`, `${M1}/q-11111111`]);
    act(() => root!.unmount());
  }
  root = null;
});

test.skipIf(!hasDom)("the shimmer band's half-width follows the name's length, 2 px a character; no band off the working step", () => {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => void (root = createRoot(host!)));
  const spread = (list: InboxStepsWire) => {
    act(() => root!.render(<StepsButton lists={[list]} phone={false} onWaiting={() => null} />));
    return (button()!.querySelector('.ib-st-name') as HTMLElement).style.getPropertyValue('--ib-st-spread');
  };
  const named = (step: string) => {
    const l = withStatuses(['done', 'doing', 'todo']);
    l.steps[1] = { ...l.steps[1]!, step };
    return l;
  };
  expect(spread(named('Retry worker on pg-boss'))).toBe('46px');
  expect(spread(named('Ship it'))).toBe('14px');
  expect(spread(named('Reconcile the acme supplier invoices against the bank export'))).toBe('120px');
  expect(spread(withStatuses(['done', 'doing', 'todo'], 'idle'))).toBe('');
  expect(spread(list('working'))).toBe('');
});

test.skipIf(!hasDom)('the groups close up by the width and the words alone: the same row is marked the same whether it grew or shrank to it, and keeps the fit it had', () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  host.innerHTML = '<div data-foot-row=""><div data-foot-buttons=""><button data-open-questions="" data-oq-n="6"><span data-oq-words=""></span></button><span class="ib-st-edge"><button><span class="ib-st-name">Retry worker on pg-boss</span></button></span></div></div>';
  const row = host.querySelector<HTMLElement>('[data-foot-row]')!;
  const buttons = host.querySelector<HTMLElement>('[data-foot-buttons]')!;
  const oq = host.querySelector<HTMLElement>('[data-open-questions]')!;
  const name = host.querySelector<HTMLElement>('.ib-st-name')!;
  // The name needs 150 px; each fit the row draws (the row's steps step, the step line narrowed, the count) gives it room.
  name.getBoundingClientRect = () => ({ width: 100 }) as DOMRect;
  Object.defineProperty(name, 'scrollWidth', { get: () => 150 });
  Object.defineProperty(name, 'clientWidth', { get: () => 100 + (row.hasAttribute('data-fit') ? 20 : 0) + (buttons.hasAttribute('data-steps-fit') ? 30 : 0) + (oq.getAttribute('data-label-form') === 'count' ? 40 : 0) });
  const drawn = () => [row.getAttribute('data-fit'), buttons.hasAttribute('data-steps-fit'), oq.getAttribute('data-label-form'), oq.hasAttribute('data-fit-tight'), oq.textContent];
  const marked = () => (markFootClose(buttons), buttons.hasAttribute('data-foot-close'));
  // Grown from narrow: drawn at the tightest fit.
  row.setAttribute('data-fit', 'keys edit steps');
  drawStepsFit(buttons, true);
  drawOpenQuestionsForm(oq, { form: 'count', tight: true });
  expect(marked()).toBe(true);
  expect(drawn()).toEqual(['keys edit steps', true, 'count', true, '6']);
  // Shrunk from wide: the same.
  row.removeAttribute('data-fit');
  drawStepsFit(buttons, false);
  drawOpenQuestionsForm(oq, { form: 'full', tight: false });
  expect(marked()).toBe(true);
  expect(drawn()).toEqual([null, false, 'full', false, '6 open questions']);
});

test.skipIf(!hasDom)('the checklist gone, the marks its fit left on the row go with it', () => {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => void (root = createRoot(host!)));
  const draw = (shown: boolean) => act(() => root!.render(<div data-foot-buttons="">{shown && <StepsButton lists={[list('working')]} phone={false} onWaiting={() => null} />}</div>));
  draw(true);
  const buttons = host.querySelector<HTMLElement>('[data-foot-buttons]')!;
  buttons.setAttribute('data-foot-close', '');
  buttons.setAttribute('data-steps-fit', '');
  draw(false);
  expect([buttons.hasAttribute('data-foot-close'), buttons.hasAttribute('data-steps-fit')]).toEqual([false, false]);
});

test.skipIf(!hasDom)('with the draft note the whole row fits itself, and the groups close mark is made fresh there: one left by a narrower width goes', async () => {
  // A pick waits (the draft note shows) and Codex's question is open: the row's fit draws the open questions' form.
  const picked: InboxThread = { ...THREAD, messages: THREAD.messages.map((m) => (m.id === M3 ? { ...m, questions: m.questions!.map((q) => ({ ...q, state: 'picked' as const, answer: { v: 1 as const, key: q.key, kind: 'single' as const, prompt: q.prompt, selected: ['Yes'] }, revision: 1 })) } : m)) };
  let width = 900;
  const saved = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this.closest('[data-foot-row]') ? ({ left: 0, right: width, top: 0, bottom: 20, width, height: 20, x: 0, y: 0 } as DOMRect) : saved.call(this);
  };
  try {
    const { bus } = await render({ thread: picked });
    await until(() => !!button() && !!document.querySelector('[data-foot-status]') && !!document.querySelector('[data-open-questions]'), 'the step line, the open questions and the draft note');
    const buttons = document.querySelector<HTMLElement>('[data-foot-buttons]')!;
    buttons.setAttribute('data-foot-close', '');
    width = 1000;
    answer = async () => Response.json({ serverSession: 's', on: true, steps: [withStatuses(['done', 'done', 'doing'])] });
    act(() => bus.emit(M1));
    await until(() => !buttons.hasAttribute('data-foot-close'), 'the close mark made fresh');
  } finally {
    HTMLElement.prototype.getBoundingClientRect = saved;
  }
});

test.skipIf(!hasDom)('the time on the step follows the clock once a minute with no new read; never while the tab is hidden; none without a time; gone on unmount', () => {
  const T0 = new Date(2026, 10, 3, 15, 0).getTime();
  const fresh = withStatuses(['done', 'doing', 'todo']);
  fresh.steps[1] = { ...fresh.steps[1]!, at: new Date(T0 - 30_000).toISOString() };
  const visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  const showTab = (state: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  };
  const tail = () => button()!.querySelector('[data-steps-tail]')?.textContent ?? null;
  const clockAt = (ms: number) => void setSystemTime(new Date(T0 + ms));
  jest.useFakeTimers();
  clockAt(0);
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const draw = (lists: InboxStepsWire[]) => act(() => root!.render(<StepsButton lists={lists} phone={false} onWaiting={() => null} />));
  try {
    act(() => void (root = createRoot(host!)));
    draw([fresh]);
    expect(tail()).toBeNull();
    // The fake timers move the clock with them.
    act(() => void jest.advanceTimersByTime(60_000));
    expect(tail()).toBe('1 min');
    expect(said()).toBe('');
    // Hidden: no timer runs, so the words stay; shown again: drawn at once.
    showTab('hidden');
    expect(jest.getTimerCount()).toBe(0);
    act(() => void jest.advanceTimersByTime(4 * 60_000));
    expect(tail()).toBe('1 min');
    showTab('visible');
    expect(tail()).toBe('5 min');
    expect(jest.getTimerCount()).toBe(1);
    // A line with no time (the step waits on the person) runs no tick.
    draw([list('working')]);
    expect(tail()).toBe('Waiting on you');
    expect(jest.getTimerCount()).toBe(0);
    draw([fresh]);
    expect(jest.getTimerCount()).toBe(1);
    act(() => root!.unmount());
    root = null;
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
    setSystemTime();
    if (visibility) Object.defineProperty(document, 'visibilityState', visibility);
    else delete (document as unknown as { visibilityState?: unknown }).visibilityState;
  }
});

test.skipIf(!hasDom)('the panel: "Checklist 3/6", one row per step in its state, times and notes at the right; the mark turns while the session works', async () => {
  await render();
  await until(() => !!button(), 'the steps button');
  await openPanel();
  const head = panel()!.querySelector('[data-steps-head]')!;
  expect(head.textContent).toBe('Checklist3/6');
  // "Checklist" is never cut, so no tooltip repeats it.
  expect(head.querySelector('.ib-st-lbl')!.hasAttribute('title')).toBe(false);
  expect(panel()!.querySelector('[data-steps-as-of]')).toBeNull();
  expect(rows().map((r) => [r.dataset.stepStatus, r.querySelector('.ib-st-t')!.textContent, r.querySelector('.ib-st-m')?.textContent ?? ''])).toEqual([
    ['done', 'Classify 30 days of failed charges', expect.stringMatching(/^11:05 AM$|^Nov 3(, \d{4})?$/)],
    ['done', 'Retry worker on pg-boss', expect.any(String)],
    ['done', 'Replay the failures in staging', expect.any(String)],
    ['waiting', 'Ship it behind a flag', 'Waiting on you'],
    ['doing', 'Admin retry view', 'Starting the table'],
    ['todo', 'On-call runbook entry', ''],
    ['dropped', 'Retry Stripe 409s', 'Stripe settles them'],
  ]);
  expect(rows()[6]!.getAttribute('aria-label')).toBe('Retry Stripe 409s, dropped: Stripe settles them');
  expect(panel()!.querySelector('[data-steps-group]')!.className).toContain('ib-st-working');
});

test.skipIf(!hasDom)('only a checklist under way shows beside Reply: none once every step is over or its session ended; one that ends while it is read stays until it is closed', async () => {
  const over = [{ ...list('working'), steps: list('working').steps.slice(0, 3) }, list('ended', B)];
  answer = async () => Response.json({ serverSession: 's', on: true, steps: over });
  const { bus } = await render();
  await until(() => stepsReads > 0, 'the steps read');
  await settle();
  expect(button()).toBeNull();

  answer = async () => Response.json({ serverSession: 's', on: true, steps: [list('working')] });
  act(() => bus.emit(M1));
  await until(() => !!button(), 'the steps button');
  await openPanel();
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [list('ended')] });
  act(() => bus.emit('presence'));
  await until(() => !!panel()!.querySelector('.ib-st-ended[data-steps-group]'), 'the session to end');
  expect(panel()!.querySelector('.ib-st-working')).toBeNull();
  expect(panel()!.querySelector('[data-steps-as-of]')!.textContent).toMatch(/^as of /);
  await press(button()!);
  await until(() => !button(), 'the line to go');
});

test.skipIf(!hasDom)('"Waiting on you ›" closes the list and rings the question of that session, not another agent\'s', async () => {
  const { el } = await render();
  await until(() => !!button(), 'the steps button');
  await openPanel();
  await act(async () => panel()!.querySelector<HTMLButtonElement>('[data-steps-waiting]')!.click());
  await until(() => !panel(), 'the panel to close');
  await until(() => !!el.querySelector(`[data-message-id="${M3}"] [data-question-key].ib-q-target`), "Claude Code's question ringed");
  expect(el.querySelector(`[data-message-id="${M2}"] [data-question-key].ib-q-target`)).toBeNull();
});

// Review 2 of #2847: the button waits by the row's rule; a 👍 Looks good (or a reply) after the list is an answer.
test.skipIf(!hasDom)('answered: a 👍 on the agent\'s message after the list was written ends the amber and the name\'s "waiting on you"; one from before does not', async () => {
  const acked = (when: string): InboxThread => ({
    ...THREAD,
    messages: THREAD.messages.map((m, i) => (i === 2 ? { ...m, ack: { label: 'Looks good', at: when, read_seq: 3 } } : m)),
  });
  await render({ thread: acked(at(14, 45)) });
  await until(() => !!button(), 'the steps button');
  expect(button()!.getAttribute('data-steps-state')).toBe('working');
  expect(button()!.getAttribute('aria-label')).toStartWith("Claude Code's checklist: 3 of 6 steps done. Step 5 of 6 in progress: Admin retry view.");
  act(() => root?.unmount());
  host?.remove();
  await render({ thread: acked(at(14, 30)) });
  await until(() => !!button(), 'the steps button');
  expect(button()!.querySelector('[data-step-mark]')!.getAttribute('data-step-mark')).toBe('waiting');
  expect(button()!.getAttribute('aria-label')).toBe("Claude Code's checklist: 3 of 6 steps done. Step 4 of 6 waits on you: Ship it behind a flag.");
});

test.skipIf(!hasDom)('two sessions: each list under its agent\'s name; the button shows the one waiting on the person, else the newest', async () => {
  // Codex's list is the newest but waits on nobody; Claude Code's waits on the person, so the button shows it.
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [{ ...list('idle', B), steps: list('idle', B).steps.slice(0, 2) }, list('working')] });
  await render();
  await until(() => !!button(), 'the steps button');
  // "+1": another session's list is there too, and the button's name says so.
  expect(button()!.querySelector('[data-steps-more]')!.textContent).toBe('+1');
  expect(button()!.getAttribute('aria-label')).toEndWith('And 1 more checklist.');
  await openPanel();
  expect(button()!.getAttribute('aria-label')).toStartWith("Claude Code's checklist");
  // The panel keeps the server's order (the newest first).
  expect([...panel()!.querySelectorAll('.ib-st-lbl')].map((n) => n.textContent)).toEqual(['Codex', 'Claude Code']);
  // A name can be cut with an ellipsis: its title says it whole.
  expect([...panel()!.querySelectorAll('.ib-st-lbl')].map((n) => n.getAttribute('title'))).toEqual(['Codex', 'Claude Code']);
  expect(panel()!.getAttribute('aria-label')).toBe('Checklist');
});

// #4271: an ended session's old list beside a live one hid which list is current. It starts folded to its head
// ("3/6 · as of"), its head opens it, and it stays open when the list closes and opens again.
test.skipIf(!hasDom)('an ended list beside a live one starts folded, its head opens it and it stays open', async () => {
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [list('working'), list('ended', B)] });
  await render();
  await until(() => !!button(), 'the steps button');
  await openPanel();
  const group = (session: string) => panel()!.querySelector<HTMLElement>(`[data-steps-group="${session}"]`)!;
  const steps = (session: string) => group(session).querySelectorAll('[data-step-status]').length;
  const fold = () => group('ses_b').querySelector<HTMLButtonElement>('button[data-steps-fold]')!;
  expect(steps('ses_a')).toBe(7);
  expect(group('ses_a').querySelector('[data-steps-fold]')).toBeNull();
  expect(steps('ses_b')).toBe(0);
  expect(fold().getAttribute('aria-expanded')).toBe('false');
  expect(fold().querySelector('[data-steps-as-of]')).not.toBeNull();
  // Its chevron right after the words, before the space that fills the line.
  expect(fold().querySelector('.ib-fold-chev')!.previousElementSibling!.matches('[data-steps-as-of]')).toBe(true);

  await act(async () => fold().click());
  expect(fold().getAttribute('aria-expanded')).toBe('true');
  expect(steps('ses_b')).toBe(7);
  await press(button()!);
  await until(() => !panel(), 'the panel to close');
  await openPanel();
  expect(steps('ses_b')).toBe(7);
  await act(async () => fold().click());
  expect(steps('ses_b')).toBe(0);
  expect(steps('ses_a')).toBe(7);
});

// A session ending, or starting, while the list is open never folds or opens what the person is reading; the rule
// applies again the next time it opens.
test.skipIf(!hasDom)('a session that ends or starts while the list is open leaves every list as it is until it opens again', async () => {
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [list('working'), list('ended', B)] });
  const { bus } = await render();
  await until(() => !!button(), 'the steps button');
  await openPanel();
  const group = (session: string) => panel()!.querySelector<HTMLElement>(`[data-steps-group="${session}"]`)!;
  const steps = (session: string) => group(session).querySelectorAll('[data-step-status]').length;
  const reopen = async () => {
    await press(button()!);
    await until(() => !panel(), 'the panel to close');
    await openPanel();
  };
  expect(steps('ses_b')).toBe(0);

  // A live session ends beside another live one: its list stays open, with a head that can fold it.
  const C: typeof A = { ...A, session: 'ses_c' };
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [list('ended'), list('ended', B), list('working', C)] });
  act(() => bus.emit('presence'));
  await until(() => group('ses_a').dataset.presence === 'ended' && !!panel()!.querySelector('[data-steps-group="ses_c"]'), 'the live session to end');
  expect(steps('ses_a')).toBe(7);
  expect(group('ses_a').querySelector('[data-steps-fold]')!.getAttribute('aria-expanded')).toBe('true');
  expect(steps('ses_b')).toBe(0);

  answer = async () => Response.json({ serverSession: 's', on: true, steps: [list('ended'), list('ended', B)] });
  act(() => bus.emit('presence'));
  await until(() => !panel()!.querySelector('[data-steps-group="ses_c"]'), 'the last live session to go');
  expect(steps('ses_a')).toBe(7);
  expect(steps('ses_b')).toBe(0);
  expect(group('ses_b').querySelector('[data-steps-fold]')!.getAttribute('aria-expanded')).toBe('false');

  answer = async () => Response.json({ serverSession: 's', on: true, steps: [list('working'), list('ended', B)] });
  act(() => bus.emit('presence'));
  await until(() => group('ses_a').dataset.presence === 'working', 'the session to come back');
  await act(async () => group('ses_b').querySelector<HTMLButtonElement>('[data-steps-fold]')!.click());
  expect(steps('ses_b')).toBe(7);
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [list('ended'), list('ended', B), list('working', C)] });
  act(() => bus.emit('presence'));
  await until(() => group('ses_a').dataset.presence === 'ended', 'the session to end again');
  expect(steps('ses_a')).toBe(7);
  await reopen();
  expect(steps('ses_a')).toBe(0);
});

// Part 4: "the head reads Steps ◑ 3/6 plus a small Board icon that opens the thread's card".
test.skipIf(!hasDom)('the head\'s Board icon: there only when a card links the thread; it closes the list and opens the card', async () => {
  await render();
  await until(() => !!button(), 'the steps button');
  await openPanel();
  expect(panel()!.querySelector('[data-steps-card]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  document.querySelectorAll('[data-steps-panel]').forEach((n) => n.closest('.ib-st-pos')?.remove());

  const opened: string[] = [];
  await render({ boardCard: () => ({ title: 'Stripe retry worker', onOpen: () => opened.push('crd_stripe') }) });
  await until(() => !!button(), 'the steps button');
  await openPanel();
  const icon = panel()!.querySelector<HTMLButtonElement>('[data-steps-card]')!;
  expect(icon.closest('[data-steps-head]')).not.toBeNull();
  expect(icon.getAttribute('aria-label')).toBe('Open “Stripe retry worker” on the Board');
  await act(async () => icon.click());
  await until(() => !panel(), 'the panel to close');
  expect(opened).toEqual(['crd_stripe']);
});

// #3113: the icon sits in the first list's head, so it opens that list's session's card, even while the button shows
// another session's list (the one waiting on the person).
test.skipIf(!hasDom)('the head\'s Board icon opens the card of the session whose list it heads', async () => {
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [{ ...list('idle', B), steps: list('idle', B).steps.slice(0, 2) }, list('working')] });
  const opened: string[] = [];
  const cards: Record<string, string> = { ses_a: 'Retry worker', ses_b: 'Region rollout' };
  await render({ boardCard: (session) => (session && cards[session] ? { title: cards[session]!, onOpen: () => opened.push(session) } : null) });
  await until(() => !!button(), 'the steps button');
  await openPanel();
  const icon = panel()!.querySelector<HTMLButtonElement>('[data-steps-card]')!;
  expect(icon.closest('[data-steps-group]')!.getAttribute('data-steps-group')).toBe('ses_b');
  expect(icon.getAttribute('aria-label')).toBe('Open “Region rollout” on the Board');
  await act(async () => icon.click());
  await until(() => !panel(), 'the panel to close');
  expect(opened).toEqual(['ses_b']);
});

test.skipIf(!hasDom)('a phone: the sheet over a scrim, with a close', async () => {
  await render({ phone: true });
  await until(() => !!button(), 'the steps button');
  await openPanel();
  expect(panel()!.closest('.ib-st-pos')!.hasAttribute('data-phone')).toBe(true);
  expect(document.querySelector('[data-steps-scrim]')).not.toBeNull();
  await act(async () => document.querySelector<HTMLElement>('[data-steps-close]')!.click());
  await until(() => !panel(), 'the sheet to close');
});

// Review of #2571, finding 3: presence moves often; a thread showing no list has nothing it could change.
test.skipIf(!hasDom)('live: presence moving reads again only while a list shows', async () => {
  const { bus } = await render();
  await until(() => !!button(), 'the steps button');
  const reads = stepsReads;
  act(() => bus.emit('presence'));
  await until(() => stepsReads === reads + 1, 'a presence read');
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [] });
  act(() => bus.emit(M1));
  await until(() => !button(), 'the list cleared');
  const cleared = stepsReads;
  act(() => bus.emit('presence'));
  await settle();
  expect(stepsReads).toBe(cleared);
  // A catch-up still reads (a steps line may have come meanwhile).
  act(() => bus.emit('*'));
  await until(() => stepsReads === cleared + 1, 'a catch-up read');
});

test.skipIf(!hasDom)('live: a change for this thread or every thread reads again; another thread\'s does not; an older answer never lands last', async () => {
  const { bus } = await render();
  await until(() => !!button(), 'the steps button');
  const reads = stepsReads;
  act(() => bus.emit('msg_another'));
  await settle();
  expect(stepsReads).toBe(reads);
  // The next read is slow and says 3/6; the one after it is quick and says 4/6: 4/6 stays.
  let release: () => void = () => {};
  answer = () => new Promise<Response>((done) => (release = () => done(Response.json({ serverSession: 's', on: true, steps: [list('working')] }))));
  act(() => bus.emit(M1));
  await until(() => stepsReads === reads + 1, 'a read for this thread');
  const four = list('working');
  four.steps[4] = { ...four.steps[4]!, status: 'done' };
  answer = async () => Response.json({ serverSession: 's', on: true, steps: [four] });
  act(() => bus.emit('*'));
  const count = () => button()!.getAttribute('aria-label')!.split('.')[0];
  await until(() => count() === "Claude Code's checklist: 4 of 6 steps done", 'the newer list');
  release();
  await settle();
  await settle();
  expect(count()).toBe("Claude Code's checklist: 4 of 6 steps done");
});

// Break-ui #1: the step row's class once was `.ib-st`, which is also the foot's status words (the draft note, the
// archived note), Settings → Archived and the Open in caret: its padding and hover moved all of them. Checked with the
// window's own stylesheet, so a rule that reaches them again fails here.
test.skipIf(!hasDom)('the checklist\'s row styles never reach the foot\'s status words', async () => {
  const css = await Bun.file(new URL('./inbox.css', import.meta.url)).text();
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  const box = document.createElement('div');
  box.className = 'pn-inbox';
  box.innerHTML = '<div class="ib-acts"><span class="ib-draft-foot"><span class="ib-st">Your reply, 4 picks</span></span></div><ul class="ib-sts"><li class="ib-st-row">Replay</li></ul>';
  document.body.appendChild(box);
  try {
    const status = getComputedStyle(box.querySelector('.ib-st')!);
    const row = getComputedStyle(box.querySelector('.ib-st-row')!);
    // The stylesheet is in force: the step row has its 10 px sides.
    expect(row.paddingLeft).toBe('10px');
    expect(status.paddingLeft === '' || status.paddingLeft === '0px').toBe(true);
    expect(status.display).not.toBe('flex');
  } finally {
    box.remove();
    style.remove();
  }
});

// Break-ui #2: on a phone every done time read "2:…". A time never shrinks; a note does, except the step in hand's,
// which goes under its name in full (the status line's press, 2026-12-18).
test.skipIf(!hasDom)('a step\'s time keeps its width; only a note gives way, and the doing step\'s note is whole', async () => {
  const css = await Bun.file(new URL('./inbox.css', import.meta.url)).text();
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  await render();
  await until(() => !!button(), 'the steps button');
  await openPanel();
  try {
    const done = rows().find((r) => r.dataset.stepStatus === 'done')!.querySelector<HTMLElement>('.ib-st-m')!;
    const noted = rows().find((r) => r.dataset.stepStatus === 'dropped')!.querySelector<HTMLElement>('.ib-st-m')!;
    const doing = getComputedStyle(rows().find((r) => r.dataset.stepStatus === 'doing')!.querySelector<HTMLElement>('.ib-st-m')!);
    expect(getComputedStyle(done).flexShrink).toBe('0');
    expect(getComputedStyle(noted).flexShrink).toBe('1');
    expect([doing.flexBasis, doing.whiteSpace]).toEqual(['100%', 'normal']);
    // The step's own words read in their own direction (an Arabic step starts at its right).
    expect(rows()[0]!.querySelector('.ib-st-t')!.getAttribute('dir')).toBe('auto');
  } finally {
    style.remove();
  }
});

// Amendment 3: the checklist gives way first ("Step 3 of 6" and its chevron), from the row's `steps` step or the
// buttons' own fit; on a phone a step's words wrap to two lines in the sheet. Checked with the window's stylesheet.
// The edge line is text at rest: no surface or border of its own (Reply's hover surface under the pointer or open).
test.skipIf(!hasDom)('the stylesheet: the line is text at rest; "Step 3 of 6" and the chevron go at the steps fit; phone steps wrap to two lines', async () => {
  const css = await Bun.file(new URL('./inbox.css', import.meta.url)).text();
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  const box = document.createElement('div');
  box.className = 'pn-inbox';
  const chev = '<span class="ib-st-edge"><button class="ib-btn ib-st-line"><span class="ib-st-words"><span class="ib-st-at">Step 3 of 6</span></span><span class="ib-oq-chev">v</span></button></span>';
  box.innerHTML = [
    `<div class="ib-pfoot"><div class="ib-footrow" data-k="plain"><div class="ib-footbtns">${chev}</div></div></div>`,
    `<div class="ib-pfoot"><div class="ib-footrow" data-fit="keys skip edit steps" data-k="row"><div class="ib-footbtns">${chev}</div></div></div>`,
    `<div class="ib-pfoot"><div class="ib-footrow" data-k="own"><div class="ib-footbtns" data-steps-fit="">${chev}</div></div></div>`,
    '<div class="ib-oq-pos" data-phone=""><ul class="ib-sts"><li class="ib-st-row"><span class="ib-st-t" data-k="sheet">A long step</span></li></ul></div>',
    '<div class="ib-oq-pos"><ul class="ib-sts"><li class="ib-st-row"><span class="ib-st-t" data-k="desk">A long step</span></li></ul></div>',
  ].join('');
  document.body.appendChild(box);
  try {
    const chevOf = (k: string) => getComputedStyle(box.querySelector(`[data-k="${k}"] .ib-oq-chev`)!).display;
    expect(chevOf('plain')).not.toBe('none');
    expect(chevOf('row')).toBe('none');
    expect(chevOf('own')).toBe('none');
    // "Step 3 of 6" gives way with the chevron (the name keeps it).
    const atOf = (k: string) => getComputedStyle(box.querySelector(`[data-k="${k}"] .ib-st-at`)!).display;
    expect(atOf('plain')).not.toBe('none');
    expect(atOf('row')).toBe('none');
    expect(atOf('own')).toBe('none');
    const line = getComputedStyle(box.querySelector('[data-k="plain"] .ib-st-line')!);
    expect(line.backgroundColor === 'transparent' || line.backgroundColor === 'rgba(0, 0, 0, 0)').toBe(true);
    expect(['transparent', 'rgba(0, 0, 0, 0)']).toContain(line.borderTopColor);
    const text = (k: string) => getComputedStyle(box.querySelector(`[data-k="${k}"]`)!);
    // (happy-dom computes no line clamp: the wrap is what it can read.)
    expect(text('sheet').whiteSpace).toBe('normal');
    expect(text('desk').whiteSpace).toBe('nowrap');
    // The name's shimmer exists only where motion is welcome: reduced motion gets the plain name.
    const shimmer: string[] = [];
    const walk = (rules: CSSRuleList, media: string | null) => {
      for (const rule of [...rules]) {
        if ('media' in rule && 'cssRules' in rule) walk((rule as CSSMediaRule).cssRules, (rule as CSSMediaRule).media.mediaText);
        else if ((rule as CSSStyleRule).selectorText?.includes('data-steps-live')) shimmer.push(media ?? 'none');
      }
    };
    walk(style.sheet!.cssRules, null);
    expect(shimmer.length).toBeGreaterThan(0);
    for (const media of shimmer) expect(media).toContain('prefers-reduced-motion: no-preference');
  } finally {
    box.remove();
    style.remove();
  }
});

async function withStylesheet(run: () => Promise<void> | void) {
  const css = await Bun.file(new URL('./inbox.css', import.meta.url)).text();
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  try {
    await run();
  } finally {
    style.remove();
  }
}

// The line's words and mark per state, as the foot draws them (the rules' exact words are above).
test.skipIf(!hasDom)('the line follows the list: the first step while fresh, the step in progress with its time; a phone drops "Step 2 of 4"', async () => {
  const cases: [InboxStepsWire, string, (string | RegExp)[], boolean][] = [
    [withStatuses(['todo', 'todo', 'todo', 'todo']), 'working', ['Step 1 of 4', 'Classify 30 days of failed charges'], false],
    [withStatuses(['done', 'doing', 'todo', 'todo']), 'working', ['Step 2 of 4', 'Retry worker on pg-boss', /^\d+ (min|hours?|days?)$/], false],
    [withStatuses(['done', 'doing', 'todo', 'todo']), 'working', ['Retry worker on pg-boss', /^\d+ (min|hours?|days?)$/], true],
  ];
  for (const [shown, state, words, phone] of cases) {
    answer = async () => Response.json({ serverSession: 's', on: true, steps: [shown] });
    await render({ phone });
    await until(() => !!button(), 'the steps button');
    expect(button()!.getAttribute('data-steps-state')).toBe(state);
    expect(lineText()).toEqual(words.map((w) => (typeof w === 'string' ? w : expect.stringMatching(w))));
    expect(button()!.querySelector('.ib-stg-spin')).toBeNull();
    expect(button()!.className).toContain('ib-st-working');
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  }
});

test.skipIf(!hasDom)('the stylesheet: the spinner turns while a step is in progress (busy or idle), and rests once the session ended', async () => {
  await withStylesheet(() => {
    const box = document.createElement('div');
    box.className = 'pn-inbox';
    const spin = '<svg class="ib-stg ib-stg-spin"><circle class="tr"/><circle class="arc"/></svg>';
    box.innerHTML = ['working', 'idle', 'ended'].map((p) => `<span class="ib-st-${p}" data-k="${p}">${spin}</span>`).join('');
    document.body.appendChild(box);
    try {
      const turn = (k: string) => getComputedStyle(box.querySelector(`[data-k="${k}"] .ib-stg-spin`)!).animation;
      expect(turn('working')).toContain('ib-st-turn');
      expect(turn('idle')).toContain('ib-st-turn');
      expect(['', 'none']).toContain(turn('ended'));
    } finally {
      box.remove();
    }
  });
});

// The owner (addendum): "Keep same basic color as reply button too (use theme obv)". The line is `.ib-btn`, as Reply
// is, so it takes Reply's text colour from the theme; at rest it has no surface, and under the pointer, open or
// focused it takes Reply's own hover surface, never a tint of its own. (happy-dom computes no var() colours, so the
// rules are read from the stylesheet.)
test.skipIf(!hasDom)('the stylesheet: the checklist line keeps Reply\'s colours, at rest and open', async () => {
  await render();
  await until(() => !!button(), 'the steps button');
  expect(button()!.classList.contains('ib-btn')).toBe(true);
  const css = await Bun.file(new URL('./inbox.css', import.meta.url)).text();
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
  // Rules whose selector ends on the line itself (not a part inside it).
  const own = rules.filter((rule) => rule.selector.split(',').some((one) => /\.ib-st-line(\[[^\]]*\])*(:[a-z-]+)*\s*$/.test(one.trim())));
  expect(own.length).toBeGreaterThan(0);
  for (const rule of own) {
    expect(rule.body).not.toMatch(/(^|;)\s*color\s*:/);
    const background = /background(-color)?\s*:\s*([^;]+)/.exec(rule.body)?.[2];
    if (background) expect(['transparent', 'var(--ib-bt-hover-s, var(--ib-btn-rest, var(--card)))']).toContain(background.trim());
  }
});

// The checklist lives only in its thread (owner, 2026-11-09: "There should be nothing there"): a list row shows no
// checklist mark, not even while the server says a step waits on the person (`steps_waiting`).
test.skipIf(!hasDom)('the list row never shows a checklist mark, even while a step waits on the person', async () => {
  const listRow = (id: string, waiting: boolean): InboxListRow => ({
    thread_id: id,
    project_id: PROJECT.id,
    subject: 'Nightly export drops rows',
    author: A,
    created_at: at(14, 0),
    last_at: at(14, 30),
    last_author: 'agent',
    message_count: 2,
    resolved_at: null,
    questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: null },
    waiting_on_person: true,
    project: { id: PROJECT.id, name: PROJECT.name },
    thread_name: null,
    section: 'waiting',
    unread: true,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
    ...(waiting ? { steps_waiting: true as const } : {}),
  });
  for (const phone of [false, true]) {
    host = document.createElement('div');
    document.body.appendChild(host);
    act(() => {
      root = createRoot(host!);
      root.render(
        <SidebarProvider>
          <div className="pn-inbox">
            <InboxList title="Inbox" path={null} sections={[{ id: 'waiting', label: 'Waiting on you', threads: [listRow('msg_wait', true), listRow('msg_work', false)] }]} filtered={false} narrow={phone} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={() => {}} phone={phone} />
          </div>
        </SidebarProvider>,
      );
    });
    const rowEl = (id: string) => host!.querySelector<HTMLElement>(`[data-thread-id="${id}"]`)!;
    const waitingRow = rowEl('msg_wait');
    expect(waitingRow).not.toBeNull();
    // No step mark, spinner or pie, and no "Checklist" in anything it says or shows on hover.
    expect(waitingRow.querySelector('[data-step-mark], [data-row-steps-waiting], [class*="ib-stg"], [class*="ib-st-"]')).toBeNull();
    const said = [waitingRow.textContent ?? '', ...[...waitingRow.querySelectorAll('[aria-label], [title]')].flatMap((el) => [el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? ''])];
    for (const words of said) expect(words).not.toMatch(/checklist|steps?\b/i);
    // The row draws the same with or without a waiting checklist.
    expect(waitingRow.innerHTML.replaceAll('msg_wait', 'msg_X')).toBe(rowEl('msg_work').innerHTML.replaceAll('msg_work', 'msg_X'));
    act(() => root?.unmount());
    host.remove();
    root = null;
    host = null;
  }
});
