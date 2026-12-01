/**
 * Remote launch in compose (approval "remote-launch", the picker's A): New Claude Code session on another linked
 * machine. The where panel lists one machine's projects at a time, chosen in its computer rail (no rail without a
 * linked machine; typed words find across machines, each under its name), To names the machine
 * ("in infra · Mac mini"), and Send goes through the forward to that machine (`/api/inbox/m/<id>/messages`), never to
 * this one. An asleep machine: Send reads "Start when Mac mini is back", a line says the message waits, and a held
 * answer closes compose with a toast whose Cancel takes it back (`/outbox/<key>/cancel`). A machine where Claude Code
 * can't start shows one line in its words, not projects that would fail. A name typed over To's words for a start
 * there is kept on that machine, and for a held start once the outbox delivers it, after a reload too
 * (compose/heldStartNames.ts); a cancelled one names nothing.
 *
 * The failures this catches: a remote project's Send started on this computer (or nowhere), a grouped menu drawn for a
 * person with no linked machine, a held launch said as an error with no way to take it back.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { INBOX_SCRATCH_PICK } from '@plannotator/core/inbox-scratch';
import type { MachineView } from './api';
import type { ComposeHeld, ComposeSent } from './compose/ComposeDialog';
import type { InboxToastModel } from './components/Toast';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const { heldLaunchToast } = (hasDom ? await import('./compose/heldLaunch') : {}) as typeof import('./compose/heldLaunch');
const { InboxToast } = (hasDom ? await import('./components/Toast') : {}) as typeof import('./components/Toast');
const { setSelfMachine, resetMachineRoutes } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');
const { resetMachineLaunchesForTests } = (hasDom ? await import('./compose/useMachineLaunches') : {}) as typeof import('./compose/useMachineLaunches');
const { dispatchInboxFrame } = (hasDom ? await import('./eventFrames') : {}) as typeof import('./eventFrames');

const SELF = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const MINI = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const AGENT = 'claude-code';

const view = (id: string, name: string, over: Partial<MachineView> = {}): MachineView =>
  ({ id, name, self: false, state: 'online', since: '2026-11-06T22:42:00.000Z', reason: null, version: '0.29.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true, ...over }) as MachineView;
const SELF_VIEW = view(SELF, 'MacBook', { self: true, launch: null });

const HERE: InboxComposeLaunch = {
  agents: [{ agent: AGENT, name: 'Claude Code' }],
  projects: [
    { id: 'prj_web', name: 'web-app', root: '/Users/me/code/web-app', exists: true },
    { id: 'prj_bill_a', name: 'billing-svc', root: '/Users/me/code/billing-svc', exists: true },
  ],
  scratch: { root: '/Users/me/scratch' },
};
const MINI_BLOCK: InboxComposeLaunch = {
  agents: [{ agent: AGENT, name: 'Claude Code' }],
  projects: [
    { id: 'prj_infra', name: 'infra', root: '/Users/mini/code/infra', exists: true },
    { id: 'prj_bill_m', name: 'billing-svc', root: '/Users/mini/code/billing-svc', exists: true },
  ],
  scratch: { root: '/Users/mini/scratch' },
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let requests: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
let machines: MachineView[] = [SELF_VIEW];
/** Mac mini's sessions read: its launch block, absent while launch is off there (as a real Inbox answers). */
let miniBlock: InboxComposeLaunch | undefined = MINI_BLOCK;
/** The machines answer's `launch_reads`: each linked machine's last read the server kept. */
let launchReads: Record<string, { launch: InboxComposeLaunch; home: string | null }> | undefined;
let sendAnswer: () => Response = () => Response.json({ thread_id: 'msg_01ARZ3NDEKTSV4RRFFQ69G5FT1', launch: { id: 'lch_1', state: 'starting' } });
let sent: ComposeSent[] = [];
let held: ComposeHeld[] = [];
/** This Inbox's outbox entry for the held write `k1` (`GET /api/inbox/outbox/k1`), as it is now. */
let outboxK1: Record<string, unknown> | null = null;

beforeEach(() => {
  if (!hasDom) return;
  window.localStorage.clear();
  outboxK1 = null;
  resetMachineRoutes();
  resetMachineLaunchesForTests();
  setSelfMachine(SELF);
  requests = [];
  sent = [];
  held = [];
  machines = [SELF_VIEW];
  miniBlock = MINI_BLOCK;
  launchReads = undefined;
  sendAnswer = () => Response.json({ thread_id: 'msg_01ARZ3NDEKTSV4RRFFQ69G5FT1', launch: { id: 'lch_1', state: 'starting' } });
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    requests.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    if (method === 'POST') {
      if (path === `/api/inbox/m/${MINI}/messages` || path === '/api/inbox/messages') return sendAnswer();
      if (path.startsWith('/api/inbox/outbox/')) return Response.json({ entry: { key: 'k1', state: 'cancelled' } });
      return Response.json({});
    }
    if (path === '/api/inbox/outbox/k1') return outboxK1 ? Response.json({ entry: outboxK1 }) : Response.json({ error: 'No such outbox entry.', code: 'not_found' }, { status: 404 });
    // The server sends the kept reads only to a read that asks for them.
    if (path.startsWith('/api/inbox/machines')) return Response.json({ self: SELF, machines, ...(launchReads && path.includes('launch_reads=1') ? { launch_reads: launchReads } : {}) });
    if (path.startsWith(`/api/inbox/m/${MINI}/sessions`)) return Response.json({ serverSession: 't', home: '/Users/mini', projects: [], launch: miniBlock });
    if (path.startsWith('/api/inbox/sessions')) return Response.json({ serverSession: 's', home: '/Users/me', projects: [], launch: HERE });
    if (path.startsWith('/api/inbox/skills')) return Response.json({ skills: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

const inDialog = (selector: string) => document.querySelector('dialog[data-compose]')?.querySelector<HTMLElement>(selector) ?? null;
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(`dialog[data-compose] ${selector}`)];

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function open(launched?: Map<string, { at: string; project: string }>) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <ComposeDialog
        request={{}}
        phone={false}
        current={null}
        lastSent={null}
        home="/Users/me"
        launched={launched}
        onSent={(s) => sent.push(s)}
        onHeld={(h) => held.push(h)}
        onSaved={() => {}}
        onDeleted={() => {}}
        onClose={() => {}}
      />,
    );
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
}

/** "Claude Code New session", then the folder menu open. */
async function startAndOpenMenu() {
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog(`[data-compose-start="${AGENT}"]`) !== null, 'the start row');
  act(() => inDialog(`[data-compose-start="${AGENT}"]`)!.click());
  await until(() => inDialog('[data-compose-folder]') !== null, 'the folder button');
  act(() => inDialog('[data-compose-folder]')!.click());
  await until(() => inDialog('[data-compose-folder-option]') !== null, 'the menu');
}

function write(words: string) {
  const text = inDialog('textarea') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const machinesRead = () => requests.some((r) => r.path === `/api/inbox/m/${MINI}/sessions`);

// The where panel's computer rail (compose/WherePanel.tsx): one row per computer, the list shows the one it is on.
const railKeys = () => all('[data-compose-rail]').map((r) => r.getAttribute('data-compose-rail'));
const railText = (key: string) => {
  const row = inDialog(`[data-compose-rail="${key}"]`);
  return row ? `${row.querySelector('.ib-pnl-title')?.textContent} / ${row.querySelector('.ib-pnl-sub')?.textContent ?? ''}` : null;
};
/** The rail on a computer: its projects, its scratch folder and "Another folder…" are what the panel lists. */
async function onRail(key: string) {
  await until(() => inDialog(`[data-compose-rail="${key}"]`) !== null, `the rail's ${key}`);
  act(() => inDialog(`[data-compose-rail="${key}"]`)!.click());
  await until(() => inDialog(`[data-compose-rail="${key}"]`)!.getAttribute('aria-selected') === 'true', `the rail on ${key}`);
}
const keyDown = (key: string) => act(() => inDialog('[data-compose-folders] input')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));

test.skipIf(!hasDom)('no linked machine: the folder menu is one list with no caption, and Send starts the agent here', async () => {
  await open();
  await startAndOpenMenu();
  expect(inDialog('[data-compose-folders]')!.hasAttribute('data-grouped')).toBe(false);
  expect(all('[data-compose-folder-group]')).toHaveLength(0);
  expect(railKeys()).toEqual([]);
  expect(all('[data-compose-folder-option]').map((r) => r.getAttribute('data-compose-folder-option'))).toEqual(['prj_web', 'prj_bill_a', INBOX_SCRATCH_PICK]);
  act(() => inDialog('[data-compose-folder-option="prj_bill_a"]')!.click());
  expect(inDialog('[data-compose-machine]')).toBeNull();
  write('Fix the retries.');
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => sent.length === 1, 'the send');
  expect(requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['/api/inbox/messages']);
  expect(machinesRead()).toBe(false);
});

test.skipIf(!hasDom)('two machines: a rail row each, the one used last on top, a project on both under each; Send goes to that machine', async () => {
  machines = [SELF_VIEW, view(MINI, 'Mac mini')];
  await open(new Map([[MINI, { at: '2026-11-06T11:00:00.000Z', project: 'prj_bill_m' }]]));
  await until(machinesRead, "Mac mini's sessions read");
  await startAndOpenMenu();
  await until(() => railKeys().length === 2, 'the computer rail');
  expect(inDialog('[data-compose-folders]')!.hasAttribute('data-grouped')).toBe(true);
  expect(railKeys()).toEqual([MINI, 'self']);
  expect(railText('self')).toBe('MacBook / this computer');
  // No words: no computer captions in the list; the rail says which computer it is.
  expect(all('[data-compose-folder-group]')).toHaveLength(0);
  await onRail(MINI);
  // Mac mini's last project leads its list, with its quiet mark; its rows are Mac mini's alone.
  const rows = all('[data-compose-folder-option]').map((r) => `${r.getAttribute('data-compose-folder-machine') ?? 'here'}:${r.getAttribute('data-compose-folder-option')}`);
  expect(rows).toEqual([`${MINI}:prj_bill_m`, `${MINI}:prj_infra`, `${MINI}:${INBOX_SCRATCH_PICK}`]);
  expect(all('[data-compose-folder-option]')[0]!.textContent).toContain('you started it here last');
  // billing-svc is on this computer too.
  await onRail('self');
  expect(all('[data-compose-folder-option]').map((r) => `${r.getAttribute('data-compose-folder-machine') ?? 'here'}:${r.getAttribute('data-compose-folder-option')}`)).toEqual(['here:prj_web', 'here:prj_bill_a', `here:${INBOX_SCRATCH_PICK}`]);
  // The filter works across computers, each find under its computer's name.
  const find = inDialog('[data-compose-folders] input') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(find, 'billing');
    find.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(all('[data-compose-folder-group]').map((g) => g.getAttribute('data-compose-folder-group'))).toEqual([MINI, 'self']);
  expect(all('[data-compose-folder-option]').filter((r) => r.textContent?.startsWith('billing-svc'))).toHaveLength(2);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(find, 'infra');
    find.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(all('[data-compose-folder-option]').map((r) => r.getAttribute('data-compose-folder-option'))).toEqual(['prj_infra']);
  act(() => inDialog('[data-compose-folder-option="prj_infra"]')!.click());
  // To names the machine: "in infra · Mac mini".
  expect(inDialog('[data-compose-folder] bdi')!.textContent).toBe('infra');
  expect(inDialog(`[data-compose-folder] [data-compose-machine="${MINI}"]`)!.textContent).toBe('· Mac mini');
  expect(inDialog('[data-compose-folder]')!.getAttribute('aria-label')).toContain('on Mac mini');
  write('Rotate the staging password.');
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => sent.length === 1, 'the send');
  const posts = requests.filter((r) => r.method === 'POST');
  expect(posts.map((r) => r.path)).toEqual([`/api/inbox/m/${MINI}/messages`]);
  expect(posts[0]!.body!.to).toEqual({ launch: { agent: AGENT, project_id: 'prj_infra' } });
  expect(sent[0]).toMatchObject({ launched: true, machine: MINI });
});

test.skipIf(!hasDom)("↓ walks the rail's computer's rows then its foot; ← ↓ → moves to the next computer, and Enter starts there", async () => {
  machines = [SELF_VIEW, view(MINI, 'Mac mini')];
  await open();
  await until(machinesRead, "Mac mini's sessions read");
  await startAndOpenMenu();
  await until(() => railKeys().length === 2, 'the computer rail');
  // This computer first (no launch yet): web-app (picked), billing-svc, then the foot's scratch and "Another folder…", then round again.
  const input = inDialog('[data-compose-folders] input')!;
  const highlighted = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.getAttribute('aria-label') ?? '';
  expect(highlighted()).toStartWith('web-app');
  keyDown('ArrowDown');
  expect(highlighted()).toStartWith('billing-svc');
  keyDown('ArrowDown');
  expect(highlighted()).toStartWith('New scratch folder');
  keyDown('ArrowDown');
  expect(highlighted()).toStartWith('Another folder on MacBook');
  keyDown('ArrowDown');
  expect(highlighted()).toStartWith('web-app');
  // ← into the rail, ↓ to Mac mini (the list follows), → back into its projects, Enter.
  keyDown('ArrowLeft');
  keyDown('ArrowDown');
  expect(inDialog(`[data-compose-rail="${MINI}"]`)!.getAttribute('aria-selected')).toBe('true');
  keyDown('ArrowRight');
  expect(highlighted()).toBe('billing-svc, ~/code/billing-svc, on Mac mini');
  keyDown('ArrowUp');
  expect(highlighted()).toStartWith('infra');
  keyDown('Enter');
  expect(inDialog('[data-compose-folder]')!.getAttribute('data-compose-folder')).toBe('prj_infra');
  expect(inDialog('[data-compose-folder]')!.getAttribute('data-compose-folder-machine')).toBe(MINI);
});

test.skipIf(!hasDom)("asleep: Send says it starts when that machine is back, a line says the message waits, and a held answer hands over its key", async () => {
  machines = [SELF_VIEW, view(MINI, 'Mac mini')];
  await open();
  await until(machinesRead, "Mac mini's sessions read");
  // Mac mini goes to sleep: its last read still lists its projects.
  machines = [SELF_VIEW, view(MINI, 'Mac mini', { state: 'offline' })];
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 30));
  });
  await startAndOpenMenu();
  await until(() => railText(MINI)?.startsWith('Mac mini / asleep') ?? false, 'Mac mini asleep in the rail');
  await onRail(MINI);
  act(() => inDialog(`[data-compose-folder-option="prj_infra"]`)!.click());
  expect(inDialog('[data-compose-send]')!.textContent).toContain('Start when Mac mini is back');
  expect(inDialog('[data-compose-note="asleep"]')!.textContent).toContain("Mac mini is asleep (since");
  expect(inDialog('[data-compose-note="asleep"]')!.textContent).toContain("Your message waits here, and Claude Code starts on Mac mini when it's back. You can cancel it until then.");
  sendAnswer = () => new Response(JSON.stringify({ outbox: { key: 'k1', machine: MINI, route: 'messages', state: 'queued', queued_at: '2026-11-06T23:00:00.000Z', settled_at: null, status: null, answer: null }, machine: view(MINI, 'Mac mini', { state: 'offline' }) }), { status: 202, headers: { 'Content-Type': 'application/json' } });
  write('Rotate the staging password.');
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => held.length === 1, 'the held answer');
  expect(held[0]).toMatchObject({ key: 'k1', queued: true, machineName: 'Mac mini', asleep: true, agentName: 'Claude Code', words: { body: 'Rotate the staging password.' } });
  expect(sent).toEqual([]);
  // Compose is still there (this test's onHeld leaves it open), and it shows no error: held is not a failure.
  expect(document.querySelector('dialog[data-compose]')).not.toBeNull();
  expect(inDialog('[data-compose-send]')).not.toBeNull();
  expect(inDialog('.ib-cp-error')).toBeNull();
});

test.skipIf(!hasDom)("a window opened while that machine is asleep lists its projects from the server's last read, and Send waits for it", async () => {
  // This page never read Mac mini: it was asleep before the window opened. The server kept its last read.
  machines = [SELF_VIEW, view(MINI, 'Mac mini', { state: 'offline' })];
  launchReads = { [MINI]: { launch: MINI_BLOCK, home: '/Users/mini' } };
  await open();
  await startAndOpenMenu();
  await until(() => railText(MINI)?.startsWith('Mac mini / asleep') ?? false, 'Mac mini asleep in the rail');
  await onRail(MINI);
  expect(all(`[data-compose-folder-option][data-compose-folder-machine="${MINI}"]`).map((r) => r.getAttribute('data-compose-folder-option'))).toEqual(['prj_infra', 'prj_bill_m', INBOX_SCRATCH_PICK]);
  // An asleep machine is never read through the forward: its rows are the kept read alone.
  expect(machinesRead()).toBe(false);
  act(() => inDialog(`[data-compose-folder-option="prj_infra"]`)!.click());
  expect(inDialog(`[data-compose-folder] [data-compose-machine="${MINI}"]`)!.textContent).toBe('· Mac mini');
  expect(inDialog('[data-compose-send]')!.textContent).toContain('Start when Mac mini is back');
  expect(inDialog('[data-compose-note="asleep"]')!.textContent).toContain('Mac mini is asleep (since');
});

test.skipIf(!hasDom)("while a machine is asleep, the server's kept read replaces this page's older one", async () => {
  machines = [SELF_VIEW, view(MINI, 'Mac mini')];
  await open();
  await until(machinesRead, "Mac mini's sessions read");
  await startAndOpenMenu();
  await onRail(MINI);
  await until(() => inDialog(`[data-compose-folder-option="prj_infra"]`) !== null, "Mac mini's own read");
  // Another window read Mac mini later, after it gained a project; then Mac mini went to sleep. This page did not
  // read it again, but the server kept that newer read.
  const docs = { id: 'prj_docs', name: 'docs-site', root: '/Users/mini/code/docs-site', exists: true };
  launchReads = { [MINI]: { launch: { ...MINI_BLOCK, projects: [...MINI_BLOCK.projects, docs] }, home: '/Users/mini' } };
  machines = [SELF_VIEW, view(MINI, 'Mac mini', { state: 'offline' })];
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 30));
  });
  await until(() => inDialog(`[data-compose-folder-option="prj_docs"]`) !== null, "the server's newer read");
  expect(all(`[data-compose-folder-option][data-compose-folder-machine="${MINI}"]`).map((r) => r.getAttribute('data-compose-folder-option'))).toEqual(['prj_infra', 'prj_bill_m', 'prj_docs', INBOX_SCRATCH_PICK]);
});

test.skipIf(!hasDom)("the held toast: it starts on that machine when it's back, and Cancel takes it back and puts its words in Drafts", async () => {
  const shown: Omit<InboxToastModel, 'id'>[] = [];
  let dismissed = 0;
  let kept = 0;
  const words = { body: 'Rotate the staging password.', thread_name: 'Rotate staging' };
  const { toast } = heldLaunchToast({ key: 'k1', queued: true, machineName: 'Mac mini', asleep: true, agentName: 'Claude Code', draftId: null, words }, (t) => shown.push(t), () => (dismissed += 1), () => (kept += 1));
  expect(toast.lead).toBe("Claude Code starts on Mac mini when it's back");
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxToast toast={{ ...toast, id: 1 }} />);
  });
  await act(async () => host!.querySelector<HTMLElement>('[data-toast-action]')!.click());
  await until(() => shown.length === 1, 'the cancelled toast');
  expect(dismissed).toBe(1);
  const posts = requests.filter((r) => r.method === 'POST');
  expect(posts[0]!.path).toBe('/api/inbox/outbox/k1/cancel');
  // The words are not lost: the draft it was sent from is gone here, so a new one holds them.
  expect(posts[1]!.path).toMatch(/^\/api\/inbox\/drafts\/drf_/);
  expect(posts[1]!.body).toMatchObject({ ...words, to: null, project: null, files: [], base: null });
  expect(posts).toHaveLength(2);
  expect(kept).toBe(1);
  expect(shown[0]!.lead).toBe('Cancelled. Nothing was sent; your words are in Drafts.');
  // Already on its way: no Cancel to offer.
  expect(heldLaunchToast({ key: 'k2', queued: false, machineName: 'Mac mini', asleep: false, agentName: 'Claude Code', draftId: null, words }, () => {}, () => {}).toast.action).toBeUndefined();
});

test.skipIf(!hasDom)("Claude Code not ready on that machine: its group is one line in that machine's words, with the command to copy", async () => {
  machines = [SELF_VIEW, view(MINI, 'Mac mini')];
  miniBlock = { agents: [], projects: MINI_BLOCK.projects, not_ready: [{ agent: AGENT, name: 'Claude Code', code: 'plugin_off' }] };
  await open();
  await until(machinesRead, "Mac mini's sessions read");
  await startAndOpenMenu();
  // At rest the notice is in the list when the rail is on that machine.
  expect(inDialog(`[data-compose-folder-notice="${MINI}"]`)).toBeNull();
  await onRail(MINI);
  await until(() => inDialog(`[data-compose-folder-notice="${MINI}"]`) !== null, 'the notice');
  const notice = inDialog(`[data-compose-folder-notice="${MINI}"]`)!;
  expect(notice.textContent).toContain("Claude Code isn't ready on Mac mini");
  expect(notice.getAttribute('aria-disabled')).toBe('true');
  expect(notice.querySelector('[data-compose-folder-copy]')).not.toBeNull();
  expect(all(`[data-compose-folder-option][data-compose-folder-machine="${MINI}"]`)).toHaveLength(0);
});

test.skipIf(!hasDom)("Claude Code signed out on that machine: what to do there is under the line, its commands as code, and read as the row's description", async () => {
  machines = [SELF_VIEW, view(MINI, 'Mac mini')];
  miniBlock = { agents: [], projects: MINI_BLOCK.projects, not_ready: [{ agent: AGENT, name: 'Claude Code', code: 'signed_out', over_ssh: true }] };
  await open();
  await until(machinesRead, "Mac mini's sessions read");
  await startAndOpenMenu();
  // At rest the notice is in the list when the rail is on that machine.
  expect(inDialog(`[data-compose-folder-notice="${MINI}"]`)).toBeNull();
  await onRail(MINI);
  await until(() => inDialog(`[data-compose-folder-notice="${MINI}"]`) !== null, 'the notice');
  const notice = inDialog(`[data-compose-folder-notice="${MINI}"]`)!;
  const fix = notice.querySelector('[data-compose-folder-fix]');
  expect(fix?.textContent).toBe('Plannotator on Mac mini was started over SSH, and macOS keeps the login locked for SSH. In Terminal on Mac mini itself, run plannotator inbox restart, then try again.');
  expect([...fix!.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['plannotator inbox restart']);
  // Named by its line, described by the fix: a screen reader says both, once each.
  expect(document.getElementById(notice.getAttribute('aria-labelledby')!)?.textContent).toBe("Claude Code isn't signed in on Mac mini");
  expect(notice.getAttribute('aria-describedby')).toBe(fix!.id);
  expect(notice.getAttribute('aria-disabled')).toBe('true');
  expect(all(`[data-compose-folder-option][data-compose-folder-machine="${MINI}"]`)).toHaveLength(0);
});

test.skipIf(!hasDom)('launch off on that machine: one line says so, and none of its projects', async () => {
  machines = [SELF_VIEW, view(MINI, 'Mac mini', { launch: false })];
  miniBlock = undefined;
  await open();
  await startAndOpenMenu();
  // At rest the notice is in the list when the rail is on that machine.
  expect(inDialog(`[data-compose-folder-notice="${MINI}"]`)).toBeNull();
  await onRail(MINI);
  await until(() => inDialog(`[data-compose-folder-notice="${MINI}"]`) !== null, 'the notice');
  expect(inDialog(`[data-compose-folder-notice="${MINI}"]`)!.textContent).toBe('Starting agents is off on Mac mini');
  expect(all(`[data-compose-folder-option][data-compose-folder-machine="${MINI}"]`)).toHaveLength(0);
});

test.skipIf(!hasDom)("its switch turned on there since the link connected: its sessions read says so, and its projects are offered", async () => {
  // The link's health still says off (read once per connection); Settings → Agents there is live.
  machines = [SELF_VIEW, view(MINI, 'Mac mini', { launch: false })];
  await open();
  await until(machinesRead, "Mac mini's sessions read");
  await startAndOpenMenu();
  await onRail(MINI);
  await until(() => all(`[data-compose-folder-option][data-compose-folder-machine="${MINI}"]`).length > 0, "Mac mini's projects");
  expect(inDialog(`[data-compose-folder-notice="${MINI}"]`)).toBeNull();
});

test.skipIf(!hasDom)("an agent only Laptop has: this computer offers no row that would fail, Laptop's row names its project, and Send starts it there", async () => {
  miniBlock = { ...MINI_BLOCK, agents: [...MINI_BLOCK.agents, { agent: 'pi', name: 'Pi' }] };
  machines = [view(SELF, 'Studio', { self: true, launch: null }), view(MINI, 'Laptop')];
  await open();
  await until(machinesRead, "Laptop's sessions read");
  act(() => inDialog('button[data-compose-to]')!.click());
  // The who panel opens on this computer: its agents, and no Pi (this computer's missing agents stay hidden).
  await until(() => inDialog('[data-compose-panel="who"] [data-compose-start="claude-code"]') !== null, "this computer's start rows");
  expect(inDialog('[data-compose-start="claude-code"]')!.getAttribute('data-compose-start-machine')).toBe('here');
  expect(inDialog('[data-compose-start="pi"]')).toBeNull();
  expect(inDialog('[data-compose-start-missing]')).toBeNull();
  act(() => inDialog(`[data-compose-rail="${MINI}"]`)!.click());
  await until(() => inDialog('[data-compose-start="pi"]') !== null, 'the Pi start row');
  expect(inDialog('[data-compose-start="pi"]')!.getAttribute('data-compose-start-machine')).toBe(MINI);
  act(() => inDialog('[data-compose-start="pi"]')!.click());
  await until(() => inDialog('[data-compose-folder]') !== null, 'the project in To');
  expect(inDialog('[data-compose-folder]')!.getAttribute('data-compose-folder')).toBe('prj_infra');
  expect(inDialog('[data-compose-folder]')!.getAttribute('data-compose-folder-machine')).toBe(MINI);
  expect(inDialog('[data-compose-start-name]')!.getAttribute('placeholder')).toBe('New Pi session');
  write('Rotate the staging password.');
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => sent.length === 1, 'the send');
  const posts = requests.filter((r) => r.method === 'POST');
  expect(posts.map((r) => r.path)).toEqual([`/api/inbox/m/${MINI}/messages`]);
  expect(posts[0]!.body!.to).toEqual({ launch: { agent: 'pi', project_id: 'prj_infra' } });
});

test.skipIf(!hasDom)('the default start is never an asleep machine\'s project while this computer has one, though the menu still leads with the machine used last', async () => {
  machines = [SELF_VIEW, view(MINI, 'Mac mini')];
  await open(new Map([[MINI, { at: '2026-11-06T11:00:00.000Z', project: 'prj_infra' }]]));
  await until(machinesRead, "Mac mini's sessions read");
  machines = [SELF_VIEW, view(MINI, 'Mac mini', { state: 'offline' })];
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 30));
  });
  await startAndOpenMenu();
  await until(() => railText(MINI)?.startsWith('Mac mini / asleep') ?? false, 'Mac mini asleep in the rail');
  expect(railKeys()).toEqual([MINI, 'self']);
  expect(inDialog('[data-compose-folder]')!.hasAttribute('data-compose-folder-machine')).toBe(false);
  expect(inDialog('[data-compose-send]')!.textContent).not.toContain('Start when');
});

// ── A name typed over To's "New Claude Code session" (compose/StartName.tsx) for a start on Mac mini ──

/** The name field's value, as typing sets it. */
function nameIt(name: string) {
  const field = inDialog('input[data-compose-start-name]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, name);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const facesPosts = () => requests.filter((r) => r.method === 'POST' && r.path.endsWith('/agent-faces'));
const outboxReads = () => requests.filter((r) => r.method === 'GET' && r.path === '/api/inbox/outbox/k1').length;
const handlers = { onRecord: () => {}, onStatus: () => {} };
const frame = (entry: Record<string, unknown>) => act(() => dispatchInboxFrame({ name: 'outbox', id: null, data: JSON.stringify(entry) }, handlers));
/** The window's stream (re)connects, as after a reload. */
const connect = () => act(() => dispatchInboxFrame({ name: 'hello', id: null, data: '{}' }, handlers));
const settle = () => act(async () => await new Promise((r) => setTimeout(r, 30)));
/** Mac mini's answer once it took the held start: the thread, and the launch it started. */
const delivered = (queued: Record<string, unknown>) => ({ ...queued, state: 'delivered', settled_at: '2026-11-07T07:00:00.000Z', status: 200, answer: { thread_id: 'msg_01ARZ3NDEKTSV4RRFFQ69G5FT2', launch: { id: 'lch_held', state: 'starting' } } });

/** Mac mini asleep; a new session in its infra, named `name`; Send: held in this Inbox's outbox under `k1`. */
async function holdNamedStart(name: string) {
  machines = [SELF_VIEW, view(MINI, 'Mac mini')];
  await open();
  await until(machinesRead, "Mac mini's sessions read");
  machines = [SELF_VIEW, view(MINI, 'Mac mini', { state: 'offline' })];
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 30));
  });
  await startAndOpenMenu();
  await until(() => railText(MINI)?.startsWith('Mac mini / asleep') ?? false, 'Mac mini asleep in the rail');
  await onRail(MINI);
  act(() => inDialog('[data-compose-folder-option="prj_infra"]')!.click());
  nameIt(name);
  const queued = { key: 'k1', machine: MINI, route: 'messages', state: 'queued', queued_at: '2026-11-06T23:00:00.000Z', settled_at: null, status: null, answer: null, notice: null, dismissed: false };
  outboxK1 = queued;
  sendAnswer = () => new Response(JSON.stringify({ outbox: queued, machine: view(MINI, 'Mac mini', { state: 'offline' }) }), { status: 202, headers: { 'Content-Type': 'application/json' } });
  write('Rotate the staging password.');
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => held.length === 1, 'the held answer');
  await settle();
  return queued;
}

test.skipIf(!hasDom)('a name typed for a start on Mac mini is kept on Mac mini, for the launch its answer names', async () => {
  machines = [SELF_VIEW, view(MINI, 'Mac mini')];
  await open();
  await until(machinesRead, "Mac mini's sessions read");
  await startAndOpenMenu();
  await onRail(MINI);
  await until(() => inDialog('[data-compose-folder-option="prj_infra"]') !== null, "Mac mini's infra");
  act(() => inDialog('[data-compose-folder-option="prj_infra"]')!.click());
  nameIt('Infra nightly');
  write('Rotate the staging password.');
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => facesPosts().length === 1, 'the name kept');
  // Through the forward, as every write there goes (with its own idempotency key).
  expect(facesPosts()[0]).toMatchObject({ path: `/api/inbox/m/${MINI}/agent-faces`, body: { agent: 'lch_1', sessions: [], name: 'Infra nightly' } });
});

test.skipIf(!hasDom)("a named start held for an asleep machine: the name waits, and once that machine takes it the launch is named there, once", async () => {
  const queued = await holdNamedStart('Infra nightly');
  expect(facesPosts()).toEqual([]);
  frame({ ...queued, state: 'sending' });
  await settle();
  expect(facesPosts()).toEqual([]);
  frame(delivered(queued));
  await until(() => facesPosts().length === 1, 'the name kept');
  expect(facesPosts()[0]).toMatchObject({ path: `/api/inbox/m/${MINI}/agent-faces`, body: { agent: 'lch_held', sessions: [], name: 'Infra nightly' } });
  // Another window's copy of the frame, or a replay: named once.
  frame(delivered(queued));
  await settle();
  expect(facesPosts()).toHaveLength(1);
});

test.skipIf(!hasDom)('the waiting name outlasts a reload: delivered while no page was open, the next connect reads the entry and names the launch', async () => {
  const queued = await holdNamedStart('Ledger nightly');
  act(() => root?.unmount());
  root = null;
  outboxK1 = delivered(queued);
  connect();
  await until(() => facesPosts().length === 1, 'the name kept');
  expect(facesPosts()[0]).toMatchObject({ path: `/api/inbox/m/${MINI}/agent-faces`, body: { agent: 'lch_held', sessions: [], name: 'Ledger nightly' } });
});

test.skipIf(!hasDom)('cancelled before it left: the name is forgotten, and nothing is named', async () => {
  const queued = await holdNamedStart('Quill pass');
  frame({ ...queued, state: 'cancelled', settled_at: '2026-11-06T23:05:00.000Z' });
  const reads = outboxReads();
  outboxK1 = delivered(queued);
  connect();
  await settle();
  // Nothing waits any more: a connect reads no entry again.
  expect(outboxReads()).toBe(reads);
  expect(facesPosts()).toEqual([]);
});
