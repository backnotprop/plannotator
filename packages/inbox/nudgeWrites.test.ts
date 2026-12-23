/**
 * Nudge on the Inbox list's picks (nudgeWrites.ts, rowPicks.ts, bulkWrites.ts), with Grid off: nothing of Grid's
 * switch is read. What regresses if this fails: Nudge offered for threads it should skip (an agent at work or gone, a
 * thread waiting on the person, one with no message to reply to); more than one write per thread; words other than
 * the approved sentence; the mark missing `from: "list"`; a linked computer's thread not forwarded, or a held one not
 * counted; Undo taking back anything but this press's nudges (a reply taken back, a held one cancelled).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { InboxAgentsGroup, InboxListRow } from '@plannotator/core/inbox-types';
import { gridNudgeKey } from '../shared/inbox/grid-nudge-key';
import { setInboxAgents } from './agentsList';
import { machinesModel } from './machines';
import { bulkTargets, type PickRules } from './rowPicks';
import { bulkWrites, type BulkHost } from './bulkWrites';
import { listNudgeRule } from './nudgeWrites';

const NOW = Date.now();
const MIN = 60_000;
const ago = (minutes: number) => new Date(NOW - minutes * MIN).toISOString();
const STUDIO = 'ibx_01JDSTVD10000000000000000S';
const LAPTOP = 'ibx_01JD1APT0P0000000000000002';
const machines = machinesModel([
  { id: STUDIO, name: 'Studio', self: true, state: 'online' },
  { id: LAPTOP, name: 'Laptop', self: false, state: 'offline' },
] as never);
const agent = (session: string, state: 'idle' | 'working' | 'ended', live = state !== 'ended') =>
  ({ id: session, session, host: 'claude-code', label: session, project: null, state, waiting: 0, live, started_at: ago(400), last_seen_at: ago(1) }) as never;
const groups: InboxAgentsGroup[] = [
  { machine: STUDIO, total: 3, ended_today: 0, agents: [agent('ses_harbor', 'idle'), agent('ses_fern', 'working'), agent('ses_quill', 'idle')] },
  { machine: LAPTOP, total: 1, ended_today: 0, agents: [agent('ses_ledger', 'idle')] },
];
const nudgeOf = (to: string, session: string, quietFrom = ago(120)) => ({ to, seq: 12, agent: { host: 'claude-code', session }, taken: 0, last: null, quiet_from: quietFrom });
const row = (id: string, name: string, over: Partial<InboxListRow>) =>
  ({ thread_id: id, thread_name: name, subject: null, created_at: ago(500), last_agent_at: ago(120), resolved_at: null, section: 'sent', waiting_since: null, questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null }, machine: STUDIO, ...over }) as InboxListRow;
const rows = [
  row('msg_retry', 'Retry queue', { grid_nudge: nudgeOf('msg_retry_9', 'ses_harbor') }),
  row('msg_auth', 'Auth tokens', { grid_nudge: nudgeOf('msg_auth_4', 'ses_fern') }),
  row('msg_docs', 'Docs search', { grid_nudge: nudgeOf('msg_docs_2', 'ses_quill'), waiting_since: ago(5) }),
  row('msg_ledger', 'Ledger export', { machine: LAPTOP, last_agent_at: ago(200), grid_nudge: nudgeOf('msg_ledger_7', 'ses_ledger', ago(200)) }),
  row('msg_plain', 'Plain thread', {}),
  row('msg_done', 'Receipts', { resolved_at: ago(30), grid_nudge: nudgeOf('msg_done_3', 'ses_quill') }),
  row('msg_just', 'Search index', { grid_nudge: nudgeOf('msg_just_1', 'ses_quill', new Date(NOW - 20_000).toISOString()) }),
];

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setInboxAgents([]);
});

/**
 * Every request the window makes; a reply to the Laptop's thread is held in the outbox (the Laptop is away). `replayed`:
 * this Inbox's reply route answers a press already written (another window, Grid). `delivered`: the held one went to
 * the Laptop before Undo (its cancel refused; the outbox entry answers the reply it wrote there). `refused`: the held
 * one reached the Laptop before Undo and the Laptop refused it (its cancel refused too; nothing was written there).
 */
function serve(how: { replayed?: boolean; noReply?: boolean; delivered?: boolean; refused?: boolean } = {}) {
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    posts.push({ url, body });
    const outbox = (key: unknown, state: string, answer: unknown) => ({ key, machine: LAPTOP, route: 'messages/msg_ledger_7/reply', state, queued_at: new Date(NOW).toISOString(), settled_at: null, status: null, answer, notice: null, dismissed: false });
    if (url.startsWith(`/api/inbox/m/${LAPTOP}/`) && url.endsWith('/reply')) {
      return Response.json({ outbox: outbox(body.idempotency_key, 'queued', null), machine: { id: LAPTOP, name: 'Laptop', self: false, state: 'offline' } }, { status: 202 });
    }
    if (url.endsWith('/reply')) return Response.json({ message_id: 'msg_retry_9', questions: [], reply: how.noReply ? null : { id: how.replayed ? 'msg_nudge_old' : 'msg_nudge_1' }, replayed: !!how.replayed });
    if (how.delivered && url.endsWith('/cancel')) return Response.json({ error: 'It already went to Laptop, so it can’t be cancelled here.', code: 'outbox_already_sent' }, { status: 409 });
    if (how.delivered && url.startsWith('/api/inbox/outbox/')) return Response.json({ entry: outbox(decodeURIComponent(url.split('/').at(-1)!), 'delivered', { reply: { id: 'msg_far_5' }, replayed: false }) });
    if (how.refused && url.endsWith('/cancel')) return Response.json({ error: 'It already went to Laptop, so it can’t be cancelled here.', code: 'outbox_already_sent' }, { status: 409 });
    if (how.refused && url.startsWith('/api/inbox/outbox/')) {
      return Response.json({ entry: outbox(decodeURIComponent(url.split('/').at(-1)!), 'refused', { error: 'The work moved on after this nudge was pressed, so it was not sent.', code: 'thread_moved_on' }) });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  return posts;
}

function host() {
  const toasts: { lead: string; detail?: string; onUndo?: () => void }[] = [];
  const said: string[] = [];
  const written: string[][] = [];
  const bulk = bulkWrites({
    afterWrite: async (ids?: readonly string[]) => void written.push([...(ids ?? [])]),
    showToast: (toast: { lead: string; detail?: string; onUndo?: () => void }) => void toasts.push(toast),
    dismissToast: () => {},
    say: (text: string) => void said.push(text),
  } as unknown as BulkHost);
  return { bulk, toasts, said, written };
}

const rules = (): PickRules => {
  const nudge = listNudgeRule(machines, undefined, NOW);
  return { drawn: () => 'sent', snoozes: () => true, starred: () => null, prioritizes: () => true, nudge };
};
const flush = () => new Promise((done) => setTimeout(done, 10));

describe('Nudge on the list’s picks', () => {
  test('takes only threads with an agent to wake, a message to reply to and nothing waiting on the person, not archived, quiet a minute', () => {
    setInboxAgents(groups);
    expect(bulkTargets(rows, 'nudge', rules()).map((r) => r.thread_id)).toEqual(['msg_retry', 'msg_ledger']);
    // No agents known (an Inbox whose agents were not read): nothing to wake, nothing offered.
    setInboxAgents(null);
    expect(bulkTargets(rows, 'nudge', rules())).toEqual([]);
  });

  test('one write per thread, the approved words, marked from the list; a linked thread forwarded and held; one toast', async () => {
    setInboxAgents(groups);
    const posts = serve();
    const { bulk, toasts } = host();
    const rule = rules().nudge!;
    const items = bulkTargets(rows, 'nudge', rules()).flatMap((r) => rule(r) ?? []);
    await bulk.nudge(items);
    const replies = posts.filter((p) => p.url.endsWith('/reply'));
    expect(replies.map((p) => p.url)).toEqual(['/api/inbox/messages/msg_retry_9/reply', `/api/inbox/m/${LAPTOP}/messages/msg_ledger_7/reply`]);
    expect(replies[0]!.body).toMatchObject({
      words: 'Retry queue has been quiet for 2 h. Please finish it, or tell me in a few words why it stopped.',
      seen_through_seq: 12,
      nudge: { quiet_from: ago(120), from: 'list' },
      idempotency_key: gridNudgeKey({ thread: 'msg_retry', quietFrom: NOW - 120 * MIN, turn: 0, taken: 0 }),
    });
    expect(replies[1]!.body.words).toBe('Ledger export has been quiet for 3 h 20 min. Please finish it, or tell me in a few words why it stopped.');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ lead: 'Nudged 2 threads', detail: '1 when Laptop is back' });
  });

  test('Undo takes back the nudge written and cancels the one still held, nothing else', async () => {
    setInboxAgents(groups);
    const posts = serve();
    const { bulk, toasts, said } = host();
    const rule = rules().nudge!;
    const undone: string[][] = [];
    await bulk.nudge(
      rows.flatMap((r) => rule(r) ?? []),
      (threads) => undone.push(threads),
    );
    const before = posts.length;
    toasts[0]!.onUndo!();
    await flush();
    const key = gridNudgeKey({ thread: 'msg_ledger', quietFrom: NOW - 200 * MIN, turn: 1, taken: 0 });
    expect(posts.slice(before).map((p) => p.url).sort()).toEqual(['/api/inbox/messages/msg_nudge_1/take-back', `/api/inbox/outbox/${encodeURIComponent(key)}/cancel`].sort());
    expect(undone).toEqual([['msg_retry', 'msg_ledger']]);
    expect(said).toEqual(['Moved back.']);
  });

  const undoWith = async (how: Parameters<typeof serve>[0]) => {
    setInboxAgents(groups);
    const posts = serve(how);
    const { bulk, toasts, said } = host();
    const rule = rules().nudge!;
    const undone: string[][] = [];
    await bulk.nudge(rows.flatMap((r) => rule(r) ?? []), (threads) => undone.push(threads));
    const before = posts.length;
    toasts[0]!.onUndo!();
    await flush();
    return { urls: posts.slice(before).map((p) => p.url), undone, said, toasts };
  };

  test('Undo of a replay (another window or Grid sent that press) takes back the one nudge the route answers', async () => {
    const { urls, undone, said } = await undoWith({ replayed: true });
    expect(urls).toContain('/api/inbox/messages/msg_nudge_old/take-back');
    expect(undone[0]).toContain('msg_retry');
    expect(said).toEqual(['Moved back.']);
  });

  test('Undo with nothing known to take back does not say "Moved back.", and the thread keeps its "Nudged"', async () => {
    const { urls, undone, said, toasts } = await undoWith({ noReply: true });
    expect(urls.some((u) => u.includes('/take-back'))).toBe(false);
    expect(undone[0]).not.toContain('msg_retry');
    expect(said).toEqual([]);
    expect(toasts.at(-1)!.lead).toBe('Some threads did not move back.');
  });

  test('Undo of a held nudge delivered meanwhile takes back the reply it wrote on that computer', async () => {
    const { urls, undone, said } = await undoWith({ delivered: true });
    expect(urls).toContain(`/api/inbox/m/${LAPTOP}/messages/msg_far_5/take-back`);
    expect(undone).toEqual([['msg_retry', 'msg_ledger']]);
    expect(said).toEqual(['Moved back.']);
  });

  test('Undo of a held nudge the far computer refused meanwhile: nothing landed, so it counts as undone and nothing says it went', async () => {
    const { urls, undone, said, toasts } = await undoWith({ refused: true });
    expect(urls.filter((u) => u.includes('/take-back'))).toEqual(['/api/inbox/messages/msg_nudge_1/take-back']);
    expect(undone).toEqual([['msg_retry', 'msg_ledger']]);
    expect(said).toEqual(['Moved back.']);
    expect(toasts.slice(1).map((t) => `${t.lead} ${t.detail ?? ''}`).join(' ')).not.toContain('already went');
  });
});
