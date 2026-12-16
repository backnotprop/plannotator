/**
 * The thread's tick rail without the DOM (thread/tickEntries.ts): which messages get a tick, what each one's card
 * says, and how a thread too long for the rail merges neighbours. The DOM half is packages/inbox/threadTickRail.test.tsx.
 */
import { expect, test } from 'bun:test';
import { INBOX_PERMISSION_TERMINAL, inboxPermissionSession } from '@plannotator/core/inbox-permission';
import type { InboxAuthor, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { drawnMessages } from './drawnMessages';
import { carriedWords, mergedMark, mergedWords, mergeTicks, railLayout, readingEntry, threadTickEntries, tickLength, TICK_MAX, TICK_PITCH_MIN, type TickEntry } from './tickEntries';

const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const PERSON: InboxAuthor = { kind: 'person' };

function msg(id: string, author: InboxAuthor, body: string, extra: Partial<InboxMessageWire> = {}): InboxMessageWire {
  return { id, project_id: 'prj', thread_id: 'msg_1', reply_to: null, author, subject: null, body, created_at: '2026-11-29T09:00:00.000Z', resolved_at: null, idempotency_key: null, seq: 1, ...extra } as InboxMessageWire;
}
function ask(messageId: string, prompt: string, extra: Partial<InboxQuestion> = {}): InboxQuestion {
  return { key: `q-${messageId}`, position: 0, kind: 'single', prompt, context: null, choices: [], recommendation: null, suggested_text: null, stopped: null, holds_up: [], asked_by_agent_id: null, orphaned: false, state: 'open', answer: null, revision: 0, sent_revision: 0, picked_by: null, picked_at: null, sent_reply_id: null, message_id: messageId, superseded_by: null, ...extra } as InboxQuestion;
}
const picked = (q: InboxQuestion, choice: string, replyId: string): InboxQuestion => ({ ...q, state: 'sent', sent_reply_id: replyId, answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: [choice] } as never });

test('a permission handoff names its own host on the card, on a voiced tick, and on a visible answer', () => {
  const launch = (session: string, refused = false) => msg('start-' + session, PERSON, 'Check the build.', {
    launch: { session, session_ref: session, rex: refused ? { refused: true } : { block: 'b' } } as InboxMessageWire['launch'],
  });
  const prompt = (session: string) => msg(session, { ...AGENT, session: inboxPermissionSession(session) }, '', {
    questions: [picked(ask(session, 'Claude Code wants to run a command'), INBOX_PERMISSION_TERMINAL, 'reply-' + session)],
  });
  const messages = [launch('first'), launch('second', true), prompt('first'), msg('reply-first', PERSON, ''), prompt('second')];
  const [rex, reply, terminal] = threadTickEntries(messages, (m) => !m.launch);
  expect(rex?.sub).toBe('You chose to continue in Rex');
  expect(rex?.said).toContain('chose to continue in Rex');
  expect(reply?.title).toBe('You chose to continue in Rex');
  expect(terminal?.sub).toBe('You chose to continue in Terminal');
  expect(terminal?.said).toContain('chose to continue in Terminal');
  expect(JSON.stringify([rex, reply, terminal])).not.toContain(INBOX_PERMISSION_TERMINAL);
  const ordinary = { ...prompt('other'), author: AGENT };
  expect(threadTickEntries([ordinary])[0]?.sub).toContain(INBOX_PERMISSION_TERMINAL);
});

const caQ = ask('msg_a2', 'Which CA should issue the new edge cert?');
const keepQ = ask('msg_a4', 'Keep the old key on disk for 24 hours?');
const action = ask('msg_a5', 'Approve the production cert push on the harbor deploy page', { kind: 'action' as never });
const THREAD = [
  msg('msg_a1', AGENT, 'I am starting on the edge TLS cert for harbor.'),
  msg('msg_p1', PERSON, 'Go ahead.\nIt has to be live by Saturday noon.'),
  msg('msg_a2', AGENT, 'Before I issue it, one call.\n\n:::question\nWhich CA should issue the new edge cert?\n\n- [ ] Let’s Encrypt\n- [ ] The internal CA\n:::', { questions: [picked(caQ, 'Let’s Encrypt', 'msg_p2')] }),
  msg('msg_p2', PERSON, 'Answered 1 question.\n\n## Answers to your questions\n\n1. **Which CA?** Let’s Encrypt'),
  msg('msg_a3', AGENT, '**Issued** a staging cert for [edge.harbor.example](https://edge.harbor.example). The handshake picture is attached.', { attachments: [{ name: 'handshake-steps.png' }] as never }),
  msg('msg_a4', AGENT, 'One more call.\n\n:::question\nKeep the old key on disk for 24 hours?\n\n- [ ] Yes\n- [ ] No\n:::', { questions: [keepQ] }),
  msg('msg_a5', AGENT, 'One thing is left for you.\n\n:::action\nApprove the production cert push on the harbor deploy page\n:::', { actions: [action] }),
];

test("a plan card's Start reads as what the person did, never the lead line the agent gets", () => {
  const started = msg('msg_p9', PERSON, 'The person approved your plan (message msg_a9, version 1): start now.', { plan_result: { message_id: 'msg_a9', outcome: 'start', version: 1, comments: 0, checklist: true, at: '2026-11-29T09:05:00.000Z' } });
  expect(threadTickEntries([...THREAD, started]).find((e) => e.id === 'msg_p9')?.title).toBe('Started the plan');
});

test('a tick for each message the person sent and each agent message with a question or an action item, nothing else', () => {
  expect(threadTickEntries(THREAD).map((e) => e.id)).toEqual(['msg_p1', 'msg_a2', 'msg_p2', 'msg_a4', 'msg_a5']);
  // One of the Inbox's notes is the person's in the record, but not a message they sent.
  const note = msg('msg_n1', PERSON, 'Set aside when you marked the thread read.', { set_aside: ['q-msg_a4'] });
  expect(threadTickEntries([...THREAD, note]).map((e) => e.id)).not.toContain('msg_n1');
});

test("each card's lines: the person's first line and how the agent's reply starts, a question open or picked, a pick and its question, an action item's state", () => {
  const byId = Object.fromEntries(threadTickEntries(THREAD).map((e) => [e.id, e])) as Record<string, TickEntry>;
  // The person's message: their first line; under it how the agent's next reply starts (no Markdown), and what it carried.
  expect(byId.msg_p1).toEqual({ id: 'msg_p1', title: 'Go ahead.', mark: null, sub: 'Before I issue it, one call.', said: null, carried: { files: [], questions: 1, actions: 0 } });
  // A question, answered: a muted question mark, the prompt and the pick in words.
  expect(byId.msg_a2).toEqual({ id: 'msg_a2', title: 'Which CA should issue the new edge cert?', mark: { kind: 'question', state: 'settled' }, sub: 'You picked: Let’s Encrypt', said: 'Question, you picked: Let’s Encrypt', carried: null });
  // The reply that sent it: the pick and which question, never the store's "Answered 1 question.".
  expect(byId.msg_p2).toEqual({ id: 'msg_p2', title: 'Let’s Encrypt', mark: null, sub: 'Your pick for “Which CA should issue the new edge cert?”', said: null, carried: null });
  // An open question: the mark in the waiting colour says it; no word "Open" to read.
  expect(byId.msg_a4).toMatchObject({ mark: { kind: 'question', state: 'open' }, sub: null, said: 'Open question' });
  // An action item's own card does not count itself; a question's card counts the action items its message carried.
  expect(byId.msg_a5).toEqual({ id: 'msg_a5', title: 'Approve the production cert push on the harbor deploy page', mark: { kind: 'action', state: 'open' }, sub: null, said: 'Open action item', carried: null });
  const both = { ...THREAD[5]!, actions: [action] };
  expect(threadTickEntries([both])[0]!.carried).toEqual({ files: [], questions: 0, actions: 1 });
  // A reply whose answer has files: their names on the last line; links keep their words, bold goes.
  const thread = [msg('msg_p0', PERSON, 'Ship it to staging first.'), THREAD[4]!];
  expect(threadTickEntries(thread)[0]).toEqual({ id: 'msg_p0', title: 'Ship it to staging first.', mark: null, sub: 'Issued a staging cert for edge.harbor.example. The handshake picture is attached.', said: null, carried: { files: ['handshake-steps.png'], questions: 0, actions: 0 } });
  // An action item marked done: the ticked box, no word.
  const done = { ...action, state: 'sent', action_result: { outcome: 'done', note: null, at: '2026-11-29T10:00:00.000Z', by: 'person' } } as InboxQuestion;
  expect(threadTickEntries([{ ...THREAD[6]!, actions: [done] }])[0]).toMatchObject({ mark: { kind: 'action', state: 'done' }, sub: null, said: 'Action item, done' });
});

test("only the words a mark cannot say stay on a card; the person's card counts every question and action item the reply carried", () => {
  const card = (q: InboxQuestion, kind: 'questions' | 'actions' = 'questions') => threadTickEntries([msg('msg_x', AGENT, 'x', { [kind]: [q] })])[0]!;
  const asked = ask('msg_x', 'Keep the old key on disk for 24 hours?');
  // Settled questions: the one word only where the state cannot be told otherwise; a plain close is the muted mark alone.
  expect(card({ ...asked, state: 'superseded' })).toMatchObject({ mark: { kind: 'question', state: 'settled' }, sub: 'Replaced', said: 'Question, replaced' });
  expect(card({ ...asked, state: 'answered_in_reply' }).sub).toBe('Answered in your reply');
  expect(card({ ...asked, state: 'closed', set_aside_at: '2026-11-29T10:00:00.000Z' } as InboxQuestion).sub).toBe('Set aside');
  expect(card({ ...asked, state: 'closed' })).toMatchObject({ mark: { kind: 'question', state: 'settled' }, sub: null, said: 'Question, closed' });
  // An action item that could not be done: muted box and that word.
  const cant = { ...action, state: 'sent', action_result: { outcome: 'cant', note: null, at: '2026-11-29T10:00:00.000Z', by: 'person' } } as InboxQuestion;
  expect(card(cant, 'actions')).toMatchObject({ mark: { kind: 'action', state: 'settled' }, sub: "Can't do it", said: "Action item, can't do it" });
  // The person's card: the agent's reply carried one question and one action item: both counted.
  const reply = msg('msg_r', AGENT, 'Two things.', { questions: [ask('msg_r', 'Go now?')], actions: [action] });
  expect(threadTickEntries([msg('msg_p', PERSON, 'Next step?'), reply])[0]!.carried).toEqual({ files: [], questions: 1, actions: 1 });
  expect(carriedWords({ files: ['plan.md'], questions: 2, actions: 1 })).toBe('2 questions · 1 action item · plan.md');
  expect([mergedMark(8), mergedWords(8), mergedWords(2)]).toEqual(['+7', '7 more messages', '1 more message']);
});

test('a reply with typed words after the store line keeps the words, not "Answered 1 question."', () => {
  const thread = [msg('msg_p9', PERSON, 'Answered 1 question. The plan is close. Two notes on the file.')];
  expect(threadTickEntries(thread)[0]!.title).toBe('The plan is close. Two notes on the file.');
});

test('long threads: at most 24 ticks, 12 px apart, then even merges; a tick grows to 16, 12, 9, 7 and never past the room', () => {
  // Never more than 24 ticks, 12 px apart, however tall the view: 15 keep a tick each, 60 and 200 merge into 24.
  expect(railLayout(15, 720)).toEqual({ pitch: 12, slots: 15 });
  expect(railLayout(24, 720)).toEqual({ pitch: 12, slots: 24 });
  expect(railLayout(60, 720)).toEqual({ pitch: 12, slots: TICK_MAX });
  expect(railLayout(200, 720)).toEqual({ pitch: 12, slots: TICK_MAX });
  // A short view: closer, down to 8 px, then fewer ticks.
  expect(railLayout(200, 240)).toEqual({ pitch: 10, slots: 24 });
  expect(railLayout(200, 120)).toEqual({ pitch: TICK_PITCH_MIN, slots: 15 });
  const entries = Array.from({ length: 200 }, (_, i) => ({ id: `m${i}`, title: `t${i}`, mark: null, sub: null, said: null, carried: null }));
  const ticks = mergeTicks(entries, TICK_MAX);
  expect(ticks).toHaveLength(24);
  // Every entry once, in order; each tick stands for eight or nine neighbours.
  expect(ticks.flatMap((t) => t.entries.map((e) => e.id))).toEqual(entries.map((e) => e.id));
  expect(new Set(ticks.map((t) => t.entries.length))).toEqual(new Set([8, 9]));
  expect(mergeTicks(entries.slice(0, 5), TICK_MAX).map((t) => t.entries.length)).toEqual([1, 1, 1, 1, 1]);
  expect([null, 0, 1, 2, 3, 4].map((d) => tickLength(d, 16))).toEqual([6, 16, 12, 9, 7, 6]);
  // A narrower band (a smaller padding) caps the longest tick so it stays clear of the text.
  expect(tickLength(0, 11)).toBe(11);
});

test('a reply that sent a pick and typed words: the words lead, the pick and its question go on the muted line', () => {
  const q = picked(ask('msg_a7', 'Which CA should issue the new edge cert?'), 'Let’s Encrypt', 'msg_p7');
  const thread = [
    msg('msg_a7', AGENT, 'One call.', { questions: [q] }),
    msg('msg_p7', PERSON, 'Answered 1 question.\n\nAlso rename the branch to hotfix/edge.\n\n## Answers to your questions\n\n1. **Which CA should issue the new edge cert?** Let’s Encrypt'),
  ];
  expect(threadTickEntries(thread)[1]).toEqual({ id: 'msg_p7', title: 'Also rename the branch to hotfix/edge.', mark: null, sub: 'Your pick for “Which CA should issue the new edge cert?”: Let’s Encrypt', said: null, carried: null });
});

test('a message of only files or only a picture is named by its files, never by nothing', () => {
  const files = [{ name: 'edge-handshake.png' }, { name: 'caa-record.txt' }] as never;
  const thread = [msg('msg_p8', PERSON, '', { attachments: files }), msg('msg_p9', PERSON, '![](handshake.png)', { attachments: [{ name: 'handshake.png' }] as never })];
  expect(threadTickEntries(thread).map((e) => e.title)).toEqual(['edge-handshake.png, caa-record.txt', 'handshake.png']);
  expect(threadTickEntries([msg('msg_p10', PERSON, '')])[0]!.title).not.toBe('');
});

test("the person's card keeps only the start of the agent's reply, as plain words: no code, no table, no whole reply", () => {
  const long = Array.from({ length: 40 }, (_, i) => `Step ${i + 1} of the cutover checks the edge handshake again.`).join(' ');
  const reply = ['Done. Here is the diff:', '', '```ts', 'const edge = issue("harbor");', '```', '', '| host | ok |', '|---|---|', '| edge | yes |', '', long].join('\n');
  const [entry] = threadTickEntries([msg('msg_p11', PERSON, 'Check the edge.'), msg('msg_a11', AGENT, reply)]);
  expect(entry!.sub!.startsWith('Done. Here is the diff: Step 1 of the cutover')).toBe(true);
  expect(entry!.sub).not.toContain('const edge');
  expect(entry!.sub).not.toContain('|');
  expect(entry!.sub!.length).toBeLessThan(200);
});

test('only messages the thread draws as a message get an entry: no routine runs, no hidden permission answers, nothing Reviews left out', () => {
  const run = (id: string, n: number) => msg(id, PERSON, 'Check the nightly ledger import and report.', { scheduled_run: { scheduled_id: 'sch_1', name: 'ledger nightly', run: n, due_at: '2026-11-29T02:00:00.000Z', by: 'schedule' } });
  const PERM: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'perm:ses_a', name: 'Claude Code' };
  const permQ = picked(ask('msg_perm', 'Allow Bash: bun test?'), 'Allow', 'msg_pa');
  const thread = [
    run('msg_r1', 1),
    msg('msg_ra1', AGENT, 'Run 1 done.', { questions: [ask('msg_ra1', 'Re-run batch 4?')] }),
    run('msg_r2', 2),
    msg('msg_perm', PERM, 'Claude Code asks to run a command.', { questions: [permQ] }),
    msg('msg_pa', PERSON, 'Answered 1 question.'),
    msg('msg_p12', PERSON, 'Thanks, carry on.'),
  ];
  const ids = (launchOn: boolean, hidden: Set<string> = new Set()) => threadTickEntries(thread, drawnMessages(thread, { launchOn, hidden })).map((e) => e.id);
  // Launching on: the prompt is its card (a tick), the reply that answered it is not drawn; runs are dividers.
  expect(ids(true)).toEqual(['msg_ra1', 'msg_perm', 'msg_p12']);
  // Launching off: both are plain messages again.
  expect(ids(false)).toEqual(['msg_ra1', 'msg_perm', 'msg_pa', 'msg_p12']);
  // The Reviews view's left-out messages.
  expect(ids(true, new Set(['msg_ra1']))).toEqual(['msg_perm', 'msg_p12']);
});

test('where the person reads: the end, else the last top past the line, else just above the first drawn one, else the last', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const drawn = new Set(['a', 'd', 'e']);
  expect(readingEntry(ids, true, new Set(), drawn)).toBe(4);
  expect(readingEntry(ids, false, new Set(['a', 'd']), drawn)).toBe(3);
  // b and c folded, a's top not past the line yet: the top of the thread.
  expect(readingEntry(ids, false, new Set(), drawn)).toBe(0);
  // a, b and c folded: c sits right above d, the first drawn one.
  expect(readingEntry(ids, false, new Set(), new Set(['d', 'e']))).toBe(2);
  // Every entry folded away: the newest.
  expect(readingEntry(ids, false, new Set(), new Set())).toBe(4);
});

test("a reply with only comments is titled Your comments, never the Inbox's feedback heading", () => {
  const feedback = '# Feedback on the attached files\n\nThe following feedback is on the files you attached, one section per file and version.\n\n## plan.png\n\nI\'ve reviewed this document and have 1 piece of feedback:\n\n### 1. Feedback on: "plan.png"\n> Crop the header.\n\n---';
  const thread = [THREAD[0]!, msg('msg_p9', PERSON, feedback)];
  expect(threadTickEntries(thread).find((e) => e.id === 'msg_p9')?.title).toBe('Your comments');
  expect(threadTickEntries([THREAD[0]!, msg('msg_p9', PERSON, '')]).find((e) => e.id === 'msg_p9')?.title).toBe('Your message');
});
