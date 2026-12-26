/**
 * What an error toast says (design record "inbox-toasts-break-fixes"): the
 * Inbox's own sentence, plain words when the Inbox did not answer, and the
 * caller's fallback for a program's own error. The cause itself goes to the
 * console, never the toast.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { InboxApiError, InboxHeldError } from './api';
import { readJson } from './apiError';
import { ackErrorToast, errorText, errorToast, INBOX_UNREACHABLE, NOT_SAVED } from './toastError';
import { rememberLocal, rememberMachine, setLinkedMachines } from './inboxUrl';

const FALLBACK = 'The thread did not change.';
const realWarn = console.warn;
let warned: unknown[][] = [];

afterEach(() => {
  console.warn = realWarn;
  warned = [];
});

function captureWarn() {
  console.warn = (...args: unknown[]) => void warned.push(args);
}

describe('errorText', () => {
  test("the Inbox's own sentence, as it said it", () => {
    expect(errorText(new InboxApiError(409, 'thread_resolved', 'This thread is archived. Reopen it to reply.'), FALLBACK)).toBe('This thread is archived. Reopen it to reply.');
    expect(errorText(new InboxApiError(500, 'internal_error', '  '), FALLBACK)).toBe(FALLBACK);
  });

  test('an id in a refusal never reaches the person: what it is about, in plain words', async () => {
    const said = async (code: string, error: string) => errorText(await readJson(Response.json({ code, error }, { status: 409 })).catch((cause) => cause), FALLBACK);
    expect(await said('action_closed', 'Action item a-7ae106ee is superseded: it can no longer be marked.')).toBe('That action item no longer applies.');
    expect(await said('action_closed', 'Action item a-7ae106ee is closed: it can no longer be marked.')).toBe('That action item is already done.');
    expect(await said('question_already_sent', 'The answer to q-ffa3359b was already sent.')).toBe('That question was already answered.');
    expect(await said('message_not_found', 'No message msg_01MAG9KQEPCYRRJFV9PCFRAN5Q.')).toBe('That message is no longer there.');
    expect(await said('later_code', 'Card crd_01MAG9KQEPCYRRJFV9PCFRAN5Q moved.')).toBe('The Inbox refused it.');
    expect(await said('validation_error', 'No folder /Users/dana/a-project here.')).toBe('No folder /Users/dana/a-project here.');
  });

  test('a fetch that never reached the Inbox, in each browser\'s words: plain words and what to do', () => {
    for (const message of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.', 'The network connection was lost.']) {
      expect(errorText(new TypeError(message), FALLBACK)).toBe(INBOX_UNREACHABLE);
    }
  });

  test("a program's own error, or no error at all: the caller's words, never the program's", () => {
    expect(errorText(new TypeError("Cannot read properties of undefined (reading 'id')"), FALLBACK)).toBe(FALLBACK);
    expect(errorText(new SyntaxError('Unexpected token < in JSON at position 0'), FALLBACK)).toBe(FALLBACK);
    expect(errorText('SQLITE_BUSY: database is locked', FALLBACK)).toBe(FALLBACK);
    expect(errorText(undefined, FALLBACK)).toBe(FALLBACK);
    expect(errorText(new Error(''), FALLBACK)).toBe(FALLBACK);
  });

  test('a refusal with no words never shows its status: the caller\'s line, else "That didn\'t save."', () => {
    const wordless = (status: number) => new InboxApiError(status, 'error', `The Inbox answered ${status}.`);
    for (const status of [0, 404, 409, 500, 502]) {
      expect(errorText(wordless(status), 'The pin did not change.')).toBe('The pin did not change.');
      expect(errorToast(wordless(status), '').lead).toBe(NOT_SAVED);
    }
    expect(errorText(new TypeError('Failed to fetch'), '')).not.toMatch(/\d/);
    expect(errorText(new InboxApiError(409, 'thread_resolved', 'This thread is archived.'), '')).toBe('This thread is archived.');
    expect(errorText(new InboxApiError(404, 'error', 'No artifact att_01K2ABC in msg_01K2XYZ.'), 'The pin did not change.', { plain: true })).toBe('The pin did not change.');
    const aside = new InboxApiError(409, 'ask_damaged', "This thread's conversation was damaged, so it was set aside at ~/.plannotator/inbox/ask/msg_01MAG9KQEPCYRRJFV9PCFRAN5Q.json.1766500000000.bad. Your question was not saved. Ask again to start a new conversation.");
    expect(errorText(aside, 'That question did not go through.')).toBe('This chat was damaged, so it was set aside. Your question was not saved. Ask again to start a new chat.');
  });

  test("a plain Error the window raised itself keeps its words", () => {
    expect(errorText(new Error('Pick a project first.'), FALLBACK)).toBe('Pick a project first.');
  });
});

describe('errorToast', () => {
  test('a warning that may wrap; what the toast does not say goes to the console', () => {
    captureWarn();
    const cause = new TypeError('Failed to fetch');
    expect(errorToast(cause, FALLBACK)).toEqual({ icon: 'warn', lead: INBOX_UNREACHABLE, wrap: true });
    expect(warned).toHaveLength(1);
    expect(warned[0]![1]).toBe(cause);
  });

  test('a write held for another machine did not fail: the clock, its own words, nothing logged', () => {
    captureWarn();
    const held = new InboxHeldError({} as ConstructorParameters<typeof InboxHeldError>[0], { name: 'Studio Mac', state: 'offline' } as ConstructorParameters<typeof InboxHeldError>[1]);
    expect(errorToast(held, FALLBACK)).toEqual({ icon: 'clock', lead: 'Waiting for Studio Mac: this applies when Studio Mac is back.', wrap: true });
    expect(warned).toHaveLength(0);
  });

  test("the Inbox's own answer is the whole story: nothing logged", () => {
    captureWarn();
    expect(errorToast(new InboxApiError(404, 'thread_not_found', 'This thread is gone.'), FALLBACK).lead).toBe('This thread is gone.');
    expect(warned).toHaveLength(0);
  });
});

describe('a reaction a linked machine refused', () => {
  const far = 'ibx_01M8A00000000000000000FAR1';
  const msg = 'msg_01M8A00000000000000000003';
  afterEach(() => {
    rememberLocal([msg]);
    setLinkedMachines([]);
  });

  test('an older Inbox’s refusal of a reaction on an earlier message says that machine needs an update, not its words', () => {
    rememberMachine([msg], far);
    setLinkedMachines([{ id: far, name: 'Mini', state: 'online' }]);
    const stale = new InboxApiError(409, 'ack_stale', 'A newer message arrived in this thread; read it first.');
    expect(ackErrorToast(stale, msg).lead).toBe('Mini needs an update to react to this message');
    expect(ackErrorToast(new InboxApiError(409, 'ack_after_reply', 'You already replied in this thread after this message.'), msg).lead).toBe('Mini needs an update to react to this message');
  });

  test('any other refusal keeps the Inbox’s own words', () => {
    rememberMachine([msg], far);
    const open = new InboxApiError(409, 'question_open', 'A question here waits on you: answer it, or Mark read.');
    expect(ackErrorToast(open, msg).lead).toBe('A question here waits on you: answer it, or Mark read.');
  });
});
