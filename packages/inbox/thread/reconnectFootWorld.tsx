/**
 * The world of the thread foot's "Reconnecting…" tests (thread/reconnectFoot.test.tsx, thread/reconnectHang.test.tsx):
 * one thread in its slot with no list beside it, the window's one Reload (App.tsx) saving first through stalePage.ts,
 * and a stubbed Inbox whose link can fail at once (`down`) or hang (`hang`: a draft save waits until `answerHeld`).
 * DOM only.
 */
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

export const hasDom = typeof document !== 'undefined';
const { ThreadSlot } = (hasDom ? await import('./ThreadSlot') : {}) as typeof import('./ThreadSlot');
const { resetReplyDraftPageForTests, useReplyDraft } = (hasDom ? await import('../replyDraft') : {}) as typeof import('../replyDraft');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-11-02T09:00:00.000Z' };
const A: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };
export const THREAD = 'msg_01M6RB0000000000000000002';
/** The thread's saved draft as the test starts. */
export const KEPT = 'Mostly yes. ';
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

export const world = {
  /** The link to the Inbox is down: every request fails at once, as Safari's do after a phone comes back. */
  down: false,
  /** The link hangs instead: a draft save gets no answer until the test answers it (`answerHeld`), as a stalled phone connection's. */
  hang: false,
  held: [] as (() => void)[],
  /** The Inbox's draft for the thread, and its version (raised by each save that lands). */
  stored: KEPT,
  version: 0,
  /** How long the page's Reload waits for the saves (stalePage.ts RELOAD_FLUSH_MS, shorter in a test). */
  flushMs: 8_000,
  reloads: 0,
  reloadsAnyway: 0,
  toasts: [] as Omit<InboxToastModel, 'id'>[],
};
export const answerHeld = () => world.held.splice(0).forEach((answer) => answer());

let root: Root | null = null;
let host: HTMLElement | null = null;
let floaterRoot: Root | null = null;
let savedFetch: typeof fetch;

const draftOf = (body: string): InboxReplyDraft => ({ v: 1, thread_id: THREAD, body, created_at: '2026-11-02T10:10:00.000Z', updated_at: new Date(Date.UTC(2026, 10, 2, 10, 10, world.version)).toISOString() });

/** Before each test: a page of its own (words one test left unsaved never show in the next) and the stubbed Inbox. */
export function openWorld(): void {
  Object.assign(world, { down: false, hang: false, held: [], stored: KEPT, version: 0, flushMs: 8_000, reloads: 0, reloadsAnyway: 0, toasts: [] });
  for (const key of Object.keys(localStorage)) if (key.startsWith('plannotator-inbox-reply-kept')) localStorage.removeItem(key);
  resetReplyDraftPageForTests();
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (world.down) throw new TypeError('Load failed');
    const path = String(input);
    if (path.includes('/draft') && init?.method === 'POST') {
      const body = String((JSON.parse(String(init.body)) as { body?: unknown }).body ?? '');
      // A save that hangs lands only once answered.
      if (world.hang) await new Promise<void>((resolve) => world.held.push(resolve));
      world.stored = body;
      world.version += 1;
      return Response.json({ serverSession: 's', draft: draftOf(world.stored) });
    }
    if (path.includes('/draft')) return Response.json({ serverSession: 's', draft: draftOf(world.stored) });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
}

/** The page goes (a reload, a closed tab): it is taken off, and nothing of it runs again in the test. */
export function pageGone(): void {
  act(() => root?.unmount());
  act(() => floaterRoot?.unmount());
  host?.remove();
  root = null;
  host = null;
  floaterRoot = null;
}

type ReplyDraftBox = ReturnType<typeof import('../replyDraft').useReplyDraft>;
/**
 * The thread's floating draft window beside the pane (FloaterBox.tsx): a reply box of its own for the same thread, with
 * its own saves, so its Send (claim, the reply, `sent`) goes while the pane's save still waits for an answer.
 */
export function drawFloaterDraft(): { current: ReplyDraftBox | null } {
  const box: { current: ReplyDraftBox | null } = { current: null };
  function FloaterDraft() {
    box.current = useReplyDraft(THREAD);
    return null;
  }
  floaterRoot = createRoot(document.createElement('div'));
  act(() => floaterRoot!.render(<FloaterDraft />));
  return box;
}

/** After each test: a save left hanging ends here, before the next test's page. */
export async function closeWorld(): Promise<void> {
  pageGone();
  world.hang = false;
  answerHeld();
  await new Promise((resolve) => setTimeout(resolve, 20));
  globalThis.fetch = savedFetch;
}

export async function settle(turns = 4, ms = 20) {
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
    refreshThread: none, readReply: none, refreshList: none, listOfSend: none, shown: null, markRead: none, markUnread: none, acknowledge: none,
    markAction: none, archive: none, moveDone: none, pinnedIds: new Set(), pinsOn: false, machines: machinesModel([]), setPin: none, setPriority: noop,
    snoozeOn: false, snooze: noop, unsnooze: noop, setMachineUpdateOpen: noop, threadAgentContext: null, replyFor: null, setReplyFor: noop,
    draftSignals: createKeyedSignal(), filesSignals: createKeyedSignal(),
    ask: { side: undefined, sideWords: undefined }, askReply: null, setAskReply: noop, canvasReply: null, setCanvasReply: noop,
    patchQuestions: noop, onPickSaves: noop, afterWrite: async () => {}, rowPatches: new Map(), decideInThread: () => null,
    searchLanding: { current: null }, decideLanding: { current: null }, landed: noop,
    trackLook: noop, seenOnSight: noop, covered: false, panesOnScreen: createPanesOnScreen(), setOpenThreadCovered: noop, listTitle: 'Inbox', fullSidebar: true,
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
  const reload = usePageReload((toast) => void world.toasts.push(toast), {
    reloadOntoInbox: () =>
      reloadOntoInbox({
        readHealth: () => Promise.reject(new TypeError('Load failed')),
        selfId: () => null,
        session: { get: () => 's', set: noop },
        flush: () => flushBeforeReload(world.flushMs),
        reload: () => void (world.reloads += 1),
      }),
    reloadNow: () => void (world.reloadsAnyway += 1),
  });
  const line = dead ? <ReconnectingLine busy={reload.reloading} onReload={() => void reload.reload()} /> : null;
  return (
    <QueryClientProvider client={queries}>
      <ThreadSlot paneId="main" threadId={THREAD} active held={{ serverSession: 's', cursor: 0, thread: thread() }} host={hostFor(phone, stacked, line)} />
    </QueryClientProvider>
  );
}

export function draw(props: { phone: boolean; stacked: boolean; dead: boolean }): HTMLElement {
  if (!host) {
    host = document.createElement('div');
    // The window's root (App.tsx draws it), set on the host as the other DOM tests do, not drawn by this test world.
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(<Window {...props} />));
  return host;
}

export function typeInto(field: HTMLTextAreaElement, text: string) {
  const setText = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  for (const char of text) {
    act(() => {
      setText.call(field, field.value + char);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
}

/** The person empties the box (selects all and deletes). */
export function emptyBox(field: HTMLTextAreaElement) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

export const footReload =(page: HTMLElement) => page.querySelector<HTMLButtonElement>('section.ib-pane .ib-pfoot > [data-inbox-reconnecting] button');

/** The words this browser keeps for the thread (replyWordsKept.ts), whichever page kept them. */
export const keptFor = (threadId: string) =>
  Object.keys(localStorage)
    .filter((key) => key.startsWith(KEPT_PREFIX))
    .map((key) => JSON.parse(localStorage.getItem(key)!) as { thread: string; words: string })
    .filter((entry) => entry.thread === threadId)
    .map((entry) => entry.words);
