/**
 * New message's "Starts in" beside Send (approval "new-message-starts-in"): with a new session in To it reads where
 * that session will start, the computer's "Start new agents in" until the person picks another place for this message;
 * the pick rides on the Send (`to.launch.start_in`) and is kept with the draft, and it goes once the agent in To can't
 * use it. Its menu lists only the places that can start that agent. A running session in To has no control, only the
 * words "Runs in …" when Rex says where it lives. The menu's keys never send, and Escape gives focus back to its button.
 *
 * The real ComposeDialog over its `transport` seam (no Inbox server), draft saves answered by a stubbed fetch.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DraftView } from './api';
import type { ComposeRequest } from './compose/ComposeDialog';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const catalog = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');
const { InboxApiError } = (hasDom ? await import('./api') : {}) as typeof import('./api');

const SEND = '[data-compose-send]';
const BUTTON = 'button[data-compose-starts-in]';
const MENU = '[data-compose-starts-in-menu]';
const ROOT = '/Users/me/harbor';
const NOW = new Date().toISOString();

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let settingDefault: 'inbox' | 'orca' | 'rex' | 't3';
/** What the launch block says of Rex: here, not here, or not known yet (null: not read since that Inbox started). */
let rexHere: boolean | null;
/** The Send's refusal, when the server refuses it. */
let refusal: Error | null;
let sends: Record<string, unknown>[];
let saves: Record<string, unknown>[];
let closes = 0;
let stamp = 0;

const session = (id: string, place?: { kind: 'rex'; line: string }) => ({ session: id, host: 'claude-code', started_at: NOW, last_seen_at: NOW, busy: false, idle_since: null, last_thread: null, ...(place ? { place } : {}) });

const model = () => ({
  serverSession: 's',
  home: '/Users/me',
  projects: [{ project: { id: 'p1', name: 'harbor', root: ROOT }, sessions: [session('ses_rex', { kind: 'rex', line: 'Rex · harbor / main' }), session('ses_plain')] }],
  launch: {
    agents: [
      { agent: 'claude-code' as const, name: 'Claude Code', scratch_trusted: true, untrusted: {} },
      { agent: 'codex' as const, name: 'Codex', scratch_trusted: true, untrusted: {} },
    ],
    projects: [{ id: 'p1', name: 'harbor', root: ROOT, exists: true }],
    not_ready: [],
    start_in: {
      default: settingDefault,
      places: [
        { id: 'orca' as const, agents: ['claude-code' as const], here: true },
        { id: 'rex' as const, agents: ['claude-code' as const, 'opencode' as const, 'pi' as const], here: rexHere },
        { id: 't3' as const, agents: ['claude-code' as const, 'codex' as const, 'opencode' as const, 'pi' as const], here: true },
      ],
    },
  },
});

beforeEach(() => {
  if (!hasDom) return;
  settingDefault = 'orca';
  rexHere = true;
  refusal = null;
  sends = [];
  saves = [];
  closes = 0;
  savedFetch = globalThis.fetch;
  // Draft saves land as sent; every other request (the login shell's read ahead) is not this test's.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const draft = /\/drafts\/([^/?]+)$/.exec(url);
    if (draft && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      saves.push(body);
      stamp += 1;
      const at = new Date(Date.UTC(2026, 11, 1, 9, 0, 0, stamp)).toISOString();
      return Response.json({ draft: { v: 1, id: decodeURIComponent(draft[1]!), created_at: at, updated_at: at, body: body.body, to: null, project: body.project ?? null, files: [], status: 'none', ...(body.start_in ? { start_in: body.start_in } : {}) } });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  catalog.resetSkillCatalogCache();
  catalog.setSkillCatalogTransport(async () => []);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  catalog.resetSkillCatalogTransport();
  catalog.resetSkillCatalogCache();
});

const dialog = () => document.querySelector('dialog[data-compose]') as HTMLDialogElement;
const inDialog = <T extends Element = HTMLElement>(selector: string) => dialog().querySelector<T>(selector);
const text = (selector: string) => (inDialog(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
const rows = () => [...dialog().querySelectorAll('[data-compose-starts-in-value]')].map((row) => row.getAttribute('data-compose-starts-in-value'));

async function until(check: () => boolean, what: string, tries = 200) {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function open(request: ComposeRequest, drafts = false) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <ComposeDialog
        request={request}
        phone={false}
        current={{ id: 'p1', root: ROOT, name: 'harbor' }}
        lastSent={null}
        home="/Users/me"
        onSent={() => {}}
        onSaved={() => {}}
        onDeleted={() => {}}
        onClose={() => {
          closes += 1;
        }}
        transport={{
          sessions: async () => model() as never,
          startThread: async (input) => {
            if (refusal) throw refusal;
            sends.push((input.to as { launch: Record<string, unknown> }).launch);
            return { thread_id: 't1' };
          },
          drafts,
          uploads: false,
        }}
      />,
    );
  });
  await until(() => inDialog('button[data-compose-to]:not([data-loading])') !== null, 'To');
}

/** A new session of `agent` in harbor, as "+" on the project row puts it in To. */
const newSession = (agent: string): ComposeRequest => ({ start: { projectId: 'p1', machine: null, agent } });

function type(words: string) {
  const field = inDialog<HTMLTextAreaElement>('textarea')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function key(target: Element, init: KeyboardEventInit) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  });
}

async function openMenu() {
  act(() => inDialog(BUTTON)!.click());
  await until(() => inDialog(MENU) !== null, 'the Starts in menu');
}

async function pickTo(agent: string) {
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog(`[data-compose-start="${agent}"]`) !== null, `the ${agent} start row`);
  act(() => inDialog(`[data-compose-start="${agent}"]`)!.click());
  await until(() => inDialog('[data-compose-to="start"]') !== null, 'To names the start');
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });

test.skipIf(!hasDom)("with nothing picked it reads the computer's setting, and the Send carries no choice", async () => {
  await open(newSession('claude-code'));
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  expect(text(BUTTON)).toBe('Starts in Orca');
  expect(inDialog(BUTTON)!.getAttribute('aria-label')).toBe('Starts in Orca, change where it runs');
  type('Tidy the harbor deploy notes.');
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ agent: 'claude-code', project_id: 'p1' });
  expect(sends[0]).not.toHaveProperty('start_in');
});

test.skipIf(!hasDom)('the background as the setting reads "Starts in the background" and still opens', async () => {
  settingDefault = 'inbox';
  await open(newSession('claude-code'));
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  expect(text(BUTTON)).toBe('Starts in the background');
  await openMenu();
  expect(text('[data-compose-starts-in-value="inbox"]')).toBe('In the background default');
  expect(text('[data-compose-starts-in-place]')).toContain('Nothing to pick. It runs with no window; its line offers Open in Terminal.');
});

test.skipIf(!hasDom)('a pick is for this message: the Send carries it, the button says it, and the draft keeps it', async () => {
  await open(newSession('claude-code'), true);
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  type('Tidy the harbor deploy notes.');
  await openMenu();
  act(() => inDialog('[data-compose-starts-in-value="t3"]')!.click());
  expect(text(BUTTON)).toBe('Starts in T3 Code');
  expect(inDialog('[data-compose-starts-in-place]')!.getAttribute('aria-label')).toBe('New thread in');
  expect(text('[data-compose-starts-in-place] [role="menuitem"]')).toBe('harbor ~/harbor');
  await until(() => saves.some((s) => s.start_in === 't3'), 'the draft keeps the pick');
  // Reopened, the draft brings it back once To names a new session that can use it.
  const kept = { v: 1, id: 'drf_01ARZ3NDEKTSV4RRFFQ69G5FT9', created_at: NOW, updated_at: NOW, body: 'Tidy the harbor deploy notes.', to: null, project: { id: 'p1', root: ROOT, name: 'harbor' }, files: [], status: 'none', start_in: 't3' } as unknown as DraftView;
  act(() => root?.unmount());
  host?.remove();
  await open({ draft: kept });
  await pickTo('claude-code');
  expect(text(BUTTON)).toBe('Starts in T3 Code');
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ agent: 'claude-code', start_in: 't3' });
});

test.skipIf(!hasDom)("an agent that can't use the pick drops it, and its menu lists only the places that can start it", async () => {
  await open(newSession('claude-code'));
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  await openMenu();
  expect(rows()).toEqual(['inbox', 'orca', 'rex', 't3']);
  act(() => inDialog('[data-compose-starts-in-value="rex"]')!.click());
  expect(text(BUTTON)).toBe('Starts in Rex');
  key(document.activeElement!, { key: 'Escape' });
  // Codex: Orca and Rex can't start it, so they are not listed, and the Rex pick is gone (the setting's Orca can't either).
  await pickTo('codex');
  await until(() => text(BUTTON) === 'Starts in the background', 'the pick dropped');
  await openMenu();
  expect(rows()).toEqual(['inbox', 't3']);
  type('Find the cent drift.');
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ agent: 'codex' });
  expect(sends[0]).not.toHaveProperty('start_in');
  // The pick went for good: back to Claude Code, the setting stands again.
  key(document.activeElement!, { key: 'Escape' });
  await pickTo('claude-code');
  expect(text(BUTTON)).toBe('Starts in Orca');
});

test.skipIf(!hasDom)('a running session in To has no control: only where it runs, and only when Rex says', async () => {
  await open({ session: 'ses_rex' });
  await until(() => inDialog('[data-compose-runs-in]') !== null, 'the Runs in words');
  expect(text('[data-compose-runs-in]')).toBe('Runs in Rex · harbor / main');
  expect(inDialog(BUTTON)).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  await open({ session: 'ses_plain' });
  await settle();
  expect(inDialog('[data-compose-runs-in]')).toBeNull();
  expect(inDialog(BUTTON)).toBeNull();
});

test.skipIf(!hasDom)('the menu takes focus at its checked row, arrows move, Cmd/Ctrl+Enter never sends, Escape gives focus back', async () => {
  await open(newSession('claude-code'));
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  type('Tidy the harbor deploy notes.');
  await openMenu();
  expectFocusOn(inDialog('[data-compose-starts-in-value="orca"]'), 'the checked Orca row');
  expect(inDialog(BUTTON)!.getAttribute('aria-expanded')).toBe('true');
  key(document.activeElement!, { key: 'ArrowDown' });
  expectFocusOn(inDialog('[data-compose-starts-in-value="rex"]'), 'the Rex row');
  key(document.activeElement!, { key: 'Enter', metaKey: true });
  key(document.activeElement!, { key: 'Enter', ctrlKey: true });
  await settle();
  expect(sends).toEqual([]);
  expect(inDialog(MENU)).not.toBeNull();
  key(document.activeElement!, { key: 'Escape' });
  expect(inDialog(MENU)).toBeNull();
  expect(closes).toBe(0);
  expectFocusOn(inDialog(BUTTON), 'the Starts in button');
  // Outside the menu, Cmd+Enter still sends.
  key(inDialog('textarea')!, { key: 'Enter', metaKey: true });
  await until(() => sends.length === 1, 'the Send');
});

test.skipIf(!hasDom)("Rex as the setting, not read since the Inbox started: it says Rex, its row is the default and can be picked, and the Send goes to the setting", async () => {
  settingDefault = 'rex';
  rexHere = null;
  await open(newSession('claude-code'));
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  // Not "the background": a Send with no choice starts it in Rex (the setting), so the button says so.
  expect(text(BUTTON)).toBe('Starts in Rex');
  await openMenu();
  expect(rows()).toEqual(['inbox', 'orca', 'rex', 't3']);
  expect(text('[data-compose-starts-in-value="rex"]')).toBe('Rex default');
  expect(inDialog('[data-compose-starts-in-value="rex"]')!.hasAttribute('aria-disabled')).toBe(false);
  key(document.activeElement!, { key: 'Escape' });
  type('Tidy the harbor deploy notes.');
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).not.toHaveProperty('start_in');
});

test.skipIf(!hasDom)('Rex not read yet and not the setting is not offered (nothing says it is there)', async () => {
  rexHere = null;
  await open(newSession('claude-code'));
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  await openMenu();
  expect(rows()).toEqual(['inbox', 'orca', 't3']);
});

test.skipIf(!hasDom)('a refusal of the pick is said in the dialog, the words stay, and nothing closes', async () => {
  refusal = new InboxApiError(409, 'agent_unavailable', "Claude Code can't be started in T3 Code. Nothing was sent.");
  await open(newSession('claude-code'));
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  type('Tidy the harbor deploy notes.');
  await openMenu();
  act(() => inDialog('[data-compose-starts-in-value="t3"]')!.click());
  key(document.activeElement!, { key: 'Escape' });
  act(() => inDialog(SEND)!.click());
  await until(() => text('[data-compose-error]') !== '', 'the refusal');
  expect(text('[data-compose-error]')).toBe("Claude Code can't be started in T3 Code. Nothing was sent.");
  expect(inDialog<HTMLTextAreaElement>('textarea')!.value).toBe('Tidy the harbor deploy notes.');
  expect(closes).toBe(0);
  expect(inDialog(BUTTON)).not.toBeNull();
});

test.skipIf(!hasDom)('a running session put in To drops the pick: a new session after it starts at the setting again', async () => {
  await open(newSession('claude-code'), true);
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  type('Tidy the harbor deploy notes.');
  await openMenu();
  act(() => inDialog('[data-compose-starts-in-value="t3"]')!.click());
  expect(text(BUTTON)).toBe('Starts in T3 Code');
  key(document.activeElement!, { key: 'Escape' });
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog('[data-compose-session="ses_plain"]') !== null, 'the running session row');
  act(() => inDialog('[data-compose-session="ses_plain"]')!.click());
  await until(() => inDialog(BUTTON) === null, 'no control for a running session');
  // The draft no longer keeps a pick that would never be sent.
  await until(() => saves.length > 0 && !('start_in' in saves.at(-1)!), 'the draft saved without the pick');
  await pickTo('claude-code');
  expect(text(BUTTON)).toBe('Starts in Orca');
});
