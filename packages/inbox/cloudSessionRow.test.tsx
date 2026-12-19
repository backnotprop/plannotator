/**
 * A cloud session's list row (RowSlot.tsx). What regresses: the row showing the session's whole
 * `repo · branch` label (or its environment's project), which overflowed the row, instead of its branch with the
 * repository as a chip after it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { RowSlot } = (hasDom ? await import('./components/RowSlot') : {}) as typeof import('./components/RowSlot');
const { setInboxAgents } = await import('./agentsList');

const PROJECT = { id: 'prj_env', name: 'Claude Code (Cloud)' };
const session = (id: string, label: string, cloud: InboxAgent['cloud_session']): InboxAgent => ({
  id,
  session: id,
  host: 'cloud-claude-session',
  label,
  cloud_session: cloud,
  project: PROJECT,
  state: 'idle',
  waiting: 0,
  live: true,
  started_at: '2026-12-03T09:00:00.000Z',
  last_seen_at: '2026-12-03T09:00:00.000Z',
});
const row = (id: string) => ({ thread_id: `thr_${id}`, subject: 'Login fix', project: PROJECT, author: { kind: 'agent', host: 'cloud-claude-session', session: id, name: null } }) as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  if (!hasDom) return;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  setInboxAgents(null);
});

test.skipIf(!hasDom)("a cloud session's row reads its branch with its repository as a chip; one with no repository reads its own name, no chip", async () => {
  const environment = { id: 'cloud.eeeeeeeeeeee', name: 'Claude Code (Cloud)' };
  setInboxAgents([
    {
      agents: [
        session('cloud.000000000001', 'acme/api · fix-login', { environment, repo: 'acme/api', branch: 'fix-login' }),
        session('cloud.000000000002', 'Trip planning notes', { environment }),
      ],
      total: 2,
      ended_today: 0,
    },
  ]);
  const draw = async (id: string) => {
    await act(async () => root!.render(<RowSlot row={row(id)} session={id} project={PROJECT.name} tip={false} />));
    await act(async () => {});
    return host!.querySelector<HTMLElement>('[data-cloud-slot]');
  };
  const withRepo = await draw('cloud.000000000001');
  expect(withRepo?.querySelector('.ib-cloudslot-n')?.textContent).toBe('fix-login');
  expect(withRepo?.querySelector('.ib-cloudslot-chip')?.textContent).toBe('acme/api');
  const noRepo = await draw('cloud.000000000002');
  expect(noRepo?.querySelector('.ib-cloudslot-n')?.textContent).toBe('Trip planning notes');
  expect(noRepo?.querySelector('.ib-cloudslot-chip')).toBeNull();
});
