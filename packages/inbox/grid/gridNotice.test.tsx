/**
 * Grid's deprecation in a DOM: its Settings row in the Deprecated group (components/Settings.tsx), and its removal
 * notice (grid/GridNotice.tsx) driven by the line's hook as App wires it (`useGridNoticeReveal`).
 *
 * What regresses: Grid's switch left in Experimental, or gone, or no longer turning Grid alone; the notice shown
 * without the line naming it (the switch `GRID_REMOVAL_NOTICE_ON` off makes the server never name it) or after Grid was
 * turned off; "Send feedback" not opening the feedback dialog; any way out sending a Not now (it is an update-day
 * dialog: its one showing settles it) or opening the feedback dialog when it was not asked for.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const reveal = (hasDom ? await import('../reveal') : {}) as typeof import('../reveal');
const notice = (hasDom ? await import('./GridNotice') : {}) as typeof import('./GridNotice');

const TIMES = { pageAgeMs: 50, readMs: 60, settledMs: 40, momentMs: 300, recheckMs: 20, claimRetryMs: 30, broReadMs: 120 };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedTimes: typeof reveal.REVEAL_TIMES;
let savedFetch: typeof fetch;
let posts: { path: string; body: Record<string, unknown> }[] = [];

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  if (!hasDom) return;
  savedTimes = { ...reveal.REVEAL_TIMES };
  Object.assign(reveal.REVEAL_TIMES, TIMES);
  savedFetch = globalThis.fetch;
  posts = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, '');
    if (init?.method === 'POST') posts.push({ path, body: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown> });
    if (path.endsWith('/api/inbox/reveal')) return json({ show: true, reveal: { next: null } });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
  globalThis.fetch = savedFetch;
  Object.assign(reveal.REVEAL_TIMES, savedTimes);
});

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
async function until(done: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await wait(10);
}
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[data-dialog="grid-notice"]');
const claims = () => posts.filter((p) => p.path.endsWith('/api/inbox/reveal') && p.body.id === 'grid_notice' && p.body.answer === undefined);
const notNows = () => posts.filter((p) => p.path.endsWith('/api/inbox/reveal') && p.body.answer === 'not_now');

const ROW = { thread_id: 'msg_a', section: 'sent', unseen: 0 } as InboxListRow;

function Harness({ due, gridOn, onFeedback }: { due: boolean; gridOn: () => boolean; onFeedback: () => void }) {
  const { dialog: drawn } = notice.useGridNoticeReveal({
    due,
    revealAt: { blocked: false, rows: [ROW], toast: false, thread: null, clear: true, place: '', heldBack: () => false },
    idle: true,
    listLoaded: true,
    firstRun: false,
    phone: false,
    gridOn,
    openFeedback: onFeedback,
  });
  return drawn;
}

function mount(props: { due: boolean; gridOn?: () => boolean; onFeedback?: () => void }) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Harness due={props.due} gridOn={props.gridOn ?? (() => true)} onFeedback={props.onFeedback ?? (() => {})} />);
  });
}

describe.skipIf(!hasDom)("Grid's removal notice", () => {
  test('not named by the line (the switch off): never claimed, never shown, even with Grid on', async () => {
    mount({ due: false });
    await wait(TIMES.momentMs * 3);
    expect(dialog()).toBeNull();
    expect(claims()).toHaveLength(0);
  });

  test('named, Grid on: claimed once and shown; Send feedback closes it and opens the feedback dialog, with no Not now', async () => {
    let feedback = 0;
    mount({ due: true, onFeedback: () => feedback++ });
    await until(() => dialog() !== null);
    expect(dialog()).not.toBeNull();
    expect(claims()).toHaveLength(1);
    act(() => dialog()!.querySelector<HTMLButtonElement>('[data-grid-notice-feedback]')!.click());
    await until(() => dialog() === null);
    expect(dialog()).toBeNull();
    expect(feedback).toBe(1);
    expect(notNows()).toHaveLength(0);
  });

  test('Got it and Escape close it: no feedback dialog, no Not now', async () => {
    for (const close of ['button', 'escape'] as const) {
      let feedback = 0;
      mount({ due: true, onFeedback: () => feedback++ });
      await until(() => dialog() !== null);
      act(() => {
        if (close === 'button') dialog()!.querySelector<HTMLButtonElement>('[data-grid-notice-close]')!.click();
        else dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await until(() => dialog() === null);
      expect([close, dialog()]).toEqual([close, null]);
      expect(feedback).toBe(0);
      expect(notNows()).toHaveLength(0);
      act(() => root?.unmount());
      host?.remove();
      root = null;
    }
  });

  test('the page going idle is one of its moments: App runs the idle clock while it is next', () => {
    expect(reveal.idleClockArmed({ next: 'grid_notice', ahead: [] }, false)).toBe(true);
  });

  test('Grid turned off before its moment: not claimed, not shown', async () => {
    mount({ due: true, gridOn: () => false });
    await wait(TIMES.momentMs * 3);
    expect(dialog()).toBeNull();
    expect(claims()).toHaveLength(0);
  });
});

const MODEL = {
  serverSession: 's',
  version: '0.29.4',
  port: 1,
  url: 'http://localhost:1/',
  mcp_url: 'http://127.0.0.1:1/mcp',
  mcp_command: ['plannotator', 'inbox', 'mcp'],
  home: '/home/u',
  data_dir: '/home/u/.plannotator',
  inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
  notifications: { enabled: true, dismissed: false, allowed_origin: null },
  phones: false,
  store_dir: '/home/u/.plannotator/inbox',
  board: { on: false },
};

async function renderCapabilities(grid: { on: boolean; env: boolean | null } | undefined, onToggle: (next: boolean, feature?: string) => void) {
  const { SettingsPage } = await import('../components/Settings');
  const { SidebarProvider } = await import('../shell/sidebar');
  const noop = () => {};
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <SidebarProvider>
        <SettingsPage
          settings={{ ...MODEL, experimental: { decision_mode: { on: false, env: null }, grid, swarm: { on: false, env: null }, thread_pane: { on: false, env: null } } } as never}
          context={null}
          error={null}
          onToggleTool={noop}
          onToggleExperimental={onToggle}
          onToggleBoard={noop}
          onToggleTailscale={noop}
          tailscaleBusy={false}
          permission="granted"
          onToggleNotifications={noop}
          onDeleteThread={async () => {}}
          onDeleteProject={async () => {}}
          section="capabilities"
          phone={false}
        />
      </SidebarProvider>,
    );
  });
  return host;
}

describe.skipIf(!hasDom)("Grid's Settings row", () => {
  test('in the Deprecated group, after Experimental and not in it; its switch says the setting and turns Grid alone', async () => {
    const turns: [boolean, string | undefined][] = [];
    const el = await renderCapabilities({ on: true, env: null }, (next, feature) => turns.push([next, feature]));
    const experimental = el.querySelector('[data-settings-experimental]')!;
    const deprecated = el.querySelector('[data-settings-deprecated]')!;
    expect(deprecated.querySelector('h2')?.textContent).toBe('Deprecated');
    expect(experimental.querySelector('[data-settings-grid]')).toBeNull();
    expect(experimental.compareDocumentPosition(deprecated) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const rows = [...deprecated.querySelectorAll<HTMLElement>('.ib-prow')].map((row) => row.querySelector('.ib-l')!.textContent);
    expect(rows).toEqual(['Grid']);
    const sw = deprecated.querySelector<HTMLButtonElement>('[data-settings-grid] [role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('true');
    act(() => sw.click());
    expect(turns).toEqual([[false, 'grid']]);
  });

  test('PLANNOTATOR_EXPERIMENTAL deciding Grid: the row says so and its switch is locked, still in Deprecated', async () => {
    const el = await renderCapabilities({ on: true, env: true }, () => {});
    const row = el.querySelector<HTMLElement>('[data-settings-deprecated] [data-settings-grid]')!;
    expect(row.querySelector('.ib-desc')!.textContent).toContain('PLANNOTATOR_EXPERIMENTAL');
    expect(row.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
  });

  test('an Inbox with no Grid: no Deprecated group at all, Experimental still drawn for its own rows', async () => {
    const el = await renderCapabilities(undefined, () => {});
    expect(el.querySelector('[data-settings-deprecated]')).toBeNull();
    expect(el.querySelector('[data-settings-grid]')).toBeNull();
    expect(el.querySelector('[data-settings-experimental]')).not.toBeNull();
  });
});
