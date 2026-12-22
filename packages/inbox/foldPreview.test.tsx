/**
 * A message that is only a question block folds to the question's prompt in every state: open, skipped,
 * taken back or replaced (superseded), answered in a reply, orphaned. Through 0.29.48 a closed one folded
 * to an empty line.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-18T09:00:00.000Z' };
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
const M1 = 'msg_01M5FP00000000000000000001';
const M2 = 'msg_01M5FP00000000000000000002';
const ASK = [':::question', 'Which **region** should the deploy use?', '', '- [ ] us-east', '- [ ] eu-west', ':::'].join('\n');

function message(id: string, body: string, seq: number, extra: Partial<InboxMessageWire> = {}): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: id === M1 ? null : M1,
    author: AGENT,
    subject: id === M1 ? 'Deploy' : null,
    body,
    created_at: `2026-12-18T1${seq}:15:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    seq,
    ...extra,
  };
}

function thread(patch: Partial<InboxQuestion>): InboxThread {
  const questions = parseInboxQuestionBlocks(ASK).map(
    (q): InboxQuestion => ({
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
      state: 'open',
      answer: null,
      revision: 0,
      sent_revision: 0,
      picked_by: null,
      picked_at: null,
      sent_reply_id: null,
      message_id: M1,
      superseded_by: null,
      ...patch,
    }),
  );
  return {
    thread_id: M1,
    project: PROJECT,
    subject: 'Deploy',
    thread_name: null,
    resolved_at: null,
    messages: [message(M1, ASK, 1, { questions, person_seen_seq: 2 }), message(M2, 'Going with us-east; the question no longer applies.', 2)],
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const at = String(input);
    if (at.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (at.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  document.querySelectorAll('[data-open-questions-list]').forEach((n) => n.closest('.ib-oq-pos')?.remove());
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

async function foldedSnippet(value: InboxThread): Promise<string | null> {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ThreadPane thread={value} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  });
  for (let i = 0; i < 60 && !host.querySelector(`[data-message-article="${M1}"][data-folded]`); i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  const line = host.querySelector(`[data-message-article="${M1}"][data-folded] [data-snippet]`);
  return line ? (line.textContent ?? '').replace(/\s+/g, ' ').trim() : null;
}

const PROMPT = 'Which region should the deploy use';
const STATES: [string, Partial<InboxQuestion>][] = [
  ['open', {}],
  ['skipped', { state: 'sent', sent_reply_id: M2, revision: 1, sent_revision: 1 }],
  ['taken back', { state: 'superseded', superseded_by: { message_id: M2, key: null } }],
  ['taken back with a reason', { state: 'superseded', superseded_by: { message_id: M2, key: null, reason: 'Charlie Dunn chose us-east.' } }],
  ['replaced', { state: 'superseded', superseded_by: { message_id: M2, key: 'q-1' } }],
  ['answered in a reply', { state: 'answered_in_reply' }],
  ['orphaned', { orphaned: true }],
];

for (const [name, patch] of STATES) {
  test.skipIf(!hasDom)(`a question-only message, ${name}, folds to its prompt`, async () => {
    expect(await foldedSnippet(thread(patch))).toBe(PROMPT);
  });
}
