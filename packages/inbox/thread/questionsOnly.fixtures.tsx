/**
 * The questions view's DOM tests' thread and pane (questionsOnlyView.test.tsx, questionsOnlyWays.test.tsx): a real
 * ThreadPane over a made-up thread, its server answered in-process (no Inbox, no network). Tests only.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxMessageWire, InboxProject, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';

export const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');

export const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-08T06:00:00.000Z' };
export const AGENT = { kind: 'agent' as const, host: 'claude-code', session: 'harbor-release-notes', name: null };
export const M1 = 'msg_01M4H6G73M9H3Z32T859E72DP1';
export const M2 = 'msg_01M4H6G73M9H3Z32T859E72DP2';
export const M3 = 'msg_01M4H6G73M9H3Z32T859E72DP3';
export const MB = 'msg_01M4H6G73M9H3Z32T859E72DB1';
export const PROSE = 'The nightly build is green on all four platforms.';
const ask = (prompt: string, a: string, b: string) => [':::question', prompt, '', `- [ ] ${a}`, `- [ ] ${b}`, ':::'].join('\n');
const BODY1 = [PROSE, '', ask('Ship the changelog change in 0.9?', 'Ship it in 0.9', 'Hold it for 0.10'), '', ask('Sign with the studio key?', 'Studio key', 'Laptop key')].join('\n');
const BODY3 = ['The Homebrew formula is ready for review.', '', ask('Rename the export flag?', 'Rename it', 'Keep the old name')].join('\n');

function records(body: string, message: string, sent: readonly number[] = []): InboxQuestion[] {
  return parseInboxQuestionBlocks(body).map((q, i) => ({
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
    asked_by_agent_id: AGENT.session,
    orphaned: false,
    state: sent.includes(i) ? 'sent' : 'open',
    answer: sent.includes(i) ? { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: [q.parsed.choices[0]!.label] } : null,
    revision: sent.includes(i) ? 1 : 0,
    sent_revision: sent.includes(i) ? 1 : 0,
    picked_by: null,
    picked_at: null,
    sent_reply_id: sent.includes(i) ? M2 : null,
    message_id: message,
    superseded_by: null,
  })) as InboxQuestion[];
}
export const KEYS1 = records(BODY1, M1).map((q) => q.key);
export const KEY3 = records(BODY3, M3)[0]!.key;

export function msg(id: string, body: string, at: string, author: InboxMessageWire['author'] = AGENT, questions: InboxQuestion[] = []): InboxMessageWire {
  return { id, project_id: PROJECT.id, thread_id: M1, reply_to: id === M1 ? null : M1, author, subject: id === M1 ? 'Harbor 0.9 release notes' : null, body, created_at: at, resolved_at: null, idempotency_key: null, seq: 1, questions } as unknown as InboxMessageWire;
}

/** M1 asks two questions (the second answered and sent), the person replies, M3 asks one more. `allSent`: every one sent. */
export function thread(allSent = false): InboxThread {
  return {
    thread_id: M1,
    project: PROJECT,
    subject: 'Harbor 0.9 release notes',
    thread_name: null,
    resolved_at: null,
    messages: [
      msg(M1, BODY1, '2026-12-08T07:00:00.000Z', AGENT, records(BODY1, M1, allSent ? [0, 1] : [1])),
      msg(M2, 'Thanks, keep going with the formula.', '2026-12-08T07:10:00.000Z', { kind: 'person' } as InboxMessageWire['author']),
      msg(M3, BODY3, '2026-12-08T07:20:00.000Z', AGENT, records(BODY3, M3, allSent ? [0] : [])),
    ],
  };
}

/** Another thread, with a question of its own, shown in the same pane. */
export function otherThread(): InboxThread {
  const own = { ...msg(MB, BODY3, '2026-12-08T08:00:00.000Z', AGENT, records(BODY3, MB)), thread_id: MB, reply_to: null, subject: 'Homebrew formula' } as InboxMessageWire;
  return { thread_id: MB, project: PROJECT, subject: 'Homebrew formula', thread_name: null, resolved_at: null, messages: [own] };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** The picks the pane saved, in order. */
export const picks: { url: string; body: { questions: { key: string; answer: { selected: string[] } | null }[] } }[] = [];
/** The thread's files, as the attachments read answers them. */
export const files: unknown[] = [];
/** A test's own answer to a write, before the ones below (null: not this one). */
export const answer: { post: ((path: string) => Response | null) | null } = { post: null };

/** beforeEach: the server's answers, in-process. */
export function setUp() {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  picks.splice(0);
  files.splice(0);
  answer.post = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const own = init?.method === 'POST' ? answer.post?.(path) : null;
    if (own) return own;
    if (path.endsWith('/picks') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      picks.push({ url: path, body });
      // The store's answer: the message's questions, this one picked (a draft, not sent).
      const [message, own] = path.includes(M3) ? [M3, BODY3] : [M1, BODY1];
      const saved = records(own, message, message === M1 ? [1] : []).map((q) => (q.key === body.questions[0].key ? { ...q, state: 'picked', answer: body.questions[0].answer, revision: 1 } : q));
      return Response.json({ message_id: message, questions: saved, reply: null });
    }
    if (path.endsWith('/draft')) return Response.json({ draft: null });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: files, annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
}

/** afterEach. */
export function tearDown() {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
}

export async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

type Landing = { messageId: string; terms: readonly string[]; questionKey: string | null; focus?: 'prompt' } | null;
export interface PaneOptions {
  landing?: Landing;
  onLanded?: () => void;
  /** The look the thread opened at (with seqs on the messages, what is new: the phone's new pill). */
  lookSeq?: number;
  speakerNames?: ReadonlyMap<string, string>;
  /** The computer the thread lives on (its writes held in the outbox while it has not confirmed). */
  machine?: MachineView;
  onOpenFile?: (file: { id: string } | null) => void;
}

const pane = (t: InboxThread, phone: boolean, o: PaneOptions) => (
  <ThreadPane thread={t} phone={phone} machine={o.machine ?? null} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={o.onOpenFile ?? (() => {})} onOpenGuide={() => {}} landing={o.landing ?? null} onLanded={o.onLanded} lookSeq={o.lookSeq} speakerNames={o.speakerNames ?? null} />
);

export async function render(t: InboxThread, phone = false, o: PaneOptions = {}) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(pane(t, phone, o));
  });
  await settle();
  return host;
}
/** The same pane drawn again (another thread, a landing): ThreadPane is not remounted per thread. */
export async function rerender(t: InboxThread, phone = false, o: PaneOptions = {}) {
  act(() => root!.render(pane(t, phone, o)));
  await settle();
  // A landing waits a frame or two.
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 80)));
}

export const body = (el: HTMLElement) => el.querySelector<HTMLElement>('.ib-pbody:not([data-questions-only])')!;
export const view = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-questions-only]');
export const viewKeys = (el: HTMLElement) => [...view(el)!.querySelectorAll('[data-question-key]')].map((card) => card.getAttribute('data-question-key'));
export async function press(target: HTMLElement | null) {
  await act(async () => target!.click());
  await settle();
}
export const toggle = (el: HTMLElement) => press(el.querySelector<HTMLElement>('[data-questions-only-switch]'));
