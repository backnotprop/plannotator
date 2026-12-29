/**
 * The context meter in a thread's bar (thread/ThreadContextMeter.tsx): how full the thread's live agent's context
 * window is, as it reports on each poll (`InboxAgent.context`).
 *
 * What this catches: a one-agent thread with no meter (the sessions line draws only for two), a figure that does not
 * follow the next poll, a poll that draws the whole thread again for one number (the meter must read the agents
 * itself), an ended agent's figure left in the bar, a bar that changes when no agent reports, several agents showing
 * anything but the fullest, a level that does not follow the figure, the meter left over the Artifacts view, a
 * worker tab's strip without it, and a rename that takes it out of the bar.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { InboxAgent, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { setInboxAgents } from './agentsList';
import { machinesModel } from './machines';

const hasDom = typeof document !== 'undefined';

/** Each component that performed work while `counting`, by name, as React's commit hook names it (listFlipRenders.test.tsx). */
let drawn: string[] = [];
let counting = false;
type Fiber = { tag: number; flags: number; type: unknown; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null };
const nameOf = (type: unknown): string | null => {
  if (typeof type === 'function') return (type as { displayName?: string; name?: string }).displayName || type.name || null;
  if (type && typeof type === 'object' && 'type' in type) return nameOf((type as { type: unknown }).type);
  return null;
};
function walk(fiber: Fiber | null) {
  for (let f = fiber; f; f = f.sibling) {
    if ((f.tag === 0 || f.tag === 15) && (f.flags & 1) === 1) drawn.push(nameOf(f.type) ?? '?');
    if (f.child && !(f.alternate && f.alternate.child === f.child)) walk(f.child);
  }
}
if (hasDom) {
  (globalThis as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject: () => 1,
    onScheduleFiberRoot() {},
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      if (counting) walk(root.current.child);
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };
}
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'billing-abcdef', name: 'billing-svc', root: '/work/billing-svc', created_at: '2026-11-01T10:00:00.000Z' };
const T = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const CONTEXT = { rows: [], machines: machinesModel(null) };

const author = (session: string) => ({ kind: 'agent' as const, host: 'claude-code', session, name: null });
function message(n: number, a: InboxMessageWire['author']): InboxMessageWire {
  return {
    id: n === 0 ? T : `msg_01M4H7AAAAAAAAAAAAAAAAAAA${n}`,
    project_id: PROJECT.id,
    thread_id: T,
    reply_to: n === 0 ? null : T,
    author: a,
    subject: n === 0 ? 'Invoice retries' : null,
    body: `Note ${n}.`,
    created_at: `2026-11-01T10:4${n}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
  };
}
const threadOf = (...authors: InboxMessageWire['author'][]): InboxThread => ({
  thread_id: T,
  project: PROJECT,
  subject: 'Invoice retries',
  thread_name: null,
  resolved_at: null,
  messages: authors.map((a, i) => message(i, a)),
});
const agent = (id: string, over: Partial<InboxAgent> = {}): InboxAgent => ({
  id,
  session: id,
  host: 'claude-code',
  project: { id: PROJECT.id, name: PROJECT.name },
  state: 'idle',
  waiting: 0,
  live: true,
  started_at: '2026-11-01T10:00:00.000Z',
  last_seen_at: '2026-11-01T10:50:00.000Z',
  ...over,
});
const list = (agents: InboxAgent[] | null) => setInboxAgents(agents ? [{ agents, total: agents.length, ended_today: 0 }] : null);

let root: import('react-dom/client').Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith('/draft')) return Response.json({ draft: null });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  counting = false;
  drawn = [];
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  act(() => setInboxAgents(null));
  globalThis.fetch = savedFetch;
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(thread: InboxThread, agents: InboxAgent[] | null, artifacts = false) {
  act(() => list(agents));
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={thread} sent={null} agentContext={CONTEXT} artifacts={artifacts} onArtifacts={() => {}} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  await settle();
  await settle();
  return host;
}

const meter = (el: HTMLElement) => el.querySelector<HTMLElement>('.ib-phead [data-thread-context]');

test.skipIf(!hasDom)("a one-agent thread: the bar shows the agent's figure, and the next poll's figure on the same element without drawing the thread again", async () => {
  const el = await render(threadOf(author('ses_a'), author('ses_a')), [agent('ses_a', { context: 63 })]);
  const m = meter(el);
  expect(m?.getAttribute('data-thread-context')).toBe('63');
  expect(m?.getAttribute('aria-label')).toBe('Context 63% used');
  expect(m?.textContent).toContain('63%');

  counting = true;
  await act(async () => list([agent('ses_a', { context: 71 })]));
  counting = false;
  expect(meter(el)).toBe(m);
  expect(m?.getAttribute('data-thread-context')).toBe('71');
  expect(m?.textContent).toContain('71%');
  // Only the meter drew for the poll: the thread pane (its messages, its bar) did not.
  expect(drawn).toContain('ThreadContextMeter');
  expect(drawn).not.toContain('ThreadPane');
});

test.skipIf(!hasDom)('the agent ends: the meter goes', async () => {
  const el = await render(threadOf(author('ses_a')), [agent('ses_a', { context: 63 })]);
  expect(meter(el)).not.toBeNull();
  await act(async () => list([agent('ses_a', { state: 'ended', live: false, context: 63 })]));
  expect(meter(el)).toBeNull();
});

test.skipIf(!hasDom)('no agent reports a figure: no meter, and the bar keeps its buttons', async () => {
  const withAgent = await render(threadOf(author('ses_a')), [agent('ses_a', { context: 63 })]);
  const buttons = (el: HTMLElement) => [...el.querySelectorAll('.ib-phead button')].map((b) => b.getAttribute('aria-label'));
  const withMeter = buttons(withAgent);
  act(() => root?.unmount());
  host?.remove();
  const el = await render(threadOf(author('ses_a')), null);
  expect(meter(el)).toBeNull();
  expect(buttons(el)).toEqual(withMeter);
});

test.skipIf(!hasDom)('two agents at 40 and 85: the fullest, amber, and its label names each', async () => {
  const el = await render(threadOf(author('ses_a'), author('ses_b')), [agent('ses_a', { context: 40, label: 'Billing refactor' }), agent('ses_b', { context: 85, label: 'Retry worker' })]);
  const m = meter(el);
  expect(m?.getAttribute('data-thread-context')).toBe('85');
  expect(m?.getAttribute('data-level')).toBe('high');
  expect(m?.getAttribute('aria-label')).toBe('Context 85% used: Billing refactor 40%, Retry worker 85%');
});

test.skipIf(!hasDom)('63 then 92: the level moves from muted to red on the same element', async () => {
  const el = await render(threadOf(author('ses_a')), [agent('ses_a', { context: 63 })]);
  const m = meter(el);
  expect(m?.getAttribute('data-level')).toBe('low');
  await act(async () => list([agent('ses_a', { context: 92 })]));
  expect(meter(el)).toBe(m);
  expect(m?.getAttribute('data-level')).toBe('full');
});

test.skipIf(!hasDom)('the Artifacts view: no meter', async () => {
  const el = await render(threadOf(author('ses_a')), [agent('ses_a', { context: 63 })], true);
  expect(el.querySelector('[data-thread-context]')).toBeNull();
});

test.skipIf(!hasDom)("a coordinator's worker tab: the meter leads the tools strip, with the agent's figure", async () => {
  const { WorkerHeader } = await import('./coordinator/workerHeader');
  act(() => list([agent('ses_a', { context: 63 })]));
  host = document.createElement('div');
  document.body.appendChild(host);
  const slot = document.createElement('div');
  document.body.appendChild(slot);
  try {
    act(() => {
      root = createRoot(host!);
      root.render(
        <div className="pn-inbox">
          <WorkerHeader.Provider value={{ tight: true, slot }}>
            <ThreadPane coordinatorWorker thread={threadOf(author('ses_a'))} sent={null} agentContext={CONTEXT} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
          </WorkerHeader.Provider>
        </div>,
      );
    });
    await settle();
    await settle();
    const m = slot.querySelector<HTMLElement>('[data-thread-context]');
    expect(m?.getAttribute('data-thread-context')).toBe('63');
    expect(m?.getAttribute('aria-label')).toBe('Context 63% used');
    // First in the strip: before any of its buttons.
    const first = slot.querySelector('[data-thread-context], button');
    expect(first).toBe(m);
  } finally {
    act(() => root?.unmount());
    root = null;
    slot.remove();
  }
});

test.skipIf(!hasDom)('Rename turns the title into a field: the meter stays in the bar', async () => {
  const { startThreadRename, endThreadRename } = await import('./thread/threadRename');
  const el = await render(threadOf(author('ses_a')), [agent('ses_a', { context: 63 })]);
  try {
    await act(async () => startThreadRename(T));
    expect(el.querySelector('.ib-phead [data-renaming] input')).not.toBeNull();
    expect(meter(el)?.getAttribute('data-thread-context')).toBe('63');
  } finally {
    act(() => endThreadRename(T));
  }
});
