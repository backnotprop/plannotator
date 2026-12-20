/**
 * Save lifecycle for "Work and decisions" default tab (`data/actions/threadPaneTab.ts`):
 * - per-window single-flight request serialization (at most one POST in flight in this window, coalescing rapid clicks
 *   into one follow-up save);
 * - bounded recovery (`WITHIN` in apiWrite.ts): a stalled POST aborts after the idle limit so a queued newer selection
 *   can proceed instead of wedging the queue;
 * - stale responses and intervening `event: capabilities` updates never clear an active pending selection;
 * - failure rolls back to the latest authoritative server value, distinguishes rejected vs unconfirmed failures, and
 *   triggers settings reconciliation so an ambiguous timeout never misleadingly reports a preference as saved.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { ThreadPaneDefaultTab } from '@plannotator/shared/inbox/thread-pane';
import { InboxWriteTimeout, setWriteIdleForTests } from '../../apiWrite';
import {
  getThreadPaneDefaultTab,
  getThreadPaneTabState,
  resetThreadPaneTabForTests,
  saveThreadPaneTab,
  setThreadPaneTabAdopter,
  syncThreadPaneTabFromServer,
} from './threadPaneTab';

interface Deferred {
  tab: ThreadPaneDefaultTab;
  signal: AbortSignal | null;
  resolve: (response: Response) => void;
  reject: (err: Error) => void;
}

let savedFetch: typeof fetch;
let requests: Deferred[];
let adopted: ThreadPaneDefaultTab[];
let reconciles: number;

beforeEach(() => {
  resetThreadPaneTabForTests();
  requests = [];
  adopted = [];
  reconciles = 0;
  setThreadPaneTabAdopter(
    (tab) => adopted.push(tab),
    () => {
      reconciles += 1;
    },
  );
  savedFetch = globalThis.fetch;
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as { thread_pane_tab: ThreadPaneDefaultTab }) : { thread_pane_tab: 'last' as const };
    return new Promise<Response>((resolve, reject) => {
      const signal = init?.signal ?? null;
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      requests.push({ tab: body.thread_pane_tab, signal, resolve, reject });
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  setWriteIdleForTests(null);
  resetThreadPaneTabForTests();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('saveThreadPaneTab per-window queue and recovery', () => {
  test('serializes overlapping clicks, coalesces intermediates, and ignores intervening capabilities events while pending', async () => {
    syncThreadPaneTabFromServer('last');

    const p1 = saveThreadPaneTab('waiting');
    const p2 = saveThreadPaneTab('decided');
    const p3 = saveThreadPaneTab('working');

    // Only the first request is in flight; decided was coalesced into working.
    expect(requests.map((r) => r.tab)).toEqual(['waiting']);
    expect(getThreadPaneDefaultTab()).toBe('working');
    expect(getThreadPaneTabState().pending).toBe('working');

    // Intervening capabilities frame from the server must not clear the pending choice.
    syncThreadPaneTabFromServer('waiting');
    expect(getThreadPaneDefaultTab()).toBe('working');
    expect(getThreadPaneTabState().pending).toBe('working');

    // Finish request #1: server persisted waiting, then queued working is sent as request #2.
    requests[0]!.resolve(Response.json({ thread_pane_tab: 'waiting' }));
    expect(await p1).toBe('waiting');
    await tick();

    expect(requests.map((r) => r.tab)).toEqual(['waiting', 'working']);
    expect(getThreadPaneDefaultTab()).toBe('working');
    expect(getThreadPaneTabState().pending).toBe('working');

    // Another intervening capabilities frame from request #1 while request #2 is in flight.
    syncThreadPaneTabFromServer('waiting');
    expect(getThreadPaneDefaultTab()).toBe('working');

    // Finish request #2: queue drains cleanly on working.
    requests[1]!.resolve(Response.json({ thread_pane_tab: 'working' }));
    expect(await p2).toBe('working');
    expect(await p3).toBe('working');

    expect(getThreadPaneDefaultTab()).toBe('working');
    expect(getThreadPaneTabState()).toMatchObject({ serverSaved: 'working', pending: null, failed: false, failure: null, inFlight: false });
    expect(adopted).toEqual(['waiting', 'working']);
    expect(reconciles).toBe(0);
  });

  test('when first overlapping save succeeds and queued second save fails, rolls back to the first persisted value', async () => {
    syncThreadPaneTabFromServer('last');

    const p1 = saveThreadPaneTab('waiting');
    const p2 = saveThreadPaneTab('decided');

    requests[0]!.resolve(Response.json({ thread_pane_tab: 'waiting' }));
    expect(await p1).toBe('waiting');
    await tick();

    expect(requests.map((r) => r.tab)).toEqual(['waiting', 'decided']);
    requests[1]!.resolve(Response.json({ error: 'disk full' }, { status: 500 }));
    await expect(p2).rejects.toThrow();

    expect(getThreadPaneDefaultTab()).toBe('waiting');
    expect(getThreadPaneTabState()).toMatchObject({ serverSaved: 'waiting', pending: null, failed: true, failure: 'rejected', inFlight: false });
    expect(adopted).toEqual(['waiting']);
    expect(reconciles).toBe(1);
  });

  test('when first overlapping save fails and queued second save succeeds, settles on the second with no error', async () => {
    syncThreadPaneTabFromServer('last');

    const p1 = saveThreadPaneTab('waiting');
    const p2 = saveThreadPaneTab('decided');

    requests[0]!.resolve(Response.json({ error: 'temporary failure' }, { status: 500 }));
    await expect(p1).rejects.toThrow();
    await tick();

    // Still showing decided while the queued save runs, with no premature error.
    expect(requests.map((r) => r.tab)).toEqual(['waiting', 'decided']);
    expect(getThreadPaneDefaultTab()).toBe('decided');
    expect(getThreadPaneTabState().failed).toBe(false);

    requests[1]!.resolve(Response.json({ thread_pane_tab: 'decided' }));
    expect(await p2).toBe('decided');

    expect(getThreadPaneDefaultTab()).toBe('decided');
    expect(getThreadPaneTabState()).toMatchObject({ serverSaved: 'decided', pending: null, failed: false, failure: null, inFlight: false });
    expect(adopted).toEqual(['decided']);
    expect(reconciles).toBe(0);
  });

  test('stalled first save aborts after the idle limit so a queued newer selection reaches the server', async () => {
    setWriteIdleForTests(60);
    syncThreadPaneTabFromServer('last');
    let serverPersisted: ThreadPaneDefaultTab = 'last';

    // Request #1 ("waiting") never answers; user selects "decided" while it is stalled.
    const p1 = saveThreadPaneTab('waiting');
    const p2 = saveThreadPaneTab('decided');

    expect(requests.map((r) => r.tab)).toEqual(['waiting']);
    expect(getThreadPaneDefaultTab()).toBe('decided');

    // Bounded timeout aborts request #1 and unblocks the queue.
    const err1 = await p1.catch((cause) => cause);
    expect(err1).toBeInstanceOf(InboxWriteTimeout);
    expect(requests[0]!.signal?.aborted).toBe(true);
    await tick();

    // Request #2 ("decided") is now dispatched and succeeds on the server.
    expect(requests.map((r) => r.tab)).toEqual(['waiting', 'decided']);
    serverPersisted = requests[1]!.tab;
    requests[1]!.resolve(Response.json({ thread_pane_tab: serverPersisted }));
    expect(await p2).toBe('decided');

    expect(serverPersisted).toBe('decided');
    expect(getThreadPaneDefaultTab()).toBe('decided');
    expect(getThreadPaneTabState()).toMatchObject({ serverSaved: 'decided', pending: null, failed: false, failure: null, inFlight: false });
    expect(adopted).toEqual(['decided']);
  });

  test('ambiguous timeout or network failure never claims persistence and reconciles with server truth', async () => {
    setWriteIdleForTests(60);
    syncThreadPaneTabFromServer('last');

    // Case A: timeout when server did NOT persist the preference -> stays rolled back with unconfirmed failure.
    const p1 = saveThreadPaneTab('waiting');
    const err1 = await p1.catch((cause) => cause);
    expect(err1).toBeInstanceOf(InboxWriteTimeout);
    expect(reconciles).toBe(1);
    expect(getThreadPaneDefaultTab()).toBe('last');
    expect(getThreadPaneTabState()).toMatchObject({ serverSaved: 'last', pending: null, failed: true, failure: 'unconfirmed', inFlight: false });

    syncThreadPaneTabFromServer('last');
    expect(getThreadPaneDefaultTab()).toBe('last');
    expect(getThreadPaneTabState()).toMatchObject({ serverSaved: 'last', failed: true, failure: 'unconfirmed' });

    // Case B: timeout when server DID persist the preference -> rolls back until reconciliation confirms it.
    const p2 = saveThreadPaneTab('waiting');
    const err2 = await p2.catch((cause) => cause);
    expect(err2).toBeInstanceOf(InboxWriteTimeout);
    expect(reconciles).toBe(2);
    expect(getThreadPaneDefaultTab()).toBe('last');
    expect(getThreadPaneTabState()).toMatchObject({ serverSaved: 'last', failed: true, failure: 'unconfirmed' });

    syncThreadPaneTabFromServer('waiting');
    expect(getThreadPaneDefaultTab()).toBe('waiting');
    expect(getThreadPaneTabState()).toMatchObject({ serverSaved: 'waiting', failed: false, failure: null });

    // Case C: network error when reconciliation is offline -> stays rolled back at last confirmed value.
    const p3 = saveThreadPaneTab('decided');
    requests[2]!.reject(new TypeError('Failed to fetch'));
    await expect(p3).rejects.toThrow();
    expect(reconciles).toBe(3);
    expect(getThreadPaneDefaultTab()).toBe('waiting');
    expect(getThreadPaneTabState()).toMatchObject({ serverSaved: 'waiting', pending: null, failed: true, failure: 'unconfirmed', inFlight: false });
  });
});
