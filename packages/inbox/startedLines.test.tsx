/** Under a reply, an agent Take back could not stop has its Stop until it has the words; any other start has none. DOM-gated (tests/dom-test-list.txt). */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { StartedLines } = (hasDom ? await import('./components/StartedLines') : {}) as typeof import('./components/StartedLines');

const savedFetch = globalThis.fetch;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  globalThis.fetch = savedFetch;
});

const child = (state: 'starting' | 'working', stopFailed: boolean) =>
  ({ id: 'msg_2', delivery: null, to: { host: 'claude-code', session: 's' }, started_with: { reply: 'msg_1', label: 'New Claude Code' }, launch: { id: 'lch_1', ...(stopFailed ? { stop_failed: true } : {}) }, start_run: { state, launch_id: 'lch_1', agent: 'claude-code', project: 'harbor', folder: '/harbor', since: null, again: false, stopped_by_person: false, cause: null, untrusted: false, attach_command: null } }) as unknown as InboxMessageWire;

for (const state of ['starting', 'working'] as const)
  test.skipIf(!hasDom)(`${state}: Stop only where a stop failed, and it stops that agent`, async () => {
    const posts: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') posts.push(String(input));
      return Response.json({ run: null });
    }) as typeof fetch;
    const host = document.createElement('div');
    root = createRoot(host);
    const draw = (stopFailed: boolean) => act(() => root!.render(<StartedLines of="msg_1" starts={new Map([['msg_1', [child(state, stopFailed)]]])} last machine={null} machineName={null} onChanged={() => {}} />));
    draw(false);
    expect(host.querySelector('[data-started-line]')).not.toBeNull();
    expect(host.querySelector('[data-run-stop]')).toBeNull();
    draw(true);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-run-stop]')!.click());
    expect(posts).toEqual(['/api/inbox/launch/lch_1/stop']);
  });
