/**
 * Claude cloud's pairing in Settings → Cloud agents. What regresses: each of its sessions listed as a pairing of its
 * own; a test that lands in the person's real work; no way to make a new pairing or remove it; the pair form offering
 * a second way in beside New message.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_CLOUD_PRESETS, type InboxCloudAgentView } from '@plannotator/core/inbox-cloud';

const hasDom = typeof document !== 'undefined';
const { inboxApi } = (hasDom ? await import('./api') : {}) as typeof import('./api');
const { CloudAgentsSection } = (hasDom ? await import('./cloud/CloudAgents') : {}) as typeof import('./cloud/CloudAgents');

const agent = (fields: Partial<InboxCloudAgentView> & { session: string; name: string }): InboxCloudAgentView => ({
  preset: 'claude-environment',
  project: null,
  created_at: '2026-01-01T00:00:00Z',
  wake: true,
  key_rejected_at: null,
  link: { state: 'connected', last_seen_at: '2026-01-01T00:00:00Z' },
  ...fields,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
const saved = hasDom ? { ...inboxApi } : ({} as typeof inboxApi);

beforeEach(() => {
  if (!hasDom) return;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  Object.assign(inboxApi, saved);
});

const mount = async () => {
  await act(async () => root?.render(<CloudAgentsSection />));
  await act(async () => {});
};

const click = (selector: string) => act(async () => void host!.querySelector<HTMLElement>(selector)!.click());

test.skipIf(!hasDom)('one card for the pairing, with New pairing and Remove alone; a line only when replies cannot wake it', async () => {
  const parent = agent({ session: 'env', name: 'Claude Code (Cloud)', sessions: 2, wakes_through: 'claude -p --cloud', launch: { folder: '', ready: true } });
  const child = agent({ session: 'cse_child', name: 'repo · main', parent: 'env' });
  inboxApi.cloudAgents = async () => ({ agents: [parent, child] });
  await mount();
  expect([...host!.querySelectorAll('[data-cloud-agent]')].map((card) => card.getAttribute('data-cloud-agent'))).toEqual(['env']);
  expect([...host!.querySelectorAll('[data-cloud-agent] button')].map((b) => b.textContent)).toEqual(['Remove', 'New pairing']);
  expect(host!.querySelector('[data-cloud-checks-itself]')).toBeNull();
  act(() => root!.unmount());
  root = createRoot(host!);
  inboxApi.cloudAgents = async () => ({ agents: [{ ...parent, wakes_through: undefined, wake_blocked: 'Claude Code isn’t on this computer' }] });
  await mount();
  expect(host!.querySelector('[data-cloud-checks-itself]')?.textContent).toContain('Claude Code isn’t on this computer');
});

test.skipIf(!hasDom)('the pair form leaves Claude cloud to New message', async () => {
  inboxApi.cloudAgents = async () => ({ agents: [] });
  await mount();
  await click('[data-cloud-pair-start]');
  expect(host!.querySelectorAll('[data-cloud-kind]')).toHaveLength(INBOX_CLOUD_PRESETS.length - 1);
  expect(host!.querySelector('[data-cloud-kind="claude-environment"]')).toBeNull();
});
