import { afterEach, expect, test } from 'bun:test';
import type { ThreadModel } from '@plannotator/core/inbox-wire-models';
import { sentAnswersOf } from './sentReply';
import { inboxApi } from './api';
import { readableThread } from './threadReadable';

const AT = '2026-12-22T10:00:00.000Z';
const ID = 'msg_01M6TW00000000000000000001';
type Parts = Record<'thread' | 'row' | 'message' | 'question', Record<string, unknown>>;

function made(change: (parts: Parts) => void = () => {}): ThreadModel {
  const question = { key: 'q1', position: 0, kind: 'single', prompt: 'Which berth?', context: null, choices: [{ label: 'Berth 2' }], recommendation: null, stopped: null, holds_up: [], state: 'open', answer: null, message_id: ID };
  const message = { id: ID, thread_id: ID, project_id: 'prj_a', reply_to: null, author: { kind: 'person' }, subject: 'Quay plan', body: 'The quay plan is ready.', created_at: AT, resolved_at: null, questions: [question], actions: [], attachments: [], tags: [] };
  const row = { thread_id: ID, subject: 'Quay plan', thread_name: null, latest_preview: null, created_at: AT, last_at: AT, resolved_at: null, sent: null, section: 'new', author: { kind: 'person' }, project: { id: 'prj_a', name: 'harbour' }, questions: { open: 1, picked: 0, holds_up: [] } };
  const thread = { thread_id: ID, project: { id: 'prj_a', name: 'harbour' }, subject: 'Quay plan', thread_name: null, resolved_at: null, messages: [message, { ...message, id: 'msg_b', questions: undefined }] };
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
          for (const asked of one.questions ?? []) expect([typeof asked.prompt, Array.isArray(asked.choices), Array.isArray(asked.holds_up), asked.answer]).toEqual(['string', true, true, null]);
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

test('one choice that cannot be read costs that choice', async () => {
  const { thread } = await opened(made(({ question }) => void (question.choices = [{ label: 'Berth 2' }, { label: 5 }, null, { label: 'Berth 3' }])));
  expect(thread.messages[0]!.questions![0]!.choices.map(({ label }) => label)).toEqual(['Berth 2', 'Berth 3']);
});

test('a message without an id is left out; a thread with no readable message is a failed read, never an empty thread', async () => {
  const { thread } = await opened(made(({ message }) => void (message.id = null)));
  expect(thread.messages.map((one) => one.id)).toEqual(['msg_b']);
  for (const messages of [null, 5, {}, [null]]) await expect(opened(made((parts) => void (parts.thread.messages = messages)))).rejects.toThrow('could not be read');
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
