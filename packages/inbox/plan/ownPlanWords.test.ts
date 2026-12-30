/** The person's own Start or Send back of a plan, everywhere the window says it in a line: never the line the agent reads. */
import { expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { inboxPlanReplyLead } from '@plannotator/core/inbox-actions';
import { threadNotes } from '../contextNotes/model';
import { previewOf } from '../coordinator/PersonMessage';
import { originalOf } from '../coordinator/ReplyContext';
import { messageMarkdown } from '../copyMarkdown';
import { messagePeekText } from '../floaters/model';
import { quoteLineText } from '../replyQuote';

const PLAN = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMB';

function reply(outcome: 'start' | 'send_back', words: string, changed: boolean): InboxMessageWire {
  const decisions = changed ? [{ key: 1, title: 'When to count', from: 'Before opening', to: 'After the last customer' }] : [];
  const lead = inboxPlanReplyLead({ outcome, message_id: PLAN, version: 1, comments: 0, steps: 3, checklist: outcome === 'start', changes: decisions });
  return {
    id: 'msg_01M4XXVG0ZCPSD10B1KPG7DPMC', project_id: 'prj_1', thread_id: PLAN, reply_to: PLAN, author: { kind: 'person' }, subject: null,
    body: [lead, words].filter(Boolean).join('\n\n'), own_words: words, created_at: '2026-12-28T13:13:00.000Z', resolved_at: null, idempotency_key: 'k',
    plan_result: { message_id: PLAN, outcome, version: 1, comments: 0, ...(changed ? { decisions } : {}), at: '2026-12-28T13:13:00.000Z' },
  };
}

const PLACES: Record<string, (message: InboxMessageWire) => string> = {
  'the line of a quote': (message) => quoteLineText(message, undefined),
  'the peek of a draft window': messagePeekText,
  'the link to it in a coordinator chat': (message) => originalOf(message, new Map()).text,
  'its folded bubble in a coordinator chat': (message) => previewOf({ message }).words,
  'its copy': messageMarkdown,
};

for (const [place, said] of Object.entries(PLACES))
  test(`${place} says what the person did`, () => {
    const flat = (message: InboxMessageWire) => said(message).replace(/\s+/g, ' ');
    expect(flat(reply('start', '', true))).toBe('Started the plan with 1 change');
    expect(flat(reply('send_back', 'Count the cellar too.', false))).toBe('Sent the plan back Count the cellar too.');
  });

test("a review note says nothing of what was asked when it answers a plan's Start", () => {
  const review = { id: 'r1', body: 'review', author: { kind: 'agent' }, guide: { review: true } };
  const note = { id: 'a1', body: ':::note a.ts#L1\nHere.\n:::', author: { kind: 'agent' }, reply_to: 'msg_01M4XXVG0ZCPSD10B1KPG7DPMC' };
  const files = [{ path: 'a.ts', patch: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n+one\n' }];
  const [drawn] = threadNotes({ messages: [review, reply('start', '', false), note], reviewId: 'r1', files, agent: () => 'Claude', round: () => 1, earlier: () => undefined });
  expect(drawn).toMatchObject({ text: 'Here.' });
  expect(drawn).not.toHaveProperty('asked');
});
