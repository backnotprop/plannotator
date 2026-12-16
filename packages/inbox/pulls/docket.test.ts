/**
 * The docket on the window's side (docket.ts) and the views that read it (reviewsModel.ts `reviewRowsIn`, model.ts
 * `pullGroups`, prs/sheetModel.ts `boardInDocket`), the pure part. What regresses: the Docket view keeping rows that are
 * not in it (or dropping a stack whose open layer is), the board not narrowing to the docket (or cutting a stack apart),
 * "N of M reviewed" counting the wrong PRs, the menu offering the wrong item, a change made here lost to an answer read
 * before the write landed (or a later press undone by an earlier answer), a refused write leaving the change on, an
 * older Inbox's answer (no `docket`) wiping it, and the Docket view surviving the address.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { InboxPull, InboxPullsAnswer, InboxReviewRow } from '@plannotator/core/inbox-types';
import { HIDDEN_SETTLE_MS } from './hiddenPulls';
import { changeDocket, docketChoices, docketNow as now, docketProgress, docketProgressWords, forgetDocket, takeDocket } from './docket';
import { pullFilterOf, pullGroups } from './model';
import { reviewRowsIn } from './reviewsModel';
import { reviewsOfPulls } from './reviewsTestState';
import { boardInDocket } from '../prs/sheetModel';
import { routeOf } from '../app/route';
import { hashOf } from '../app/writeRoute';

const key = (n: number) => `github.com/harbor/api#${n}`;
const head = (n: number) => String(n).padStart(40, 'a');
const IN = { at: '2026-12-02T10:00:00.000Z' };

function pull(number: number, fields: Partial<InboxPull> = {}): InboxPull {
  const repo = 'harbor/api';
  return {
    key: key(number),
    platform: 'github',
    host: 'github.com',
    repo,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    title: `Change ${number}`,
    author: 'bob-tully',
    mine: false,
    requested: true,
    state: 'open',
    base: 'main',
    head: `b${number}`,
    head_repo: repo,
    head_sha: head(number),
    additions: 1,
    deletions: 1,
    files: 1,
    review: null,
    approved_by: null,
    reviewers: ['charlie-dunn'],
    checks: 'success',
    conflicts: false,
    updated_at: '2026-12-02T09:00:00.000Z',
    merged_at: null,
    ...fields,
  };
}

// #7, #8 alone; #20 under #21 (a stack of two: #21's base is #20's branch).
const MODEL: InboxPullsAnswer = {
  fetched_at: '2026-12-02T11:59:00.000Z',
  hosts: [{ cli: 'gh', host: 'github.com', login: 'charlie-dunn' }],
  pulls: [pull(7), pull(8, { mine: true, requested: false }), pull(20), pull(21, { base: 'b20' })],
  links: {},
  projects: { 'github.com/harbor/api': ['prj_harbor'] },
  cards: {},
  clis: { gh: 'signed_in' },
  unsigned: [],
};
const ANSWER = reviewsOfPulls(MODEL);
const rowKeys = (rows: readonly InboxReviewRow[]) => rows.map((row) => [...row.pull_keys].sort()).sort();

const savedFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = savedFetch;
  forgetDocket();
});

describe('the Docket view', () => {
  test('keeps only the rows with an open PR in the docket: a stack whole when any open layer is in it', () => {
    expect(reviewRowsIn(ANSWER, null, 'docket', {})).toEqual([]);
    expect(rowKeys(reviewRowsIn(ANSWER, null, 'docket', { [key(7)]: IN }))).toEqual([[key(7)]]);
    expect(rowKeys(reviewRowsIn(ANSWER, null, 'docket', { [key(20)]: IN, [key(8)]: IN }))).toEqual([[key(20), key(21)], [key(8)]].sort());
    // Not narrowed by the docket: All.
    expect(reviewRowsIn(ANSWER, null, 'all', { [key(7)]: IN })).toHaveLength(ANSWER.rows.length);
    // A project that holds none of them: nothing.
    expect(reviewRowsIn(ANSWER, 'prj_fern', 'docket', { [key(7)]: IN })).toEqual([]);
  });

  test('a merged PR still in the docket keeps no row of its own', () => {
    const merged = { ...MODEL, pulls: [pull(7, { state: 'merged' }), pull(8)] };
    expect(reviewRowsIn(reviewsOfPulls(merged), null, 'docket', { [key(7)]: IN })).toEqual([]);
  });

  test('the stacks the page finds are the docket ones', () => {
    const groups = pullGroups(MODEL, null, 'docket', { [key(21)]: IN });
    expect([...groups.on_you, ...groups.ready, ...groups.waiting].map((item) => item.stack.layers.map((l) => l.key).sort())).toEqual([[key(20), key(21)]]);
  });

  test('"N of M reviewed" counts the open PRs in the docket the rows show, a mark with new commits not reviewed', () => {
    const docket = { [key(7)]: IN, [key(20)]: IN, [key(21)]: IN };
    const rows = reviewRowsIn(ANSWER, null, 'docket', docket);
    const marks = { [key(7)]: { at: IN.at, sha: head(7) }, [key(20)]: { at: IN.at, sha: 'f'.repeat(40) }, [key(8)]: { at: IN.at, sha: head(8) } };
    const progress = docketProgress(rows, docket, marks);
    expect(progress).toEqual({ reviewed: 1, of: 3 });
    expect(docketProgressWords(progress)).toBe('1 of 3 reviewed');
  });

  test('the address keeps it, on Reviews and on the board’s page', () => {
    expect(pullFilterOf('docket')).toBe('docket');
    const reviews = routeOf('#reviews&view=docket');
    expect(reviews).toMatchObject({ page: 'reviews', view: 'docket' });
    expect(hashOf(reviews)).toBe('#reviews&view=docket');
    const board = routeOf('#prs&project=prj_harbor&view=docket');
    expect(board).toMatchObject({ page: 'prs', project: 'prj_harbor', view: 'docket' });
    expect(routeOf(hashOf(board))).toMatchObject({ page: 'prs', project: 'prj_harbor', view: 'docket' });
  });
});

describe('the board in the Docket view (boardInDocket)', () => {
  test('only the stacks with a PR in the docket, whole; off, the answer as it is', () => {
    expect(boardInDocket(MODEL, null)).toBe(MODEL);
    expect(boardInDocket(MODEL, {}).pulls).toEqual([]);
    expect(boardInDocket(MODEL, { [key(7)]: IN }).pulls.map((p) => p.key)).toEqual([key(7)]);
    expect(boardInDocket(MODEL, { [key(21)]: IN }).pulls.map((p) => p.key).sort()).toEqual([key(20), key(21)]);
  });
});

describe('what the row menu offers', () => {
  test('Add unless every open PR is in it; Remove while any is', () => {
    const layers = [{ key: key(20) }, { key: key(21) }];
    expect(docketChoices(layers, {})).toEqual({ add: true, remove: false });
    expect(docketChoices(layers, { [key(20)]: IN })).toEqual({ add: true, remove: true });
    expect(docketChoices(layers, { [key(20)]: IN, [key(21)]: IN })).toEqual({ add: false, remove: true });
    expect(docketChoices([], {})).toEqual({ add: false, remove: false });
  });
});

describe('the window’s docket', () => {
  test('an answer with no docket (an older Inbox) leaves it as it was', () => {
    takeDocket({ [key(7)]: IN });
    takeDocket(undefined);
    expect(Object.keys(now())).toEqual([key(7)]);
  });

  test('a change shows at once and holds over an answer read before the write landed, then follows the answers', async () => {
    let answer: (status: number, body: unknown) => void = () => {};
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Promise<Response>((resolve) => (answer = (status, body) => resolve(Response.json(body, { status }))));
    }) as unknown as typeof fetch;
    const t0 = new Date('2026-12-02T10:00:00.000Z');
    const done = changeDocket([{ key: key(7) }], true, t0);
    expect(Object.keys(now())).toEqual([key(7)]);
    expect(bodies[0]).toMatchObject({ keys: [key(7)], on: true });
    // An answer read before the write landed says it is not in: it stays.
    takeDocket({}, t0.getTime() + 10);
    expect(Object.keys(now())).toEqual([key(7)]);
    answer(200, { docket: { [key(7)]: IN } });
    await done;
    expect(Object.keys(now())).toEqual([key(7)]);
    // Once an answer agrees after the settle time, the answers lead: one that says it left (merged, pruned) is believed.
    takeDocket({ [key(7)]: IN }, t0.getTime() + HIDDEN_SETTLE_MS + 1);
    takeDocket({}, t0.getTime() + HIDDEN_SETTLE_MS + 2);
    expect(now()).toEqual({});
  });

  test('a refused write puts it back and throws the server’s words', async () => {
    globalThis.fetch = (async () => Response.json({ error: 'Code review is off.' }, { status: 409 })) as unknown as typeof fetch;
    await expect(changeDocket([{ key: key(7) }], true)).rejects.toThrow('Code review is off.');
    expect(now()).toEqual({});
  });

  test('a later press wins over an earlier write’s answer on the same PR', async () => {
    const answers: ((status: number, body: unknown) => void)[] = [];
    globalThis.fetch = (async () => new Promise<Response>((resolve) => answers.push((status, body) => resolve(Response.json(body, { status }))))) as unknown as typeof fetch;
    const first = changeDocket([{ key: key(7) }], true);
    const second = changeDocket([{ key: key(7) }], false);
    expect(now()).toEqual({});
    answers[0]!(200, { docket: { [key(7)]: IN } });
    await first;
    expect(now()).toEqual({});
    answers[1]!(200, { docket: {} });
    await second;
    expect(now()).toEqual({});
  });
});
