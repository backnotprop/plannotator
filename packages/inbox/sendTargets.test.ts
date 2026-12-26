/**
 * The replies one Send makes (approval "inbox-explicit-skip", 2026-10-21):
 * ONE per agent session, carrying every pick waiting on that session's
 * messages, and skipping only the questions the person chose ("Skip them").
 * The owner's thread: one session, 8 messages, 11 questions; one answered.
 */
import { describe, expect, test } from 'bun:test';
import { inboxAskingMessage, type InboxMessageWire, type InboxThread } from '@plannotator/core/inbox-types';
import { replyKeysToRenew, routeReplyContents, sendTargetAnswerIds, sendTargetsOf, wordsMessage, type SentContents } from './sendTargets';
import { askingSessionOf } from './thread/helpers';

type State = 'open' | 'picked' | 'sent';
const message = (id: string, session: string | null, states: State[]): InboxMessageWire =>
  ({
    id,
    thread_id: 'msg_1',
    author: { kind: 'agent', host: 'claude-code', session, name: 'Claude Code' },
    body: '',
    created_at: '2026-10-21T15:56:00.000Z',
    questions: states.map((state, i) => ({ key: `q-${id}-${i}`, state, revision: state === 'picked' ? 1 : 0 })),
  }) as unknown as InboxMessageWire;
const thread = (messages: InboxMessageWire[]) => ({ thread_id: 'msg_1', messages }) as unknown as InboxThread;

describe('sendTargetsOf', () => {
  test('answers alone go only to the earlier agent who asked', () => {
    const asker = message('msg_1', 'ses_a', ['picked']);
    const t = thread([asker, message('msg_2', 'ses_b', [])]);
    const routed = routeReplyContents(t, sendTargetsOf(t), [], false);
    expect(routed.targets).toEqual([{ message: asker, questions: [{ key: 'q-msg_1-0', revision: 1 }], skip: [], actions: [] }]);
    expect(routed.carried.size).toBe(0);
  });

  test("the owner's case: one session, 8 messages, the newest answered: one reply, to it, skipping nothing", () => {
    const messages = [message('msg_1', 'ses_a', ['open', 'open', 'open', 'open'])];
    for (let i = 2; i <= 7; i++) messages.push(message(`msg_${i}`, 'ses_a', ['open']));
    messages.push(message('msg_8', 'ses_a', ['picked']));
    const targets = sendTargetsOf(thread(messages));
    expect(targets).toEqual([{ message: messages[7], questions: [{ key: 'q-msg_8-0', revision: 1 }], skip: [], actions: [] }]);
  });

  test('picks on three of one session\'s messages: one reply to the latest of them, naming the others', () => {
    const m = [message('msg_1', 'ses_a', ['picked', 'open']), message('msg_2', 'ses_a', ['picked']), message('msg_3', 'ses_a', ['open']), message('msg_4', 'ses_a', ['picked'])];
    const targets = sendTargetsOf(thread(m));
    expect(targets).toHaveLength(1);
    expect(targets[0]!.message.id).toBe('msg_4');
    expect(targets[0]!.questions).toEqual([
      { message_id: 'msg_1', key: 'q-msg_1-0', revision: 1 },
      { message_id: 'msg_2', key: 'q-msg_2-0', revision: 1 },
      { key: 'q-msg_4-0', revision: 1 },
    ]);
  });

  test('Skip them: only the chosen ids are skipped; a question that landed later is not in the set, so it stays open', () => {
    const m = [message('msg_1', 'ses_a', ['open', 'open']), message('msg_2', 'ses_a', ['picked']), message('msg_late', 'ses_a', ['open'])];
    const chosen = new Set(['msg_1/q-msg_1-0', 'msg_1/q-msg_1-1']);
    const targets = sendTargetsOf(thread(m), chosen);
    expect(targets).toHaveLength(1);
    expect(targets[0]!.message.id).toBe('msg_2');
    expect(targets[0]!.skip).toEqual([
      { message_id: 'msg_1', key: 'q-msg_1-0' },
      { message_id: 'msg_1', key: 'q-msg_1-1' },
    ]);
  });

  test('two sessions: one reply each; the words ride the reply of the session that wrote last', () => {
    const m = [message('msg_a1', 'ses_a', ['picked']), message('msg_b1', 'ses_b', ['picked']), message('msg_a2', 'ses_a', [])];
    const targets = sendTargetsOf(thread(m));
    expect(targets.map((t) => t.message.id)).toEqual(['msg_b1', 'msg_a1']);
  });

  test("a launched agent's permission question takes only its answer: the words go to the agent's own latest message", () => {
    const m = [message('msg_a1', 'ses_a', []), message('msg_p1', 'perm:ses_a', ['picked'])];
    const targets = sendTargetsOf(thread(m));
    expect(targets.map((t) => [t.message.id, t.questions.length])).toEqual([
      ['msg_p1', 1],
      ['msg_a1', 0],
    ]);
  });

  test('before the launched agent wrote, the words go to the thread the person started for it, never to the permission question', () => {
    const root = { id: 'msg_1', thread_id: 'msg_1', author: { kind: 'person' }, body: 'Fix it', to: { host: 'claude-code', session: 'ses_a' } } as unknown as InboxMessageWire;
    const targets = sendTargetsOf(thread([root, message('msg_p1', 'perm:ses_a', ['open'])]));
    expect(targets.map((t) => t.message.id)).toEqual(['msg_1']);
  });

  test('the latest agent message from a session with nothing to send comes last, empty, for the words', () => {
    const m = [message('msg_a1', 'ses_a', ['picked']), message('msg_b1', 'ses_b', [])];
    const targets = sendTargetsOf(thread(m));
    expect(targets.map((t) => [t.message.id, t.questions.length])).toEqual([
      ['msg_a1', 1],
      ['msg_b1', 0],
    ]);
  });

  test('messages with no session are each a reply of their own', () => {
    const m = [message('msg_1', null, ['picked']), message('msg_2', null, ['picked'])];
    expect(sendTargetsOf(thread(m)).map((t) => t.message.id)).toEqual(['msg_1', 'msg_2']);
  });
});

describe('action items whose Done waits in the draft go with the Send (approval "inbox-action-items-in-reply")', () => {
  const withActions = (m: InboxMessageWire, actions: { key: string; staged?: boolean; by?: 'person' | 'agent'; note?: string | null; state?: string }[]) =>
    ({
      ...m,
      actions: actions.map((a) => ({
        key: a.key,
        kind: 'action',
        state: a.state ?? 'picked',
        revision: 1,
        sent_revision: null,
        action_result:
          a.by === 'agent'
            ? { outcome: 'done', note: null, at: '2026-10-26T10:00:00.000Z', by: 'agent', message_id: 'msg_x', person: { outcome: 'done', note: a.note ?? null, at: '2026-10-26T09:00:00.000Z' } }
            : { outcome: 'done', note: null, at: '2026-10-26T09:00:00.000Z', by: 'person', message_id: null, ...(a.staged ? { staged: true } : {}) },
      })),
    }) as unknown as InboxMessageWire;

  test('with no pick, a Done alone makes a reply to its message', () => {
    const m = [withActions(message('msg_1', 'ses_a', []), [{ key: 'a-1', staged: true }]), message('msg_2', 'ses_a', [])];
    const targets = sendTargetsOf(thread(m));
    expect(targets.map((t) => [t.message.id, t.actions])).toEqual([['msg_1', [{ key: 'a-1' }]]]);
  });

  test("a Done on an older message rides the same session's reply with the picks, by message id", () => {
    const m = [withActions(message('msg_1', 'ses_a', []), [{ key: 'a-1', staged: true }]), message('msg_2', 'ses_a', ['picked'])];
    const targets = sendTargetsOf(thread(m));
    expect(targets.map((t) => [t.message.id, t.actions])).toEqual([['msg_2', [{ message_id: 'msg_1', key: 'a-1' }]]]);
  });

  test('a Done through the timed path (no staged) is not the Send\'s; the agent\'s own done goes only with a note to carry', () => {
    const m = [
      withActions(message('msg_1', 'ses_a', []), [
        { key: 'a-timed' },
        { key: 'a-seen', by: 'agent', state: 'closed' },
        { key: 'a-noted', by: 'agent', state: 'closed', note: 'Rotated the key too.' },
      ]),
    ];
    expect(sendTargetsOf(thread(m))[0]!.actions).toEqual([{ key: 'a-noted' }]);
  });
});

describe('a retried Send keeps or renews each reply\'s key', () => {
  const c = (value: string, answers: string[]): SentContents => ({ value, answers });
  test('a pick added on the retry renews the key, so the new answer is not dropped by a replay', () => {
    const before = new Map([['s:ses_a', c('v', ['a:msg_1/q-1'])]]);
    const now = new Map([['s:ses_a', c('v', ['a:msg_1/q-1', 'a:msg_2/q-2'])]]);
    expect(replyKeysToRenew(before, now)).toEqual(['s:ses_a']);
  });
  test('a skip added, or the words changed, renews it too', () => {
    expect(replyKeysToRenew(new Map([['k', c('v', [])]]), new Map([['k', c('v', ['s:msg_1/q-1'])]]))).toEqual(['k']);
    expect(replyKeysToRenew(new Map([['k', c('v', [])]]), new Map([['k', c('w', [])]]))).toEqual(['k']);
  });
  test('the same Send, or one whose pick went with the last try, keeps the key (a replay, not a second reply)', () => {
    expect(replyKeysToRenew(new Map([['k', c('v', ['a:msg_1/q-1'])]]), new Map([['k', c('v', ['a:msg_1/q-1'])]]))).toEqual([]);
    expect(replyKeysToRenew(new Map([['k', c('v', ['a:msg_1/q-1'])]]), new Map([['k', c('v', [])]]))).toEqual([]);
    expect(replyKeysToRenew(null, new Map([['k', c('v', [])]]))).toEqual([]);
  });
  test('answer ids name the message, the reply\'s own included', () => {
    const m = [message('msg_1', 'ses_a', ['picked']), message('msg_2', 'ses_a', ['picked', 'open'])];
    const [target] = sendTargetsOf(thread(m), new Set(['msg_2/q-msg_2-1']));
    expect(sendTargetAnswerIds(target!)).toEqual(['a:msg_1/q-msg_1-0', 'a:msg_2/q-msg_2-0', 's:msg_2/q-msg_2-1']);
  });
});

describe('the words after a hand-off (approval "inbox-tag-handoff")', () => {
  const person = (id: string, extra: Partial<InboxMessageWire>): InboxMessageWire =>
    ({ id, thread_id: 'msg_1', author: { kind: 'person' }, body: '', created_at: '2026-10-21T15:56:00.000Z', ...extra }) as unknown as InboxMessageWire;
  const handoff = (id: string, undone = false) =>
    person(id, { to: { host: 'claude-code', session: 'ses_new' }, handoff: { from: { host: 'claude-code', session: 'ses_old' }, at: '', ...(undone ? { undone_at: 'x' } : {}) } });

  test('before the new owner writes, the words answer the hand-off reply itself (so they go to the new owner), even when the former owner writes after it', () => {
    const m = [message('msg_1', 'ses_old', []), handoff('msg_2'), message('msg_3', 'ses_old', [])];
    expect(sendTargetsOf(thread(m)).map((t) => t.message.id)).toEqual(['msg_2']);
  });

  test("once the new owner writes, the words answer its latest message; the former owner's picks still go to it", () => {
    const m = [message('msg_1', 'ses_old', ['picked']), handoff('msg_2'), message('msg_3', 'ses_new', []), message('msg_4', 'ses_old', [])];
    expect(sendTargetsOf(thread(m)).map((t) => t.message.id)).toEqual(['msg_1', 'msg_3']);
  });

  test('a hand-off taken back moves nothing: the latest agent writer gets the words, as before', () => {
    const m = [message('msg_1', 'ses_old', []), handoff('msg_2', true), message('msg_3', 'ses_old', [])];
    expect(sendTargetsOf(thread(m)).map((t) => t.message.id)).toEqual(['msg_3']);
  });
});

describe('wordsMessage: who the next reply goes to after a session ended', () => {
  const reply = (id: string, extra: Partial<InboxMessageWire>): InboxMessageWire =>
    ({ id, thread_id: 'msg_1', author: { kind: 'person' }, reply_to: 'msg_1', body: '', created_at: '2026-10-21T16:00:00.000Z', ...extra }) as unknown as InboxMessageWire;
  const ended = message('msg_1', 'ses_ended', []);
  const to = { host: 'pi', session: 'ses_new' };

  test('the session that replaced an ended one takes the words, so the next reply copies its `to` and nothing asks about the old one', () => {
    const moved = reply('msg_2', { to, took_over: true });
    expect(wordsMessage(thread([ended, moved])).id).toBe('msg_2');
    expect(sendTargetsOf(thread([ended, moved])).at(-1)!.message.id).toBe('msg_2');
  });

  test('a reply aimed at another session while the asker is live changes nothing: the next one answers the asker', () => {
    expect(wordsMessage(thread([ended, reply('msg_2', { to })])).id).toBe('msg_1');
  });

  test('a further reply to the session that took over is the one followed; one aimed elsewhere, without taking over, is not (as on the server)', () => {
    const moved = reply('msg_2', { to, took_over: true });
    const next = reply('msg_3', { to, reply_to: 'msg_2' });
    expect(wordsMessage(thread([ended, moved, next])).id).toBe('msg_3');
    const elsewhere = reply('msg_4', { to: { host: 'pi', session: 'ses_third' }, reply_to: 'msg_1' });
    expect(wordsMessage(thread([ended, moved, next, elsewhere])).id).toBe('msg_3');
    const again = reply('msg_5', { to: { host: 'pi', session: 'ses_third' }, took_over: true });
    expect(wordsMessage(thread([ended, moved, next, again])).id).toBe('msg_5');
  });

  test("another agent's routine change line is a note: the words stay with the run that took over, and with the latest run's reply", () => {
    const moved = reply('msg_2', { to, took_over: true });
    const change = { ...message('msg_3', 'ses_alex', []), scheduled_change: { scheduled_id: 'sch_a', name: 'Docs link sweep', op: 'update' } } as InboxMessageWire;
    expect(wordsMessage(thread([ended, moved, change])).id).toBe('msg_2');
    const answer = message('msg_4', 'ses_new', []);
    expect(wordsMessage(thread([ended, moved, answer, { ...change, id: 'msg_5' } as InboxMessageWire])).id).toBe('msg_4');
  });

  test('a permission prompt after the take over is not an agent writing: the words stay', () => {
    const moved = reply('msg_2', { to, took_over: true });
    const prompt = message('msg_3', 'perm:ses_new', []);
    expect(wordsMessage(thread([ended, moved, prompt])).id).toBe('msg_2');
  });

  test('a hand-off after the take over owns the next reply', () => {
    const moved = reply('msg_2', { to, took_over: true });
    const handed = reply('msg_3', { to: { host: 'pi', session: 'ses_third' }, handoff: { from: { host: 'pi', session: 'ses_new' }, label: null, at: 'x' } });
    expect(wordsMessage(thread([ended, moved, handed])).id).toBe('msg_3');
  });

  test('any agent writing ends it: the latest writer takes the words again, the old session too if it was resumed', () => {
    const moved = reply('msg_2', { to, took_over: true });
    const writer = message('msg_3', 'ses_new', []);
    expect(wordsMessage(thread([ended, moved, writer])).id).toBe('msg_3');
    const back = message('msg_4', 'ses_ended', []);
    expect(wordsMessage(thread([ended, moved, back])).id).toBe('msg_4');
  });
});

describe("a script's post does not take the words from the session that wrote (no session, no host, no wake)", () => {
  const script = (id: string, states: State[] = [], extra: Record<string, unknown> = {}) =>
    ({ ...message(id, null, states), author: { kind: 'agent', host: null, session: null, name: null }, ...extra }) as unknown as InboxMessageWire;
  const statesOf = (m: InboxMessageWire) => (m.questions ?? []).map((q) => q.state);

  test('the words, and the session that asked, are the latest message that has a session', () => {
    const m = [message('msg_a', 'ses_a', []), script('msg_s')];
    expect(wordsMessage(thread(m)).id).toBe('msg_a');
    expect(sendTargetsOf(thread(m)).map((t) => t.message.id)).toEqual(['msg_a']);
    expect(inboxAskingMessage(m, statesOf, false)?.id).toBe('msg_a');
  });

  test("the person answered the script's own question: the words ride that reply, as before", () => {
    const m = [message('msg_a', 'ses_a', []), script('msg_s', ['picked'])];
    expect(wordsMessage(thread(m)).id).toBe('msg_s');
    expect(sendTargetsOf(thread(m)).map((t) => t.message.id)).toEqual(['msg_s']);
    expect(inboxAskingMessage(m, statesOf, false)?.id).toBe('msg_s');
  });

  test('a thread no session wrote in: the script, as before', () => {
    const m = [script('msg_s1'), script('msg_s2')];
    expect(wordsMessage(thread(m)).id).toBe('msg_s2');
    expect(inboxAskingMessage(m, statesOf, false)?.id).toBe('msg_s2');
  });

  test("an agent's shell the CLI names (Gemini CLI: a name, no session, no host) keeps it, as before; a nameless one is a script", () => {
    const gemini = { ...script('msg_g'), author: { kind: 'agent', host: null, session: null, name: 'Gemini CLI' } } as unknown as InboxMessageWire;
    const m = [message('msg_a', 'ses_a', []), gemini];
    expect(wordsMessage(thread(m)).id).toBe('msg_g');
    expect(inboxAskingMessage(m, statesOf, false)?.id).toBe('msg_g');
    expect(wordsMessage(thread([message('msg_a', 'ses_a', []), script('msg_s')])).id).toBe('msg_a');
  });

  test("the script's action item marked Done in the draft, nothing picked: the Send and the session that asked (the ended note's) agree on the script", () => {
    const marked = {
      ...script('msg_s'),
      actions: [{ key: 'a-1', kind: 'action', state: 'picked', revision: 1, sent_revision: null, action_result: { outcome: 'done', note: null, at: '2026-10-26T09:00:00.000Z', by: 'person', message_id: null, staged: true } }],
    } as unknown as InboxMessageWire;
    const t = thread([{ ...message('msg_a', 'ses_a', []), wakes: true } as InboxMessageWire, marked]);
    expect(sendTargetsOf(t).at(-1)!.message.id).toBe('msg_s');
    // No session asked, so no ended note for ses_a: the window's note and its Send name the same message.
    expect(askingSessionOf(t, { skip: new Set(), carries: false })).toBeNull();
    expect(askingSessionOf(t, { skip: new Set(), carries: true })).toBeNull();
  });

  test('a permission prompt or a routine change line after the script: both rules pass over all three to the session', () => {
    const prompt = message('msg_p', 'perm:ses_a', ['open']);
    const change = { ...message('msg_c', 'ses_b', []), scheduled_change: { scheduled_id: 'r', name: 'nightly', op: 'edit' } } as unknown as InboxMessageWire;
    const m = [message('msg_a', 'ses_a', []), script('msg_s'), prompt, change];
    expect(wordsMessage(thread(m)).id).toBe('msg_a');
    expect(inboxAskingMessage(m, statesOf, false)?.id).toBe('msg_a');
  });

  test("no script: a routine's change line last, or a permission prompt left open last: the Send's words and the session that asked are the agent's own message", () => {
    const change = { ...message('msg_c', 'ses_a', []), scheduled_change: { scheduled_id: 'r', name: 'nightly', op: 'create' } } as unknown as InboxMessageWire;
    const v1 = [message('msg_a', 'ses_a', []), change];
    expect(wordsMessage(thread(v1)).id).toBe('msg_a');
    expect(inboxAskingMessage(v1, statesOf, false)?.id).toBe('msg_a');
    expect(askingSessionOf(thread(v1), { skip: new Set(), carries: false })?.message.id).toBe('msg_a');
    const v2 = [message('msg_b', 'ses_b', []), message('msg_p', 'perm:ses_b', ['open'])];
    expect(wordsMessage(thread(v2)).id).toBe('msg_b');
    expect(inboxAskingMessage(v2, statesOf, false)?.id).toBe('msg_b');
    expect(askingSessionOf(thread(v2), { skip: new Set(), carries: false })?.session).toBe('ses_b');
  });

  test('a sender with a session id and no host (a stdio shim outside a session), or one with a host and no session, keeps it, as before', () => {
    const shim = { ...script('msg_shim'), author: { kind: 'agent', host: null, session: 'ses_shim', name: null } } as unknown as InboxMessageWire;
    expect(wordsMessage(thread([message('msg_a', 'ses_a', []), shim])).id).toBe('msg_shim');
    expect(inboxAskingMessage([message('msg_a', 'ses_a', []), shim], statesOf, false)?.id).toBe('msg_shim');
    const named = { ...script('msg_h'), author: { kind: 'agent', host: 'cursor', session: null, name: null } } as unknown as InboxMessageWire;
    expect(wordsMessage(thread([message('msg_a', 'ses_a', []), named])).id).toBe('msg_h');
  });
});

describe("a super thread's event does not take the words from the agent that answers it", () => {
  const event = (id: string) =>
    ({ ...message(id, null, []), author: { kind: 'agent', host: 'github', session: null, name: 'GitHub' }, super_event: { super_id: 'sch_1', source: 'github', key: 'gh:acme/widgets#42', grouping: 'per_item' } }) as unknown as InboxMessageWire;

  test('no agent wrote: the event; one did, and another event came after it: that agent', () => {
    expect(wordsMessage(thread([event('msg_e1'), event('msg_e2')])).id).toBe('msg_e2');
    expect(wordsMessage(thread([event('msg_e1'), message('msg_a', 'ses_a', []), event('msg_e2')])).id).toBe('msg_a');
  });

  test('the reply that started an agent keeps the thread while events come in before the agent writes', () => {
    const started = { ...message('msg_r', null, []), author: { kind: 'person' }, reply_to: 'msg_e1', to: { host: 'claude-code', session: 'ses_new' }, took_over: true } as unknown as InboxMessageWire;
    expect(wordsMessage(thread([event('msg_e1'), started, event('msg_e2')])).id).toBe('msg_r');
  });
});
