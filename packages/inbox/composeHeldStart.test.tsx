/**
 * New message with Claude Code too old for Plannotator's plugin (owner's decision 2026-11-30): a session started from
 * it would never answer, so To still offers it, but picking it shows why and holds Start; another agent starts as
 * usual. The launch block says so in a `too_old` entry of `not_ready` with `held` (the server's own shape); a plain
 * `too_old` (launch's own floor) still offers no row. The real ComposeDialog over its `transport` seam.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');

const SEND = '[data-compose-send]';
const HELD = { version: '2.1.280', needs: '2.1.314', plannotator: '0.29.9' };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let notReady: Record<string, unknown>[];
let sends: Record<string, unknown>[];
let fetched: string[];

const model = () => ({
  serverSession: 's',
  home: '/Users/me',
  projects: [],
  launch: {
    agents: [{ agent: 'codex' as const, name: 'Codex', scratch_trusted: true, untrusted: {} }],
    projects: [{ id: 'p1', name: 'harbor', root: '/Users/me/harbor', exists: true }],
    not_ready: notReady,
  },
});

beforeEach(() => {
  if (!hasDom) return;
  notReady = [{ agent: 'claude-code', name: 'Claude Code', code: 'too_old', held: HELD }];
  sends = [];
  fetched = [];
  savedFetch = globalThis.fetch;
  // The login shell read ahead (`launchSettingsRead`): its answer is unused; each request is noted.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

const dialog = () => document.querySelector('dialog[data-compose]') as HTMLDialogElement;
const inDialog = <T extends Element = HTMLElement>(selector: string) => dialog().querySelector<T>(selector);

async function until(check: () => boolean, what: string, tries = 100) {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function open() {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <ComposeDialog
        request={{} as never}
        phone={false}
        current={null}
        lastSent={null}
        home="/Users/me"
        onSent={() => {}}
        onSaved={() => {}}
        onDeleted={() => {}}
        onClose={() => {}}
        transport={{
          sessions: async () => model() as never,
          startThread: async (input) => {
            sends.push((input.to as { launch: Record<string, unknown> }).launch);
            return { thread_id: 't1' };
          },
          drafts: false,
          uploads: false,
        }}
      />,
    );
  });
  await until(() => inDialog('button[data-compose-to]:not([data-loading])') !== null, 'To');
}

function type(words: string) {
  const text = inDialog<HTMLTextAreaElement>('textarea')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function pick(agent: string) {
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog(`[data-compose-start="${agent}"]`) !== null, `the ${agent} start row`);
  act(() => inDialog(`[data-compose-start="${agent}"]`)!.click());
  await until(() => inDialog('[data-compose-to="start"]') !== null, 'To names the start');
}

const text = (selector: string) => (inDialog(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
/** The picks that read the person's login shell ahead of a Send (`/launch/settings?ahead=1`). */
const aheadReads = () => fetched.filter((url) => url.includes('/launch/settings') && url.includes('ahead=1')).length;

test.skipIf(!hasDom)('Claude Code too old for the plugin: offered, and picking it says why and holds Start; a press sends nothing', async () => {
  await open();
  await pick('claude-code');
  expect(text('[data-compose-note="held"] b')).toBe('Claude Code 2.1.280 is too old for Plannotator 0.29.9.');
  expect(text('[data-compose-note="held"] p')).toBe('A session started now would never answer. Update Claude Code to 2.1.314 or newer.');
  expect(text('[data-compose-status]')).toBe('Update Claude Code to start it.');
  expect(inDialog(SEND)!.getAttribute('aria-disabled')).toBe('true');
  type('Add the backoff cap to the retry worker.');
  act(() => inDialog(SEND)!.click());
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  expect(sends).toEqual([]);
  // No Send can follow a held pick, so it never runs the person's login shell ahead of one.
  expect(aheadReads()).toBe(0);
});

test.skipIf(!hasDom)('another agent is not held: no note, and Send starts it', async () => {
  await open();
  await pick('codex');
  // A pick that can Send reads the login shell ahead of it.
  await until(() => aheadReads() === 1, 'the read ahead');
  expect(inDialog('[data-compose-note="held"]')).toBeNull();
  expect(text('[data-compose-status]')).not.toContain('Update');
  type('Add the backoff cap to the retry worker.');
  expect(inDialog(SEND)!.getAttribute('aria-disabled')).toBeNull();
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ agent: 'codex', project_id: 'p1' });
});

test.skipIf(!hasDom)("too old for launch alone (no held facts): no Claude Code row, as before", async () => {
  notReady = [{ agent: 'claude-code', name: 'Claude Code', code: 'too_old' }];
  await open();
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog('[data-compose-start="codex"]') !== null, 'the codex start row');
  expect(inDialog('[data-compose-start="claude-code"]')).toBeNull();
});
