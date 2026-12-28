/**
 * The line under a message to Claude cloud (cloud/CloudWakeLine.tsx). What regresses: a check mark for a session that
 * never called in; a failed start with no way to try again or take it back; an archived session as a dead end; a linked
 * computer's failure read as this computer's.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxCloudWake } from '@plannotator/core/inbox-cloud';

const hasDom = typeof document !== 'undefined';
const { CloudWakeLine } = (hasDom ? await import('./cloud/CloudWakeLine') : {}) as typeof import('./cloud/CloudWakeLine');
const { rememberMachine, resetMachineRoutes, setLinkedMachines } = await import('./inboxUrl');

const ID = 'msg_01ARZ3NDEKTSV4RRFFQ69G5FT1';
const URL_ = 'https://claude.ai/code/session_01Made000001';
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: string[] = [];
let tookBack = 0;

beforeEach(() => {
  if (!hasDom) return;
  posts = [];
  tookBack = 0;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => (posts.push(String(input)), Response.json({ message: {} }))) as typeof fetch;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  globalThis.fetch = savedFetch;
});

const draw = (wake: Partial<InboxCloudWake>) => {
  act(() =>
    root!.render(
      <CloudWakeLine
        id={ID}
        wake={{ state: 'started', name: 'Claude cloud', preset: 'claude-environment', at: '2026-12-28T10:00:00.000Z', ...wake }}
        fallbackName="Claude cloud"
        time={() => '10:05'}
        takeBack={{ busy: false, press: () => void tookBack++ }}
        move={{ to: { host: 'cloud-claude-session', session: 'cloud.000000000001' }, project: 'harbor', live: null, onReload: async () => {} }}
        onChanged={async () => {}}
      />,
    ),
  );
  return host!.querySelector<HTMLElement>('[data-cloud-wake]')!;
};
const has = (selector: string) => !!host!.querySelector(selector);

test.skipIf(!hasDom)('a start is delivered only once its session has called in; its page is linked from the start', () => {
  expect(draw({ starts: true, run_url: URL_ }).dataset.delivery).toBe('queued');
  expect(host!.querySelector<HTMLAnchorElement>('[data-cloud-run]')!.href).toBe(URL_);
  expect(draw({ starts: true, run_url: URL_, silent: true }).dataset.delivery).toBe('undelivered');
  expect(has('[data-cloud-setup-again]')).toBe(true);
  expect(draw({ starts: true, run_url: URL_, heard_at: '2026-12-28T10:01:00.000Z' }).dataset.delivery).toBe('delivered');
  expect(has('[data-take-back]')).toBe(false);
});

test.skipIf(!hasDom)('a failed start: Try again asks once more, Take back takes it back', async () => {
  draw({ starts: true, state: 'retrying', stopped: true, words: 'Sign in to Claude Code.' });
  await act(async () => host!.querySelector<HTMLElement>('[data-cloud-try-again]')!.click());
  expect(posts).toEqual([`/api/inbox/messages/${ID}/cloud-retry`]);
  act(() => host!.querySelector<HTMLElement>('[data-take-back]')!.click());
  expect(tookBack).toBe(1);
});

test.skipIf(!hasDom)("a failure on a linked computer names that computer; here it says this one", () => {
  const signedOut = { starts: true, state: 'retrying', stopped: true, words: 'Claude Code is signed out on this computer. Run claude and sign in.' } as const;
  const failed = 'Could not start a session in Claude cloud';
  expect(draw(signedOut).textContent).toStartWith(`${failed}: Claude Code is signed out on this computer. Run claude and sign in.`);
  // Handed to a linked computer's agent from a thread here.
  expect(draw({ ...signedOut, computer: 'Mini' }).textContent).toStartWith(`${failed}: Claude Code is signed out on Mini. Run claude there and sign in.`);
  const machine = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
  setLinkedMachines([{ id: machine, name: 'Studio' }]);
  rememberMachine([ID], machine);
  try {
    expect(draw(signedOut).textContent).toStartWith(`${failed}: Claude Code is signed out on Studio. Run claude there and sign in.`);
    expect(draw({ ...signedOut, words: 'No route to host.' }).textContent).toStartWith(`${failed} from Studio: No route to host.`);
  } finally {
    setLinkedMachines([]);
    resetMachineRoutes();
  }
});

test.skipIf(!hasDom)('an archived session: the reply can go to another session, and the page is still linked', () => {
  draw({ state: 'unpaired', run_url: URL_ });
  expect(has('[data-cloud-run]')).toBe(true);
  expect(host!.textContent).toContain('Send to another session');
  // A routine that was removed keeps its plain line.
  draw({ state: 'unpaired', preset: 'claude-routine' });
  expect(host!.querySelectorAll('button')).toHaveLength(0);
});
