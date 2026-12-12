/**
 * New card's one attempt (F1-F3 of the retry-safety review), over a stateful
 * scripted Inbox: a lost create or send answer is replayed under its key, so a
 * retry makes one card and one thread, never a second; a confirmed send is
 * final even when the form's destination changed since, and the answer names
 * the agent the card was actually sent to. Priority is part of the create, so
 * a card made with one writes no second history line; only a change after a
 * lost answer is reconciled, on that same card.
 */
import { afterEach, expect, test } from 'bun:test';
import type { InboxAuthor, InboxCardWire } from '@plannotator/core/inbox-types';
import type { NewCardInput } from './NewCardDialog';
import { NewCardAttempt } from './newCardAttempt';

const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: 'Claude Code' };
const CODEX: InboxAuthor = { kind: 'agent', host: 'codex', session: 'ses_codex', name: 'Codex' };
const NEW = '2026-12-01T12:00:00.000Z';

type Call = { method: string; path: string; body: Record<string, unknown> | null };
type ThreadStart = { id: string; project: string; key: string; to: { host: string; session: string } };

/** A stateful Inbox: cards, thread starts, and every write, so a replay meets what the first call made. */
function fakeInbox(opts: {
  /** The create answer is lost after the card is made, on these call numbers. */
  loseCreate?: (call: number) => boolean;
  /** The send's answer is lost after the card is sent, on these call numbers. */
  loseSend?: (call: number) => boolean;
} = {}) {
  const cards: InboxCardWire[] = [];
  const threads: ThreadStart[] = [];
  const calls: Call[] = [];
  const drops: string[] = [];
  const priorityOps: (string | null)[] = [];
  let creates = 0;
  let sends = 0;
  const original = globalThis.fetch;

  const cardOf = (id: string) => cards.find((c) => c.id === id)!;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:1');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ method, path: url.pathname, body });

    if (url.pathname === '/api/inbox/messages' && method === 'POST') {
      const key = String(body?.idempotency_key ?? '');
      const known = threads.find((t) => t.key === key);
      if (known) return json({ thread_id: known.id, message: { id: known.id }, replayed: true });
      const id = `msg_${threads.length + 1}`;
      const session = String((body?.to as { session?: string } | undefined)?.session ?? 'ses_claude');
      threads.push({ id, project: session === 'ses_new' ? 'prj_new' : 'prj_1', key, to: body!.to as ThreadStart['to'] });
      return json({ thread_id: id, message: { id }, replayed: false });
    }

    if (url.pathname === '/api/inbox/cards' && method === 'GET') return json({ serverSession: 's', cursor: 1, cards, dropped_unseen: 0, seen_seq: null });

    if (url.pathname === '/api/inbox/cards' && method === 'POST') {
      const payload = body ?? {};
      creates += 1;
      const key = String(body?.idempotency_key ?? '');
      const known = cards.find((c) => c.idempotency_key === key);
      if (known) return json({ card: known, replayed: true });
      const thread = typeof body?.thread_id === 'string' ? threads.find((t) => t.id === body.thread_id) ?? null : null;
      const agent: InboxAuthor = thread ? (thread.to.session === 'ses_new' ? CODEX : CLAUDE) : CLAUDE;
      const made: InboxCardWire = {
        id: `crd_${cards.length + 1}`,
        project_id: thread ? thread.project : String(body?.project ?? 'prj_1'),
        title: String(body?.title),
        column: thread ? 'todo' : 'backlog',
        you: null,
        said: null,
        threads: thread ? [thread.id] : [],
        prs: [],
        refs: [],
        agent: thread ? agent : null,
        created_at: NEW,
        created_by: { kind: 'person' },
        moved_at: NEW,
        heard_at: NEW,
        heard_by: { kind: 'person' },
        dropped: null,
        aside_from: null,
        moved_by: { kind: 'person' },
        idempotency_key: key,
        notes: (payload.notes as string | null) ?? null,
        sent: thread ? { at: NEW, to: agent, thread_id: thread.id } : null,
        ...(payload.priority === undefined ? {} : { priority: payload.priority as InboxCardWire['priority'] }),
        priority_at: payload.priority === undefined ? null : NEW,
      } as InboxCardWire;
      cards.push(made);
      if (opts.loseCreate?.(creates)) throw new TypeError('Failed to fetch');
      return json({ card: made, replayed: false });
    }

    const one = /^\/api\/inbox\/cards\/([^/]+)$/.exec(url.pathname);
    if (one && method === 'GET') return json({ card: cardOf(one[1]!), history: [] });
    if (one && method === 'POST') {
      const payload = body ?? {};
      const at = cards.findIndex((c) => c.id === one[1]);
      let card = cards[at]!;
      const op = payload.op;
      if (op === 'priority') {
        priorityOps.push((payload.priority as string | null) ?? null);
        card = { ...card, priority: (payload.priority as InboxCardWire['priority']) ?? null, priority_at: NEW };
      } else if (op === 'edit') {
        card = { ...card, title: String(payload.title ?? card.title), notes: (payload.notes as string | null) ?? null };
      } else if (op === 'send') {
        sends += 1;
        const thread = String(payload.thread_id);
        const agent = threads.find((t) => t.id === thread)?.to.session === 'ses_codex' ? CODEX : CLAUDE;
        card = { ...card, column: 'todo', threads: [...new Set([...card.threads, thread])], sent: { at: NEW, to: agent, thread_id: thread } };
        cards[at] = card;
        if (opts.loseSend?.(sends)) throw new TypeError('Failed to fetch');
        return json({ card });
      } else if (op === 'drop') {
        drops.push(one[1]!);
        card = { ...card, column: 'dropped', aside_from: card.column, dropped: { at: NEW, by: { kind: 'person' }, reason: (payload.reason as string | null) ?? null, seen_at: null } };
      } else if (op === 'move') {
        card = { ...card, column: payload.column as InboxCardWire['column'] };
      }
      cards[at] = card;
      return json({ card });
    }

    return json({ error: 'not scripted' }, 404);
  }) as typeof fetch;

  return {
    cards,
    threads,
    calls,
    drops,
    priorityOps,
    get sends() {
      return sends;
    },
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

const restorers: (() => void)[] = [];
afterEach(() => {
  for (const restore of restorers.splice(0)) restore();
});

function scripted(opts: Parameters<typeof fakeInbox>[0] = {}) {
  const world = fakeInbox(opts);
  restorers.push(world.restore);
  return world;
}

/** A live session in a folder; `projectId` null: a folder the Inbox has not seen (its thread makes the project). */
function target(projectId: string | null, session = 'ses_claude', host = 'claude-code'): NonNullable<NewCardInput['to']> {
  return { session, host, started_at: NEW, last_seen_at: NEW, busy: false, idle_since: NEW, last_thread: null, project: { id: projectId, name: projectId ? 'web' : 'fresh', root: '/Users/ada/src/web' } };
}

function input(over: Partial<NewCardInput> = {}): NewCardInput {
  return { title: 'Retry card', notes: null, refs: [], mode: 'backlog', project: 'prj_1', to: null, initiative: null, priority: null, ...over };
}

const createCalls = (calls: Call[]) => calls.filter((c) => c.path === '/api/inbox/cards' && c.method === 'POST');

test('F1: a new-folder send whose create answer was lost keeps one card and one thread after the form gains the project id', async () => {
  const world = scripted({ loseCreate: (n) => n === 1 });
  const attempt = new NewCardAttempt();
  const first = attempt.finish(input({ mode: 'send', to: target(null, 'ses_new', 'codex'), priority: 'high' }));
  await expect(first).rejects.toThrow('Failed to fetch');
  // The session list caught up: the same session now names the project its thread made.
  const card = await attempt.finish(input({ mode: 'send', to: target('prj_new', 'ses_new', 'codex'), priority: 'high' }));

  expect(world.cards).toHaveLength(1);
  expect(card.id).toBe(world.cards[0]!.id);
  expect(world.threads).toHaveLength(1);
  expect(createCalls(world.calls)).toHaveLength(2);
  expect(createCalls(world.calls)[1]!.body).toEqual(createCalls(world.calls)[0]!.body);
  expect(createCalls(world.calls)[0]!.body).toMatchObject({ thread_id: 'msg_1', priority: 'high' });
  expect(world.drops).toEqual([]);
  expect(card.sent).toMatchObject({ thread_id: 'msg_1' });
  expect(card.sent!.to).toMatchObject({ kind: 'agent', session: 'ses_codex' });
  expect(attempt.destination).toBe('Codex');
  expect(world.priorityOps).toEqual([]);
});

test('F2: after a confirmed send, another destination in the form drops nothing, sends nothing more, and the answer names the agent that got it', async () => {
  const world = scripted();
  const attempt = new NewCardAttempt();
  const sent = await attempt.finish(input({ mode: 'send', to: target('prj_1'), priority: 'high' }));
  expect(sent.sent).toMatchObject({ thread_id: 'msg_1', to: { session: 'ses_claude' } });
  expect(world.threads).toHaveLength(1);
  expect(world.sends).toBe(1);

  // The person switches To before pressing Add again: nothing moves, resends or recreates; only priority is reconciled.
  const again = await attempt.finish(input({ mode: 'send', to: target('prj_1', 'ses_codex', 'codex'), priority: 'low' }));
  expect(again.id).toBe(sent.id);
  expect(world.cards).toHaveLength(1);
  expect(world.cards[0]!.sent).toMatchObject({ thread_id: 'msg_1', to: { session: 'ses_claude' } });
  expect(world.threads).toHaveLength(1);
  expect(world.sends).toBe(1);
  expect(world.drops).toEqual([]);
  expect(world.priorityOps).toEqual(['low']);
  expect(attempt.destination).toBe('Claude Code');
});

test('F2: a send whose answer was lost is not sent to the newly picked agent on retry', async () => {
  const world = scripted({ loseSend: (n) => n === 1 });
  const attempt = new NewCardAttempt();
  await expect(attempt.finish(input({ mode: 'send', to: target('prj_1') }))).rejects.toThrow('Failed to fetch');
  // The server sent it to Claude Code; the window never heard. The form now says Codex.
  const again = await attempt.finish(input({ mode: 'send', to: target('prj_1', 'ses_codex', 'codex') }));
  expect(world.cards).toHaveLength(1);
  expect(world.threads).toHaveLength(1);
  expect(world.sends).toBe(1);
  expect(again.sent).toMatchObject({ to: { session: 'ses_claude' } });
  expect(attempt.destination).toBe('Claude Code');
});

test('F3: two finishes run one after the other: one card, one create, the later fields applied to that card', async () => {
  const world = scripted();
  const attempt = new NewCardAttempt();
  const [a, b] = await Promise.all([attempt.finish(input({ title: 'First words' })), attempt.finish(input({ title: 'Second words' }))]);
  expect(a.id).toBe(b.id);
  expect(world.cards).toHaveLength(1);
  expect(createCalls(world.calls)).toHaveLength(1);
  expect(world.cards[0]!.title).toBe('Second words');
  expect(a.title).toBe('First words');
  expect(b.title).toBe('Second words');
});

test('F4: the create carries the priority, and a card made with one writes no second priority entry', async () => {
  const world = scripted();
  const attempt = new NewCardAttempt();
  const card = await attempt.finish(input({ priority: 'urgent' }));
  expect(createCalls(world.calls)[0]!.body).toMatchObject({ priority: 'urgent' });
  expect(card.priority).toBe('urgent');
  expect(world.priorityOps).toEqual([]);
  expect(world.cards).toHaveLength(1);
});
