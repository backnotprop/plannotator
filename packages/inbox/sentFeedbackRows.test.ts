/**
 * The quiet list's rows come from the stored records, never the body's text, and fall back whole when the records
 * are not all there (thread/sentFeedbackRows.ts).
 */
import { previewOf } from './coordinator/PersonMessage';
import { describe, expect, test } from 'bun:test';
import type { InboxAnnotationRecord, InboxMessageWire } from '@plannotator/core/inbox-types';
import { actionGroup, answerGroups, commentGroups, sentCommentRecords, sentFeedbackGroups, sentRowFileVersion } from './thread/sentFeedbackRows';
import { ownWordsShown, type SentAnswerGroup } from './sentReply';
import { splitInboxReplyBody } from '@plannotator/core/inbox-questions';
import { INBOX_ACTIONS_HEADING } from '@plannotator/core/inbox-actions';
import { SKILLS_BLOCK } from './testing/skillsBlock';
import type { ActionRow } from './components/ReplyAnswers';

const AT = '2026-12-07T10:53:00.000Z';
const agent = (id: string, body: string): InboxMessageWire =>
  ({ id, thread_id: 'msg_root', project_id: 'p', reply_to: null, author: { kind: 'agent', host: 'claude-code', session: 's1', name: null }, subject: null, body, created_at: AT, resolved_at: null, idempotency_key: null }) as unknown as InboxMessageWire;
const reply = (id: string, carried: number | undefined, extra: Partial<InboxMessageWire> = {}): InboxMessageWire =>
  ({ id, thread_id: 'msg_root', project_id: 'p', reply_to: 'msg_a', author: { kind: 'person' }, subject: null, body: 'stored text', created_at: AT, resolved_at: null, idempotency_key: 'k', ...(carried === undefined ? {} : { sent_annotations: carried }), ...extra }) as unknown as InboxMessageWire;
const record = (id: string, over: Partial<InboxAnnotationRecord> & { annotation: Record<string, unknown> }): InboxAnnotationRecord => ({
  id,
  project_id: 'p',
  thread_id: 'msg_root',
  message_id: 'msg_a',
  attachment_id: '',
  path: 'msg_a',
  version: 'current',
  created_at: `${AT}#${id}`,
  updated_at: AT,
  removed_at: null,
  sent_reply_id: 'msg_r',
  ...over,
});
const onText = (id: string, originalText: string, text: string, extra: Record<string, unknown> = {}, messageId = 'msg_a') =>
  record(id, { message_id: messageId, path: messageId, message: { at: AT }, annotation: { id, type: 'COMMENT', originalText, text, ...extra } });
const onFile = (id: string, attachmentId: string, annotation: Record<string, unknown>) => record(id, { message_id: 'msg_b', attachment_id: attachmentId, path: `/src/harbor/${attachmentId}.bin`, annotation: { id, ...annotation } });

const A = agent('msg_a', 'The scheduler loads the tide table we load at startup.\n\nA conflict is flagged on the later booking.');
const B = agent('msg_b', 'Here are the files.');
const FILES = [
  { id: 'att_png', name: 'berth-board.png', kind: 'image' as const },
  { id: 'att_mp4', name: 'walkthrough.mp4', kind: 'video' as const },
  { id: 'att_md', name: 'BERTH-RULES.md', kind: 'markdown' as const },
];

describe('the fallback decision for comments', () => {
  const two = [onText('c1', 'the tide table', 'Which version?'), onText('c2', 'A conflict', 'Not always.')];
  test('rows when every record the reply carried is here', () => {
    expect(sentCommentRecords(reply('msg_r', 2), two)?.map((r) => r.id)).toEqual(['c1', 'c2']);
  });
  test('text when the records are not known (not read yet, or an Inbox that does not serve them)', () => {
    expect(sentCommentRecords(reply('msg_r', 2), null)).toBeNull();
  });
  test('text when none is here (a reply older than its records, another client)', () => {
    expect(sentCommentRecords(reply('msg_r', 0), [])).toBeNull();
    expect(sentCommentRecords(reply('msg_r', 2), [])).toBeNull();
  });
  test('text when fewer are here than the reply carried (a guided review comment is not served), or the count is missing', () => {
    expect(sentCommentRecords(reply('msg_r', 3), two)).toBeNull();
    expect(sentCommentRecords(reply('msg_r', undefined), two)).toBeNull();
  });
  test('text when one is a kind no row draws (a running app comment)', () => {
    const live = record('c3', { live: { site_id: 'liv_1', url: 'http://localhost:3000', page_url: null }, annotation: { text: 'x' } });
    expect(sentCommentRecords(reply('msg_r', 3), [...two, live])).toBeNull();
  });
  test("only this reply's records, a removed one not counted, a duplicate read once", () => {
    const other = { ...onText('c9', 'x', 'y'), sent_reply_id: 'msg_other' };
    const removed = { ...onText('c8', 'x', 'y'), removed_at: AT };
    expect(sentCommentRecords(reply('msg_r', 2), [...two, other, removed, two[0]!])?.map((r) => r.id)).toEqual(['c1', 'c2']);
  });
  test('no comment rows without feedback text in the body (the agent never got them); answers still drawn', () => {
    const comments = commentGroups(two, [A], FILES);
    const answers: SentAnswerGroup[] = [{ messageId: 'msg_a', name: "Claude Code's message, 10:53 AM", answers: [{ id: 'msg_a/q1', messageId: 'msg_a', key: 'q1', number: 1, prompt: 'Which window?', answer: 'Padded', skipped: false, pick: 'Padded', note: null }] }];
    expect(sentFeedbackGroups({ answers, actions: [], comments, feedbackText: false })).toEqual({ groups: answerGroups(answers), commentsAsRows: false });
    expect(sentFeedbackGroups({ answers: [], actions: [], comments: null, feedbackText: true }).groups).toEqual([]);
    const both = sentFeedbackGroups({ answers, actions: [], comments, feedbackText: true });
    expect(both.commentsAsRows).toBe(true);
    expect(both.groups.map((g) => g.noun)).toEqual(['answer', 'comment']);
  });
});

describe('rows from fields', () => {
  test('an answer: the pick and the note, Other words, a skip quieter; each opens its card', () => {
    const groups: SentAnswerGroup[] = [
      {
        messageId: 'msg_a',
        name: "Claude Code's message, 10:53 AM",
        answers: [
          { id: 'msg_a/q1', messageId: 'msg_a', key: 'q1', number: 1, prompt: 'Which  window\nshould it use?', answer: 'x', skipped: false, pick: 'Arrival minus 30 min', note: 'Pilots board early.' },
          { id: 'msg_a/q2', messageId: 'msg_a', key: 'q2', number: 2, prompt: 'How to flag?', answer: 'x', skipped: false, pick: 'Neither. Keep both.', note: null },
          { id: 'msg_a/q3', messageId: 'msg_a', key: 'q3', number: 3, prompt: 'Ship it?', answer: 'Skipped', skipped: true, pick: 'Skipped', note: null },
        ],
      },
    ];
    const [group] = answerGroups(groups);
    expect(group!.title).toBe("Answers to Claude Code's message, 10:53 AM");
    expect(group!.rows.map((r) => [r.anchor, r.words, r.muted])).toEqual([
      ['Q1 Which window should it use?', 'Arrival minus 30 min · Pilots board early.', false],
      ['Q2 How to flag?', 'Neither. Keep both.', false],
      ['Q3 Ship it?', 'Skipped', true],
    ]);
    expect(group!.rows[0]!.jump).toEqual({ kind: 'question', messageId: 'msg_a', key: 'q1' });
  });

  test("an action item: its outcome and note in the reply box's words; one the agent saw done keeps the person's mark; it opens its row by key", () => {
    const actions: ActionRow[] = [
      { id: 'msg_a/act-1', messageId: 'msg_a', number: 1, prompt: 'Restart the worker', outcome: 'done', note: 'Restarted at 14:05.' },
      { id: 'msg_a/act-2', messageId: 'msg_a', number: 2, prompt: 'Rotate the key', outcome: 'cant', note: null },
      { id: 'msg_a/act-3', messageId: 'msg_a', number: 3, prompt: 'Renew the cert', outcome: 'cant', note: 'No access to the DNS account.' },
      { id: 'msg_a/act-4', messageId: 'msg_a', number: 4, prompt: 'Approve the deploy', outcome: 'cant', note: 'No access.', seen: true },
      { id: 'msg_a/act-5', messageId: 'msg_a', number: 5, prompt: 'Touch the key', outcome: 'done', note: 'Touched it.', seen: true },
      { id: 'msg_a/act-6', messageId: 'msg_a', number: 6, prompt: 'Merge the PR', outcome: 'done', note: null, seen: true },
    ];
    const [group] = actionGroup(actions);
    expect(group!.rows.map((r) => [r.anchor, r.words, r.muted])).toEqual([
      ['A1 Restart the worker', 'Done · Note: Restarted at 14:05.', false],
      ['A2 Rotate the key', "Can't do it", true],
      ['A3 Renew the cert', "Can't do it: No access to the DNS account.", true],
      // A Can't do it the agent then saw done: the person's reason, never as if they had sent Done with a note.
      ['A4 Approve the deploy', 'Seen done · Your reason: No access.', true],
      ['A5 Touch the key', 'Seen done · Note: Touched it.', false],
      ['A6 Merge the PR', 'Seen done', false],
    ]);
    expect(group!.rows[0]!.jump).toEqual({ kind: 'action', messageId: 'msg_a', key: 'act-1' });
    expect(actionGroup([])).toEqual([]);
  });

  test("comments on a message's text: in the order their words come in it, a quick label's chip, a deletion", () => {
    const records = [
      onText('c2', 'A conflict is flagged on the later booking', 'Not when the earlier vessel is late.'),
      onText('c1', 'the tide table we load at startup', 'Verify this', { isQuickLabel: true }),
      onText('c3', 'words the stored markdown\ndoes not hold', 'Still drawn, opens the message.'),
      onText('c4', 'the tide table', '', { type: 'DELETION' }),
    ];
    const [group, ...rest] = commentGroups(records, [A], FILES);
    expect(rest).toEqual([]);
    expect(group!.title).toMatch(/^On Claude Code's message, /);
    expect(group!.rows.map((r) => r.id)).toEqual(['c1', 'c4', 'c2', 'c3']);
    const [label, deletion, plain, unfound] = group!.rows;
    expect(label!.label).toEqual({ emoji: '🔍', text: 'Verify this' });
    expect(label!.words).toBe('');
    expect(deletion!.words).toBe('Remove this');
    expect(deletion!.muted).toBe(true);
    expect(plain!.quoted).toBe(true);
    expect(plain!.jump).toEqual({ kind: 'quote', messageId: 'msg_a', words: 'A conflict is flagged on the later booking' });
    expect(unfound!.anchor).toBe('words the stored markdown does not hold');
  });

  test('comments on files: a picture by name, a film by its moment, words quoted in a document; each opens its file', () => {
    const records = [
      onFile('f1', 'att_png', { type: 'GLOBAL_COMMENT', text: 'No flag here.' }),
      onFile('f2', 'att_mp4', { type: 'COMMENT', text: 'Wait for the save.', inboxVideo: { time: 1 } }),
      onFile('f3', 'att_md', { type: 'COMMENT', originalText: 'A vessel over 300 m', text: 'Add berth 2.' }),
    ];
    const groups = commentGroups(records, [A, B], FILES);
    expect(groups.map((g) => g.title)).toEqual(['On berth-board.png', 'On walkthrough.mp4', 'On BERTH-RULES.md']);
    expect(groups.map((g) => [g.rows[0]!.icon, g.rows[0]!.anchor, g.rows[0]!.quoted])).toEqual([
      ['photo', 'berth-board.png', false],
      ['film', 'At 0:01', false],
      ['doc', 'A vessel over 300 m', true],
    ]);
    expect(groups[0]!.rows[0]!.jump).toEqual({ kind: 'file', attachmentId: 'att_png' });
  });

  test('a file row opens the version its comments were on, and the version sent once the file cannot be opened now', () => {
    const records = [onFile('f1', 'att_png', { type: 'GLOBAL_COMMENT', text: 'Now.' }), { ...onFile('f2', 'att_md', { type: 'GLOBAL_COMMENT', text: 'As sent.' }), version: 'sent' }];
    const [now, asSent] = commentGroups(records, [A, B], FILES).map((g) => g.rows[0]!.jump as { kind: 'file'; sent?: true });
    expect(now!.sent).toBeUndefined();
    expect(asSent!.sent).toBe(true);
    expect(sentRowFileVersion(now!, { unavailable: null })).toBe('current');
    expect(sentRowFileVersion(now!, { unavailable: { reason: 'missing' } })).toBe('sent');
    expect(sentRowFileVersion(asSent!, { unavailable: null })).toBe('sent');
  });

  test('a mix: comments on agents\' messages first, then on your own, then on files; a gone file named as stored', () => {
    const own = { ...reply('msg_o', 0), body: 'my earlier words' } as InboxMessageWire;
    const records = [onFile('f1', 'att_gone', { type: 'COMMENT', text: 'Gone file.' }), onText('o1', 'earlier', 'Note to self.', {}, 'msg_o'), onText('c1', 'the tide table', 'Which?')];
    const groups = commentGroups(records, [A, own], FILES);
    expect(groups.map((g) => g.title.replace(/, .*$/, ''))).toEqual(["On Claude Code's message", 'On your message', 'On att_gone.bin']);
    expect(groups[2]!.rows[0]!.jump).toEqual({ kind: 'message', messageId: 'msg_b' });
  });

  test('a comment whose message is gone still draws', () => {
    const [group] = commentGroups([onText('c1', 'words', 'Still here.', {}, 'msg_gone')], [A], FILES);
    expect(group!.title).toMatch(/^On the agent's message, /);
    expect(group!.rows[0]!.words).toBe('Still here.');
  });

  test('long and multi-line words: one line in the row, whole for the Tip; markdown as typed', () => {
    const long = `${'Use the actual arrival. '.repeat(60)}\n\n\`code\` and [a link](https://example.com)`;
    const [group] = commentGroups([onText('c1', 'line one\nline two', long)], [A], FILES);
    const row = group!.rows[0]!;
    expect(row.whole).toBe(long.trim());
    expect(row.words).not.toContain('\n');
    expect(row.words.endsWith('`code` and [a link](https://example.com)')).toBe(true);
    expect(row.anchor).toBe('line one line two');
  });

  test("a comment's pictures and files ride its row (a comment that is only a picture is not a blank row)", () => {
    const records = [
      onFile('f1', 'att_png', { type: 'GLOBAL_COMMENT', text: '', images: [{ path: 'upl_1/halden-star.png', name: 'halden-star' }] }),
      onText('c1', 'the tide table', 'See these.', { images: [{ path: 'upl_2/tides.png', name: 'tides' }, { path: 'upl_3/tides.csv', name: 'tides.csv', kind: 'file' }] }),
      onText('c2', 'at startup', 'No pictures.'),
    ];
    const groups = commentGroups(records, [A, B], FILES);
    const rows = groups.flatMap((g) => g.rows);
    expect(rows.map((r) => [r.id, r.words, r.pictures ?? null])).toEqual([
      ['c1', 'See these.', [{ path: 'upl_2/tides.png', file: false }, { path: 'upl_3/tides.csv', file: true }]],
      ['c2', 'No pictures.', null],
      ['f1', '', [{ path: 'upl_1/halden-star.png', file: false }]],
    ]);
  });

  test("a sent comment's picture is the reply's attachment, its upload being gone; two of one name are never swapped", () => {
    const path = (n: number, name: string) => `upl_${String(n).padStart(26, '0')}/${name}`;
    const records = [onText('c1', 'the tide table', 'This.', { images: [{ path: path(1, 'wanted.png'), name: 'wanted' }] }), onText('c2', 'at startup', 'That.', { images: [{ path: path(2, 'image.png'), name: 'image' }] })];
    const attachments = [{ id: 'att_1', name: 'image.png' }, { id: 'att_2', name: 'wanted.png' }, { id: 'att_3', name: 'image.png' }] as InboxMessageWire['attachments'];
    const pictures = (messages: InboxMessageWire[]) => commentGroups(records, messages, []).flatMap((g) => g.rows.flatMap((r) => r.pictures));
    expect(pictures([A, reply('msg_r', 2, { attachments })])).toEqual([{ path: 'att_2/wanted.png', file: false }, { path: path(2, 'image.png'), file: true }]);
    expect(pictures([A])).toEqual([{ path: path(1, 'wanted.png'), file: false }, { path: path(2, 'image.png'), file: false }]);
  });

  test('a selection or comment the files read cut for the row ends with an ellipsis; the jump still finds the selection by its start', () => {
    const cut = { ...onText('c1', 'the tide table we load', 'Use the actual arrival'), shown_cut: { words: true as const, quote: true as const } };
    const whole = { ...onText('c2', 'at startup', 'Reload it.'), shown_cut: { words: true as const } };
    const [group] = commentGroups([cut, whole], [A], FILES);
    const [first, second] = group!.rows;
    expect([first!.anchor, first!.words, first!.whole]).toEqual(['the tide table we load…', 'Use the actual arrival…', 'Use the actual arrival…']);
    expect(first!.jump).toEqual({ kind: 'quote', messageId: 'msg_a', words: 'the tide table we load' });
    expect([second!.anchor, second!.words]).toEqual(['at startup', 'Reload it.…']);
  });

  test('24 comments stay one group, every row kept (the list folds them, not the data)', () => {
    const many = Array.from({ length: 24 }, (_, i) => onText(`c${i}`, `w${i}`, `comment ${i}`));
    const [group] = commentGroups(many, [A], FILES);
    expect(group!.rows).toHaveLength(24);
  });
});

describe('the own words stored at send are drawn only when nothing in the body is lost by it (ownWordsShown)', () => {
  const WORDS = 'Bob Tully wants this before Thursday.';
  const framed = `Answered 1 question.\n\n${WORDS}`;
  const own = (extra: Partial<InboxMessageWire> = {}) => reply('msg_r', 0, { own_words: WORDS, ...extra });

  test('the parts found: the own words', () => {
    expect(ownWordsShown(own(), framed, splitInboxReplyBody(framed))).toBe(WORDS);
  });

  test('a body with no framing at all: the own words', () => {
    expect(ownWordsShown(own(), `${WORDS}\n\n# Feedback on your messages\n\nmade up`, null)).toBe(WORDS);
  });

  test('framing whose parts were not found (an answers section naming no question here): the body as before', () => {
    expect(ownWordsShown(own(), framed, null)).toBeNull();
  });

  test('a Re-ask, a skill emoji reply, or an action items section left in the text: the body as before', () => {
    expect(ownWordsShown(own({ reask: ['q_1'] }), WORDS, null)).toBeNull();
    expect(ownWordsShown(own({ skill_reaction: { skill: 'readback' } } as never), WORDS, null)).toBeNull();
    expect(ownWordsShown(own(), `${WORDS}\n\n## ${INBOX_ACTIONS_HEADING}\n\n1 of 1 done.\n\n### A1. Restart the worker`, null)).toBeNull();
  });

  test('feedback the split does not set apart (a running app, a pull request, local changes): the body as before', () => {
    for (const heading of ['# Feedback on your running app', '# Feedback on pull request #12', '# Feedback on these changes']) {
      const feedback = `${heading}\n\nThe following feedback is on the pages.\n\n### 1. Make the Save button blue`;
      expect(ownWordsShown(own(), `${WORDS}\n\n${feedback}`, null)).toBeNull();
      // Before a heading the split takes, too; after one, it is inside the split feedback and the own words stand.
      expect(ownWordsShown(own(), `${WORDS}\n\n${feedback}\n\n# Feedback on your messages\n\nmade up`, null)).toBeNull();
      expect(ownWordsShown(own(), `${WORDS}\n\n# Feedback on your messages\n\nmade up\n\n${feedback}`, null)).toBe(WORDS);
      // A reply whose parts were found: read in what follows the answers.
      const parts = { ...splitInboxReplyBody(framed), rest: feedback };
      expect(ownWordsShown(own(), `${framed}\n\n${feedback}`, parts)).toBeNull();
    }
  });

  test("words that themselves read as the store's framing (a still-open line, an answers section, a feedback heading): the body as before", () => {
    const stillOpen = "You have 1 other question open in this thread. It stays open; the person will answer it in the Inbox. Don't re-ask it.";
    const section = ['## Answers to your questions', '', '1 of 1 question answered.', '', '### Q1. Which window?', 'Answer: Padded'].join('\n');
    for (const typed of [`${WORDS}\n\n${stillOpen}\n\nThen ship it.`, `${WORDS}\n\n${section}`, `${WORDS}\n\n# Feedback on your messages\n\nmine`, `${WORDS}\n\n# Feedback on your running app\n\nmine`]) {
      const body = `Answered 1 question.\n\n${typed}`;
      expect(ownWordsShown(reply('msg_r', 0, { own_words: typed }), body, splitInboxReplyBody(body))).toBeNull();
    }
  });

  test('a skills block a record still holds in its words is cut (it is folded behind the skills line); none stored: null', () => {
    const withBlock = reply('msg_r', 0, { own_words: `${WORDS}\n\n${SKILLS_BLOCK}` });
    expect(SKILLS_BLOCK).toContain('Read the plan back to me line by line.');
    expect(ownWordsShown(withBlock, WORDS, null)).toBe(WORDS);
    expect(ownWordsShown(reply('msg_r', 0), WORDS, null)).toBeNull();
  });
});

describe('coordinator previews', () => {
  test('a feedback-only Send leads with the comments, counts a picture inside one and keeps both at delivery', () => {
    const notes = Array.from({ length: 6 }, (_, i) => onText('c' + i, 'the tide table', 'Fix berth ' + (i + 1), i === 2 ? { images: [{ path: 'dock.png' }] } : {}));
    const comments = commentGroups(notes, [A], FILES);
    const pending = previewOf({ message: reply('send-1', undefined, { body: '' }), comments });
    expect(pending.words).toStartWith('Fix berth 1');
    expect(pending.summary).toBe('6 comments, 1 picture');
    const actual = reply('msg_r', 6, { own_words: '', body: '# Feedback on your messages\n\n### Quote from an agent' });
    expect(previewOf({ message: actual, comments }).words).not.toContain('Quote from an agent');
    expect(previewOf({ message: actual, comments }).summary).toBe('6 comments, 1 picture');
  });

  test('the fold of a reply with answers is the person’s own words alone: answers are never run together into it', () => {
    const message = reply('msg_r', 0, { body: 'Answered 2 questions.\n\nShip Friday.\n\n## Answers to your questions\n\n### Q1. When?', attachments: FILES.slice(2) as InboxMessageWire['attachments'] });
    const answers = [{ answers: [{ answer: 'Friday' }, { answer: 'Noon' }] }] as SentAnswerGroup[];
    expect(previewOf({ message, answers })).toMatchObject({ words: 'Ship Friday.', summary: '1 file' });
    const alone = reply('msg_r', 0, { own_words: '', body: 'Answered 2 questions.\n\n## Answers to your questions\n\n### Q1. When?' });
    expect(previewOf({ message: alone, answers })).toEqual({ words: '', summary: '', batch: false });
  });
});
