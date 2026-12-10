import { describe, expect, test } from 'bun:test';
import { contextWithoutDetails, contextWithoutWaits, parseQuestionBlock } from './question-block';

const HARBOR = [
  'Delete the old prototype on Cloudflare?',
  'Goal: Stop paying for the old prototype without touching the new app',
  'Stakes: frees the old addresses and ends the $5 a month bill',
  'Holds up: Closing the old Cloudflare account',
  'Reversible: no — deleted Workers and buckets cannot be brought back',
  'Assumes: Nobody outside the team still opens the old addresses; Nothing in harbor-old-exports needs keeping',
  'Shows: ![Traffic, last 14 days](traffic.png) 0 requests to the old addresses',
  'Shows: ![November bill](bill.png) the $5 it costs each month',
  '',
  'The last 14 days show 0 requests to the old addresses.',
  '',
  'Details: What would be deleted: 4 Workers, 3 buckets, 1 cache, 1 connection',
  '- **4 Workers** and their addresses',
  '- **3 storage buckets**',
  '',
  'Kept, on purpose: the database itself.',
  '',
  '- [ ] Yes, delete everything listed',
  '- [ ] Delete the Workers and addresses, but keep the buckets and cache for now',
  "- [ ] Don't delete anything yet",
  '',
  'Recommended: Yes, delete everything listed',
  'Why: 0 requests in 14 days, and the database stays, so nothing you use is lost.',
].join('\n');

describe('Details: the fold before the choices', () => {
  test('the summary is the line, the body every line after it up to the choices', () => {
    const q = parseQuestionBlock('question', HARBOR)!;
    expect(q.details).toEqual({
      summary: 'What would be deleted: 4 Workers, 3 buckets, 1 cache, 1 connection',
      body: '- **4 Workers** and their addresses\n- **3 storage buckets**\n\nKept, on purpose: the database itself.',
    });
    // Additive: the lines stay in the context, and the key, labels and recommendation are the parse without it.
    expect(q.context).toContain('Details: What would be deleted');
    const without = parseQuestionBlock('question', HARBOR.replace('Details: ', 'Detail '))!;
    expect([q.key, q.choices.map((c) => c.label), q.recommendation]).toEqual([without.key, without.choices.map((c) => c.label), without.recommendation]);
  });

  test('the card leaves the fold out of the context it draws; the sentence before it stays', () => {
    const q = parseQuestionBlock('question', HARBOR)!;
    expect(contextWithoutDetails(contextWithoutWaits(q.context), q.details!)).toBe('The last 14 days show 0 requests to the old addresses.');
  });

  test('context after the choices is never part of the body', () => {
    const body = 'Pick one?\nDetails: what moves\n- a\n- b\n\n- [ ] Yes\n- [ ] No\n\nA note after the choices.';
    expect(parseQuestionBlock('question', body)!.details).toEqual({ summary: 'what moves', body: '- a\n- b' });
  });

  test('plain bullet choices end the body at the first choice', () => {
    const body = 'Pick one?\nDetails: the files\n\n1. src/a.ts\n2. src/b.ts\n\n- Keep\n- Drop\n\nRecommended: Keep';
    const q = parseQuestionBlock('question', body)!;
    expect(q.choices.map((c) => c.label)).toEqual(['Keep', 'Drop']);
    expect(q.details).toEqual({ summary: 'the files', body: '1. src/a.ts\n2. src/b.ts' });
  });

  test('an empty summary or an empty body, an indented line, a fenced line: no fold, the lines stay text', () => {
    const cases = [
      'Pick?\nDetails:\n- a\n\n- [ ] Yes\n- [ ] No',
      'Pick?\nDetails: nothing under it\n\n- [ ] Yes\n- [ ] No',
      'Pick?\n- note\n  Details: under a bullet\n  more\n\n- [ ] Yes\n- [ ] No',
      'Pick?\n```\nDetails: code\nmore\n```\n\n- [ ] Yes\n- [ ] No',
    ];
    for (const body of cases) expect([body, parseQuestionBlock('question', body)!.details]).toEqual([body, undefined]);
  });

  test('only the first Details line counts; a later one is part of the body', () => {
    const q = parseQuestionBlock('question', 'Pick?\nDetails: one\nfirst\nDetails: two\nsecond\n\n- [ ] Yes\n- [ ] No')!;
    expect(q.details).toEqual({ summary: 'one', body: 'first\nDetails: two\nsecond' });
  });

  test('plan review and annotate (contract lines off) read nothing: the lines are text', () => {
    const q = parseQuestionBlock('question', HARBOR, { contractLines: false })!;
    expect([q.details, q.waits, q.goal, q.looks]).toEqual([undefined, undefined, undefined, undefined]);
  });

  test('a block without Details or waits parses with no new keys', () => {
    const q = parseQuestionBlock('question', 'Ship it?\nStakes: the release\n\n- [ ] Yes\n- [ ] No')!;
    expect(Object.keys(q)).not.toContain('details');
    expect(Object.keys(q)).not.toContain('waits');
  });
});

describe('Stopped and Holds up, as the card draws them', () => {
  test('read as the Inbox reads them; the lines stay in the context', () => {
    const q = parseQuestionBlock('question', HARBOR)!;
    expect(q.waits).toEqual({ holdsUp: ['Closing the old Cloudflare account'] });
    expect(q.context).toContain('Holds up: Closing the old Cloudflare account');
    const stopped = parseQuestionBlock('question', 'Which password?\nStopped: cannot migrate\nHolds up: deploy; none; notes\n\n- [ ] A\n- [ ] B')!;
    expect(stopped.waits).toEqual({ stopped: 'cannot migrate', holdsUp: ['deploy', 'notes'] });
    expect(contextWithoutWaits(stopped.context)).toBe('');
  });

  test('a bare negative is no wait', () => {
    expect(parseQuestionBlock('question', 'Go?\nStopped: no\nHolds up: none\n\n- [ ] A\n- [ ] B')!.waits).toBeUndefined();
  });
});

describe('Goal, Assumes and several Shows still parse together with Details', () => {
  test('every part of the harbor card', () => {
    const q = parseQuestionBlock('question', HARBOR)!;
    expect(q.goal).toBe('Stop paying for the old prototype without touching the new app');
    expect(q.assumes).toEqual(['Nobody outside the team still opens the old addresses', 'Nothing in harbor-old-exports needs keeping']);
    expect(q.looks!.map((l) => [l.label, l.why])).toEqual([
      ['Traffic, last 14 days', '0 requests to the old addresses'],
      ['November bill', 'the $5 it costs each month'],
    ]);
    expect(q.reversible?.value).toBe(false);
  });
});
