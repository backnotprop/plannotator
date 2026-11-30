/**
 * "Reconnecting…" and its Reload with a thread open and no list beside it (thread/ThreadSlot.tsx, ReconnectingLine.tsx).
 * On a phone the list column is hidden under an open thread (inbox.css), and the thread pane shows no failed line for
 * a thread already on screen, so the list's line is at the thread's foot instead, as the stale page notice moves into
 * the thread. Beside the list it stays the list's alone.
 *
 * And what pressing it during an outage does with a reply being typed (app/usePageReload.ts, stalePage.ts
 * `reloadOntoInbox`): the save fails, so the page does not reload; the toast offers "Reload anyway"; the words are kept
 * in the browser's storage (replyWordsKept.ts), so even "Reload anyway" brings them back in the thread.
 *
 * What regresses if this fails: a phone with a thread open during an outage has no Reload; the line shows twice beside
 * the list; Reload during an outage reloads over a reply being typed, or keeps its words nowhere but the page.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxReplyDraft, InboxThread } from '@plannotator/core/inbox-types';
import type { Route } from '../app/route';
import type { InboxToastModel } from '../components/Toast';
import { machinesModel } from '../machines';
import { createPanesOnScreen } from '../panes/onScreen';
import { NO_OPEN, type PaneReads } from '../panes/paneReads';
import { createKeyedSignal } from '../signal';
import { createStepsBus } from '../steps/useThreadSteps';
import type { ThreadSlotHost } from './slotHost';
import { ReconnectingLine } from '../components/ReconnectingLine';
import { usePageReload } from '../app/usePageReload';
import { flushBeforeReload, reloadOntoInbox } from '../stalePage';

const hasDom = typeof document !== 'undefined';
const { ThreadSlot } = (hasDom ? await import('./ThreadSlot') : {}) as typeof import('./ThreadSlot');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-11-02T09:00:00.000Z' };
const A: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
const THREAD = 'msg_01M6RB0000000000000000002';
const KEPT = 'Mostly yes. ';
const KEPT_PREFIX = 'plannotator-inbox-reply-kept:';

const message: InboxMessageWire = {
  id: THREAD,
  project_id: PROJECT.id,
  thread_id: THREAD,
  reply_to: null,
  author: A,
  subject: 'Retry worker',
  body: 'The worker drains in order.',
  created_at: '2026-11-02T10:01:00.000Z',
  resolved_at: null,
  idempotency_key: null,
};
const thread = (): InboxThread => ({ thread_id: THREAD, project: PROJECT, subject: 'Retry worker', thread_name: null, resolved_at: null, messages: [message] });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** The link to the Inbox is down: every request fails at once, as Safari's do after a phone comes back. */
let down = false;
let reloads = 0;
let reloadsAnyway = 0;
let toasts: Omit<InboxToastModel, 'id'>[] = [];

beforeEach(() => {
  if (!hasDom) return;
  down = false;
  reloads = 0;
  reloadsAnyway = 0;
  toasts = [];
  for (const key of Object.keys(localStorage)) if (key.startsWith('plannotator-inbox-reply-kept')) localStorage.removeItem(key);
  savedFetch = globalThis.fetch;
  const draft = (body: string): InboxReplyDraft => ({ v: 1, thread_id: THREAD, body, created_at: '2026-11-02T10:10:00.000Z', updated_at: '2026-11-02T10:10:00.000Z' });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (down) throw new TypeError('Load failed');
    const path = String(input);
    if (path.includes('/draft')) return Response.json({ serverSession: 's', draft: draft(KEPT) });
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

async function settle(turns = 4, ms = 20) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  }
}

const noop = () => {};
const none = async () => null;

/** The window's side of the slot, as panes/twoSlots.test.tsx builds it, with the line the window draws while the stream is dead. */
function hostFor(phone: boolean, stacked: boolean, reconnectLine: ThreadSlotHost['reconnectLine']): ThreadSlotHost {
  const route: Route = { page: 'inbox', project: null, thread: THREAD };
  const paneReads = { view: () => ({ ...NO_OPEN }), retry: noop, park: noop } as unknown as PaneReads;
  return {
    route, routeRef: { current: route }, rowsPending: false, paneReads,
    outbox: new Map(), dismissOutbox: noop, phone, stack: { thread: stacked, file: false }, full: false, fromCard: null,
    fileOpen: false, staleNotice: null, reconnectLine, notifyAgainIn: null, notifications: {} as ThreadSlotHost['notifications'], soundOn: false, settings: null,
    saveTour: noop, go: noop, leave: noop, close: noop, openCompose: noop, pullReviewOf: null, reviewView: null, pullsShown: false,
    stepsBus: createStepsBus(), boardEnabled: null, cards: null, backToCard: noop, openThreadRow: null, snoozeBack: null,
    refreshThread: none, refreshList: none, shown: null, markRead: none, markUnread: none, acknowledge: none,
    markAction: none, archive: none, pinnedIds: new Set(), pinsOn: false, machines: machinesModel([]), setPin: none, setPriority: noop,
    snoozeOn: false, snooze: noop, unsnooze: noop, setMachineUpdateOpen: noop, threadAgentContext: null, replyFor: null, setReplyFor: noop,
    draftSignals: createKeyedSignal(), filesSignals: createKeyedSignal(),
    ask: { side: undefined, sideWords: undefined }, askReply: null, setAskReply: noop, canvasReply: null, setCanvasReply: noop,
    patchQuestions: noop, onPickSaves: noop, afterWrite: async () => {}, rowPatches: new Map(), decideInThread: () => null,
    searchLanding: { current: null }, decideLanding: { current: null }, landed: noop,
    seenOnSight: noop, covered: false, panesOnScreen: createPanesOnScreen(), setOpenThreadCovered: noop, listTitle: 'Inbox', fullSidebar: true,
    setThreadFull: noop, leaveFull: noop, showToast: noop, inboxLink: () => null,
    holdSidebarIfTight: noop, backFromFile: { current: null },
  };
}

const queries = new QueryClient();

/**
 * The window: the page's one Reload (App.tsx), saving first through stalePage.ts, with the Inbox's health unreachable
 * and the reload itself counted. The line is drawn while `dead`.
 */
function Window({ phone, stacked, dead }: { phone: boolean; stacked: boolean; dead: boolean }) {
  const reload = usePageReload((toast) => void toasts.push(toast), {
    reloadOntoInbox: () =>
      reloadOntoInbox({
        readHealth: () => Promise.reject(new TypeError('Load failed')),
        selfId: () => null,
        session: { get: () => 's', set: noop },
        flush: () => flushBeforeReload(),
        reload: () => void (reloads += 1),
      }),
    reloadNow: () => void (reloadsAnyway += 1),
  });
  const line = dead ? <ReconnectingLine busy={reload.reloading} onReload={() => void reload.reload()} /> : null;
  return (
    <QueryClientProvider client={queries}>
      <div className="pn-inbox">
        <ThreadSlot paneId="main" threadId={THREAD} active held={{ serverSession: 's', cursor: 0, thread: thread() }} host={hostFor(phone, stacked, line)} />
      </div>
    </QueryClientProvider>
  );
}

function draw(props: { phone: boolean; stacked: boolean; dead: boolean }): HTMLElement {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(<Window {...props} />));
  return host;
}

function typeInto(field: HTMLTextAreaElement, text: string) {
  const setText = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  for (const char of text) {
    act(() => {
      setText.call(field, field.value + char);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
}

const footReload = (page: HTMLElement) => page.querySelector<HTMLButtonElement>('section.ib-pane .ib-pfoot > [data-inbox-reconnecting] button');

test.skipIf(!hasDom)('on a phone with a thread open, the line and its Reload are at the thread\'s foot while the stream is dead, and only then', async () => {
  const page = draw({ phone: true, stacked: false, dead: false });
  await settle();
  expect(page.querySelector('.ib-pfoot')).not.toBeNull();
  expect(page.querySelector('[data-inbox-reconnecting]')).toBeNull();
  draw({ phone: true, stacked: false, dead: true });
  expect(footReload(page)?.textContent).toBe('Reload');
  // Above the reply box, inside the foot: one line, no row of its own at rest.
  const foot = page.querySelector('.ib-pfoot')!;
  expect(foot.firstElementChild?.hasAttribute('data-inbox-reconnecting')).toBe(true);
  draw({ phone: true, stacked: false, dead: false });
  expect(page.querySelector('[data-inbox-reconnecting]')).toBeNull();
});

test.skipIf(!hasDom)('a stacked window (no list beside the thread) has it at the foot too; beside the list the pane has none', async () => {
  const page = draw({ phone: false, stacked: true, dead: true });
  await settle();
  expect(footReload(page)).not.toBeNull();
  draw({ phone: false, stacked: false, dead: true });
  expect(page.querySelector('[data-inbox-reconnecting]')).toBeNull();
});

test.skipIf(!hasDom)('Reload during an outage with a reply being typed: no reload, the toast offers Reload anyway, the words are kept in the browser', async () => {
  const page = draw({ phone: true, stacked: false, dead: true });
  await settle();
  const field = page.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
  expect(field.value).toBe(KEPT);
  field.focus();
  typeInto(field, 'cap it at 30 s');
  down = true;
  await act(async () => footReload(page)!.click());
  await settle(6);
  // The save failed, so the page stays: the words are still in the box, and the toast says why.
  expect(reloads).toBe(0);
  expect(field.value).toBe(`${KEPT}cap it at 30 s`);
  expect(toasts.map((toast) => toast.action?.label)).toEqual(['Reload anyway']);
  // Kept in the browser's storage for the thread, so the page loaded again brings them back.
  const kept = Object.keys(localStorage)
    .filter((key) => key.startsWith(KEPT_PREFIX))
    .map((key) => JSON.parse(localStorage.getItem(key)!) as { thread: string; words: string });
  expect(kept.filter((entry) => entry.thread === THREAD).map((entry) => entry.words)).toEqual([`${KEPT}cap it at 30 s`]);
  // The person chose to go anyway: the page goes as it is.
  toasts[0]!.action!.onPress();
  expect(reloadsAnyway).toBe(1);
  expect(footReload(page)?.textContent).toBe('Reload');
});
