/**
 * Remote launch, in the window: an agent started on another linked machine, its thread open here.
 * - The run line's Stop and the ⋯'s Stop go to that machine (`/api/inbox/m/<machine>/launch/…`), never to this one,
 *   which has no such launch; Open in Terminal is not offered (that Terminal is on the other machine).
 * - The header says which machine started it, when that was not this one.
 * - A prompt only Claude Code's own dialog can approve hands off to that machine, and its window opens there; where
 *   that Inbox can't open it (or is too old to say), the button never promises a window.
 *
 * The failure this catches: a Stop pressed here answered by this machine's 404, or a button that opens a Terminal
 * on the wrong computer.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_PERMISSION_TERMINAL, inboxPermissionQuestion, inboxPermissionSession } from '@plannotator/core/inbox-permission';
import type { InboxMessageWire, InboxProject, InboxQuestion, InboxRun, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView } from './api';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { setSelfMachine, rememberMachine, resetMachineRoutes } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');
const { ARM_MS } = (hasDom ? await import('./components/PermissionCard') : {}) as typeof import('./components/PermissionCard');

const SELF = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const MINI = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const STUDIO = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAX';
const MINI_VIEW = { id: MINI, name: 'Mini', self: false, state: 'online', since: '2026-11-06T09:00:00.000Z', reason: null, version: '0.29.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true } as unknown as MachineView;

const PROJECT: InboxProject = { id: 'prj_1', key: 'billing-abcdef', name: 'billing-svc', root: '/work/billing-svc', created_at: '2026-11-06T09:00:00.000Z' };
const ROOT = 'msg_R1';

const rootMessage = (from: { machine: string; name: string } | null) =>
  ({
    id: ROOT,
    project_id: PROJECT.id,
    thread_id: ROOT,
    reply_to: null,
    author: { kind: 'person' },
    to: { host: 'claude-code', session: 'ses_a' },
    subject: 'CSV export',
    body: 'Add a weekly CSV export of unpaid invoices.',
    created_at: '2026-11-06T09:12:00.000Z',
    resolved_at: null,
    idempotency_key: 'k-r',
    started_by_person: true,
    launch: { id: 'lch_a', agent: 'claude-code', session_ref: 'ses_a', folder: '/work/billing-svc', scratch: false, started_at: '2026-11-06T09:12:00.000Z', ...(from ? { from } : {}) },
  }) as unknown as InboxMessageWire;

const at = (url: string) => (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(url);

function terminalOnlyCard(terms: Parameters<typeof inboxPermissionQuestion>[1] = { agent: 'Claude Code', folder: '/work/billing-svc', allowHere: false }): InboxMessageWire {
  const asked = inboxPermissionQuestion(
    { session_id: 'ses_a', tool_name: 'Bash', tool_input: { command: 'rm -rf dist' }, cwd: '/work/billing-svc', permission_suggestions: [], permission_mode: 'bypassPermissions' },
    terms,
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
    message_id: 'msg_P1',
    superseded_by: null,
  } as unknown as InboxQuestion;
  return {
    id: 'msg_P1',
    project_id: PROJECT.id,
    thread_id: ROOT,
    reply_to: ROOT,
    author: { kind: 'agent', host: 'claude-code', session: inboxPermissionSession('ses_a'), name: null },
    subject: null,
    body: asked.body,
    created_at: '2026-11-06T09:13:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    questions: [question],
  } as unknown as InboxMessageWire;
}

const RUN = { state: 'waiting_terminal', launch_id: 'lch_a', agent: 'claude-code', project: 'billing-svc', folder: '/work/billing-svc', since: '2026-11-06T09:12:00.000Z', again: false, stopped_by_person: false, cause: null, untrusted: false, attach_command: 'claude attach ses_a' } as unknown as InboxRun;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: string[] = [];
let picked: string[] = [];
let shown: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  setSelfMachine(SELF);
  posts = [];
  picked = [];
  shown = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posts.push(path);
      if (path.endsWith('/picks')) picked.push(...JSON.parse(String(init.body)).questions[0].answer.selected);
      if (path.endsWith('/rex/show')) {
        shown.push(JSON.parse(String(init.body)).session);
        return Response.json({ shown: true });
      }
      return Response.json({ run: null, questions: [] });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  at('about:blank');
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetMachineRoutes();
  globalThis.fetch = savedFetch;
});

async function settle(turns = 4) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

const pane = (thread: InboxThread, machine: MachineView | null, run: InboxRun = RUN, coordinatorChat = false) =>
  <ThreadPane coordinatorChat={coordinatorChat} thread={thread} machine={machine} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} run={run} remote={false} />;

async function draw(thread: InboxThread, machine: MachineView | null, run: InboxRun = RUN, coordinatorChat = false) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(pane(thread, machine, run, coordinatorChat));
  });
  await settle();
}

const threadOf = (from: { machine: string; name: string } | null, ...more: InboxMessageWire[]): InboxThread => ({
  thread_id: ROOT,
  project: PROJECT,
  subject: 'CSV export',
  thread_name: null,
  resolved_at: null,
  messages: [rootMessage(from), ...more],
});

test.skipIf(!hasDom)("another machine's launched agent: Stop goes to that machine, and no Open in Terminal; this machine's own keeps both here", async () => {
  await draw(threadOf({ machine: SELF, name: 'MacBook' }), MINI_VIEW);
  expect(host!.querySelector('[data-run-open]')).toBeNull();
  await act(async () => (host!.querySelector('[data-run-stop]') as HTMLElement).click());
  await settle();
  expect(posts).toEqual([`/api/inbox/m/${MINI}/launch/lch_a/stop`]);
  act(() => root!.unmount());
  host!.remove();

  posts = [];
  await draw(threadOf(null), null);
  expect(host!.querySelector('[data-run-open]')).not.toBeNull();
  await act(async () => (host!.querySelector('[data-run-stop]') as HTMLElement).click());
  await settle();
  expect(posts).toEqual(['/api/inbox/launch/lch_a/stop']);
});

test.skipIf(!hasDom)('the header names the machine that started it, unless it was this one', async () => {
  const started = () => host!.querySelector('[data-started-by]')!.textContent ?? '';
  await draw(threadOf({ machine: STUDIO, name: 'Studio' }), MINI_VIEW);
  expect(started()).toBe('You started Claude Code in billing-svc from Studio');
  act(() => root!.unmount());
  host!.remove();
  await draw(threadOf({ machine: SELF, name: 'MacBook' }), MINI_VIEW);
  expect(started()).toBe('You started Claude Code in billing-svc');
  act(() => root!.unmount());
  host!.remove();
  // A routine's run was started by its schedule, not by the person.
  const scheduled = threadOf(null);
  scheduled.messages[0] = { ...scheduled.messages[0]!, scheduled_run: { scheduled_id: 'sch_a', name: 'CSV export', run: 1, due_at: '2026-11-06T09:12:00.000Z', by: 'schedule' } };
  await draw(scheduled, null);
  expect(started()).toBe('Routine · Claude Code in billing-svc');
  act(() => root!.unmount());
  host!.remove();
  // Started in T3 Code: the agent the person picked, then where it runs and the model T3 runs it on (T3 picks it there,
  // so not the model asked for).
  const t3 = threadOf(null);
  const launch = { ...t3.messages[0]!.launch!, model: 'sonnet', t3: {}, inner: { provider: 'claudeAgent', model: 'opus', agent: 'Claude Code' } };
  t3.messages[0] = { ...t3.messages[0]!, to: { host: 't3', session: 'thread:project:a:b' }, launch };
  await draw(t3, null);
  expect(started()).toBe('You started Claude Code in billing-svcIn T3 Code · opus');
  act(() => root!.unmount());
  host!.remove();
  // T3 didn't take the person's model: the thread says so beside the one it runs.
  const declined = threadOf(null);
  declined.messages[0] = { ...declined.messages[0]!, to: { host: 't3', session: 'thread:project:a:c' }, launch: { ...launch, t3: { declined: 'sonnet' } } };
  await draw(declined, null);
  expect(host!.querySelector('[data-launch-t3]')!.textContent).toBe("In T3 Code · opus (T3 Code didn't take sonnet)");
  expect(host!.querySelector('[data-launch-choice]')).toBeNull();
  act(() => root!.unmount());
  host!.remove();
  // One that fell back to the background reads as any other, with what was asked.
  const away = threadOf(null);
  away.messages[0] = { ...away.messages[0]!, launch: { ...away.messages[0]!.launch!, model: 'sonnet', t3: { unavailable: true } } };
  await draw(away, null);
  expect(started()).toBe('You started Claude Code in billing-svcsonnet');
});

test.skipIf(!hasDom)("an agent started in T3 Code: Rex's words with T3 Code's name, no Stop, no Open in Terminal, and no Try again when it never reached the Inbox", async () => {
  const inT3 = () => {
    const t3 = threadOf(null);
    t3.messages[0] = { ...t3.messages[0]!, to: { host: 't3', session: 'thread:project:a:b' }, launch: { ...t3.messages[0]!.launch!, t3: {} } };
    return t3;
  };
  const text = () => host!.querySelector('[data-run]')!.textContent ?? '';
  const redraw = async (thread: InboxThread, run: InboxRun) => {
    act(() => root!.unmount());
    host!.remove();
    await draw(thread, null, run);
  };
  await draw(inT3(), null, { ...RUN, state: 'starting', t3: {}, attach_command: null } as InboxRun);
  expect(text()).toBe('Starting Claude Code in T3 Code…');
  expect(host!.querySelector('[data-run-stop]')).toBeNull();
  await redraw(inT3(), { ...RUN, state: 'starting', t3: { started: true }, attach_command: null } as InboxRun);
  expect(text()).toBe('Started in T3 Code');
  expect(host!.querySelector('[data-run-stop]')).toBeNull();
  await redraw(inT3(), { ...RUN, state: 'failed', t3: { started: true }, cause: 'Look at its thread there.', attach_command: null, no_retry: true } as InboxRun);
  expect(text()).toBe("Claude Code opened in T3 Code but hasn't connected to the Inbox. Look at its thread there. Your message is kept.");
  expect(host!.querySelector('[data-run-retry]')).toBeNull();
  expect(host!.querySelector('[data-run-open]')).toBeNull();
  expect(host!.querySelector('[data-run-stop]')).toBeNull();
  // T3 Code not open, or it said no: in the background, and the line says why (Stop is in the ⋯).
  await redraw(threadOf(null), { ...RUN, state: 'working', t3: { unavailable: true } } as InboxRun);
  expect(host!.querySelector('[data-run-t3-away]')!.textContent).toBe("T3 Code isn't open on this computer, so it started in the background.");
  expect(host!.querySelector('[data-run-stop]')).toBeNull();
  await redraw(threadOf(null), { ...RUN, state: 'working', t3: { refused: true } } as InboxRun);
  expect(host!.querySelector('[data-run-t3-refused]')!.textContent).toBe("T3 Code didn't start a thread for it, so it started in the background.");
  // What T3 refused, when it said.
  await redraw(threadOf(null), { ...RUN, state: 'working', t3: { refused: true, declined: 'sonnet' } } as InboxRun);
  expect(host!.querySelector('[data-run-t3-refused]')!.textContent).toBe("T3 Code didn't take the model sonnet, so it started in the background.");
  await redraw(threadOf(null), { ...RUN, state: 'working', t3: { refused: true, declined_effort: 'max' } } as InboxRun);
  expect(host!.querySelector('[data-run-t3-refused]')!.textContent).toBe("T3 Code didn't take the effort max, so it started in the background.");
  await redraw(threadOf(null), { ...RUN, state: 'working', t3: { refused: true, why: 'no_model' } } as InboxRun);
  expect(host!.querySelector('[data-run-t3-refused]')!.textContent).toBe('T3 Code has no model for it here, so it started in the background.');
  // Another agent's not-connected line keeps Try again.
  const cause = "Started, but not connected to the Inbox. Is Plannotator's plugin on in that folder?";
  await redraw(threadOf(null), { ...RUN, state: 'failed', cause, attach_command: null } as InboxRun);
  expect(host!.querySelector('[data-run-retry]')).not.toBeNull();
});

for (const destination of ['Terminal', 'Rex']) {
  test.skipIf(!hasDom)(`a protected prompt hands off to ${destination} on the linked host without approving, and the window opens there`, async () => {
    const prompt = terminalOnlyCard();
    const thread = { ...threadOf({ machine: SELF, name: 'MacBook' }, prompt), agent_opens: true as const };
    const rex = destination === 'Rex';
    if (rex) thread.messages[0]!.launch!.rex = { line: 'Rex · billing / Claude Code' };
    rememberMachine([prompt.id], MINI);
    await draw(thread, MINI_VIEW, { ...RUN, state: 'waiting_answer', attach_command: rex ? null : RUN.attach_command });
    const handoff = host!.querySelector<HTMLButtonElement>('[data-perm="terminal"]')!;
    expect(handoff.textContent).toContain(MINI_VIEW.name);
    expect(handoff.textContent).toContain(destination);
    expect(host!.querySelector('[data-perm="once"]')).toBeNull();
    expect(host!.querySelector('[data-perm="copy-attach"]')).toBeNull();
    expect(host!.querySelector('[data-perm="deny"]')).not.toBeNull();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, ARM_MS + 50)); });
    await act(async () => handoff.click());
    await settle();
    expect(picked).toEqual([INBOX_PERMISSION_TERMINAL]);
    expect(shown).toEqual(rex ? ['ses_a'] : []);
    const owner = `/api/inbox/m/${MINI}`;
    expect(posts).toEqual([`${owner}/messages/${prompt.id}/picks`, `${owner}/messages/${prompt.id}/reply`, rex ? `${owner}/rex/show` : `${owner}/launch/lch_a/open`]);
  });
}

test.skipIf(!hasDom)('where the linked host cannot open the window, the button says so and only releases the prompt', async () => {
  const prompt = terminalOnlyCard();
  rememberMachine([prompt.id], MINI);
  await draw(threadOf({ machine: SELF, name: 'MacBook' }, prompt), MINI_VIEW, { ...RUN, state: 'waiting_answer' });
  const handoff = host!.querySelector<HTMLButtonElement>('[data-perm="terminal"]')!;
  expect(handoff.textContent).not.toContain('Terminal');
  expect(host!.querySelector('[data-perm-note]')!.textContent).toContain(`can't open Terminal on ${MINI_VIEW.name}`);
  expect(host!.querySelector('[data-perm="copy-attach"]')).not.toBeNull();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ARM_MS + 50)); });
  await act(async () => handoff.click());
  await settle();
  const owner = `/api/inbox/m/${MINI}`;
  expect(posts).toEqual([`${owner}/messages/${prompt.id}/picks`, `${owner}/messages/${prompt.id}/reply`]);
});

for (const destination of ['Terminal', 'Rex']) {
  for (const step of ['picks', 'reply']) {
    test.skipIf(!hasDom)(`a handoff to ${destination} whose ${step} was held opens nothing when it arrives`, async () => {
      const { publishWindowOutbox } = await import('./windowOutbox');
      const rex = destination === 'Rex';
      const prompt = terminalOnlyCard();
      const thread = { ...threadOf({ machine: SELF, name: 'MacBook' }, prompt), agent_opens: true as const };
      if (rex) thread.messages[0]!.launch!.rex = { line: 'Rex · billing / Claude Code' };
      rememberMachine([prompt.id], MINI);
      const fetchNow = globalThis.fetch;
      const outbox: import('./api').OutboxView = {
        key: 'k-handoff', machine: MINI, route: `messages/${prompt.id}/${step}`, state: 'queued',
        queued_at: prompt.created_at, settled_at: null, status: null, answer: null, notice: null, dismissed: false,
      };
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).endsWith(`/${step}`) ? Response.json({ outbox, machine: MINI_VIEW }, { status: 202 }) : fetchNow(input, init)) as typeof fetch;
      const opens = () => posts.filter((path) => path.endsWith('/open') || path.endsWith('/rex/show'));
      const run = { ...RUN, state: 'waiting_answer', attach_command: rex ? null : RUN.attach_command } as InboxRun;
      try {
        await draw(thread, MINI_VIEW, run);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, ARM_MS + 50)); });
        await act(async () => host!.querySelector<HTMLButtonElement>('[data-perm="terminal"]')!.click());
        await settle();
        act(() => publishWindowOutbox(new Map([[outbox.key, { ...outbox, state: 'delivered' as const }]])));
        await settle();
        const asked = prompt.questions![0]!;
        const answered = { ...prompt, questions: [{ ...asked, state: 'sent', sent_reply_id: 'msg_R1', answer: { v: 1, key: asked.key, kind: 'single', prompt: asked.prompt, selected: [INBOX_PERMISSION_TERMINAL] } }] } as unknown as InboxMessageWire;
        act(() => root!.render(pane({ ...thread, messages: [thread.messages[0]!, answered] }, MINI_VIEW, run)));
        await settle();
        expect(host!.querySelector('[data-perm-record="terminal"]')).not.toBeNull();
        expect(opens()).toEqual([]);
      } finally {
        act(() => publishWindowOutbox(undefined));
        globalThis.fetch = fetchNow;
      }
    });
  }
}

const safetyCard = () => terminalOnlyCard({ agent: 'Claude Code', folder: '/work/billing-svc', onceOnly: true, terminal: true, full: true, note: 'Claude Code may say no by itself after 2 minutes.' });

test.skipIf(!hasDom)('a safety check on a linked computer is approved on the card, there, and offers no window the person cannot see', async () => {
  at('http://localhost:4100/');
  const prompt = safetyCard();
  rememberMachine([prompt.id], MINI);
  await draw({ ...threadOf({ machine: SELF, name: 'MacBook' }, prompt), agent_opens: true as const }, MINI_VIEW, { ...RUN, state: 'waiting_answer' });
  expect(host!.querySelector('[data-perm-note]')!.textContent).toContain('2 minutes');
  expect(host!.querySelector('[data-perm="terminal"], [data-perm="session"], [data-perm="always"], [data-perm-mode]')).toBeNull();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ARM_MS + 50)); });
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-perm="once"]')!.click());
  await settle();
  expect(picked).toEqual(['Allow once']);
  const owner = `/api/inbox/m/${MINI}`;
  expect(posts).toEqual([`${owner}/messages/${prompt.id}/picks`, `${owner}/messages/${prompt.id}/reply`]);
});

test.skipIf(!hasDom)("Terminal is offered beside Approve on the agent's own computer only, never on a page open on another device", async () => {
  const thread = { ...threadOf(null, safetyCard()), agent_opens: true as const };
  at('http://localhost:4100/');
  await draw(thread, null);
  expect(host!.querySelector('[data-perm="terminal"]')!.textContent).toBe('Answer in Terminal');
  act(() => root!.unmount());
  host!.remove();
  at('https://studio.tail1234.ts.net/');
  await draw(thread, null);
  expect(host!.querySelector('[data-perm="once"]')).not.toBeNull();
  expect(host!.querySelector('[data-perm="terminal"]')).toBeNull();
});

test.skipIf(!hasDom)('a local protected prompt keeps its Terminal action', async () => {
  await draw({ ...threadOf(null, terminalOnlyCard()), agent_opens: true }, null);
  expect(host!.querySelector('[data-perm="terminal"]')!.textContent).toContain('Terminal');
});

test.skipIf(!hasDom)('a linked coordinator swaps Stop and Send without carrying a press across the swap', async () => {
  await draw(threadOf({ machine: SELF, name: 'MacBook' }), MINI_VIEW, { ...RUN, state: 'working' }, true);
  const button = () => host!.querySelector<HTMLButtonElement>('[data-chat-action] button')!;
  const down = () => button().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3 }));
  const release = () => {
    button().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3 }));
    button().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  };
  expect(button().getAttribute('aria-label')).toBe('Stop');
  expect(host!.querySelector('[data-work-strip] [data-run-stop]')).toBeNull();
  await act(async () => host!.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!.focus());
  await settle();
  const field = host!.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
  const change = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(button().getAttribute('aria-label')).toBe('Stop');
  act(() => { down(); });
  change('Review the notes');
  expect(button().getAttribute('aria-label')).toBe('Send');
  expect(host!.querySelector('[data-run-stop]')).toBeNull();
  act(release);
  expect(field.value).toBe('Review the notes');
  act(() => { down(); });
  change('');
  expect(button().getAttribute('aria-label')).toBe('Stop');
  act(release);
  await settle();
  expect(posts.some(p => p.endsWith('/stop') || p.endsWith('/reply'))).toBe(false);
  await act(async () => { down(); release(); });
  await settle();
  expect(posts.filter(p => p.endsWith('/stop'))).toEqual([`/api/inbox/m/${MINI}/launch/lch_a/stop`]);
});

test.skipIf(!hasDom)('a coordinator session the Inbox cannot stop has a disabled Send in the empty slot', async () => {
  const thread = threadOf(null);
  const first = thread.messages[0]!;
  thread.messages[0] = { ...first, to: { host: 't3', session: 'thread:project:a:b' }, launch: { ...first.launch!, t3: {} } };
  await draw(thread, null, { ...RUN, state: 'working', t3: { started: true }, attach_command: null }, true);
  const empty = () => {
    expect(host!.querySelector('[data-run-stop]')).toBeNull();
    const send = host!.querySelector<HTMLButtonElement>('[data-chat-action] button')!;
    expect(send.getAttribute('aria-label')).toBe('Send');
    expect(send.disabled).toBe(true);
  };
  empty();
  await act(async () => host!.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!.focus());
  await settle();
  empty();
});

test.skipIf(!hasDom)('a linked chat keeps one strip from Send through a late work update, then releases it when the turn ends', async () => {
  const { useSendsDrawn } = await import('./data/actions/sendDraw');
  const { resetLoneInboxQueryClientForTests } = await import('./data/client');
  const message = {
    ...rootMessage(null), id: 'reply', reply_to: ROOT, launch: undefined,
    started_by_person: undefined, idempotency_key: 'send-export', body: 'Export the results.',
  } satisfies InboxMessageWire;
  let send!: ReturnType<typeof useSendsDrawn>['drawSend'];
  function Chat({ landed, working }: { landed: boolean; working: boolean }) {
    const thread = threadOf(null, ...(landed ? [message] : []));
    send = useSendsDrawn(ROOT, thread.messages, []).drawSend;
    return <ThreadPane coordinatorChat thread={thread} machine={MINI_VIEW} sent={null} onQuestions={() => {}} onChanged={async () => {}}
      onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} run={working ? { ...RUN, state: 'working' } : null} />;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const render = (landed: boolean, working: boolean) => act(() => root!.render(<Chat landed={landed} working={working} />));
  const strip = () => host!.querySelector('[data-work-strip]');
  const press = () => send({ key: message.idempotency_key, words: message.body, message, answers: [], writing: new Set() });
  try {
    render(false, false);
    expect(strip()).toBeNull();
    let first!: ReturnType<typeof press>;
    act(() => { first = press(); });
    expect(strip()?.textContent).toContain('Sending');
    act(() => first.stopped());
    expect(strip()).toBeNull();
    act(() => { first = press(); });
    const line = strip();
    expect(line).not.toBeNull();
    act(() => first.held({
      key: message.idempotency_key, machine: MINI, route: 'messages/' + ROOT + '/reply', state: 'sending',
      queued_at: message.created_at, settled_at: null, status: null, answer: null, notice: null, dismissed: false,
    }));
    expect(strip()).toBe(line);
    expect(line?.textContent).toContain('Mini');
    render(true, false);
    expect(strip()).toBe(line);
    expect(line?.textContent).not.toContain('Working');
    render(true, true);
    expect(strip()).toBe(line);
    expect(line?.textContent).toContain('Working');
    render(true, false);
    expect(strip()).toBeNull();
  } finally {
    act(() => root?.unmount());
    root = null;
    resetLoneInboxQueryClientForTests();
  }
});
