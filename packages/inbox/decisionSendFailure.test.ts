/**
 * Decision mode: what a group's failed Send says (decisions/questionChanged.ts `sendFailure`). Refused because a
 * question changed after the window read it, with nothing of the group sent, it is the owner's approved line and its
 * Try again shows that question. When one of the group's replies already went, the chip says how much went and the
 * red line is the partial-send one, never "Not sent." beside "1 of 2 replies sent".
 *
 * What regresses if this fails: a partial send told "Not sent.", or a Try again after it that shows a card instead of
 * sending the rest (or the other way round for a Send that sent nothing).
 */
import { expect, test } from 'bun:test';
import { InboxApiError } from './apiError';
import { failedWords } from './decisions/model';
import { QUESTION_CHANGED_WORDS, sendFailure } from './decisions/questionChanged';

const changed = () => new InboxApiError(409, 'question_revision_conflict', 'Question q-fern changed since you read it (revision 3).');

test("refused because the question changed and nothing of the group went: the approved line, and Try again shows it", () => {
  const failure = sendFailure(changed(), 0, 1);
  expect(failure.result).toBe('changed');
  expect(failure.send.changed).toBe(true);
  expect(failure.send.error).toBe(QUESTION_CHANGED_WORDS);
  expect(failure.send.sent).toBeUndefined();
});

test('refused so after one of two replies went: told as a partial send, and Try again sends the rest', () => {
  const failure = sendFailure(changed(), 1, 2);
  expect(failure.result).toBe('failed');
  expect(failure.send.changed).toBeUndefined();
  expect(failure.send.error).not.toBe(QUESTION_CHANGED_WORDS);
  expect(failedWords(failure.send)).toContain('1 of 2');
});

test('any other refusal keeps its own reason', () => {
  const failure = sendFailure(new InboxApiError(400, 'validation_error', 'Laptop refused it.'), 0, 1);
  expect(failure.result).toBe('failed');
  expect(failure.send.changed).toBeUndefined();
  expect(failure.send.error).toContain('Laptop refused it');
});
