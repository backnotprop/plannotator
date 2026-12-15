import { afterEach, expect, test } from 'bun:test';
import { FIRST_LIST_SCRIPT } from './inbox-first-list';
import { listPath, readResponse, takeEarlyEvents } from '../packages/inbox/earlyList';

const page = globalThis as typeof globalThis & { __inboxFirstList?: unknown };
const saved = Object.getOwnPropertyDescriptor(page, '__inboxFirstList');
const original = globalThis.fetch;
afterEach(() => {
  if (saved) Object.defineProperty(page, '__inboxFirstList', saved);
  else delete page.__inboxFirstList;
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
    if (fail && calls.length === 1) throw new Error('offline');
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
  expect(calls).toEqual([path]);
  expect(await (await readResponse(path, 'load')).text()).toBe('1');
  expect(await (await readResponse(path, 'load')).text()).toBe('2');
});

test('a direct thread link starts no speculative request', () => {
  expect(start('#thread=msg_abc').calls).toEqual([]);
});

test('a different first view discards the snapshot even when the window later returns to the list', async () => {
  const { signals } = start();
  takeEarlyEvents();
  expect(await (await readResponse(listPath('', true), 'load')).text()).toBe('2');
  expect(signals[0]!.aborted).toBe(true);
  expect(await (await readResponse(listPath('', false), 'load')).text()).toBe('3');
});

test('a failed early fetch gets a fresh read, and the ordinary timeout still cancels an adopted body', async () => {
  start('', true);
  takeEarlyEvents();
  await Promise.resolve();
  expect(await (await readResponse(listPath('', false), 'load')).text()).toBe('2');
  const { signals } = start();
  takeEarlyEvents();
  const controller = new AbortController();
  await readResponse(listPath('', false), 'load', controller.signal);
  controller.abort();
  expect(signals[0]!.aborted).toBe(true);
});
