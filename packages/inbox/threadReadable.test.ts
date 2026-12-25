import { afterEach, expect, test } from 'bun:test';
import { inboxPickBody } from '@plannotator/core/inbox-answers';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import { pressedAnswer, type QuestionAnswer } from '@plannotator/core/question-block';
import type { ThreadModel } from '@plannotator/core/inbox-wire-models';
import { sentAnswersOf } from './sentReply';
import { inboxApi } from './api';
import { readableFiles, readableThread, withUnreadMarks } from './threadReadable';
import { sendTargetsOf } from './sendTargets';
import { failedReadLine } from './components/ThreadWait';
import { errorText, INBOX_UNREACHABLE } from './toastError';
import type { AttachmentsModel } from './api';

const AT = '2026-12-22T10:00:00.000Z';
const ID = 'msg_01M6TW00000000000000000001';
type Parts = Record<'thread' | 'row' | 'message' | 'question', Record<string, unknown>>;

function made(change: (parts: Parts) => void = () => {}): ThreadModel {
  const question = { key: 'q1', position: 0, kind: 'single', prompt: 'Which berth?', context: null, choices: [{ label: 'Berth 2', description: null, recommended: false, settled: false }], recommendation: null, suggested_text: null, stopped: null, holds_up: [], asked_by_agent_id: null, orphaned: false, state: 'open', answer: null, revision: 0, sent_revision: 0, picked_by: null, picked_at: null, sent_reply_id: null, superseded_by: null, message_id: ID };
  const message = { id: ID, thread_id: ID, project_id: 'prj_a', reply_to: null, author: { kind: 'person' }, subject: 'Quay plan', body: 'The quay plan is ready.', created_at: AT, resolved_at: null, idempotency_key: null, questions: [question], actions: [], attachments: [], tags: [] };
  const row = { thread_id: ID, subject: 'Quay plan', thread_name: null, latest_preview: null, created_at: AT, last_at: AT, resolved_at: null, sent: null, section: 'new', author: { kind: 'person' }, project: { id: 'prj_a', name: 'harbour' }, questions: { open: 1, picked: 0, holds_up: [] } };
  const thread = { thread_id: ID, project: { id: 'prj_a', key: '/w/harbour', name: 'harbour', root: '/w/harbour', created_at: AT }, subject: 'Quay plan', thread_name: null, resolved_at: null, messages: [message, { ...message, id: 'msg_b', questions: undefined }] };
  change({ thread, row, message, question });
  return { serverSession: 's', cursor: 1, thread, row } as unknown as ThreadModel;
}

const savedFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = savedFetch));
const opened = (model: ThreadModel) => {
  globalThis.fetch = (async () => Response.json(model)) as unknown as typeof fetch;
  return inboxApi.thread(ID);
};

const BROKEN: [keyof Parts, string[]][] = [
  ['thread', ['subject', 'thread_name', 'project', 'thread_id']],
  ['row', ['subject', 'thread_name', 'latest_preview', 'author', 'questions']],
  ['message', ['body', 'author', 'created_at', 'questions', 'actions', 'inline_images', 'attachments', 'tags', 'subject']],
  ['question', ['prompt', 'choices', 'holds_up', 'context', 'recommendation', 'answer']],
];

test('an opened thread with one field that cannot be read keeps its messages, and every other field', async () => {
  for (const [part, fields] of BROKEN)
    for (const field of fields)
      for (const value of [null, 5, {}, [null]]) {
        const { thread, row } = await opened(made((parts) => void (parts[part][field] = value)));
        expect(thread.messages.map((one) => one.id)).toEqual([ID, 'msg_b']);
        expect([thread.thread_id, thread.project.id, thread.project.name].every((one) => typeof one === 'string')).toBe(true);
        for (const title of [thread.subject, thread.thread_name, row!.subject, row!.thread_name, row!.latest_preview]) expect(title === null || typeof title === 'string').toBe(true);
        for (const one of thread.messages) {
          expect([one.body, one.created_at, one.author.kind].every((each) => typeof each === 'string')).toBe(true);
          for (const list of [one.questions, one.actions, one.inline_images, one.attachments, one.tags]) expect(list === undefined || list === null || (Array.isArray(list) && !list.includes(null as never))).toBe(true);
          for (const asked of one.questions ?? []) expect([typeof asked.prompt, Array.isArray(asked.choices), Array.isArray(asked.holds_up), asked.answer === null || Array.isArray(asked.answer.selected)]).toEqual(['string', true, true, true]);
        }
        if (part !== 'message') expect(thread.messages[0]!.body).toBe('The quay plan is ready.');
      }
});

test('a question that was answered stays answered, whatever of its answer cannot be read', async () => {
  for (const answer of [{ v: 1, key: 'q', note: 'By noon.' }, { selected: null }, { selected: [5] }, 5, {}]) {
    const { thread } = await opened(made(({ question }) => void Object.assign(question, { state: 'sent', sent_reply_id: 'msg_b', answer })));
    expect(thread.messages[0]!.questions![0]).toMatchObject({ state: 'sent', sent_reply_id: 'msg_b', answer: { selected: [] } });
    const words = sentAnswersOf({ ...thread.messages[1]!, author: { kind: 'person' } } as never, thread.messages.map((one) => ({ ...one, author: { kind: 'agent' } })) as never, () => 'Agent');
    expect(words[0]!.answers).toHaveLength(1);
  }
});

const PICK = { v: 1, key: 'q1', kind: 'single', prompt: 'Which berth?', selected: ['Berth 2'] };

const AGENT = { kind: 'agent', host: 'pi', session: 'ses_a', name: null };
const PICKED = { state: 'picked', revision: 3, sent_revision: 0, picked_at: AT, answer: PICK };
const asked = async (change: object, more: object = {}) =>
  (await opened(made(({ question, message }) => {
    Object.assign(message, { author: AGENT }, more);
    Object.assign(question, PICKED, change);
  }))).thread;

test('a pick that cannot be read whole stays a draft that Send takes, and only a press on a choice writes what is ticked', async () => {
  const body = (answer: QuestionAnswer) => inboxPickBody('q1', 3, answer).questions[0]!;
  for (const answer of [5, {}, [], { ...PICK, selected: undefined }, { ...PICK, selected: ['Berth 2', 5] }]) {
    const thread = await asked({ answer });
    const read = thread.messages[0]!.questions![0]!;
    expect([read.state, sendTargetsOf(thread).flatMap((one) => one.questions).length]).toEqual(['picked', 1]);
    const noted = body({ ...read.answer!, note: 'By noon.' });
    expect([noted.answer!.note, 'selected' in noted.answer!, noted.keep!.includes('selected')]).toEqual(['By noon.', false, true]);
    const filed = body({ ...read.answer!, images: [{ path: 'upl_a/quay.png', name: 'quay.png' }] });
    expect(['selected' in filed.answer!, filed.keep!.includes('selected')]).toEqual([false, true]);
    const pressed = body({ ...read.answer!, selected: ['Berth 1'] });
    expect([pressed.answer!.selected, pressed.keep?.includes('selected') ?? false]).toEqual([['Berth 1'], false]);
    // Pick any: unticking the last one says "none", which is not "could not be read".
    expect(body(pressedAnswer({ ...read.answer!, kind: 'multi' })).answer!.selected).toEqual([]);
  }
  for (const [field, value] of [['note', {}], ['other', 5], ['text', []], ['images', 5]] as const) {
    const read = (await asked({ kind: 'multi', answer: { ...PICK, kind: 'multi', [field]: value } })).messages[0]!.questions![0]!;
    expect(body(read.answer!)).toMatchObject({ answer: { selected: PICK.selected }, keep: [field] });
  }
  expect(body(PICK as QuestionAnswer)).toEqual({ key: 'q1', revision: 3, answer: PICK as QuestionAnswer });
});

test('a pick whose state or revision cannot be read is still a pick, and an open question still takes one', async () => {
  for (const state of [undefined, null, 5, {}, '']) {
    const thread = await asked({ state });
    expect(thread.messages[0]!.questions![0]!.state).toBe('picked');
    expect(sendTargetsOf(thread).flatMap((one) => one.questions)).toEqual([{ key: 'q1', revision: 3 }]);
    expect((await asked({ state, answer: null, revision: 0 })).messages[0]!.questions![0]!.state).toBe('open');
    expect((await asked({ state, sent_revision: 3 })).messages[0]!.questions![0]!.state).toBe('sent');
  }
  for (const kind of [undefined, 5, '', 'garbage']) expect((await asked({ kind })).messages[0]!.questions![0]!.kind).toBe('single');
  for (const revision of [undefined, null, {}, 'x']) expect(sendTargetsOf(await asked({ revision })).flatMap((one) => one.questions)).toEqual([{ key: 'q1', revision: null }]);
  for (const field of ['revision', 'kind', 'choices', 'sent_revision', 'picked_at']) expect((await asked({ state: 'open', answer: null, revision: 0, [field]: {} })).messages[0]!.questions![0]!.state).toBe('open');
});

test('a question in a state this window does not know reads as it stands and takes no answer', async () => {
  for (const change of [{ revision: 0, answer: null }, { sent_revision: 3 }, {}]) {
    const thread = await asked({ state: 'later', ...change });
    expect(sendTargetsOf(thread).flatMap((one) => one.questions)).toEqual([]);
    expect(thread.messages[0]!.questions![0]).toMatchObject({ state: 'later', answer: 'answer' in change ? null : PICK });
  }
});

test('a question whose record names no key is found by its place in the message', async () => {
  const body = ':::question\nWhich berth?\n\n- [ ] Berth 1\n- [ ] Berth 2\n:::';
  const { key } = parseInboxQuestionBlocks(body)[0]!;
  for (const [questions, state] of [[undefined, 'open'], [null, 'open'], [5, 'open'], [{}, 'open'], [[null], 'open'], [[{ ...PICKED, key: undefined }], 'picked'], [[{ ...PICKED, key: 5 }], 'picked'], [[{ ...PICKED, key: 'garbage' }], 'picked']] as const) {
    const thread = await asked({}, { body, questions });
    const read = thread.messages[0]!.questions!;
    expect(read.map((one) => [one.key, one.state])).toEqual([[key, state]]);
    // Whether it was answered cannot be told: a note says so instead of clearing a pick.
    expect(inboxPickBody(key, 0, { ...read[0]!.answer!, note: 'By noon.' }).questions[0]!.keep ?? []).toEqual(state === 'open' ? expect.arrayContaining(['selected']) : []);
  }
});

test('a message that reads whole is the same object, whatever its words say of questions', async () => {
  const said = ['```\n:::question\nShip?\n:::\n```', '> :::question\n> Ship?\n> :::', 'Write `:::question` on a line of its own.'];
  for (const body of said) {
    const model = made(({ message }) => void Object.assign(message, { author: AGENT, body, questions: undefined }));
    delete (model.thread.messages[0] as { questions?: unknown }).questions;
    const read = readableThread(ID, model);
    expect(read!.thread.messages[0]).toBe(model.thread.messages[0]!);
  }
});

test('an answer goes by its question, whatever key it repeats', async () => {
  const { thread } = await opened(made(({ message, question }) => {
    message.author = { kind: 'agent', host: 'pi', session: 'ses_a', name: null };
    Object.assign(question, { state: 'picked', revision: 3, sent_revision: 0, picked_at: AT, answer: { ...PICK, key: 'garbage' } });
  }));
  const asked = thread.messages[0]!.questions![0]!;
  expect([asked.state, asked.answer!.key, asked.answer!.selected]).toEqual(['picked', asked.key, PICK.selected]);
});

test('an attachment that cannot be read costs that attachment, not the others', async () => {
  const good = { id: 'att_a', path: '/w/a.md', name: 'a.md', kind: 'markdown' };
  const { thread } = await opened(made(({ message }) => void (message.attachments = [null, good, { ...good, id: 'att_b', name: {} }])));
  expect(thread.messages[0]!.attachments!.map(({ id, name }) => [id, typeof name])).toEqual([['att_a', 'string'], ['att_b', 'string']]);
});

test('a comment with a mark that cannot be read is saved again with that mark as the Inbox wrote it, unless the person changed it', () => {
  const images = [{ path: 'upl_a/quay.png', name: 'quay.png' }, { path: 5 }];
  const { annotations } = readableFiles({ serverSession: 's', attachments: [], annotations: [{ id: 'ann_a', annotation: { id: 'ann_a', text: 'Wider.', originalText: 'berth', images }, removed_at: null, sent_reply_id: null }] } as unknown as AttachmentsModel);
  expect(annotations[0]!.annotation.images).toEqual([images[0]]);
  const [unnamed] = readableFiles({ serverSession: 's', attachments: [], annotations: [{ id: 'ann_b', annotation: {} }] } as unknown as AttachmentsModel).annotations;
  expect(unnamed!.annotation).toMatchObject({ id: 'ann_b', originalText: '' });
  expect(withUnreadMarks({ ...annotations[0]!.annotation, text: 'Much wider.' })).toMatchObject({ text: 'Much wider.', images });
  const [wordless] = readableFiles({ serverSession: 's', attachments: [], annotations: [{ id: 'ann_c', annotation: { id: 'ann_c', text: 5, originalText: 'berth' } }] } as unknown as AttachmentsModel).annotations;
  expect(withUnreadMarks({ ...wordless!.annotation, text: 'Typed now.' }).text).toBe('Typed now.');
  expect(withUnreadMarks(wordless!.annotation).text as unknown).toBe(5);
});

test('a read that is no thread says so once', async () => {
  for (const thread of [null, undefined, 5]) {
    const cause = await opened(made(() => {})).then(() => opened({ ...made(), thread } as unknown as ThreadModel)).then(() => null, (error: unknown) => error);
    expect(failedReadLine(errorText(cause, INBOX_UNREACHABLE))).toBe("Couldn't load this thread. Trying again…");
  }
});

test('one choice that cannot be read costs that choice', async () => {
  const { thread } = await opened(made(({ question }) => void (question.choices = [{ label: 'Berth 2' }, { label: 5 }, null, { label: 'Berth 3' }])));
  expect(thread.messages[0]!.questions![0]!.choices.map(({ label }) => label)).toEqual(['Berth 2', 'Berth 3']);
});

test('a message without an id is left out; a thread with no readable message is a failed read, never an empty thread', async () => {
  const { thread } = await opened(made(({ message }) => void (message.id = null)));
  expect(thread.messages.map((one) => one.id)).toEqual(['msg_b']);
  for (const messages of [null, 5, {}, [null]]) await expect(opened(made((parts) => void (parts.thread.messages = messages)))).rejects.toThrow("Couldn't load this thread.");
});

test('a sent reply stays sent when the thread its answer carries cannot be read', async () => {
  const thread_read = made((parts) => void (parts.thread.messages = null));
  globalThis.fetch = (async () => Response.json({ reply: { id: 'msg_c' }, questions: [], replayed: false, thread_read })) as unknown as typeof fetch;
  const sent = await inboxApi.reply(ID, { words: 'Berth 2.' } as Parameters<typeof inboxApi.reply>[1]);
  expect(sent.reply).toEqual({ id: 'msg_c' });
  expect(sent.thread_read).toBeUndefined();
});

test('what reads well stays the same object: nothing draws again', () => {
  const model = made();
  expect(readableThread(ID, model)).toBe(model);
});

test("a write's row that names no thread is the thread that was written to, and reads well", async () => {
  const { row } = made(() => {});
  globalThis.fetch = (async () => Response.json({ thread: { ...row, thread_id: undefined, questions: null } })) as unknown as typeof fetch;
  for (const write of [() => inboxApi.seen(ID, 3), () => inboxApi.markRead(ID, true), () => inboxApi.markUnread(ID)])
    expect((await write()).thread).toMatchObject({ thread_id: ID, subject: 'Quay plan', questions: { open: 0, holds_up: [] } });
});
