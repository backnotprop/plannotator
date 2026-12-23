/**
 * A switch flipped in Settings is shown at once and saved by `POST /api/inbox/settings`; the window also reads all its
 * settings again at certain moments (here: its event stream connecting, `onInboxReconnected`) and takes the answer
 * whole. What regresses if this fails: a read the Inbox answered before it took the save, landing after the save's own
 * answer, puts the switch back where it was while the Inbox holds the new position. The person sees the switch flip
 * back, and their next press sends the wrong value (data/settingsTurn.ts). The same for a flip made on another computer
 * and told to this window by `event: capabilities`. The cases around it: a read asked after the
 * save still shows another computer's later flip, a save that fails still falls back to what the Inbox holds, two flips
 * end on the last one, and the set-aside read's newer values for other switches still show.
 *
 * The whole window (InboxApp) over a stubbed fetch and EventSource; no Inbox. DOM-gated: runs under DOM_TESTS=1
 * (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { SettingsModel } from './api';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');
const { resetPageSessionForTests } = (hasDom ? await import('./api') : {}) as typeof import('./api');
// Optional, so the file also runs (and fails) against a settingsTurn.ts without the wait's limit.
const turn = (hasDom ? await import('./data/settingsTurn') : {}) as Partial<typeof import('./data/settingsTurn')>;

const SESSION = 'srv_settings_read_keeps_flip';
const SWITCHES = ['board', 'steps', 'decision_mode', 'code_review', 'chapter_diagrams', 'bro', 'float_drafts', 'grid'] as const;

/** The switches as this stub Inbox holds them now. */
let held: Record<string, { on: boolean }> = {};

function settingsModel(): SettingsModel {
  return {
    serverSession: SESSION,
    version: '0.29.0',
    port: 1,
    url: 'http://localhost:1/',
    mcp_url: 'http://127.0.0.1:1/mcp',
    mcp_command: ['plannotator', 'inbox', 'mcp'],
    home: '/home/u',
    data_dir: '/home/u/.plannotator',
    inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
    notifications: { enabled: true, dismissed: true, allowed_origin: null },
    phones: false,
    store_dir: '/home/u/.plannotator/inbox',
    board: held.board,
    steps: held.steps,
    decision_mode: { ...held.decision_mode!, env: null },
    code_review: held.code_review,
    bro: held.bro,
    float_drafts: held.float_drafts,
    experimental: { decision_mode: { ...held.decision_mode!, env: null }, grid: { ...held.grid!, env: null } },
  } as unknown as SettingsModel;
}

/** The run the stub Inbox is: another one after a restart, of the same data (its health `follows` the first). */
let session = SESSION;
const list = () => ({ serverSession: session, version: '0.29.0', cursor: 0, update: null, notice: null, projects: [], project: null, sections: [] });

let savedFetch: typeof fetch;
let savedEventSource: unknown;
let streams: Map<string, ((event: MessageEvent) => void)[]>[] = [];
let settingsReads = 0;
let saves = 0;
/** The next settings read is answered as the Inbox held it when the read arrived, but only once released. */
let holdNextRead = false;
let heldReads: (() => void)[] = [];
let failSaves = false;
/** The next save's connection dies without a word: it never answers (released only after the test). */
let hangNextSave = false;
let hungSaves: (() => void)[] = [];
let saveBodies: Record<string, unknown>[] = [];
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;

beforeAll(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).split('?')[0]!;
    const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url === '/api/inbox/settings' && (init?.method ?? 'GET') === 'GET') {
      settingsReads++;
      const asRead = settingsModel();
      if (holdNextRead) {
        holdNextRead = false;
        await new Promise<void>((release) => heldReads.push(release));
      }
      return answer(asRead);
    }
    if (url === '/api/inbox/settings' && init?.method === 'POST') {
      saves++;
      if (failSaves) return answer({ error: { code: 'save_failed', message: 'Not saved.' } }, 500);
      const body = JSON.parse(String(init.body)) as Record<string, { on?: boolean }>;
      saveBodies.push(body);
      if (hangNextSave) {
        hangNextSave = false;
        await new Promise<void>((release) => hungSaves.push(release));
        return answer({});
      }
      const saved: Record<string, { on: boolean }> = {};
      for (const key of SWITCHES) {
        if (typeof body[key]?.on !== 'boolean') continue;
        held[key] = { on: body[key].on! };
        saved[key] = held[key];
      }
      return answer(saved);
    }
    if (url === '/api/inbox/threads') return answer(list());
    if (url === '/api/inbox/health') return answer({ serverSession: session, version: '0.29.0', follows: [SESSION] });
    return answer({ error: { code: 'not_found', message: 'Not here.' } }, 404);
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    readonly listeners = new Map<string, ((event: MessageEvent) => void)[]>();
    constructor() {
      streams.push(this.listeners);
    }
    addEventListener(name: string, listener: (event: MessageEvent) => void) {
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
    }
    removeEventListener() {}
    close() {}
  };
});

afterAll(() => {
  if (!hasDom) return;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
});

afterEach(() => {
  if (!hasDom) return;
  for (const release of heldReads.splice(0)) release();
  holdNextRead = false;
  failSaves = false;
  hangNextSave = false;
  for (const release of hungSaves.splice(0)) release();
  saveBodies = [];
  session = SESSION;
  turn.setSettingsWaitForTests?.(null);
  resetPageSessionForTests();
  delete (globalThis as { __plannotatorInboxEventLog?: unknown }).__plannotatorInboxEventLog;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  streams = [];
});

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

const pause = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

const switchIn = (row: string) => host!.querySelector<HTMLElement>(`${row} [role="switch"]`);
const shows = (row: string) => switchIn(row)?.getAttribute('aria-checked');
const STEPS = '[data-settings-steps]';
const BOARD = '[data-settings-board]';

/** The window open on Settings → Capabilities, its settings read, its stream open. */
async function open(start: Record<string, { on: boolean }> = {}) {
  held = { board: { on: false }, steps: { on: true }, decision_mode: { on: true }, code_review: { on: false }, chapter_diagrams: { on: false }, bro: { on: false }, float_drafts: { on: false }, grid: { on: false }, ...start };
  window.location.hash = '#settings/capabilities';
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  await until(() => shows(STEPS) === String(held.steps!.on), 'the Checklist switch as read at load');
  await until(() => streams.length > 0, 'the event stream');
  await pause(200);
}

/** The stream (re)connects: the window reads its settings again (settings.ts `onInboxReconnected`). */
function reconnect() {
  for (const listener of streams[0]!.get('hello') ?? []) listener(new MessageEvent('hello', { data: JSON.stringify({ serverSession: SESSION, cursor: 0 }) }));
}

/** A settings read the Inbox answers now, as it holds the switches now, but that reaches the window only on `release`. */
async function holdARead(): Promise<() => Promise<void>> {
  holdNextRead = true;
  const reads = settingsReads;
  reconnect();
  await until(() => settingsReads === reads + 1 && heldReads.length === 1, 'the held settings read');
  return async () => {
    await act(async () => heldReads.shift()!());
    await pause(300);
  };
}

async function flip(row: string, to: boolean) {
  const before = saves;
  act(() => switchIn(row)!.click());
  await until(() => saves === before + 1 && shows(row) === String(to), `the save of ${row}`);
  await pause(100);
}

test.skipIf(!hasDom)('a read the Inbox answered before a flip, landing after the save, does not put the switch back', async () => {
  await open();
  const release = await holdARead();
  await flip(STEPS, false);
  expect(held.steps).toEqual({ on: false });
  await release();
  expect(shows(STEPS)).toBe('false');
  await pause(200);
  expect(shows(STEPS)).toBe('false');
}, 30_000);

test.skipIf(!hasDom)("a read the Inbox answered before another computer's flip, landing after that flip's frame, does not put the switch back", async () => {
  await open({ steps: { on: false } });
  const release = await holdARead();
  // The other computer turns the Checklist on: the Inbox takes it and tells this window's stream.
  held.steps = { on: true };
  act(() => {
    for (const listener of streams[0]!.get('capabilities') ?? []) listener(new MessageEvent('capabilities', { data: JSON.stringify({ steps: { on: true } }) }));
  });
  await until(() => shows(STEPS) === 'true', 'the flip from the other computer');
  await release();
  expect(shows(STEPS)).toBe('true');
  // So the person's next press turns it off, as the switch says.
  await flip(STEPS, false);
  expect(held.steps).toEqual({ on: false });
}, 30_000);

test.skipIf(!hasDom)('a read asked after the save still shows a later flip from another computer', async () => {
  await open();
  await flip(STEPS, false);
  // Another computer turns the Checklist back on; this window reads its settings after.
  held.steps = { on: true };
  reconnect();
  await until(() => shows(STEPS) === 'true', 'the other computer flip');
}, 30_000);

test.skipIf(!hasDom)('a save that fails falls back to what the Inbox holds', async () => {
  await open();
  failSaves = true;
  const before = saves;
  act(() => switchIn(STEPS)!.click());
  await until(() => saves === before + 1, 'the failed save');
  await until(() => shows(STEPS) === 'true', 'the switch back as the Inbox holds it');
  expect(held.steps).toEqual({ on: true });
}, 30_000);

test.skipIf(!hasDom)('two flips end on the last one, with a read answered between them landing after', async () => {
  await open();
  await flip(STEPS, false);
  const release = await holdARead();
  await flip(STEPS, true);
  expect(held.steps).toEqual({ on: true });
  await release();
  expect(shows(STEPS)).toBe('true');
}, 30_000);

test.skipIf(!hasDom)('the read set aside still brings its newer value for another switch', async () => {
  await open();
  expect(shows(BOARD)).toBe('false');
  // Another computer turns the Board on just before the window reads; the window has not seen it yet.
  held.board = { on: true };
  const release = await holdARead();
  await flip(STEPS, false);
  await release();
  expect(shows(STEPS)).toBe('false');
  await until(() => shows(BOARD) === 'true', 'the Board turned on by the other computer');
}, 30_000);

test.skipIf(!hasDom)('a save that never answers: the restart catch-up still takes the new session, and the switch keeps the person’s choice', async () => {
  // The wait behind a save still out, shortened: the real one is SETTINGS_WAIT_MS.
  turn.setSettingsWaitForTests?.(150);
  await open();
  // The person turns the Checklist off; the save's connection dies (a phone changing networks). The Inbox never took it.
  hangNextSave = true;
  await flip(STEPS, false);
  expect(held.steps).toEqual({ on: true });
  // The Inbox restarts (an update): the stream comes back from the new run of the same Inbox.
  const log: { type?: string; state?: string }[] = [];
  (globalThis as { __plannotatorInboxEventLog?: unknown }).__plannotatorInboxEventLog = log;
  session = 'srv_settings_read_keeps_flip_restarted';
  const reads = settingsReads;
  const started = Date.now();
  act(() => {
    for (const listener of streams[0]!.get('hello') ?? []) listener(new MessageEvent('hello', { data: JSON.stringify({ serverSession: session, cursor: 0 }) }));
  });
  await until(() => log.some((entry) => entry.type === 'session'), 'the page deciding on the restarted session');
  expect(log.find((entry) => entry.type === 'session')?.state).toBe('adopted');
  expect(Date.now() - started).toBeLessThan(2_000);
  // The catch-up's read, then the reconnect's (`inboxReconnected`), each taken after the wait.
  await until(() => settingsReads >= reads + 2, 'the settings read again once reconnected');
  await pause(400);
  expect(shows(STEPS)).toBe('false');
  // Writes go on with the new run's session.
  const before = saveBodies.length;
  await flip(BOARD, true);
  expect(saveBodies.length).toBe(before + 1);
  expect(saveBodies.at(-1)?.serverSession).toBe(session);
  expect(shows(STEPS)).toBe('false');
}, 30_000);
