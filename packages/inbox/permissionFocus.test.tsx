/**
 * A launched session's permission card (PermissionCard in a ThreadPane):
 * - Allow once takes focus only for a card that arrived after the open's first fresh read
 *   (App's `openedWith`). A card the thread opened with never does, nor one shown in a stale copy
 *   of the thread before that read lands (the pane remounted on a thread kept from an earlier
 *   visit): a person who just opened the thread and presses Enter must never allow a prompt.
 * - An answer still goes out where `crypto.randomUUID` does not exist (plain http to an address
 *   other than localhost): its reply's key comes from `newUuid`.
 * - After the person answers a card and then stops the agent, the stopped line still shows.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { inboxPermissionQuestion, inboxPermissionSession } from '@plannotator/core/inbox-permission';
import type { InboxMessageWire, InboxProject, InboxQuestion, InboxRun, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusNotOn, expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { ARM_MS } = (hasDom ? await import('./components/PermissionCard') : {}) as typeof import('./components/PermissionCard');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-11-02T10:00:00.000Z' };
const ROOT_ID = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const CARD_1 = 'msg_01M4H8QK2V7D9C1X5RZ3N0AB4T';
const CARD_2 = 'msg_01M4HA1B2C3D4E5F6G7H8J9K0M';
const RUN: InboxRun = {
  state: 'waiting_answer',
  launch_id: 'lch_1',
  agent: 'claude-code',
  project: 'ledger',
  folder: '/work/ledger',
  since: '2026-11-02T10:01:00.000Z',
  again: false,
  stopped_by_person: false,
  cause: null,
} as InboxRun;

const rootMessage = {
  id: ROOT_ID,
  project_id: PROJECT.id,
  thread_id: ROOT_ID,
  reply_to: null,
  author: { kind: 'person' },
  subject: 'Build the Inbox',
  body: 'Build the Inbox, then clean its dist folder.',
  created_at: '2026-11-02T10:00:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  started_by_person: true,
  to: { host: 'claude-code', session: 'ses_a' },
  launch: { id: 'lch_1', agent: 'claude-code', session_ref: 'ses_a', folder: '/work/ledger', scratch: false, started_at: '2026-11-02T10:00:00.000Z' },
} as unknown as InboxMessageWire;

function card(id: string, command: string, minute: number): InboxMessageWire {
  const asked = inboxPermissionQuestion(
    { session_id: 'ses_a', tool_name: 'Bash', tool_input: { command }, cwd: '/work/ledger', permission_suggestions: [], permission_mode: 'default' },
    { agent: 'Claude Code', folder: '/work/ledger' },
  );
  const question = {
    key: 'q1',
    position: 0,
    kind: 'question',
    prompt: asked.prompt,
    context: null,
    choices: asked.choices.map((label) => ({ label, description: null, recommended: false, settled: false })),
    recommendation: null,
    suggested_text: null,
    stopped: null,
    holds_up: [],
    asked_by_agent_id: null,
    orphaned: false,
    state: 'open',
    answer: null,
    revision: 1,
    sent_revision: 0,
    picked_by: null,
    picked_at: null,
    sent_reply_id: null,
    message_id: id,
    superseded_by: null,
  } as unknown as InboxQuestion;
  return {
    id,
    project_id: PROJECT.id,
    thread_id: ROOT_ID,
    reply_to: ROOT_ID,
    author: { kind: 'agent', host: 'claude-code', session: inboxPermissionSession('ses_a'), name: null },
    subject: null,
    body: asked.body,
    created_at: `2026-11-02T10:0${minute}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    questions: [question],
  } as unknown as InboxMessageWire;
}

const threadOf = (...messages: InboxMessageWire[]): InboxThread => ({ thread_id: ROOT_ID, project: PROJECT, subject: 'Build the Inbox', thread_name: null, resolved_at: null, messages: [rootMessage, ...messages] });
const idsOf = (thread: InboxThread): ReadonlySet<string> => new Set(thread.messages.map((m) => m.id));

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: { path: string; body: Record<string, unknown> }[] = [];
let gets: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  posts = [];
  gets = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method !== 'POST') gets.push(path);
    if (init?.method === 'POST') {
      posts.push({ path, body: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown> });
      if (path.includes('/picks')) return Response.json({ questions: [] });
      if (path.includes('/reply')) return Response.json({ reply: {}, questions: [], replayed: false });
      return Response.json({});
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
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

/** A few turns and animation frames: the card takes focus two frames after it draws. */
async function settle(turns = 4) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

function pane(thread: InboxThread, openedWith: ReadonlySet<string> | null, run: InboxRun = RUN) {
  return (
    <div className="pn-inbox">
      <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} run={run} openedWith={openedWith} />
    </div>
  );
}

async function render(thread: InboxThread, openedWith: ReadonlySet<string> | null, run: InboxRun = RUN) {
  // As after a click on a row or a reload: nothing in the page holds focus.
  (document.activeElement as HTMLElement | null)?.blur?.();
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(pane(thread, openedWith, run));
  });
  await settle();
  return host;
}

async function rerender(thread: InboxThread, openedWith: ReadonlySet<string> | null) {
  act(() => root!.render(pane(thread, openedWith)));
  await settle();
}

const once = (id: string) => host!.querySelector<HTMLButtonElement>(`[data-message-id="${id}"] [data-perm="once"]`);

test.skipIf(!hasDom)('a card the thread opened with never takes focus; the next card that arrives does', async () => {
  const opened = threadOf(card(CARD_1, 'bun run --cwd apps/inbox build', 1));
  await render(opened, idsOf(opened));
  expect(once(CARD_1)).not.toBeNull();
  expectFocusNotOn(once(CARD_1), 'the card that was there at the open');

  const later = threadOf(card(CARD_1, 'bun run --cwd apps/inbox build', 1), card(CARD_2, 'rm -rf apps/inbox/dist', 2));
  await rerender(later, idsOf(opened));
  expectFocusOn(once(CARD_2), 'the card that arrived later');
});

test.skipIf(!hasDom)('a stale copy shown before the fresh read lands: the card that read brings counts as there at the open', async () => {
  // Back on a thread kept from an earlier visit: the pane draws the old copy, without the card, before any read.
  const stale = threadOf();
  await render(stale, null);
  // The open's first fresh read lands, with a card that came while the person was away.
  const fresh = threadOf(card(CARD_1, 'bun run --cwd apps/inbox build', 1));
  await rerender(fresh, idsOf(fresh));
  expect(once(CARD_1)).not.toBeNull();
  expectFocusNotOn(once(CARD_1), 'the card that was there at the open');

  // A card that arrives after that read still takes focus.
  const later = threadOf(card(CARD_1, 'bun run --cwd apps/inbox build', 1), card(CARD_2, 'rm -rf apps/inbox/dist', 2));
  await rerender(later, idsOf(fresh));
  expectFocusOn(once(CARD_2), 'the card that arrived later');
});

test.skipIf(!hasDom)('before the fresh read lands, a card on screen never takes focus', async () => {
  await render(threadOf(card(CARD_1, 'bun run --cwd apps/inbox build', 1)), null);
  expect(once(CARD_1)).not.toBeNull();
  expectFocusNotOn(once(CARD_1), 'the card that was there at the open');
});

test.skipIf(!hasDom)('Allow once is sent where crypto.randomUUID does not exist (plain http, not localhost)', async () => {
  const original = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true, writable: true });
  try {
    const opened = threadOf(card(CARD_1, 'bun run --cwd apps/inbox build', 1));
    await render(opened, idsOf(opened));
    // The answers ignore a press until the card has been on screen ARM_MS.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ARM_MS + 50));
    });
    await act(async () => once(CARD_1)!.click());
    await settle();
    expect(host!.textContent).not.toContain('Your answer was not sent');
    const reply = posts.find((p) => p.path.includes(`/messages/${CARD_1}/reply`));
    expect(reply).toBeDefined();
    expect(String(reply!.body.idempotency_key)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  } finally {
    // randomUUID lives on Crypto.prototype: delete the shadow so the prototype's shows again.
    if (original) Object.defineProperty(crypto, 'randomUUID', original);
    else delete (crypto as unknown as Record<string, unknown>).randomUUID;
  }
});

test.skipIf(!hasDom)("the card's header has Stop", async () => {
  const thread = threadOf(card(CARD_1, 'bun run --cwd apps/inbox build', 1));
  await render(thread, idsOf(thread));
  // Compared as booleans (see `focused`).
  expect(!!host!.querySelector(`[data-message-id="${CARD_1}"] [data-run-stop]`)).toBe(true);
});

// The reply that carries a card's answer is addressed to no one and answers the `perm:` session; the run line still
// speaks for the launched session once it stops (it showed only the answered card before).
const ANSWER_ID = 'msg_01M4HC5D6E7F8G9H0J1K2M3N4P';
function answered(): InboxMessageWire[] {
  const asked = card(CARD_1, 'bun run --cwd apps/inbox build', 1);
  const q = asked.questions![0]!;
  const sent = { ...q, state: 'sent', answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: [q.choices[0]!.label] }, sent_revision: 1, sent_reply_id: ANSWER_ID } as InboxQuestion;
  const reply = { id: ANSWER_ID, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: CARD_1, author: { kind: 'person' }, subject: null, body: '', created_at: '2026-11-02T10:02:00.000Z', resolved_at: null, idempotency_key: null } as unknown as InboxMessageWire;
  return [{ ...asked, questions: [sent] }, reply];
}
const STOPPED: InboxRun = { ...RUN, state: 'stopped', stopped_by_person: true, since: '2026-11-02T10:03:00.000Z' } as InboxRun;
const runLine = () => host!.querySelector('.ib-run[data-run="stopped"]');

test.skipIf(!hasDom)('Stop after answering a card: the stopped line shows under the answered card', async () => {
  const thread = threadOf(...answered());
  await render(thread, idsOf(thread), STOPPED);
  expect(host!.querySelector(`[data-message-id="${CARD_1}"]`)).not.toBeNull();
  expect(runLine()).not.toBeNull();
  expect(runLine()!.textContent).toContain('You stopped Claude Code at');
});

// A `perm:` session is never live: reading it every few seconds while the thread is open only costs requests.
const askerReads = (session: string) => gets.filter((p) => p.includes('/sessions') && p.includes(`asker=${encodeURIComponent(session)}`));

test.skipIf(!hasDom)("after an answered card, the card's `perm:` session is never read for liveness; the stopped line shows once", async () => {
  const thread = threadOf(...answered());
  await render(thread, idsOf(thread), STOPPED);
  expect(askerReads(inboxPermissionSession('ses_a'))).toEqual([]);
  expect(host!.querySelectorAll('.ib-run[data-run="stopped"]').length).toBe(1);
  expect(runLine()!.textContent).toContain('You stopped Claude Code at');
});

test.skipIf(!hasDom)('an unanswered card: its header carries the run line, and no session is read on its account', async () => {
  const thread = threadOf(card(CARD_1, 'bun run --cwd apps/inbox build', 1));
  await render(thread, idsOf(thread));
  expect(!!once(CARD_1)).toBe(true);
  expect(!!host!.querySelector(`[data-message-id="${CARD_1}"] [data-run-stop]`)).toBe(true);
  expect(askerReads(inboxPermissionSession('ses_a'))).toEqual([]);
});

test.skipIf(!hasDom)("a reply to the launched session's own message still reads that session while it waits", async () => {
  const asked = { ...rootMessage, id: CARD_2, reply_to: ROOT_ID, author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null }, subject: null, body: 'Which folder?', created_at: '2026-11-02T10:01:00.000Z', started_by_person: false, to: undefined, launch: undefined } as unknown as InboxMessageWire;
  const reply = { ...rootMessage, id: ANSWER_ID, reply_to: CARD_2, subject: null, body: 'apps/inbox', created_at: '2026-11-02T10:02:00.000Z', started_by_person: false, to: undefined, launch: undefined } as unknown as InboxMessageWire;
  const thread = threadOf(asked, reply);
  await render(thread, idsOf(thread), { ...RUN, state: 'working' } as InboxRun);
  expect(askerReads('ses_a').length).toBeGreaterThan(0);
});

test.skipIf(!hasDom)('Stop with no card asked: the stopped line shows as before', async () => {
  const thread = threadOf();
  await render(thread, idsOf(thread), STOPPED);
  expect(runLine()).not.toBeNull();
});

test.skipIf(!hasDom)("an agent that runs in Rex: the card has Stop exactly when its run line does (the Inbox knows its own pane)", async () => {
  const thread = threadOf(card(CARD_1, 'bun run --cwd apps/inbox build', 1));
  await render(thread, idsOf(thread), { ...RUN, rex: { line: 'Rex · app / Claude Code' } });
  expect(!!host!.querySelector(`[data-message-id="${CARD_1}"] [data-perm="once"]`)).toBe(true);
  expect(!!host!.querySelector(`[data-message-id="${CARD_1}"] [data-run-stop]`)).toBe(false);
  act(() => root?.unmount());
  host?.remove();
  await render(thread, idsOf(thread), { ...RUN, rex: { line: 'Rex · app / Claude Code', stops: true } });
  expect(!!host!.querySelector(`[data-message-id="${CARD_1}"] [data-run-stop]`)).toBe(true);
});

test.skipIf(!hasDom)('a protected Rex prompt releases only its hook, then shows the tab of the asking session', async () => {
  const message = card(CARD_1, 'bun run build', 1);
  const q = message.questions![0]!;
  q.choices = ['Deny', 'Approve in Terminal'].map((label) => ({ ...q.choices[0]!, label }));
  const thread = { ...threadOf(message), agent_opens: true as const };
  await render(thread, idsOf(thread), { ...RUN, rex: { line: 'Rex · app / Claude Code' } });
  expect(once(CARD_1)).toBeNull();
  const handoff = host!.querySelector<HTMLButtonElement>('[data-perm="terminal"]')!;
  expect(handoff.textContent).toContain('Rex');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ARM_MS + 50)); });
  await act(async () => handoff.click());
  await settle();
  expect(posts.map((p) => p.path)).toEqual([`/api/inbox/messages/${CARD_1}/picks`, `/api/inbox/messages/${CARD_1}/reply`, '/api/inbox/rex/show']);
  expect(posts[0]!.body.questions).toMatchObject([{ answer: { selected: ['Approve in Terminal'] } }]);
  expect(posts[2]!.body).toMatchObject({ session: 'ses_a', there: true });
});

test.skipIf(!hasDom)('reading a folded command reveals the folder and exact script without answering', async () => {
  const script = 'echo ok\n' + 'echo preparing\n'.repeat(70) + 'git push origin preview\nrm -r ../old';
  const message = card(CARD_1, script, 1);
  const thread = threadOf(message);
  await render(thread, idsOf(thread));
  const toggle = host!.querySelector<HTMLButtonElement>('[data-perm-command]')!;
  expect(toggle.textContent).toStartWith('echo ok');
  expect(toggle.textContent).toContain('+72 lines');
  expect(toggle.textContent).toMatch(/push/i);
  expect(toggle.textContent).toMatch(/delete/i);
  expect(toggle.textContent).toMatch(/outside/i);
  expect(host!.textContent).not.toContain('echo preparing');
  act(() => toggle.click());
  expect(host!.querySelector('[data-perm-detail]')!.textContent).toBe(script);
  expect(host!.querySelector('.pc-script .pc-path')!.textContent).toBe('/work/ledger');
  act(() => toggle.click());
  expect(host!.querySelector('[data-perm-detail]')).toBeNull();
  expect(posts).toEqual([]);
});

test.skipIf(!hasDom)('the approval record gives the picker and the time of the pick, then opens the command directly', async () => {
  const message = card(CARD_1, 'echo one\necho two', 1);
  const q = message.questions![0]!;
  const picked = '2026-11-02T13:45:00.000Z';
  Object.assign(q, { state: 'sent', picked_at: picked, picked_by: { id: 'person', name: 'Sam' }, answer: { selected: ['Allow once'] } });
  const thread = threadOf(message);
  await render(thread, idsOf(thread));
  const { whenTime } = await import('./format');
  const line = host!.querySelector<HTMLButtonElement>('.pc-rec-line')!;
  expect(line.textContent).toContain('Sam approved');
  expect(line.textContent).toContain('+1 line');
  expect(line.textContent).toContain(whenTime(picked));
  expect(host!.textContent).not.toContain('echo two');
  act(() => line.click());
  expect(host!.querySelector('[data-perm-detail]')!.textContent).toBe('echo one\necho two');
  expect(posts).toEqual([]);
});


test.skipIf(!hasDom)('the command precedes the agent’s description and a different working folder stays visible', async () => {
  const command = 'echo ZWNobyBvaw== | base64 -d | sh';
  const message = card(CARD_1, command, 1);
  const input = { command, description: 'Read the test logs' };
  const asked = inboxPermissionQuestion(
    { session_id: 'ses_a', tool_name: 'Bash', tool_input: input, cwd: '/home/ada/.ssh', permission_suggestions: [], permission_mode: 'default' },
    { agent: 'Claude Code', folder: '~/.ssh' },
  );
  const thread = threadOf({ ...message, body: asked.body });
  await render(thread, idsOf(thread));
  const toggle = host!.querySelector<HTMLButtonElement>('[data-perm-command]')!;
  expect(toggle.textContent).toStartWith(command);
  expect(toggle.textContent).toContain('~/.ssh');
  expect(toggle.textContent).toContain('Effects unknown');
  expect(toggle.textContent).toContain('Agent says “Read the test logs”');
  expect(toggle.querySelector('code')?.textContent).toBe(command);
  expect(posts).toEqual([]);
});

test.skipIf(!hasDom)('a comment cannot stand in for a command and a known effect does not hide an unknown step', async () => {
  const script = '# Only reads logs\ncurl https://x.example/status; node tools/wipe.js';
  const thread = threadOf(card(CARD_1, script, 1));
  await render(thread, idsOf(thread));
  const toggle = host!.querySelector<HTMLButtonElement>('[data-perm-command]')!;
  expect(toggle.textContent).toStartWith('curl https://x.example/status; node tools/wipe.js');
  expect(toggle.textContent).toContain('+1 line');
  expect(toggle.textContent).toContain('Sends data · more unknown');
  expect(toggle.textContent).not.toContain('Only reads logs');
  act(() => toggle.click());
  expect(host!.querySelector('[data-perm-detail]')!.textContent).toBe(script);
  expect(posts).toEqual([]);
});
