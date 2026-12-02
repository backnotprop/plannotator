/**
 * The Reviewed mark on the window's side (reviewedMarks.ts), the pure part. What regresses: a mark made at an older
 * head still saying "Reviewed" (it says "New commits"), a stack's row saying "Reviewed" with a layer not marked, the
 * menu offering the wrong item, a mark made here lost to an answer read before the write landed (or held for the rest
 * of the session), a refused write leaving the mark on, an older write landing after a newer press undoing that press,
 * and what goes on the wire.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { InboxPullReviewedMark } from '@plannotator/core/inbox-types';
import { HIDDEN_GIVE_UP_MS, HIDDEN_SETTLE_MS } from './hiddenPulls';
import { forgetReviewedMarks, markChoices, markReviewed, pullsLook, reviewedLook, reviewedMarksNow as now, takeReviewedMarks } from './reviewedMarks';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const key = (n: number) => `github.com/northwind/api#${n}`;
const mark = (sha: string | null): InboxPullReviewedMark => ({ at: '2026-12-02T10:00:00.000Z', sha });

const savedFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = savedFetch;
  forgetReviewedMarks();
});

describe('a PR and a row say what the mark is', () => {
  test('marked at the head it is at: Reviewed; at another head: New commits; a head unknown on either side: Reviewed', () => {
    expect(reviewedLook(undefined, A)).toBeNull();
    expect(reviewedLook(mark(A), A)).toBe('reviewed');
    expect(reviewedLook(mark(A), A.toUpperCase())).toBe('reviewed');
    expect(reviewedLook(mark(A), B)).toBe('new_commits');
    expect(reviewedLook(mark(null), B)).toBe('reviewed');
    expect(reviewedLook(mark(A), null)).toBe('reviewed');
  });

  test("a stack's row: nothing until every open layer is marked; New commits when any of them moved on", () => {
    const layers = [
      { key: key(10), head_sha: A },
      { key: key(11), head_sha: B },
    ];
    expect(pullsLook(layers, { [key(10)]: mark(A) })).toBeNull();
    expect(pullsLook(layers, { [key(10)]: mark(A), [key(11)]: mark(B) })).toBe('reviewed');
    expect(pullsLook(layers, { [key(10)]: mark(A), [key(11)]: mark(A) })).toBe('new_commits');
    expect(pullsLook([], { [key(10)]: mark(A) })).toBeNull();
  });

  test('the menu: Mark reviewed until all are marked at their heads now; Mark not reviewed while any is marked', () => {
    const one = [{ key: key(7), head_sha: A }];
    expect(markChoices(one, {})).toEqual({ mark: true, unmark: false });
    expect(markChoices(one, { [key(7)]: mark(A) })).toEqual({ mark: false, unmark: true });
    expect(markChoices(one, { [key(7)]: mark(B) })).toEqual({ mark: true, unmark: true });
    const two = [...one, { key: key(8), head_sha: A }];
    expect(markChoices(two, { [key(7)]: mark(A) })).toEqual({ mark: true, unmark: true });
  });
});

describe('a mark made here', () => {
  test('shows at once with the head the window sees, sends keys, on and heads, and takes the server stamp from the answer', async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return Response.json({ marked_reviewed: { [key(7)]: mark(A) } });
    }) as unknown as typeof fetch;
    const going = markReviewed([{ key: key(7), head_sha: B }], true, new Date('2026-12-02T10:00:00Z'));
    expect(now()[key(7)]?.sha).toBe(B);
    await going;
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toEndWith('/api/inbox/pulls/reviewed');
    expect(sent[0]!.body).toMatchObject({ keys: [key(7)], on: true, heads: { [key(7)]: B } });
    expect(now()[key(7)]?.sha).toBe(A);
  });

  test('an answer read before the write landed never takes it back; after the settle time an answer that agrees lets it go; after the give-up time the answer stands', async () => {
    globalThis.fetch = (async () => Response.json({ marked_reviewed: { [key(7)]: mark(A) } })) as unknown as typeof fetch;
    const at = Date.parse('2026-12-02T10:00:00Z');
    await markReviewed([{ key: key(7), head_sha: A }], true, new Date(at));
    takeReviewedMarks({}, at + 1_000);
    expect(now()[key(7)]).toBeDefined();
    takeReviewedMarks({}, at + HIDDEN_SETTLE_MS + 1);
    expect(now()[key(7)]).toBeDefined();
    takeReviewedMarks({}, at + HIDDEN_GIVE_UP_MS);
    expect(now()[key(7)]).toBeUndefined();

    await markReviewed([{ key: key(8), head_sha: A }], true, new Date(at));
    takeReviewedMarks({ [key(8)]: mark(A) }, at + HIDDEN_SETTLE_MS + 1);
    takeReviewedMarks({}, at + HIDDEN_SETTLE_MS + 2);
    expect(now()[key(8)]).toBeUndefined();
  });

  test('taking a mark off shows at once; a refused write puts it back and throws the server words', async () => {
    takeReviewedMarks({ [key(7)]: mark(A) });
    globalThis.fetch = (async () => Response.json({ error: 'Code review is off.', code: 'code_review_off' }, { status: 409 })) as unknown as typeof fetch;
    const going = markReviewed([{ key: key(7), head_sha: A }], false);
    expect(now()[key(7)]).toBeUndefined();
    await expect(going).rejects.toThrow('Code review is off.');
    expect(now()[key(7)]?.sha).toBe(A);
  });

  test('a quick on then off: the first write landing (or failing) after the second never shows Reviewed again', async () => {
    // Each POST waits until the test lets it answer, so the first can land after the second.
    const answers: ((res: Response) => void)[] = [];
    globalThis.fetch = (() => new Promise<Response>((resolve) => answers.push(resolve))) as unknown as typeof fetch;
    const pr = [{ key: key(7), head_sha: A }];
    const first = markReviewed(pr, true);
    expect(now()[key(7)]?.sha).toBe(A);
    const second = markReviewed(pr, false);
    expect(now()[key(7)]).toBeUndefined();
    answers[1]!(Response.json({ marked_reviewed: {} }));
    await second;
    answers[0]!(Response.json({ marked_reviewed: { [key(7)]: mark(A) } }));
    await first;
    expect(now()[key(7)]).toBeUndefined();

    // The first write refused after a second press: its undo does not put back what was there before it.
    forgetReviewedMarks();
    takeReviewedMarks({ [key(7)]: mark(A) });
    const third = markReviewed(pr, false);
    const fourth = markReviewed([{ key: key(7), head_sha: B }], true);
    answers[2]!(Response.json({ error: 'Code review is off.', code: 'code_review_off' }, { status: 409 }));
    await expect(third).rejects.toThrow('Code review is off.');
    expect(now()[key(7)]?.sha).toBe(B);
    answers[3]!(Response.json({ marked_reviewed: { [key(7)]: mark(B) } }));
    await fourth;
    expect(now()[key(7)]?.sha).toBe(B);

    // And off then on: the off answering last does not take the newer mark away.
    const fifth = markReviewed(pr, false);
    const sixth = markReviewed(pr, true);
    answers[5]!(Response.json({ marked_reviewed: { [key(7)]: mark(A) } }));
    await sixth;
    answers[4]!(Response.json({ marked_reviewed: {} }));
    await fifth;
    expect(now()[key(7)]?.sha).toBe(A);
  });

  test('an answer from an older Inbox (no marks) changes nothing', () => {
    takeReviewedMarks({ [key(7)]: mark(A) });
    takeReviewedMarks(undefined);
    expect(now()[key(7)]?.sha).toBe(A);
  });
});
