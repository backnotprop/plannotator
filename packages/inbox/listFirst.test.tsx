/**
 * The list first, then the warm-ups one at a time (firstListGate.tsx, warmQueue.ts). On a slow link every request
 * shares the one link, so the window's warm-ups (Decision mode's read of every open decision, Tidy's plan, the review
 * reader, search and post chunks, the highlighter) wait until the first list read has landed, then go in order, one
 * at a time, and never while the person waits on a load of their own. What regresses if this fails: they start beside
 * the list read again and the first row comes seconds later on a slow connection; they wait forever when that read
 * fails; they all start at once after it and slow down what the person does next (a guided review, a refresh); or a
 * thread's "Decide these N" pops into its menu after the menu opened.
 *
 * The whole window (InboxApp) over a stubbed fetch and EventSource, and useDecideSitting with the open-questions menu;
 * no Inbox. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import type { InboxDecision, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import type { SettingsModel } from './api';
import type { DecideSitting } from './app/useDecideSitting';
import type { WarmQueue } from './warmQueue';

const hasDom = typeof document !== 'undefined';
const React = (hasDom ? await import('react') : {}) as typeof import('react');
const { act } = React;
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');
const parts = (hasDom ? await import('./lazyParts') : {}) as typeof import('./lazyParts');
const { readSettingsAtLoad } = (hasDom ? await import('./settingsAtLoad') : {}) as typeof import('./settingsAtLoad');
const { WindowWarmups } = (hasDom ? await import('./firstListGate') : {}) as typeof import('./firstListGate');
const { createWarmQueue, currentWarmQueue } = (hasDom ? await import('./warmQueue') : {}) as typeof import('./warmQueue');
const { WarmQueueContext } = (hasDom ? await import('./warmTurn') : {}) as typeof import('./warmTurn');
const { useDecideSitting } = (hasDom ? await import('./app/useDecideSitting') : {}) as typeof import('./app/useDecideSitting');
const { readKeptDecisions } = (hasDom ? await import('./decisions/keptRead') : {}) as typeof import('./decisions/keptRead');
const { newDecisionWatch } = (hasDom ? await import('./decisions/model') : {}) as typeof import('./decisions/model');
const { OpenQuestionsButton } = (hasDom ? await import('./components/OpenQuestions') : {}) as typeof import('./components/OpenQuestions');
const { threadOpenActions, threadOpenQuestions } = (hasDom ? await import('./openQuestions') : {}) as typeof import('./openQuestions');
const { ThemeProvider } = (hasDom ? await import('@plannotator/ui/components/ThemeProvider') : {}) as typeof import('@plannotator/ui/components/ThemeProvider');

const SESSION = 'srv_list_first';

const settings = {
  serverSession: SESSION,
  version: '0.29.0',
  port: 1,
  url: 'http://localhost:1/',
  home: '/home/u',
  data_dir: '/home/u/.plannotator',
  notifications: { enabled: true, dismissed: true, allowed_origin: null },
  decision_mode: { on: true, env: null },
  experimental: { decision_mode: { on: true, env: null } },
};

const list = {
  serverSession: SESSION,
  version: '0.29.0',
  cursor: 0,
  update: null,
  notice: null,
  projects: [{ id: 'prj_harbor', key: 'harbor', name: 'harbor', root: '/src/harbor', created_at: '2026-11-01T09:00:00Z', threads: 0, unread: 0 }],
  project: null,
  sections: [],
};

/** Every request the window made, in order (path without its query). */
let asked: string[] = [];
/** How the list read answers: held until `release`, or failing. */
let listMode: 'held' | 'fails' = 'held';
let release: () => void = () => {};
/** Each part loaded on someone's open (`preload`), by name (stubbed so no chunk loads). */
let preloads: string[] = [];
/** The warm-ups in the order they started (the decisions and Tidy reads, each part's `warm`), and the person's thread read. */
let started: string[] = [];
/** Held: each answers only when the test lets it (`letGo`). Not held: at once. */
let holding = false;
const out = new Map<string, (() => void)[]>();
let most = 0;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let savedParts: { preload: () => Promise<unknown>; warm: () => Promise<unknown> }[] = [];
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;

const WARMED = hasDom ? ([['reader', parts.GuideReaderPart], ['search', parts.SearchPalettePart], ['post', parts.PlatformPostPart]] as const) : [];
const QUEUED = ['decisions', 'tidy', 'reader', 'search', 'post'];
/** A thread the person opens (its read is held like a warm-up, to see what the queue does meanwhile). */
const OPENED = 'msg_01M5OQ00000000000000000001';

/** `name` started: held until `letGo(name)` while `holding`, else at once. Counts how many warm-ups were out at once. */
function begin(name: string): Promise<void> {
  started.push(name);
  if (!holding) return Promise.resolve();
  return new Promise<void>((done) => {
    out.set(name, [...(out.get(name) ?? []), done]);
    most = Math.max(most, [...out.entries()].filter(([key]) => QUEUED.includes(key)).reduce((n, [, each]) => n + each.length, 0));
  });
}

/** Every `name` out answers. */
function letGo(name: string) {
  const each = out.get(name);
  if (!each) throw new Error(`${name} is not out (out: ${[...out.keys()].join(', ')})`);
  out.delete(name);
  for (const done of each) done();
}

beforeAll(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input).split('?')[0]!;
    asked.push(path);
    const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (path === '/api/inbox/settings') return answer(settings);
    if (path === '/api/inbox/threads') {
      if (listMode === 'fails') return answer({ error: { code: 'unavailable', message: 'The Inbox is busy.' } }, 503);
      await new Promise<void>((done) => (release = done));
      return answer(list);
    }
    if (path === '/api/inbox/decisions') {
      await begin('decisions');
      return answer({ decisions: [] });
    }
    if (path === '/api/inbox/tidy') await begin('tidy');
    if (path === `/api/inbox/threads/${OPENED}`) await begin('thread');
    return answer({ error: { code: 'not_found', message: 'Not here.' } }, 404);
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener() {}
    removeEventListener() {}
    close() {}
  };
  savedParts = WARMED.map(([, part]) => ({ preload: part.preload, warm: part.warm }));
});

afterAll(() => {
  if (!hasDom) return;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
});

beforeEach(() => {
  if (!hasDom) return;
  asked = [];
  preloads = [];
  started = [];
  holding = false;
  most = 0;
  release = () => {};
  window.location.hash = '';
  for (const [name, part] of WARMED) {
    const stub = part as { preload: () => Promise<unknown>; warm: () => Promise<unknown> };
    stub.preload = () => {
      preloads.push(name);
      return Promise.resolve({ default: () => null });
    };
    stub.warm = () => begin(name).then(() => ({ default: () => null }));
  }
});

afterEach(() => {
  if (!hasDom) return;
  release();
  for (const name of [...out.keys()]) letGo(name);
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  WARMED.forEach(([, part], i) => Object.assign(part, savedParts[i]!));
});

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  throw new Error(`timed out waiting for ${what} (asked: ${asked.join(', ')}; started: ${started.join(', ')}; preloads: ${preloads.join(', ')})`);
}

const pause = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

function mount(node: import('react').ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
}

const queuedStarts = () => started.filter((name) => QUEUED.includes(name));
/** Longer than the queue waits for an idle moment without idle callbacks (warmQueue.ts), and than Tidy's 250 ms. */
const SETTLE_MS = 700;

test.skipIf(!hasDom)('after the first list answer, one warm-up at a time, in order: the decisions read, Tidy, the reader, search, post, the highlighter', async () => {
  holding = true;
  listMode = 'held';
  // As the window's entry does (apps/inbox/index.tsx): the settings go out at once, beside the list read.
  readSettingsAtLoad();
  mount(<InboxApp />);
  await until(() => asked.includes('/api/inbox/threads') && asked.includes('/api/inbox/settings'), 'the list and settings reads');
  // Longer than any warm-up waited at load before (Tidy 250 ms, the highlighter 500 ms, the parts 1 s without idle callbacks).
  await pause(1_600);
  expect(started).toEqual([]);
  release();
  for (const [i, name] of QUEUED.entries()) {
    await until(() => queuedStarts().length > i, name);
    // While it is out, nothing after it starts.
    await pause(SETTLE_MS);
    expect(queuedStarts()).toEqual(QUEUED.slice(0, i + 1));
    letGo(name);
  }
  await until(() => currentWarmQueue()?.done('highlight') === true, 'the highlighter, last');
  expect(most).toBe(1);
  expect(preloads).toEqual([]);
}, 30_000);

test.skipIf(!hasDom)('they still start when the first list read fails', async () => {
  listMode = 'fails';
  readSettingsAtLoad();
  mount(<InboxApp />);
  await until(() => asked.includes('/api/inbox/threads'), 'the list read');
  await until(() => QUEUED.every((name) => started.includes(name)), 'the warm-ups after a failed list read');
}, 30_000);

test.skipIf(!hasDom)('a thread the person opens is read at once, beside the warm-up already out, and the queue starts nothing new until it is in', async () => {
  holding = true;
  listMode = 'held';
  readSettingsAtLoad();
  mount(<InboxApp />);
  await until(() => asked.includes('/api/inbox/threads'), 'the list read');
  release();
  await until(() => started.includes('decisions'), 'the decisions read');
  letGo('decisions');
  await until(() => started.includes('tidy'), "Tidy's plan");
  letGo('tidy');
  await until(() => started.includes('reader'), 'the reader chunk');
  act(() => {
    window.location.hash = `#thread=${OPENED}`;
  });
  await until(() => started.includes('thread'), 'the thread read, while the reader chunk is still out');
  letGo('reader');
  await pause(SETTLE_MS);
  expect(queuedStarts()).toEqual(['decisions', 'tidy', 'reader']);
  // The read answers (it is not found here; the window's own tries after it answer at once too).
  holding = false;
  letGo('thread');
  await until(() => started.includes('search'), 'search, once the thread read is in');
}, 30_000);

test.skipIf(!hasDom)('a guided review opened before the list is in asks for its reader at once', async () => {
  // No Inbox inside: the window's first list is never read, so its warm-ups never start; the reader asks for itself.
  mount(
    <ThemeProvider defaultTheme="system">
      <WindowWarmups>
        <parts.ReaderPart diff="">
          <p data-reader="" />
        </parts.ReaderPart>
      </WindowWarmups>
    </ThemeProvider>,
  );
  await until(() => preloads.includes('reader'), 'the reader chunk');
  await pause(1_200);
  expect(preloads.filter((name) => name !== 'reader')).toEqual([]);
  expect(started).toEqual([]);
}, 30_000);

// "Decide these N" (useDecideSitting, OpenQuestions.tsx): a thread of two open questions, before any decisions read landed.
const T = 'msg_01M5OQ00000000000000000002';

function question(key: string, position: number): InboxQuestion {
  return {
    key,
    position,
    kind: 'single',
    prompt: `Ship ${key}?`,
    context: null,
    choices: [
      { label: 'Yes', description: null, recommended: false, settled: false },
      { label: 'No', description: null, recommended: false, settled: false },
    ],
    recommendation: null,
    suggested_text: null,
    stopped: null,
    holds_up: [],
    asked_by_agent_id: null,
    orphaned: false,
    state: 'open',
    answer: null,
    revision: 0,
    sent_revision: 0,
    picked_by: null,
    picked_at: null,
    sent_reply_id: null,
    message_id: T,
    superseded_by: null,
  };
}

const MESSAGES: InboxMessageWire[] = [
  {
    id: T,
    project_id: 'prj_harbor',
    thread_id: T,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null },
    subject: 'Ledger export',
    body: 'Two calls.',
    created_at: '2026-11-27T10:00:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
    seq: 1,
    questions: [question('q-1', 0), question('q-2', 1)],
  },
];

function decisionOf(q: InboxQuestion): InboxDecision {
  return {
    id: `${T}/${q.key}`,
    question: q,
    message: { id: T, created_at: '2026-11-27T10:00:00.000Z', author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null }, excerpt: null },
    pictures: { inline: [], attachments: [] },
    thread: { id: T, subject: 'Ledger export', thread_name: null, project: { id: 'prj_harbor', name: 'harbor' }, section: 'waiting' },
    session: { key: 's:claude-code\u0000ses_a', host: 'claude-code', session: 'ses_a', name: null, wakes: false },
  };
}

let decisionReads = 0;
let landDecisions: (decisions: InboxDecision[]) => void = () => {};

function DecideMenu() {
  const [decisions, setDecisions] = React.useState<InboxDecision[] | null>(null);
  const [decide, setDecide] = React.useState<DecideSitting | null>(null);
  const decideOpener = React.useRef<HTMLElement | null>(null);
  const decisionWatch = React.useRef(newDecisionWatch());
  const refreshDecisions = React.useCallback(
    () =>
      readKeptDecisions(
        () => {
          decisionReads += 1;
          return new Promise<{ decisions: InboxDecision[] }>((done) => (landDecisions = (list) => done({ decisions: list })));
        },
        decisionWatch.current,
        setDecisions,
      ),
    [],
  );
  const { decideInThread } = useDecideSitting({
    settings: { decision_mode: { on: true } } as unknown as SettingsModel,
    decisions,
    setDecisions,
    decide,
    setDecide,
    decideOpener,
    decisionWatch,
    refreshDecisions,
    refreshList: async () => null,
    route: { page: 'inbox', thread: T, file: null, ref: null },
  });
  return (
    <OpenQuestionsButton
      questions={threadOpenQuestions(MESSAGES).questions}
      actions={threadOpenActions(MESSAGES)}
      decide={decideInThread(T, MESSAGES)}
      phone={false}
      measure={() => new Map()}
      onPick={() => {}}
    />
  );
}

/** Base UI opens on the pointer's press, as a person's click does. */
async function press(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    el.click();
  });
}

test.skipIf(!hasDom)('"Decide these N" is in the menu from its first frame while the decisions read is still out; that read goes at once, and the queue waits for it', async () => {
  decisionReads = 0;
  const queue: WarmQueue = createWarmQueue();
  const queued: string[] = [];
  queue.offer('reader', async () => void queued.push('reader'));
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <WarmQueueContext.Provider value={queue}>
        <DecideMenu />
      </WarmQueueContext.Provider>,
    );
  });
  await pause(0);
  // The thread asked for the read itself, before the queue opened, and the queue will not read it again.
  expect(decisionReads).toBe(1);
  expect(queue.done('decisions')).toBe(true);
  act(() => queue.open());
  await pause(SETTLE_MS);
  // The queue starts nothing while the person's read is out.
  expect(queued).toEqual([]);
  await press(document.querySelector<HTMLElement>('[data-open-questions]')!);
  // The menu's first frame: the entry is there, counted from the thread's own two questions.
  expect(document.querySelector('[data-open-questions-list]')).not.toBeNull();
  expect(document.querySelector('[data-thread-decide]')?.textContent).toBe('Decide these 2');
  await act(async () => landDecisions(MESSAGES[0]!.questions!.map(decisionOf)));
  await until(() => queued.length === 1, 'the queue, once the read is in');
  // The read's count is the same: nothing in the menu changed.
  expect(document.querySelector('[data-thread-decide]')?.textContent).toBe('Decide these 2');
  expect(decisionReads).toBe(1);
}, 30_000);
