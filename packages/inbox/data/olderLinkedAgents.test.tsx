/**
 * What this catches: a linked machine asked for its sessions at every list read again (a poll moves `last_seen_at`),
 * or not asked when they moved there, or a failed read never made again.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { InboxAgent, InboxAgentsGroup } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { useOlderLinkedAgents } = (hasDom ? await import('./olderLinkedAgents') : {}) as typeof import('./olderLinkedAgents');

const SELF = 'ibx_01K0000000000000000000000S';
const MAC = 'ibx_01K0000000000000000000000M';

test.skipIf(!hasDom)("a linked machine is asked when its sessions moved, not at every agent's poll", async () => {
  const realFetch = globalThis.fetch;
  let asks = 0;
  let fails = false;
  globalThis.fetch = (async () => {
    asks += 1;
    if (fails) throw new TypeError('offline');
    return Response.json({ projects: [{ project: { id: 'prj', name: 'Harbor' }, sessions: [{ session: 'mine', host: 'pi', busy: false, started_at: null, last_seen_at: null }] }] });
  }) as unknown as typeof fetch;
  let shown: string[] = [];
  const Probe = ({ groups }: { groups: InboxAgentsGroup[] }) => {
    const extra = useOlderLinkedAgents(groups, groups.map((group) => ({ ...group, agents: [] })), SELF);
    shown = (extra?.get(MAC) ?? []).map((agent) => agent.session);
    return null;
  };
  let polls = 0;
  const groups = (rev: number): InboxAgentsGroup[] => [{
    machine: MAC, total: 50, ended_today: 0, sessions_rev: rev,
    agents: Array.from({ length: 40 }, (_, i) => ({ id: `w${i}`, session: `w${i}`, last_seen_at: new Date(++polls * 1000).toISOString() }) as InboxAgent),
  }];
  const root = createRoot(document.createElement('div'));
  const read = (rev: number) => act(async () => {
    root.render(<Probe groups={groups(rev)} />);
    await new Promise((done) => setTimeout(done, 5));
  });
  try {
    for (let i = 0; i < 5; i++) await read(1);
    expect([asks, shown]).toEqual([1, ['mine']]);
    await read(2);
    expect(asks).toBe(2);
    fails = true;
    await read(3);
    expect([asks, shown]).toEqual([3, []]);
    fails = false;
    await read(3);
    expect([asks, shown]).toEqual([4, ['mine']]);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
  }
});
