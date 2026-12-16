/**
 * A machine's agents fold under its caption in the sidebar's Agents section (machineFolds.ts, MachineFold.tsx), on the
 * window's own Sidebar and through Plannotator's `storage` (a cookie in the app, as the sections' folds).
 *
 * What this catches: a fold that hides another machine's agents too, or leaves the folded machine's rows drawn; a
 * folded machine that hides its agents silently (no count) or loses its caption, its filter or its Update word; a
 * fold forgotten on a reload, kept by the machine's name (a rename would open it) or carried to a machine that
 * appears later; aria-expanded or aria-controls that lie; a fold control drawn while one machine's agents show (no
 * caption there today); the onboarding tour's sidebar writing the person's folds; a folded machine opening itself
 * for the agent the list shows.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxAgentsGroup } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import type { SidebarProps } from '../components/Sidebar';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { setInboxAgents } = await import('../agentsList');
const { machinesModel } = await import('../machines');
const { AGENTS_FOLDED_MACHINES_COOKIE } = await import('./machineFolds');
const { storage, setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');
const stored = new Map<string, string>();

const SELF = `ibx_01K${'0'.repeat(22)}S`;
const MINI = `ibx_01K${'0'.repeat(22)}N`;
const LAPTOP = `ibx_01K${'0'.repeat(22)}L`;
const view = (id: string, name: string, over: Partial<MachineView> = {}): MachineView =>
  ({ id, name, self: id === SELF, state: 'online', since: '2026-12-08T08:00:00.000Z', reason: null, version: '0.29.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true, ...over }) as MachineView;
const agent = (id: string): InboxAgent => ({ id, session: id, host: 'claude-code', project: { id: 'prj_harbor', name: 'harbor' }, state: 'idle', waiting: 0, live: true, started_at: '2026-12-08T09:14:00.000Z', last_seen_at: '2026-12-08T09:46:00.000Z' });
const group = (machine: string, ids: string[]): InboxAgentsGroup => ({ machine, agents: ids.map(agent), total: ids.length, ended_today: 0 });

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  if (!hasDom) return;
  // The real storage path (Plannotator's `storage`, as the sections' folds), its cookies stood in for by a map, as in
  // sidebarSections.test.tsx: happy-dom keeps no cookie without a page address.
  stored.clear();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  setInboxAgents(null);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
  setInboxAgents(null);
  resetStorageBackend();
});

const noop = () => {};
function draw(over: Partial<SidebarProps> = {}) {
  if (!host) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.append(host);
    root = createRoot(host);
  }
  const props = { page: 'inbox', projectId: null, inboxCount: 2, projects: [], projectCounts: new Map(), update: null, restarting: false, updated: null, pins: [], onInbox: noop, onProject: noop, onSettings: noop, onUpdate: noop, onWhatsNew: noop, onMachine: noop, ...over } as unknown as SidebarProps;
  act(() => root!.render(<SidebarProvider>{<Sidebar {...props} />}</SidebarProvider>));
}
/** A reload: the sidebar gone and drawn again from nothing but storage. */
function reload(over: Partial<SidebarProps> = {}) {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  draw(over);
}

const two = () => machinesModel([view(SELF, 'Studio'), view(MINI, 'Mini')]);
const fold = (id: string) => document.querySelector<HTMLButtonElement>(`[data-agents-fold="${id}"]`);
const rowsOf = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-agents-machine="${id}"] [data-sidebar-agent]`)].map((row) => row.dataset.sidebarAgent);
const caption = (id: string) => document.querySelector<HTMLButtonElement>(`[data-machine="${id}"]`);

test.skipIf(!hasDom)("folding one machine hides only its agents, keeps its caption with a count, and opens again; the caption is still its filter", () => {
  setInboxAgents([group(SELF, ['ses_harbor_release_notes', 'ses_quill_docs']), group(MINI, ['ses_fern_api_rate_limits'])]);
  const picked: string[] = [];
  draw({ machines: two(), onMachine: (id: string) => picked.push(id) });
  expect(rowsOf(SELF)).toEqual(['ses_harbor_release_notes', 'ses_quill_docs']);
  const studio = fold(SELF)!;
  expect(studio.tagName).toBe('BUTTON');
  expect(studio.getAttribute('type')).toBe('button');
  expect(studio.getAttribute('aria-expanded')).toBe('true');
  // Open, no count: the caption reads as before.
  expect(studio.querySelector('.ib-n')).toBeNull();
  // It names the rows it folds, in its own machine's group.
  const controlled = document.getElementById(studio.getAttribute('aria-controls')!);
  expect(controlled?.closest(`[data-agents-machine="${SELF}"]`)).not.toBeNull();
  expect(controlled?.contains(document.querySelector('[data-sidebar-agent="ses_quill_docs"]'))).toBe(true);

  studio.focus();
  act(() => studio.click());
  expect(rowsOf(SELF)).toEqual([]);
  expect(rowsOf(MINI)).toEqual(['ses_fern_api_rate_limits']);
  expect(fold(SELF)!.getAttribute('aria-expanded')).toBe('false');
  expect(fold(SELF)!.querySelector('.ib-n')!.textContent).toBe('2');
  expect(fold(SELF)!.getAttribute('aria-label')).toBe('Agents on Studio, 2');
  expect(fold(MINI)!.getAttribute('aria-expanded')).toBe('true');
  // The press keeps focus on the fold, as on a section heading.
  expectFocusOn(fold(SELF), 'the Studio fold');
  // The caption stays, still the machine's filter.
  expect(caption(SELF)!.textContent).toContain('Studio');
  act(() => caption(SELF)!.click());
  expect(picked).toEqual([SELF]);

  act(() => fold(SELF)!.click());
  expect(rowsOf(SELF)).toEqual(['ses_harbor_release_notes', 'ses_quill_docs']);
  expect(fold(SELF)!.getAttribute('aria-expanded')).toBe('true');
  expect(fold(SELF)!.querySelector('.ib-n')).toBeNull();
});

test.skipIf(!hasDom)('a fold survives a reload through the cookie, by the machine id (a rename keeps it); a machine that appears later starts open', () => {
  setInboxAgents([group(SELF, ['ses_harbor_release_notes']), group(MINI, ['ses_fern_api_rate_limits'])]);
  draw({ machines: two() });
  act(() => fold(MINI)!.click());
  const kept = storage.getItem(AGENTS_FOLDED_MACHINES_COOKIE) ?? '';
  expect(kept.split(',')).toEqual([MINI]);
  expect(kept).not.toContain('Mini');

  // Reloaded, with Mini renamed and a third machine (Laptop) linked since.
  act(() => setInboxAgents([group(SELF, ['ses_harbor_release_notes']), group(MINI, ['ses_fern_api_rate_limits']), group(LAPTOP, ['ses_ledger_close'])]));
  reload({ machines: machinesModel([view(SELF, 'Studio'), view(MINI, 'Mac mini'), view(LAPTOP, 'Laptop')]) });
  expect(fold(MINI)!.getAttribute('aria-expanded')).toBe('false');
  expect(rowsOf(MINI)).toEqual([]);
  expect(fold(LAPTOP)!.getAttribute('aria-expanded')).toBe('true');
  expect(rowsOf(LAPTOP)).toEqual(['ses_ledger_close']);
  expect(rowsOf(SELF)).toEqual(['ses_harbor_release_notes']);

  // Opening it again clears the cookie entirely.
  act(() => fold(MINI)!.click());
  expect(storage.getItem(AGENTS_FOLDED_MACHINES_COOKIE)).toBeNull();
  reload({ machines: two() });
  expect(rowsOf(MINI)).toEqual(['ses_fern_api_rate_limits']);
});

test.skipIf(!hasDom)("one machine's agents: no caption and no fold, the rows flush, even with that machine folded before", () => {
  storage.setItem(AGENTS_FOLDED_MACHINES_COOKIE, SELF);
  setInboxAgents([group(SELF, ['ses_harbor_release_notes', 'ses_quill_docs']), group(MINI, [])]);
  draw({ machines: two() });
  expect(document.querySelector('[data-agents-fold]')).toBeNull();
  expect(caption(SELF)).toBeNull();
  expect(document.querySelector('[data-agents-section]')!.hasAttribute('data-flat')).toBe(true);
  expect(rowsOf(SELF)).toEqual(['ses_harbor_release_notes', 'ses_quill_docs']);
  // No machine linked at all: the same.
  act(() => setInboxAgents([{ agents: [agent('ses_harbor_release_notes')], total: 1, ended_today: 0 }]));
  reload({ machines: machinesModel(null) });
  expect(document.querySelector('[data-agents-fold]')).toBeNull();
  expect(document.querySelectorAll('[data-sidebar-agent]').length).toBe(1);
});

// The owner, 2026-12-13: "I can collapse the computers under my agents. But I can't collapse cloud agents."
test.skipIf(!hasDom)('the Cloud agents group folds as a machine does: its own fold and count, kept by the cookie across a reload, with one computer too', () => {
  const cloud = (id: string): InboxAgent => ({ ...agent(id), host: 'cloud-grok', project: null });
  const cloudRows = () => [...document.querySelectorAll<HTMLElement>('[data-agents-cloud] [data-sidebar-agent]')].map((row) => row.dataset.sidebarAgent);
  setInboxAgents([
    { ...group(SELF, ['ses_harbor_release_notes']), agents: [agent('ses_harbor_release_notes'), cloud('cloud.aaaaaaaaaaaa')] },
    { ...group(MINI, ['ses_fern_api_rate_limits']), agents: [agent('ses_fern_api_rate_limits'), cloud('cloud.bbbbbbbbbbbb')] },
  ]);
  draw({ machines: two() });
  expect(cloudRows()).toEqual(['cloud.aaaaaaaaaaaa', 'cloud.bbbbbbbbbbbb']);
  const cloudFold = fold('cloud')!;
  expect(cloudFold.tagName).toBe('BUTTON');
  expect(cloudFold.getAttribute('aria-expanded')).toBe('true');
  expect(cloudFold.getAttribute('aria-label')).toBe('Cloud agents');
  expect(document.getElementById(cloudFold.getAttribute('aria-controls')!)?.contains(document.querySelector('[data-sidebar-agent="cloud.aaaaaaaaaaaa"]'))).toBe(true);

  cloudFold.focus();
  act(() => cloudFold.click());
  expect(cloudRows()).toEqual([]);
  expect(rowsOf(SELF)).toEqual(['ses_harbor_release_notes']);
  expect(rowsOf(MINI)).toEqual(['ses_fern_api_rate_limits']);
  // Folded, the same summary as a folded machine: the count on the caption and in its name.
  expect(fold('cloud')!.getAttribute('aria-expanded')).toBe('false');
  expect(fold('cloud')!.querySelector('.ib-n')!.textContent).toBe('2');
  expect(fold('cloud')!.getAttribute('aria-label')).toBe('Cloud agents, 2');
  expectFocusOn(fold('cloud'), 'the Cloud agents fold');
  act(() => fold(MINI)!.click());
  expect((storage.getItem(AGENTS_FOLDED_MACHINES_COOKIE) ?? '').split(',')).toEqual(['cloud', MINI]);

  // Reloaded: still folded, the caption still there; with one computer (no machine caption) it keeps its fold.
  reload({ machines: two() });
  expect(cloudRows()).toEqual([]);
  expect(fold('cloud')!.getAttribute('aria-expanded')).toBe('false');
  act(() => setInboxAgents([{ agents: [agent('ses_harbor_release_notes'), cloud('cloud.aaaaaaaaaaaa')], total: 2, ended_today: 0 }]));
  reload({ machines: machinesModel(null) });
  expect(fold(SELF)).toBeNull();
  expect(cloudRows()).toEqual([]);
  act(() => fold('cloud')!.click());
  expect(cloudRows()).toEqual(['cloud.aaaaaaaaaaaa']);
  expect(fold('cloud')!.querySelector('.ib-n')).toBeNull();
  expect(storage.getItem(AGENTS_FOLDED_MACHINES_COOKIE)).toBe(MINI);
});

test.skipIf(!hasDom)('a folded machine stays folded for the agent the list shows, as a closed Agents does', () => {
  storage.setItem(AGENTS_FOLDED_MACHINES_COOKIE, MINI);
  setInboxAgents([group(SELF, ['ses_harbor_release_notes']), group(MINI, ['ses_fern_api_rate_limits'])]);
  draw({ machines: two(), agentFilter: { id: 'ses_fern_api_rate_limits', name: 'fern-api' }, machineId: null });
  expect(rowsOf(MINI)).toEqual([]);
  expect(fold(MINI)!.getAttribute('aria-expanded')).toBe('false');
  expect(caption(MINI)).not.toBeNull();
});

test.skipIf(!hasDom)("the onboarding tour's sidebar folds on its own and never writes the person's folds", () => {
  setInboxAgents([group(SELF, ['ses_harbor_release_notes']), group(MINI, ['ses_fern_api_rate_limits'])]);
  storage.setItem(AGENTS_FOLDED_MACHINES_COOKIE, SELF);
  draw({ machines: two(), rememberSections: false });
  // The person's fold is not read there: every machine starts open.
  expect(rowsOf(SELF)).toEqual(['ses_harbor_release_notes']);
  act(() => fold(MINI)!.click());
  expect(rowsOf(MINI)).toEqual([]);
  expect(storage.getItem(AGENTS_FOLDED_MACHINES_COOKIE)).toBe(SELF);
});
