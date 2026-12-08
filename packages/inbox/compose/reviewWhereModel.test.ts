/**
 * New review's Branch row, the model (reviewWhereModel.ts) and the review page's keys (localReviewComments.ts). What
 * regresses:
 *  - a worktree's Uncommitted (or Last commit) keyed as the project's own checkout's, so their comments and drafts mix;
 *  - the project's own checkout keyed differently than before, orphaning the comments kept on it;
 *  - a branch's last commit by ref keyed as its whole branch;
 *  - the review page's Send to an agent opening the box on other work than the page's (its worktree, branch, base);
 *  - a checkout on no branch left out of the menu or not openable; the default branch missing from "Other branches"
 *    when no checkout has it.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxLocalRefsAnswer } from '@plannotator/core/inbox-types';
import { localReviewWorkKey, localReviewWorkOf } from '../pulls/localReviewComments';
import { reviewBoxOfOpen, reviewBranchItems, reviewBranchTitle, reviewBranchWhere, reviewWhereOpen } from './reviewWhereModel';

const NOTES = '/work/harbor-release-notes';
const comments = { work: { project: 'prj_h', changes: 'uncommitted' as const, branch: null }, count: 2, feedback: 'Two comments.', onSent: () => {} };

describe('the review page: which work its comments are on', () => {
  test("a worktree's changes are their own; the project's own checkout keeps its old keys", () => {
    const own = localReviewWorkKey(localReviewWorkOf({ project: 'prj_h', branch: null }));
    const ownLast = localReviewWorkKey(localReviewWorkOf({ project: 'prj_h', branch: null, changes: 'last' }));
    const tree = localReviewWorkKey(localReviewWorkOf({ project: 'prj_h', branch: null, folder: NOTES, changes: 'uncommitted' }));
    const treeLast = localReviewWorkKey(localReviewWorkOf({ project: 'prj_h', branch: null, folder: NOTES, changes: 'last' }));
    const refLast = localReviewWorkKey(localReviewWorkOf({ project: 'prj_h', branch: 'feat/tide-alerts', changes: 'last' }));
    const refWhole = localReviewWorkKey(localReviewWorkOf({ project: 'prj_h', branch: 'feat/tide-alerts' }));
    expect([own, ownLast, refWhole]).toEqual(['prj_h:uncommitted:', 'prj_h:last:', 'prj_h:branch:feat/tide-alerts']);
    expect(new Set([own, ownLast, tree, treeLast, refLast, refWhole]).size).toBe(6);
  });
});

describe("the review page's Send to an agent", () => {
  test('opens the box on the page own work, its worktree, branch and base, with its comments', () => {
    expect(reviewBoxOfOpen({ project: 'prj_h', branch: null }, comments)).toEqual({ project: 'prj_h', changes: 'uncommitted', comments });
    expect(reviewBoxOfOpen({ project: 'prj_h', branch: null, folder: NOTES, changes: 'uncommitted' }, comments)).toEqual({ project: 'prj_h', changes: 'uncommitted', where: { folder: NOTES }, comments });
    expect(reviewBoxOfOpen({ project: 'prj_h', branch: 'feat/tide-alerts', changes: 'last' }, { ...comments, count: 0 })).toEqual({ project: 'prj_h', changes: 'last', where: { ref: 'feat/tide-alerts' } });
    expect(reviewBoxOfOpen({ project: 'prj_h', branch: 'feat/tide-alerts', base: 'release/0.9' }, null)).toEqual({ branch: { name: 'feat/tide-alerts', projectId: 'prj_h' }, where: { base: 'release/0.9' } });
  });
});

describe('the Branch menu', () => {
  const answer = (own: string | null, folders: { branch: string | null; folder: string }[], branches: string[]): InboxLocalRefsAnswer =>
    ({
      project_id: 'prj_h',
      base: 'main',
      own: { folder: '/work/harbor', branch: own },
      folders: folders.map((f) => ({ project_id: 'prj_h', kind: 'folder', branch: f.branch, base: 'main', at: '2026-12-08T09:00:00.000Z', ahead: null, folder: f.folder })),
      branches: branches.map((branch) => ({ project_id: 'prj_h', kind: 'branch', branch, base: 'main', at: '2026-12-08T09:00:00.000Z', ahead: 1 })),
    }) as InboxLocalRefsAnswer;

  test('a checkout on no branch is listed by its folder and opens in it; the default branch is offered when no checkout has it', () => {
    const items = reviewBranchItems(answer('feat/own', [{ branch: null, folder: '/work/harbor-bisect' }], ['feat/tide-alerts']));
    expect(items.map((i) => `${reviewBranchTitle(i)} · ${reviewBranchWhere(i)}`)).toEqual(['feat/own · in harbor', 'harbor-bisect · no branch', 'main · not checked out', 'feat/tide-alerts · not checked out']);
    expect(reviewWhereOpen('prj_h', items[1]!, '/work/harbor', 'branch', null)).toEqual({ project: 'prj_h', branch: null, folder: '/work/harbor-bisect', changes: 'branch' });
    const detachedOwn = reviewBranchItems(answer(null, [], []))[0]!;
    expect([reviewBranchTitle(detachedOwn), reviewBranchWhere(detachedOwn)]).toEqual(['harbor', 'no branch']);
    expect(reviewWhereOpen('prj_h', detachedOwn, '/work/harbor', 'branch', 'release/0.9')).toEqual({ project: 'prj_h', branch: null, folder: '/work/harbor', changes: 'branch', base: 'release/0.9' });
    // Not checked out: no Uncommitted to open.
    expect(reviewWhereOpen('prj_h', items[3]!, '/work/harbor', 'uncommitted', null)).toBeNull();
  });

  test('an older Inbox (no own checkout in its answer): no row', () => {
    expect(reviewBranchItems({ ...answer('main', [], []), own: undefined })).toEqual([]);
  });
});
