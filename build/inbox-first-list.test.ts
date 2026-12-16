import { afterEach, expect, test } from 'bun:test';
import { FIRST_LIST_SCRIPT } from './inbox-first-list';
import { listPath, readResponse, SETTINGS_PATH, takeEarlyEvents } from '../packages/inbox/earlyList';

const page = globalThis as typeof globalThis & { __inboxFirstList?: unknown; __inboxFirstSettings?: unknown };
const saved = Object.getOwnPropertyDescriptor(page, '__inboxFirstList');
const original = globalThis.fetch;
afterEach(() => {
  if (saved) Object.defineProperty(page, '__inboxFirstList', saved);
  else delete page.__inboxFirstList;
  delete page.__inboxFirstSettings;
  globalThis.fetch = original;
});

function start(hash = '', fail = false) {
  const calls: string[] = [];
  const signals: AbortSignal[] = [];
  let send!: (data: unknown) => void;
  class Channel {
    onmessage!: (event: { data: unknown }) => void;
    constructor() {
      send = (data) => this.onmessage({ data });
    }
    close() {}
  }
  globalThis.fetch = (async (path: string, options: RequestInit) => {
    calls.push(path);
    if (options.signal) signals.push(options.signal);
    if (fail && path !== SETTINGS_PATH && calls.length === 2) throw new Error('offline');
    return new Response(String(calls.length));
  }) as typeof fetch;
  const run = new Function('location', 'navigator', 'BroadcastChannel', 'EventSource', FIRST_LIST_SCRIPT.slice(8, -9));
  run({ pathname: '/', hash }, { locks: { request() {} } }, Channel, class {});
  return { calls, signals, send };
}

test('the script overlaps the first read only, including frames from the tab holding the stream', async () => {
  const { calls, send } = start();
  const frame = { type: 'frame', frame: { name: 'record', id: '10' } };
  send({ type: 'frame', frame: { name: 'heartbeat' } });
  send(frame);
  expect(takeEarlyEvents()?.frames).toEqual([frame]);
  const path = listPath('', false);
  expect(calls).toEqual([SETTINGS_PATH, path]);
  expect(await (await readResponse(path, 'load')).text()).toBe('2');
  expect(await (await readResponse(path, 'load')).text()).toBe('3');
});

// What regresses: the settings read started only with the entry script, after the early list had come, so the first
// rows were drawn without the line, the band and the sidebar, and moved down when they came.
test('the settings read starts with the page, a thread link included, and its answer is taken once', async () => {
  for (const hash of ['', '#thread=msg_abc']) {
    const { calls } = start(hash);
    takeEarlyEvents();
    expect(calls[0]).toBe(SETTINGS_PATH);
    expect(await (await readResponse(SETTINGS_PATH, 'load')).text()).toBe('1');
    expect(await (await readResponse(SETTINGS_PATH, 'load')).text()).toBe(String(calls.length));
  }
});

// What regresses: a thread link's pane waits for the list, and a list read started only with the entry script reached
// the Inbox behind the window's decisions reads, so a reopened thread link drew at 1.9 s instead of under 1 s.
test('a thread link starts the list read too; other links do not', () => {
  expect(start('#thread=msg_abc').calls).toEqual([SETTINGS_PATH, listPath('', false)]);
  expect(start('#thread=msg_abc&msg=msg_def').calls).toEqual([SETTINGS_PATH, listPath('', false)]);
  for (const hash of ['#settings', '#project=prj_abc', '#board', '#search=thread%3Dmsg_abc']) expect(start(hash).calls).toEqual([SETTINGS_PATH]);
});

test('a different first view discards the snapshot even when the window later returns to the list', async () => {
  const { signals } = start();
  takeEarlyEvents();
  expect(await (await readResponse(listPath('', true), 'load')).text()).toBe('3');
  expect(signals[1]!.aborted).toBe(true);
  expect(await (await readResponse(listPath('', false), 'load')).text()).toBe('4');
});

test('a failed early fetch gets a fresh read, and the ordinary timeout still cancels an adopted body', async () => {
  start('', true);
  takeEarlyEvents();
  await Promise.resolve();
  expect(await (await readResponse(listPath('', false), 'load')).text()).toBe('3');
  const { signals } = start();
  takeEarlyEvents();
  const controller = new AbortController();
  await readResponse(listPath('', false), 'load', controller.signal);
  controller.abort();
  expect(signals[1]!.aborted).toBe(true);
});
