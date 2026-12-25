/**
 * The Claude Code cloud sessions kind in Settings. What regresses:
 *
 * - pairing it sending a name or a webhook, when the server reads only the preset;
 * - its setup missing one of the boxes the person pastes into each environment;
 * - a session's child agents crowding the Settings list, when the Agents sidebar already shows them;
 * - a kind that can't start sessions offering New sessions, or the saved folder not being sent;
 * - a kind the Inbox can pair missing from the picker;
 * - the kind picker growing a tile per way to pair one product, whose labels overflowed: Claude Code is one tile, and
 *   its two ways (Cloud sessions, Routine) show only while it is picked, each pairing as its own preset.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_CLOUD_PRESETS, inboxCloudSetup, type InboxCloudAgentView } from '@plannotator/core/inbox-cloud';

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

test.skipIf(!hasDom)('Pair opens on a routine; Cloud sessions asks for no name, sends only its preset, then shows its boxes', async () => {
  let sent: unknown = null;
  const parent = agent({ session: 'env', name: 'Claude Code (Cloud)', sessions: 0 });
  inboxApi.cloudAgents = async () => ({ agents: [] });
  inboxApi.pairCloudAgent = async (fields) => {
    sent = fields;
    return { agents: [parent], agent: parent, setup: inboxCloudSetup('claude-environment', 'pair_x', 'relay.example') };
  };
  await mount();
  await click('[data-cloud-pair-start]');
  expect(host!.querySelector<HTMLInputElement>('[data-cloud-way="claude-routine"] input')!.checked).toBe(true);
  await click('[data-cloud-way="claude-environment"] input');
  expect(host!.querySelector('[data-cloud-name]')).toBeNull();
  await click('[data-cloud-pair-submit]');
  expect(sent).toEqual({ preset: 'claude-environment' });
  const boxes = [...host!.querySelectorAll('[data-cloud-copy-block]')].map((box) => box.getAttribute('data-cloud-copy-block'));
  expect(boxes).toEqual(['variable', 'domains', 'script']);
});

test.skipIf(!hasDom)('the Settings list leaves out child agents and shows the sessions and the wake line on the parent', async () => {
  const parent = agent({ session: 'env', name: 'Claude Code (Cloud)', sessions: 2, wakes_through: 'claude -p --cloud' });
  const child = agent({ session: 'cse_child', name: 'repo · main', parent: 'env' });
  inboxApi.cloudAgents = async () => ({ agents: [parent, child] });
  await mount();
  expect([...host!.querySelectorAll('[data-cloud-agent]')].map((card) => card.getAttribute('data-cloud-agent'))).toEqual(['env']);
  expect(host!.querySelector('[data-cloud-wake-route]')?.textContent).toContain('claude -p --cloud');
  expect(host!.querySelector('[data-cloud-agent="env"] .ib-desc')?.textContent).toBe('2 sessions have called');
  expect(host!.querySelector('[data-cloud-wake-open]')).toBeNull();
  expect(host!.querySelector('[data-cloud-test]')).not.toBeNull();
});

test.skipIf(!hasDom)('Claude Code is one tile whose two ways pair as their own presets; another product shows no ways', async () => {
  const sent: unknown[] = [];
  const routine = agent({ session: 'r', name: 'Nightly fixer', preset: 'claude-routine' });
  inboxApi.cloudAgents = async () => ({ agents: [] });
  inboxApi.pairCloudAgent = async (fields) => {
    sent.push(fields);
    return { agents: [routine], agent: routine, setup: null };
  };
  await mount();
  await click('[data-cloud-pair-start]');
  const tiles = [...host!.querySelectorAll('.ib-cl-kind .ib-cl-kind-n')].map((n) => n.textContent);
  expect(tiles.filter((t) => t!.startsWith('Claude Code'))).toEqual(['Claude Code']);
  expect(tiles).toHaveLength(INBOX_CLOUD_PRESETS.length - 1);
  expect([...host!.querySelectorAll('[data-cloud-way]')].map((w) => w.getAttribute('data-cloud-way'))).toEqual(['claude-routine', 'claude-environment']);
  await click('[data-cloud-way="claude-routine"] input');
  const name = host!.querySelector<HTMLInputElement>('[data-cloud-name]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Nightly fixer');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('[data-cloud-pair-submit]');
  expect(sent).toEqual([{ name: 'Nightly fixer', preset: 'claude-routine' }]);
});

test.skipIf(!hasDom)('picking another product hides the Claude Code ways and pairs as that product', async () => {
  inboxApi.cloudAgents = async () => ({ agents: [] });
  await mount();
  await click('[data-cloud-pair-start]');
  await click('[data-cloud-kind="grok-bot"] input');
  expect(host!.querySelector('[data-cloud-ways]')).toBeNull();
  expect(host!.querySelector('[data-cloud-kind="grok-bot"]')!.hasAttribute('data-on')).toBe(true);
});

test.skipIf(!hasDom)('New sessions: an environment saves its fallback folder; a routine offers none', async () => {
  let sent: unknown = null;
  const parent = agent({ session: 'env', name: 'Claude Code (Cloud)', sessions: 0, wakes_through: 'claude', launch: { folder: '', ready: true } });
  const routine = agent({ session: 'r', name: 'Nightly fixer', preset: 'claude-routine' });
  inboxApi.cloudAgents = async () => ({ agents: [parent, routine] });
  inboxApi.setCloudLaunch = async (session, folder) => {
    sent = { session, folder };
    return { agents: [{ ...parent, launch: { folder, ready: true } }, routine] };
  };
  await mount();
  expect(host!.querySelector('[data-cloud-agent="r"] [data-cloud-launch]')).toBeNull();
  expect(host!.querySelector('[data-cloud-agent="env"] [data-cloud-launch]')!.getAttribute('data-cloud-launch')).toBe('ready');
  await click('[data-cloud-launch-open]');
  await act(async () => {
    const input = host!.querySelector<HTMLInputElement>('[data-cloud-launch-folder]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, ' /work/api ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('[data-cloud-launch-save]');
  await act(async () => {});
  expect(sent).toEqual({ session: 'env', folder: '/work/api' });
  expect(host!.querySelector('[data-cloud-launch]')!.textContent).toContain('/work/api');
});
