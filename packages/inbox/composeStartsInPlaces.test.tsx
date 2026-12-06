/**
 * New message's "Starts in", step 2 (approval "starts-in-places", variant B): beside the runtime, its place. The right
 * column shows the default place (ticked) and one "Choose …" row; only that row asks the computer for the runtime's
 * places, shown in the same column under a "Find a …" field (focus there; arrows move, Enter picks, Escape goes back a
 * level, then closes). A pick is for this message: the button names the runtime and the place, the Send carries it
 * (`to.launch.place`) and the draft keeps it. A list that could not be read says so quietly, the default still there.
 * An older linked Inbox (no `lists` in its block) offers only the default. A phone shows the list as a second level.
 *
 * The real ComposeDialog over its `transport` seam (no Inbox server); draft saves and the places read answered by a
 * stubbed fetch. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxStartPlaces } from '@plannotator/core/inbox-types';
import { InboxApiError, type DraftView } from './api';
import type { ComposeRequest } from './compose/ComposeDialog';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const catalog = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');

const SEND = '[data-compose-send]';
const BUTTON = 'button[data-compose-starts-in]';
const MENU = '[data-compose-starts-in-menu]';
const CHOOSE = '[data-compose-starts-in-choose]';
const FIND = 'input[data-compose-starts-in-find]';
const ROOT = '/Users/me/harbor';
const NOW = new Date().toISOString();
const LEDGER = 'session:22222222-2222-4222-8222-222222222222';
const OWN = 'session:11111111-1111-4111-8111-111111111111';

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let settingDefault: 'inbox' | 'orca' | 'rex' | 't3';
/** The block says this Inbox lists places (false: an older linked Inbox). */
let lists: boolean;
/** What the places read answers, by runtime (null: it never answers). */
let answers: Record<string, InboxStartPlaces | null>;
let asked: string[];
let sends: Record<string, unknown>[];
let saves: Record<string, unknown>[];
let stamp = 0;
/** The next Send's refusal (null: it goes through). */
let refusal: InboxApiError | null;

const running = { session: 'ses_plain', host: 'claude-code', started_at: NOW, last_seen_at: NOW, busy: false, idle_since: null, last_thread: null };
const model = () => ({
  serverSession: 's',
  home: '/Users/me',
  projects: [
    { project: { id: 'p1', name: 'harbor', root: ROOT }, sessions: [running] },
    { project: { id: 'p2', name: 'ledger', root: '/Users/me/ledger' }, sessions: [] },
  ],
  launch: {
    agents: [
      { agent: 'claude-code' as const, name: 'Claude Code', scratch_trusted: true, untrusted: {} },
      { agent: 'codex' as const, name: 'Codex', scratch_trusted: true, untrusted: {} },
    ],
    projects: [
      { id: 'p1', name: 'harbor', root: ROOT, exists: true },
      { id: 'p2', name: 'ledger', root: '/Users/me/ledger', exists: true },
    ],
    not_ready: [],
    start_in: {
      default: settingDefault,
      places: [
        { id: 'orca' as const, agents: ['claude-code' as const], here: true },
        { id: 'rex' as const, agents: ['claude-code' as const, 'opencode' as const, 'pi' as const], here: true },
        { id: 't3' as const, agents: ['claude-code' as const, 'codex' as const, 'opencode' as const, 'pi' as const], here: true },
      ],
      ...(lists ? { lists: true as const } : {}),
    },
  },
});

beforeEach(() => {
  if (!hasDom) return;
  settingDefault = 'orca';
  lists = true;
  asked = [];
  sends = [];
  saves = [];
  refusal = null;
  answers = {
    orca: { start_in: 'orca', places: [{ place: { orca_workspace: 'wt-fix' }, name: 'fix-deploy' }, { place: { orca_workspace: 'wt-docs' }, name: 'docs-refresh', sub: 'docs' }] },
    rex: {
      start_in: 'rex',
      places: [
        { place: { rex_session: OWN }, name: 'harbor', whose: 'inbox', default: true },
        { place: { rex_session: LEDGER }, name: 'ledger-ops', whose: 'yours' },
      ],
    },
    t3: { start_in: 't3', places: ['main', 'fix-deploy', 'release/2.4'].map((base) => ({ place: { t3_worktree: { base } }, name: base })) },
  };
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const places = /\/launch\/places\?(.*)$/.exec(url);
    if (places) {
      const query = new URLSearchParams(places[1]);
      asked.push(`${query.get('start_in')}:${query.get('project')}`);
      const answer = answers[query.get('start_in') ?? ''];
      if (answer === null) return new Promise<Response>(() => {});
      return Response.json(answer ?? { error: 'no' }, { status: answer ? 200 : 404 });
    }
    const draft = /\/drafts\/([^/?]+)$/.exec(url);
    if (draft && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      saves.push(body);
      stamp += 1;
      const at = new Date(Date.UTC(2026, 11, 1, 9, 0, 0, stamp)).toISOString();
      return Response.json({ draft: { v: 1, id: decodeURIComponent(draft[1]!), created_at: at, updated_at: at, body: body.body, to: null, project: body.project ?? null, files: [], status: 'none', ...(body.start_in ? { start_in: body.start_in } : {}), ...(body.start_place ? { start_place: body.start_place } : {}) } });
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
const placeRows = () => [...dialog().querySelectorAll('[data-compose-starts-in-place] [role^="menuitem"], [data-compose-starts-in-place] [role="option"], [data-compose-starts-in-notice]')].map((row) => (row.textContent ?? '').replace(/\s+/g, ' ').trim());

async function until(check: () => boolean, what: string, tries = 200) {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function open(request: ComposeRequest, options: { drafts?: boolean; phone?: boolean; noStart?: boolean } = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <ComposeDialog
        request={request}
        phone={options.phone === true}
        current={{ id: 'p1', root: ROOT, name: 'harbor' }}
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
            if (refusal) throw refusal;
            return { thread_id: 't1' };
          },
          drafts: options.drafts === true,
          uploads: false,
        }}
      />,
    );
  });
  await until(() => inDialog('button[data-compose-to]:not([data-loading])') !== null, 'To');
  if (!options.noStart) await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
}

const newSession = (agent: string): ComposeRequest => ({ start: { projectId: 'p1', machine: null, agent } });

function type(words: string, field: HTMLTextAreaElement | HTMLInputElement = inDialog<HTMLTextAreaElement>('textarea')!) {
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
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

async function openList() {
  act(() => inDialog(CHOOSE)!.click());
  await until(() => inDialog(FIND) !== null && inDialog('[data-compose-starts-in-list][data-reading]') === null, 'the list read');
}

test.skipIf(!hasDom)('the menu offers the default place and one Choose row, and nothing is asked until that row is pressed', async () => {
  await open(newSession('claude-code'));
  await openMenu();
  expect(placeRows()).toEqual(['harbor the folder’s workspace', 'Choose a workspace…']);
  expect(inDialog('[data-compose-starts-in-default]')!.getAttribute('aria-checked')).toBe('true');
  // "Choose …" opens a list in the same column, not a menu.
  expect(inDialog(CHOOSE)!.hasAttribute('aria-haspopup')).toBe(false);
  expect(asked).toEqual([]);
  await openList();
  expect(asked).toEqual(['orca:p1']);
  expect(inDialog(FIND)!.getAttribute('placeholder')).toBe('Find a workspace');
  expectFocusOn(inDialog(FIND));
  expect(placeRows()).toEqual(['harbor the folder’s workspace', 'fix-deploy', 'docs-refresh docs']);
  // The field's listbox: options, the highlight `aria-selected` (named by the field), the tick `aria-checked`.
  const listbox = dialog().querySelector(`#${CSS.escape(inDialog(FIND)!.getAttribute('aria-controls')!)}`)!;
  expect(listbox.getAttribute('role')).toBe('listbox');
  const options = [...listbox.querySelectorAll('[role="option"]')];
  expect(options).toHaveLength(3);
  expect(options.map((o) => o.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  expect(inDialog(FIND)!.getAttribute('aria-activedescendant')).toBe(options[0]!.id);
  expect(options[0]!.getAttribute('aria-selected')).toBe('true');
  // A menu owns only menu items: with the list open the whole is a group, and Runs in beside it is its own menu.
  expect(inDialog(MENU)!.getAttribute('role')).toBe('group');
  expect(inDialog('[data-compose-starts-in-runs]')!.getAttribute('role')).toBe('menu');
  expect(listbox.closest('[role="menu"]')).toBeNull();
  key(inDialog(FIND)!, { key: 'Escape' });
  expect(inDialog(MENU)!.getAttribute('role')).toBe('menu');
});

test.skipIf(!hasDom)('arrows and Enter pick a workspace for this message: the button names it, the Send and the draft carry it', async () => {
  await open(newSession('claude-code'), { drafts: true });
  type('Tidy the harbor deploy notes.');
  await openMenu();
  await openList();
  key(inDialog(FIND)!, { key: 'ArrowDown' });
  key(inDialog(FIND)!, { key: 'Enter' });
  await until(() => inDialog(MENU) === null, 'the menu closes');
  expect(text(BUTTON)).toBe('Starts in Orca · fix-deploy');
  expect(inDialog(BUTTON)!.getAttribute('aria-label')).toBe('Starts in Orca, fix-deploy, change where it runs');
  await until(() => saves.some((s) => !!s.start_place), 'the draft keeps the place');
  expect(saves.at(-1)).toMatchObject({ start_in: 'orca', start_place: { place: { orca_workspace: 'wt-fix' }, name: 'fix-deploy' } });
  // Reopened, the first level shows the pick ticked under the default.
  await openMenu();
  expect(placeRows()).toEqual(['harbor the folder’s workspace', 'fix-deploy', 'Choose a workspace…']);
  act(() => inDialog(BUTTON)!.click());
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ agent: 'claude-code', project_id: 'p1', start_in: 'orca', place: { orca_workspace: 'wt-fix' } });
});

test.skipIf(!hasDom)('typing finds a place; Escape clears, then goes back to the first level, then closes the menu', async () => {
  await open(newSession('claude-code'));
  await openMenu();
  await openList();
  type('docs', inDialog<HTMLInputElement>(FIND)!);
  expect(placeRows()).toEqual(['docs-refresh docs']);
  key(inDialog(FIND)!, { key: 'Escape' });
  expect(placeRows()).toEqual(['harbor the folder’s workspace', 'fix-deploy', 'docs-refresh docs']);
  key(inDialog(FIND)!, { key: 'Escape' });
  expect(inDialog(FIND)).toBeNull();
  expect(inDialog(MENU)).not.toBeNull();
  expectFocusOn(inDialog(CHOOSE));
  key(inDialog(CHOOSE)!, { key: 'Escape' });
  expect(inDialog(MENU)).toBeNull();
  expectFocusOn(inDialog(BUTTON));
});

test.skipIf(!hasDom)('Rex: a new session, the Inbox’s session, and the person’s own, each said whose; a pick opens a tab there', async () => {
  settingDefault = 'rex';
  await open(newSession('claude-code'));
  await openMenu();
  expect(text(CHOOSE)).toBe('Choose a session…');
  await openList();
  expect(placeRows()).toEqual(['New session', 'harbor the Inbox’s session', 'ledger-ops your session']);
  // The highlight starts on the ticked row, not on New session: Enter at once keeps what is picked.
  expect(text('[data-compose-starts-in-list] [aria-selected="true"]')).toBe('harbor the Inbox’s session');
  key(inDialog(FIND)!, { key: 'Enter' });
  expect(inDialog(MENU)).toBeNull();
  expect(text(BUTTON)).toBe('Starts in Rex');
  await openMenu();
  await openList();
  act(() => [...dialog().querySelectorAll<HTMLElement>('[data-compose-starts-in-place-row]')].find((row) => row.textContent?.includes('ledger-ops'))!.click());
  expect(text(BUTTON)).toBe('Starts in Rex · ledger-ops');
  type('Keep the Thursday window.');
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ start_in: 'rex', place: { rex_session: LEDGER } });
});

test.skipIf(!hasDom)('T3 Code: a new worktree from a branch; another runtime picked drops the place', async () => {
  settingDefault = 't3';
  await open(newSession('claude-code'));
  await openMenu();
  expect(text(CHOOSE)).toBe('New worktree from…');
  await openList();
  expect(text('[data-compose-starts-in-list] .ib-cp-sincap2')).toBe('New worktree from');
  expect(inDialog(FIND)!.getAttribute('placeholder')).toBe('Find a branch');
  expect(placeRows()).toEqual(['harbor ~/harbor', 'main', 'fix-deploy', 'release/2.4']);
  // One listbox, named by the field: the folder's row in it, the branches' rows below the field owned by it, in order.
  const controls = inDialog(FIND)!.getAttribute('aria-controls')!;
  expect(controls.split(' ')).toHaveLength(1);
  expect(dialog().querySelectorAll('[data-compose-starts-in-list] [role="listbox"]')).toHaveLength(1);
  const listbox = dialog().querySelector(`#${CSS.escape(controls)}`)!;
  const owned = [...listbox.querySelectorAll('[role="option"]'), ...listbox.getAttribute('aria-owns')!.split(' ').map((id) => document.getElementById(id)!)];
  expect(owned.map((o) => (o.textContent ?? '').replace(/\s+/g, ' ').trim())).toEqual(['harbor ~/harbor', 'main', 'fix-deploy', 'release/2.4']);
  expect(owned.every((o) => o.getAttribute('role') === 'option')).toBe(true);
  key(inDialog(FIND)!, { key: 'ArrowDown' });
  key(inDialog(FIND)!, { key: 'Enter' });
  expect(text(BUTTON)).toBe('Starts in T3 Code · new worktree from main');
  type('Draft the notes.');
  await openMenu();
  act(() => inDialog('[data-compose-starts-in-value="orca"]')!.click());
  expect(text(BUTTON)).toBe('Starts in Orca');
  act(() => inDialog('[data-compose-starts-in-value="t3"]')!.click());
  expect(text(BUTTON)).toBe('Starts in T3 Code');
  act(() => inDialog(BUTTON)!.click());
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ start_in: 't3' });
  expect(sends[0]).not.toHaveProperty('place');
});

test.skipIf(!hasDom)('a list that could not be read says so, quietly, and the default place is still there to pick', async () => {
  answers.orca = { start_in: 'orca', places: [], unavailable: true };
  await open(newSession('claude-code'));
  await openMenu();
  await openList();
  expect(placeRows()).toEqual(['harbor the folder’s workspace', 'Orca didn’t list its workspaces. It starts in the folder’s workspace.']);
  // The line is no option of the listbox (nothing to pick).
  expect(inDialog('[data-compose-starts-in-notice]')!.closest('[role="listbox"]')).toBeNull();
  expect(inDialog('[data-compose-starts-in-notice]')!.hasAttribute('role')).toBe(false);
  key(inDialog(FIND)!, { key: 'Enter' });
  expect(inDialog(MENU)).toBeNull();
  expect(text(BUTTON)).toBe('Starts in Orca');
});

test.skipIf(!hasDom)('while the list is read a line says so; an older Inbox without lists offers the default place alone', async () => {
  answers.orca = null;
  await open(newSession('claude-code'));
  await openMenu();
  act(() => inDialog(CHOOSE)!.click());
  await until(() => inDialog('[data-compose-starts-in-notice="reading"]') !== null, 'the reading line');
  expect(text('[data-compose-starts-in-notice]')).toBe('Asking Orca for its workspaces…');
  act(() => root?.unmount());
  host?.remove();
  lists = false;
  await open(newSession('claude-code'));
  await openMenu();
  expect(inDialog(CHOOSE)).toBeNull();
  expect(placeRows()).toEqual(['harbor the folder’s workspace']);
});

test.skipIf(!hasDom)('a phone shows the list as its own level: Back and the column’s heading, no Runs in beside it', async () => {
  await open(newSession('claude-code'), { phone: true });
  await openMenu();
  expect(inDialog('[data-compose-starts-in-runs]')).not.toBeNull();
  expect(text('.ib-cp-pickhead > span')).toBe('Starts in');
  await openList();
  expect(inDialog('[data-compose-starts-in-runs]')).toBeNull();
  expect(text('.ib-cp-pickhead > span')).toBe('New chat in');
  expect(text('.ib-cp-pickhead .ib-cp-back')).toBe('Back');
  // No row looks picked by a highlight on a touch screen until a key is used; then the first arrow shows the first row.
  expect(inDialog('[data-compose-starts-in-list] .ib-hl')).toBeNull();
  key(inDialog(FIND)!, { key: 'ArrowDown' });
  expect(inDialog('[data-compose-starts-in-list] .ib-hl')?.getAttribute('data-row')).toBe('0');
  act(() => inDialog<HTMLButtonElement>('.ib-cp-pickhead .ib-cp-back')!.click());
  expect(inDialog(MENU)).not.toBeNull();
  expect(inDialog('[data-compose-starts-in-runs]')).not.toBeNull();
  expect(inDialog(FIND)).toBeNull();
});

test.skipIf(!hasDom)('a draft that kept a place brings it back with its runtime', async () => {
  const kept = { v: 1, id: 'drf_01ARZ3NDEKTSV4RRFFQ69G5FTA', created_at: NOW, updated_at: NOW, body: 'Keep the rollback steps.', to: null, project: { id: 'p1', root: ROOT, name: 'harbor' }, files: [], status: 'none', start_in: 'rex', start_place: { place: { rex_new_session: true }, name: 'new session' } } as unknown as DraftView;
  await open({ draft: kept }, { noStart: true });
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog('[data-compose-start="claude-code"]') !== null, 'the start row');
  act(() => inDialog('[data-compose-start="claude-code"]')!.click());
  await until(() => text(BUTTON) === 'Starts in Rex · new session', 'the kept place');
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ start_in: 'rex', place: { rex_new_session: true } });
});

test.skipIf(!hasDom)('a draft’s place for a computer whose Inbox lists no places: the button shows the default before Send, and the Send carries none', async () => {
  lists = false;
  const kept = { v: 1, id: 'drf_01ARZ3NDEKTSV4RRFFQ69G5FTB', created_at: NOW, updated_at: NOW, body: 'Keep the rollback steps.', to: null, project: { id: 'p1', root: ROOT, name: 'harbor' }, files: [], status: 'none', start_in: 'rex', start_place: { place: { rex_session: LEDGER }, name: 'ledger-ops' } } as unknown as DraftView;
  await open({ draft: kept }, { noStart: true });
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog('[data-compose-start="claude-code"]') !== null, 'the start row');
  act(() => inDialog('[data-compose-start="claude-code"]')!.click());
  await until(() => text(BUTTON) === 'Starts in Rex', 'the default shown');
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ start_in: 'rex' });
  expect(sends[0]).not.toHaveProperty('place');
});

test.skipIf(!hasDom)('a reopened draft’s place holds for the draft’s own project only: To naming another drops it before Send', async () => {
  const kept = { v: 1, id: 'drf_01ARZ3NDEKTSV4RRFFQ69G5FTC', created_at: NOW, updated_at: NOW, body: 'Match the bank lines first.', to: null, project: { id: 'p1', root: ROOT, name: 'harbor' }, files: [], status: 'none', start_in: 'rex', start_place: { place: { rex_session: LEDGER }, name: 'ledger-ops' } } as unknown as DraftView;
  await open({ draft: kept }, { noStart: true });
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog('input[placeholder="Find an agent or project"]') !== null, 'To’s search');
  type('ledger', inDialog<HTMLInputElement>('input[placeholder="Find an agent or project"]')!);
  await until(() => inDialog('[data-compose-start="claude-code"][data-compose-start-project="ledger"]') !== null, 'the ledger start row');
  act(() => inDialog('[data-compose-start="claude-code"][data-compose-start-project="ledger"]')!.click());
  await until(() => inDialog('[data-compose-folder="p2"]') !== null && inDialog(BUTTON) !== null, 'To in ledger');
  expect(text(BUTTON)).toBe('Starts in Rex');
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ project_id: 'p2', start_in: 'rex' });
  expect(sends[0]).not.toHaveProperty('place');
});

test.skipIf(!hasDom)('a place picked for one project is dropped when To goes to a running session and then to another project', async () => {
  settingDefault = 'rex';
  await open(newSession('claude-code'));
  await openMenu();
  await openList();
  act(() => [...dialog().querySelectorAll<HTMLElement>('[data-compose-starts-in-place-row]')].find((row) => row.textContent?.includes('ledger-ops'))!.click());
  expect(text(BUTTON)).toBe('Starts in Rex · ledger-ops');
  type('Match the bank lines first.');
  act(() => inDialog('button[data-compose-to]')!.click());
  // harbor → a running session → straight to a new session in ledger (To's search finds ledger's start row).
  await until(() => inDialog('[data-compose-session="ses_plain"]') !== null, 'the running session row');
  act(() => inDialog('[data-compose-session="ses_plain"]')!.click());
  await until(() => inDialog(BUTTON) === null, 'no control for a running session');
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog('input[placeholder="Find an agent or project"]') !== null, 'To’s search');
  type('ledger', inDialog<HTMLInputElement>('input[placeholder="Find an agent or project"]')!);
  await until(() => inDialog('[data-compose-start="claude-code"][data-compose-start-project="ledger"]') !== null, 'the ledger start row');
  act(() => inDialog('[data-compose-start="claude-code"][data-compose-start-project="ledger"]')!.click());
  await until(() => inDialog('[data-compose-folder="p2"]') !== null && inDialog(BUTTON) !== null, 'To in ledger');
  expect(text(BUTTON)).toBe('Starts in Rex');
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1, 'the Send');
  expect(sends[0]).toMatchObject({ project_id: 'p2' });
  expect(sends[0]).not.toHaveProperty('place');
});

test.skipIf(!hasDom)('a Send refused because the place is gone: the pick goes back to the default, and the sentence stays', async () => {
  settingDefault = 'rex';
  await open(newSession('claude-code'));
  await openMenu();
  await openList();
  act(() => [...dialog().querySelectorAll<HTMLElement>('[data-compose-starts-in-place-row]')].find((row) => row.textContent?.includes('ledger-ops'))!.click());
  type('Keep the Thursday window.');
  refusal = new InboxApiError(409, 'place_unavailable', "That session isn't in Rex now. Nothing was sent.");
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1 && text(BUTTON) === 'Starts in Rex', 'the default again');
  await until(() => dialog().textContent!.includes("That session isn't in Rex now. Nothing was sent."), 'the sentence');
  expect(inDialog<HTMLTextAreaElement>('textarea')!.value).toBe('Keep the Thursday window.');
  refusal = null;
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 2, 'the second Send');
  expect(sends[1]).not.toHaveProperty('place');
});

test.skipIf(!hasDom)('a Send refused because the runtime couldn’t list in time: the pick stays, the sentence shows, and the next Send carries it', async () => {
  settingDefault = 'rex';
  await open(newSession('claude-code'));
  await openMenu();
  await openList();
  act(() => [...dialog().querySelectorAll<HTMLElement>('[data-compose-starts-in-place-row]')].find((row) => row.textContent?.includes('ledger-ops'))!.click());
  type('Keep the Thursday window.');
  refusal = new InboxApiError(409, 'place_unread', "Rex didn't list its sessions. Nothing was sent.");
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 1 && dialog().textContent!.includes("Rex didn't list its sessions. Nothing was sent."), 'the sentence');
  expect(text(BUTTON)).toBe('Starts in Rex · ledger-ops');
  refusal = null;
  act(() => inDialog(SEND)!.click());
  await until(() => sends.length === 2, 'the second Send');
  expect(sends[1]).toMatchObject({ start_in: 'rex', place: { rex_session: LEDGER } });
});
