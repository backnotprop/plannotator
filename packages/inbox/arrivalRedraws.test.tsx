/**
 * The thread pane draws on every change of the window (a message in another thread reads the list again; a Send; one
 * arriving here), and each of those drew every component inside every message of a long open thread: each folded
 * line's tips, mark, snippet and chips, and each open message's arming scope and foot (parts/MessageUnits.tsx). Now a
 * message draws only when what it shows changed: the pane drawn again with the same thread draws nothing inside its
 * messages, a key typed in the reply box draws nothing there, and a message arriving here draws itself and the one it
 * follows (the thread's last message, whose delivery lines move to it), and it shows.
 *
 * The real ThreadPane, fetch answered in the test. Draws come from React's commit hook (the one React DevTools uses):
 * a component counts when it performed work in a commit, and a subtree React reused whole is skipped.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';

type Fiber = { tag: number; flags: number; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null; stateNode: unknown };
/** The message (its id) each component drawn while `counting` sits in; '' outside any message. */
let drawn: string[] = [];
let counting = false;
const hostOf = (fiber: Fiber): Element | null => {
  for (let f: Fiber | null = fiber.child, guard = 0; f && guard < 80; f = f.child, guard++) if (f.tag === 5) return f.stateNode as Element;
  return null;
};
function walk(fiber: Fiber | null) {
  for (let f = fiber; f; f = f.sibling) {
    const component = f.tag === 0 || f.tag === 1 || f.tag === 11 || f.tag === 14 || f.tag === 15;
    if (component && f.alternate && (f.flags & 1) === 1) drawn.push(hostOf(f)?.closest('[data-message-article]')?.getAttribute('data-message-article') ?? '');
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
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-08T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_harbor', name: 'Claude Code' };
const ROOT = 'msg_01K7ARRIVALREDRAWS000000';
const id = (n: number) => (n === 0 ? ROOT : `msg_01K7ARRIVALREDRAWS${String(n).padStart(6, '0')}`);
const at = (n: number) => new Date(Date.parse('2026-11-08T10:00:00.000Z') + n * 60_000).toISOString();
const messageAt = (n: number): InboxMessageWire =>
  ({
    id: id(n), project_id: PROJECT.id, thread_id: ROOT, reply_to: n === 0 ? null : id(n - 1), author: AGENT, subject: n === 0 ? 'Retry rollout' : null, subject_question: null,
    body: `Step ${n}: the relay queue keeps its cursor while the worker backs off.`, created_at: at(n), seq: n + 1, resolved_at: null, idempotency_key: null, attachments: [], questions: [],
  }) as unknown as InboxMessageWire;
const MESSAGES = Array.from({ length: 40 }, (_, n) => messageAt(n));
const threadOf = (messages: InboxMessageWire[]) => ({ thread_id: ROOT, project: PROJECT, subject: 'Retry rollout', thread_name: null, resolved_at: null, messages }) as unknown as InboxThread;

const realFetch = globalThis.fetch;
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  if (hasDom) document.body.replaceChildren();
});

/** The pane as the window draws it: every handler a new function on each draw; the person looked through the first 40. */
const pane = (thread: InboxThread) => (
  <div className="pn-inbox">
    <ThreadPane thread={thread} lookSeq={MESSAGES.length} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
  </div>
);

async function settle() {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

async function mount(thread: InboxThread) {
  globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(pane(thread));
  });
  await settle();
  // The earlier messages, shown a step at a time as one-line folds (as a person shows them).
  for (let i = 0; i < 6; i++) {
    const step = document.querySelector<HTMLButtonElement>('[data-fold-step]');
    if (!step) break;
    await act(async () => step.click());
    await settle();
  }
}

async function drawsDuring(run: () => Promise<void>): Promise<Record<string, number>> {
  drawn = [];
  counting = true;
  try {
    await run();
  } finally {
    counting = false;
  }
  const byMessage: Record<string, number> = {};
  for (const message of drawn) if (message) byMessage[message] = (byMessage[message] ?? 0) + 1;
  return byMessage;
}

const articles = () => [...document.querySelectorAll('article[data-message-article]')];

test.skipIf(!hasDom)('the pane drawn again with the same thread draws nothing inside its messages', async () => {
  const thread = threadOf(MESSAGES);
  await mount(thread);
  // Folded lines and open messages both: each kind is kept.
  expect(articles().filter((a) => a.hasAttribute('data-folded')).length).toBeGreaterThan(0);
  expect(articles().filter((a) => !a.hasAttribute('data-folded')).length).toBeGreaterThan(0);
  const lastId = MESSAGES[MESSAGES.length - 1]!.id;

  const inside = await drawsDuring(async () => {
    await act(async () => root!.render(pane(thread)));
  });

  // The thread's last message draws its delivery lines from the pane (its slot): it alone may draw.
  expect(Object.keys(inside).filter((m) => m !== lastId)).toEqual([]);
});

test.skipIf(!hasDom)('a key typed in the reply box draws nothing inside the messages', async () => {
  await mount(threadOf(MESSAGES));
  const reply = [...document.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => /^Reply/.test(b.textContent?.trim() ?? ''));
  await act(async () => reply!.click());
  await settle();
  const box = document.querySelector<HTMLTextAreaElement>('.ib-pfoot textarea');
  expect(box).not.toBeNull();

  const type = async (words: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words);
      box!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  // The first words turn Send on (the pane draws once); every key after draws only the box.
  await type('Looks');
  await settle();

  const inside = await drawsDuring(async () => {
    await type('Looks right');
  });

  expect(box!.value).toBe('Looks right');
  expect(inside).toEqual({});
});

test.skipIf(!hasDom)('a message arriving in the open thread draws itself and the one before it, and shows', async () => {
  await mount(threadOf(MESSAGES));
  const before = MESSAGES[MESSAGES.length - 1]!.id;
  const arrived = messageAt(MESSAGES.length);

  const inside = await drawsDuring(async () => {
    await act(async () => root!.render(pane(threadOf([...MESSAGES, arrived]))));
    await settle();
  });

  expect(Object.keys(inside).filter((m) => m !== before && m !== arrived.id)).toEqual([]);
  const article = document.querySelector(`article[data-message-article="${arrived.id}"]`);
  expect(article?.textContent).toContain(`Step ${MESSAGES.length}: the relay queue`);
});
