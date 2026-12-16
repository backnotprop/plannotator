/** A tell or stop must reach each selected thread's owner, including rows beyond the sidebar. No extra
 * drafts or picks, no stopping a previous launch, and no success for an offline or refused write. */
import { afterEach, expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxAgentsNow, setInboxAgents } from './agentsList';
import { groupReceipts, groupSummary, groupWrites } from './groupWrites';
import { machinesModel } from './machines';
import { resetMachineRoutes } from './inboxUrl';
import { threadOfMessage } from './forwardThread';

const studio = 'ibx_01JDSTVD10000000000000000S';
const laptop = 'ibx_01JD1APT0P0000000000000002';
const computers = (here: string, there: string) => machinesModel([
  { id: here, name: 'Here', self: true, state: 'online' },
  { id: there, name: 'There', self: false, state: 'online' },
] as never);
const row = (id: string, machine: string, extra: Partial<InboxListRow> = {}) => ({
  thread_id: id, machine, resolved_at: null,
  grid_nudge: { to: id + '_2', seq: 123, agent: { host: 'codex', session: 'ses_' + id }, last: null, taken: 0 },
  ...extra,
}) as InboxListRow;
const realFetch = globalThis.fetch;
const agents = inboxAgentsNow();
const threads = new Map(threadOfMessage);
afterEach(() => {
  globalThis.fetch = realFetch;
  setInboxAgents(agents);
  resetMachineRoutes();
  threadOfMessage.clear();
  for (const [id, thread] of threads) threadOfMessage.set(id, thread);
});
function serve(answer: (url: string) => Response) {
  const requests: { url: string; body: Record<string, unknown>; thread: string | null }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, body: JSON.parse(String(init?.body ?? '{}')), thread: new Headers(init?.headers).get('X-Plannotator-Thread') });
    return answer(url);
  }) as typeof fetch;
  return requests;
}

for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
  test(`Tell from ${here} routes each reply, including a handoff without a list target`, async () => {
    const machines = computers(here, there);
    const requests = serve((url) => {
      if (url.endsWith('/threads/msg_wait')) return Response.json({ cursor: 71, thread: { messages: [
        { id: 'msg_wait', author: { kind: 'agent', session: 'first' } },
        { id: 'msg_owner', author: { kind: 'person' }, handoff: {}, to: { session: 'second' } },
        { id: 'msg_old', author: { kind: 'agent', session: 'first' } },
      ] } });
      if (url.endsWith('/msg_changed_2/reply')) return Response.json({ code: 'thread_moved_on', error: 'Thread moved on.' }, { status: 409 });
      return Response.json({ reply: { id: 'msg_new' } });
    });
    const rows = [
      row('msg_local', here, { run: 'working', answered_not_sent: true }),
      row('msg_far', there), row('msg_wait', there, { grid_nudge: undefined }),
      row('msg_old', here, { resolved_at: '2026-01-02' }), row('msg_ended', there, { session_ended: true }),
      row('msg_changed', here),
    ];
    const results = await groupWrites('tell', rows, machines, 'Use the new URL.');
    expect(results.map((r) => r.state)).toEqual(['sent', 'sent', 'sent', 'skipped', 'skipped', 'failed']);
    const posts = requests.filter((r) => r.url.endsWith('/reply'));
    expect(posts.map((r) => r.url).sort()).toEqual([
      '/api/inbox/messages/msg_local_2/reply', '/api/inbox/messages/msg_changed_2/reply',
      `/api/inbox/m/${there}/messages/msg_far_2/reply`, `/api/inbox/m/${there}/messages/msg_owner/reply`,
    ].sort());
    expect(new Set(posts.map((r) => r.body.idempotency_key)).size).toBe(4);
    for (const { url, body } of posts) {
      expect(body).toMatchObject({ words: 'Use the new URL.', author_only: true, questions: [], seen_through_seq: url.includes('/msg_owner/') ? 71 : 123 });
      for (const field of ['skip', 'clear_draft', 'actions', 'annotation_ids', 'nudge']) expect(body).not.toHaveProperty(field);
    }
    expect(posts.find((r) => r.url.includes('/msg_owner/'))?.thread).toBe('msg_wait');
  });

  test(`Stop from ${here} reaches the matching launches and excludes unsupported sessions`, async () => {
    const launch = (id: string, extra: Record<string, unknown> = {}) => ({
      id, session: 'ses_' + id, state: 'working',
      launch: { id: 'lch_' + id, thread_id: id, started: true, run: 'working', ...extra },
    });
    setInboxAgents([
      { machine: here, agents: [launch('one'), launch('t3', { t3: true }), launch('waiting', { run: 'waiting_answer' })] },
      { machine: there, agents: [], past_cap: [launch('two')] },
    ]);
    const requests = serve((url) => url.endsWith('/threads/switched')
      ? Response.json({ run: null, thread: { messages: [
          { id: 'root', launch: { id: 'old', session_ref: 'old' } },
          { id: 'next', launch: { id: 'latest', session_ref: 'new' } },
        ] } })
      : Response.json({ run: { state: 'stopped' } }));
    const results = await groupWrites('stop', [
      row('one', here), row('two', there), row('switched', there, { run: null }),
      row('t3', here), row('waiting', here), row('ordinary', there),
    ], computers(here, there));
    expect(results.map((r) => r.state)).toEqual(['stopped', 'stopped', 'stopped', 'skipped', 'skipped', 'skipped']);
    expect(requests.map((r) => r.url).sort()).toEqual([
      '/api/inbox/launch/lch_one/stop', `/api/inbox/m/${there}/launch/lch_two/stop`,
      `/api/inbox/m/${there}/threads/switched`, `/api/inbox/m/${there}/launch/latest/stop`,
    ].sort());
  });
}

test('A held reply is counted separately from an offline read and the receipt updates only its own thread', async () => {
  const machines = computers(studio, laptop);
  const queued = { key: 'k1', machine: laptop, route: 'messages/msg_remote_2/reply', state: 'queued' };
  serve((url) => url.endsWith('/reply')
    ? Response.json({ outbox: queued, machine: machines.linked[0] }, { status: 202 })
    : Response.json({ code: 'machine_offline', error: 'There is asleep.' }, { status: 503 }));
  const results = await groupWrites('tell', [row('msg_remote', laptop), row('msg_no_target', laptop, { grid_nudge: undefined })], machines, 'Wait.');
  expect(results.map((r) => r.state)).toEqual(['held', 'offline']);
  const delivered = { ...results[0]!.receipt!, state: 'delivered' as const };
  const now = groupReceipts('tell', results, new Map([[delivered.key, delivered]]), machines);
  expect(now.map((r) => r.state)).toEqual(['sent', 'offline']);
  expect(groupSummary(now)).toContain('1 sent');
  expect(groupSummary(now)).toContain('1 offline');
});

test('Every selected thread gets one reply when a group spans many batches', async () => {
  const rows = Array.from({ length: 31 }, (_, i) => row(`msg_worker_${i}`, studio));
  const requests = serve(() => Response.json({ reply: { id: 'new' } }));
  const results = await groupWrites('tell', rows, computers(studio, laptop), 'Report changes.');
  expect(requests.length).toBe(rows.length);
  expect(new Set(requests.map((r) => r.url)).size).toBe(rows.length);
  expect(results.filter((r) => r.state === 'sent')).toHaveLength(rows.length);
});
