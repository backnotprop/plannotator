// The reply's first line counts skips apart from answers, by the same rule as
// the answers section's "x of y answered" line. A Send made only of skips used
// to open with "Answered 3 questions." above "0 of 3 questions answered.".
import { describe, expect, test } from 'bun:test';
import { composeInboxReplyBody, INBOX_STILL_OPEN_LINE, inboxOtherStillOpenLine, inboxStillOpenLine, inboxStillOpenRevise } from './inbox-questions';
import type { InboxQuestionRecord } from './inbox-types';
import type { QuestionAnswer } from './question-block';

const question = (key: string, settled = false): InboxQuestionRecord =>
  ({
    key,
    position: Number(key.slice(1)),
    kind: 'single',
    prompt: `Question ${key}`,
    parsed: {
      line: 2,
      suggested_text: null,
      aliases: [null, null],
      choices: [
        { label: 'Yes', recommended: false, settled },
        { label: 'No', recommended: false, settled: false },
      ],
    },
  }) as unknown as InboxQuestionRecord;

const answer = (key: string, extra: Partial<QuestionAnswer>): QuestionAnswer => ({
  v: 1,
  key,
  kind: 'single',
  prompt: `Question ${key}`,
  selected: [],
  ...extra,
});

function body(questions: InboxQuestionRecord[], sent: QuestionAnswer[]) {
  const text = composeInboxReplyBody({ questions, sent, earlier: [], words: undefined });
  const first = text.split('\n')[0]!;
  const sectionAnswered = Number(/(\d+) of \d+ questions? answered/.exec(text)?.[1]);
  const sentenceAnswered = Number(/^Answered (\d+)/.exec(first)?.[1] ?? 0);
  return { first, sectionAnswered, sentenceAnswered };
}

describe('the reply sentence', () => {
  const qs = [question('q1'), question('q2'), question('q3')];
  test('skips only', () => {
    expect(body(qs, [answer('q1', { skipped: true }), answer('q2', { skipped: true }), answer('q3', { skipped: true })]).first).toBe('Skipped 3 questions.');
  });
  test('answers only', () => {
    expect(body(qs, [answer('q1', { selected: ['Yes'] }), answer('q2', { selected: ['No'] })]).first).toBe('Answered 2 questions.');
  });
  test('both', () => {
    expect(body(qs, [answer('q1', { selected: ['Yes'] }), answer('q2', { skipped: true }), answer('q3', { skipped: true })]).first).toBe('Answered 1 question, skipped 2.');
  });

  // Every combination: the first line's "Answered N" equals the section's "N of M answered".
  const cases: Array<[string, InboxQuestionRecord[], QuestionAnswer[]]> = [
    ['note only, open question', [question('q1')], [answer('q1', { note: 'later' })]],
    ['note only, settled question', [question('q1', true)], [answer('q1', { note: 'still yes' })]],
    ['skipped with a note', [question('q1')], [answer('q1', { skipped: true, note: 'no time' })]],
    ['skipped and selected', [question('q1')], [answer('q1', { skipped: true, selected: ['Yes'] })]],
    ['other text', [question('q1')], [answer('q1', { other: 'Neither' })]],
    ['settled question skipped', [question('q1', true)], [answer('q1', { skipped: true })]],
    ['mixed', qs, [answer('q1', { note: 'hm' }), answer('q2', { selected: ['Yes'] }), answer('q3', { skipped: true })]],
  ];
  for (const [name, questions, sent] of cases) {
    test(`agrees with the section: ${name}`, () => {
      const r = body(questions, sent);
      expect(r.sentenceAnswered).toBe(r.sectionAnswered);
      if (r.sectionAnswered === 0) expect(r.first.startsWith('Answered')).toBe(false);
    });
  }
});

describe('a reply that answers nothing (approval inbox-words-only-reply)', () => {
  const open = (key: string): InboxQuestionRecord =>
    ({ ...question(key), answer: null, revision: 0, sent_revision: 0, superseded_by: null }) as unknown as InboxQuestionRecord;
  test('the words, then the still-open line; no first line, no answers section', () => {
    const text = composeInboxReplyBody({ questions: [open('q0'), open('q1')], sent: [], earlier: [], words: ' Later. ' });
    expect(text).toBe(`Later.\n\nNo questions answered yet; all 2 are still open. Don't re-ask them; the person will answer in the Inbox. ${inboxStillOpenRevise(2)}`);
    expect(INBOX_STILL_OPEN_LINE.test(text.split('\n\n')[1]!)).toBe(true);
  });
  test('the line names supersedes, so an agent with a changed version of an open question replaces it instead of leaving it open', () => {
    const text = composeInboxReplyBody({ questions: [open('q0'), open('q1')], sent: [], earlier: [], words: 'Redo the designs.' });
    expect(text.split('\n\n')[1]).toContain('supersedes');
    expect(composeInboxReplyBody({ questions: [open('q0')], sent: [], earlier: [], words: 'Hm.' }).split('\n\n')[1]).toContain('supersedes');
  });
  test("every still-open line a reply stores is one the windows of 0.29.60 cut: a linked computer or a phone not updated never shows it as the person's words", () => {
    // Copied from v0.29.60. New words for the agent go in its wake (connection.ts `inboxWakeDetailsLine`).
    const RELEASED =
      /^(?:(?:No questions? answered yet|No new answers in this reply); .* still open\. Don't re-ask (?:it|them); the person will answer in the Inbox\.|You have \d+ other questions? open in this thread\. (?:It stays|They stay) open; the person will answer (?:it|them) in the Inbox\. Don't re-ask (?:it|them)\.)(?: If your work changed (?:it|one) \(new pictures, choices or words\), ask the new version and put the old one's id in supersedes, so its card closes\.)?$/;
    for (const questions of [[open('q0')], [open('q0'), open('q1')]]) {
      expect(inboxStillOpenLine(questions)).toMatch(RELEASED);
      expect(inboxOtherStillOpenLine(questions)).toMatch(RELEASED);
    }
  });
  test('a line a reply stored before the supersedes sentence came still reads as the store\'s, never as the person\'s words', () => {
    for (const old of [
      "No questions answered yet; all 2 are still open. Don't re-ask them; the person will answer in the Inbox.",
      "No question answered yet; it is still open. Don't re-ask it; the person will answer in the Inbox.",
      "No new answers in this reply; 2 questions are still open. Don't re-ask them; the person will answer in the Inbox.",
      "You have 1 other question open in this thread. It stays open; the person will answer it in the Inbox. Don't re-ask it.",
    ]) {
      expect(INBOX_STILL_OPEN_LINE.test(old)).toBe(true);
      // The person's own words after it are not the store's.
      expect(INBOX_STILL_OPEN_LINE.test(`${old} Also, see the new mock.`)).toBe(false);
    }
  });
  test('a superseded question is not counted; with none left open there is no line', () => {
    const gone = { ...open('q1'), superseded_by: { message_id: 'msg_x', key: null } } as unknown as InboxQuestionRecord;
    expect(composeInboxReplyBody({ questions: [open('q0'), gone], sent: [], earlier: [], words: 'Later.' })).toBe(
      `Later.\n\nNo question answered yet; it is still open. Don't re-ask it; the person will answer in the Inbox. ${inboxStillOpenRevise(1)}`,
    );
    expect(composeInboxReplyBody({ questions: [gone], sent: [], earlier: [], words: 'Later.' })).toBe('Later.');
  });
});

describe('a reply that answers some (approval inbox-explicit-skip)', () => {
  const open = (key: string, message_id = 'msg_a'): InboxQuestionRecord =>
    ({ ...question(key), message_id, answer: null, revision: 0, sent_revision: 0, superseded_by: null }) as unknown as InboxQuestionRecord;
  test('says how many other questions stay open, never counting the ones it sends', () => {
    const text = composeInboxReplyBody({ questions: [open('q0'), open('q1'), open('q2')], sent: [answer('q0', { selected: ['Yes'] })], earlier: [], words: undefined });
    const line = text.split('\n\n')[1]!;
    expect(line).toBe(`You have 2 other questions open in this thread. They stay open; the person will answer them in the Inbox. Don't re-ask them. ${inboxStillOpenRevise(2)}`);
    expect(INBOX_STILL_OPEN_LINE.test(line)).toBe(true);
  });
  test('one left: singular; none left: no line', () => {
    expect(composeInboxReplyBody({ questions: [open('q0'), open('q1')], sent: [answer('q0', { selected: ['Yes'] })], earlier: [], words: undefined }).split('\n\n')[1]).toBe(
      `You have 1 other question open in this thread. It stays open; the person will answer it in the Inbox. Don't re-ask it. ${inboxStillOpenRevise(1)}`,
    );
    expect(composeInboxReplyBody({ questions: [open('q0')], sent: [answer('q0', { selected: ['Yes'] })], earlier: [], words: undefined })).not.toContain('open in this thread');
  });
  test('answers on several messages: one section, a heading per message id; the still-open line counts the rest of the session', () => {
    const a = [open('q0', 'msg_a'), open('q1', 'msg_a')];
    const b = [open('q0', 'msg_b')];
    const text = composeInboxReplyBody({
      questions: [],
      sent: [],
      earlier: [],
      words: 'Go.',
      replyTo: 'msg_b',
      messages: [
        { message_id: 'msg_a', questions: a, sent: [answer('q0', { selected: ['No'] })], earlier: [] },
        { message_id: 'msg_b', questions: b, sent: [answer('q0', { selected: ['Yes'] })], earlier: [] },
      ],
      stillOpen: [...a, ...b, open('q0', 'msg_c')],
    });
    expect(text.split('\n\n').slice(0, 3)).toEqual([
      'Answered 2 questions.',
      'Go.',
      `You have 2 other questions open in this thread. They stay open; the person will answer them in the Inbox. Don't re-ask them. ${inboxStillOpenRevise(2)}`,
    ]);
    expect(text).toContain('## Answers to your questions\n\n### Your message msg_a\n\n1 of 2 questions answered.');
    expect(text).toContain('### Your message msg_b\n\n1 of 1 question answered.\n\n#### Q1.');
  });
});
