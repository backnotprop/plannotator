/**
 * New message's To list says the same thing about the same agent on a computer and on a phone's bottom sheet: a busy
 * agent "working", an idle one when it started, one Rex placed where it lives (compose/toRowWhen.ts). The failure this
 * catches: the sheet showing a busy agent's start time ("4:00 AM") where the computer's list says "working".
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeProject } from '@plannotator/core/inbox-types';
import { whenTime } from '../format';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./ComposeDialog') : {}) as typeof import('./ComposeDialog');
const { setSelfMachine, resetMachineRoutes } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');
const { resetMachineLaunchesForTests } = (hasDom ? await import('./useMachineLaunches') : {}) as typeof import('./useMachineLaunches');

const SELF = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const FOUR = new Date(new Date().setHours(4, 0, 0, 0)).toISOString();
const FIVE = new Date(new Date().setHours(5, 0, 0, 0)).toISOString();
const live = (session: string, label: string, busy: boolean, started_at: string, extra: Record<string, unknown> = {}) => ({ session, host: 'claude-code', label, busy, started_at, last_seen_at: started_at, idle_since: null, last_thread: null, ...extra });
// One machine that starts nothing: the list is not in parts, so no row ends in Working or Idle.
const LIVE: InboxComposeProject[] = [
  {
    project: { id: 'prj_h', name: 'harbor', root: '/Users/me/harbor' },
    sessions: [live('ses_busy', 'Release notes', true, FOUR), live('ses_idle', 'Signing step', false, FIVE), live('ses_rex', 'Smoke tests', true, FIVE, { place: { kind: 'rex', line: 'harbor · tab 2' } })],
  },
];

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  resetMachineLaunchesForTests();
  setSelfMachine(SELF);
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith('/api/inbox/machines')) return Response.json({ self: SELF, machines: [] });
    if (path.startsWith('/api/inbox/sessions')) return Response.json({ serverSession: 's', home: '/Users/me', projects: LIVE, launch: null });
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

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Opens New message's To and returns each running row's words after its project, and its name, by session. */
async function toRows(phone: boolean): Promise<Record<string, { shown: string; name: string }>> {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={{}} phone={phone} current={null} lastSent={null} home="/Users/me" launchTip={null} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  });
  const dialog = () => document.querySelector('dialog[data-compose]');
  await until(() => dialog()?.querySelector('[data-compose-to]:not([data-loading])') != null, 'To');
  act(() => dialog()!.querySelector<HTMLElement>('[data-compose-to]')!.click());
  const rows = () => [...document.querySelectorAll<HTMLElement>(phone ? '[data-compose-to-sheet] [data-compose-session]' : 'dialog[data-compose] [data-compose-session]')];
  await until(() => rows().length === 3, 'the running rows');
  const out: Record<string, { shown: string; name: string }> = {};
  for (const row of rows()) {
    // The computer: the cell after the agent and project ("· working"); the phone: the detail's last part.
    const shown = phone ? row.querySelector('.ib-sheet-d')!.textContent!.split(' · ').slice(2).join(' · ') : row.querySelector('.ib-cp-os')!.textContent!.replace(/^· /, '');
    out[row.getAttribute('data-compose-session')!] = { shown, name: row.getAttribute('aria-label')! };
  }
  act(() => root?.unmount());
  host.remove();
  return out;
}

test.skipIf(!hasDom)("a phone's To sheet says working, the time or the place, as the computer's list does", async () => {
  const computer = await toRows(false);
  const phone = await toRows(true);
  expect(computer.ses_busy!.shown).toBe('working');
  expect(computer.ses_idle!.shown).toBe(whenTime(FIVE));
  expect(computer.ses_rex!.shown).toBe('harbor · tab 2');
  for (const session of ['ses_busy', 'ses_idle', 'ses_rex']) expect(phone[session]!.shown).toBe(computer[session]!.shown);
  // Its name says it too, never a busy agent's start time.
  expect(phone.ses_busy!.name.endsWith(', working')).toBe(true);
  expect(phone.ses_busy!.name).not.toContain(whenTime(FOUR));
  expect(phone.ses_idle!.name.endsWith(`, started ${whenTime(FIVE)}`)).toBe(true);
  expect(phone.ses_rex!.name.endsWith(', harbor · tab 2')).toBe(true);
});
