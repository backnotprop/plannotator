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
import { localReviewWorkFields, localReviewWorkKey, localReviewWorkOf } from '../pulls/localReviewComments';
import { localReviewMessage } from './reviewBox';
import { reviewBases, reviewBoxOfOpen, reviewBranchItems, reviewBranchTitle, reviewBranchWhere, reviewFolderBranch, reviewFromAfarShows, reviewToInFolder, reviewWhereOpen } from './reviewWhereModel';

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

  test('a base picked is its own work; the default base (named by none) keys exactly as before', () => {
    const whole = localReviewWorkOf({ project: 'prj_h', branch: 'feat/tide-alerts' });
    const since = localReviewWorkOf({ project: 'prj_h', branch: 'feat/tide-alerts', base: 'release/0.9' });
    const treeSince = localReviewWorkOf({ project: 'prj_h', branch: null, folder: NOTES, changes: 'branch', base: 'release/0.9' });
    expect(localReviewWorkKey(whole)).toBe('prj_h:branch:feat/tide-alerts');
    expect(localReviewWorkKey(since)).toBe('prj_h:branch:feat/tide-alerts@release/0.9');
    expect(localReviewWorkKey(treeSince)).toBe(`prj_h:branch:@release/0.9:${NOTES}`);
    // What names the work on the wire: the base only when picked, so the default base's read and write are as before.
    expect(localReviewWorkFields(whole)).toEqual({ project: 'prj_h', changes: 'branch', branch: 'feat/tide-alerts' });
    expect(localReviewWorkFields(since)).toEqual({ project: 'prj_h', changes: 'branch', branch: 'feat/tide-alerts', base: 'release/0.9' });
    // A branch's last commit never carries a base.
    expect(localReviewWorkOf({ project: 'prj_h', branch: 'feat/tide-alerts', changes: 'last', base: 'release/0.9' }).base).toBeUndefined();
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
      base_local: true,
      own: { folder: '/work/harbor', branch: own },
      folders: folders.map((f) => ({ project_id: 'prj_h', kind: 'folder', branch: f.branch, base: 'main', at: '2026-12-08T09:00:00.000Z', ahead: null, folder: f.folder })),
      branches: branches.map((branch) => ({ project_id: 'prj_h', kind: 'branch', branch, base: 'main', at: '2026-12-08T09:00:00.000Z', ahead: 1 })),
    }) as InboxLocalRefsAnswer;

  test('a checkout on no branch is listed by its folder and opens in it; the default branch is offered when no checkout has it', () => {
    const items = reviewBranchItems(answer('feat/own', [{ branch: null, folder: '/work/harbor-bisect' }], ['feat/tide-alerts']));
    expect(items.map((i) => `${reviewBranchTitle(i)} · ${reviewBranchWhere(i)}`)).toEqual(['feat/own · in harbor', 'harbor-bisect · no branch', 'feat/tide-alerts · not checked out', 'main · not checked out']);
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

  test("a branch the server refuses is absent, as is the default branch when it is only a remote one", () => {
    const long = `feat/${'x'.repeat(250)}`;
    const refused = ['feat/émoji', 'fix space', long, 'trailing/', '-dash'];
    const items = reviewBranchItems(answer('feat/own', [{ branch: 'bad name', folder: '/work/harbor-odd' }, { branch: 'fix/uploader', folder: '/work/harbor-uploader' }], [...refused, 'feat/tide-alerts']));
    expect(items.map((i) => i.key)).toEqual(['own', 'dir:/work/harbor-uploader', 'ref:feat/tide-alerts', 'ref:main']);
    // The bases offered pass the same rule.
    expect(reviewBases(items, 'main', 'feat/own')).toEqual(['main', 'fix/uploader', 'feat/tide-alerts']);
    // Only `origin/main` here: no local branch to read by ref, so not offered.
    expect(reviewBranchItems({ ...answer('feat/own', [], ['feat/tide-alerts']), base_local: false }).map((i) => i.key)).toEqual(['own', 'ref:feat/tide-alerts']);
  });

  test('the own checkout first, then the other checkouts by branch name A to Z; the other branches A to Z, whatever the case', () => {
    // The server lists worktrees newest first and branches newest first: the menu reads by name instead.
    const folders = [{ branch: 'release/0.9', folder: '/work/harbor-notes' }, { branch: 'Bugfix/dock', folder: '/work/harbor-dock' }, { branch: null, folder: '/work/harbor-bisect' }, { branch: 'fix/uploader', folder: '/work/harbor-uploader' }];
    const items = reviewBranchItems(answer('zeta/own', folders, ['wip/tides', 'Chore/bump-deps', 'feat/tide-alerts', 'alpha']));
    expect(items.map(reviewBranchTitle)).toEqual(['zeta/own', 'Bugfix/dock', 'fix/uploader', 'harbor-bisect', 'release/0.9', 'alpha', 'Chore/bump-deps', 'feat/tide-alerts', 'main', 'wip/tides']);
  });
});

describe('Review with an agent in a worktree', () => {
  const target = (session: string, root: string, id = 'prj_h') => ({ session, project: { id, root } });
  const tree = { path: '/tmp/harbor-notes', real: '/private/tmp/harbor-notes', startable: true };
  test('an agent working in it is matched by its real path, never another checkout of the project', () => {
    const targets = [target('ses_main', '/work/harbor'), target('ses_other', '/private/tmp/harbor-notes-2'), target('ses_notes', '/private/tmp/harbor-notes/')];
    expect(reviewToInFolder(targets, 'claude-code', 'prj_h', tree, '/tmp/harbor-notes', null)).toEqual({ session: 'ses_notes' });
    expect(reviewToInFolder(targets.slice(0, 2), 'claude-code', 'prj_h', tree, '/tmp/harbor-notes', null)).toMatchObject({ agent: 'claude-code', folder: { path: '/tmp/harbor-notes' } });
  });
  test('a worktree no session may start in: no new session there; To stays as for the project', () => {
    expect(reviewToInFolder([target('ses_main', '/work/harbor')], 'claude-code', 'prj_h', { ...tree, startable: false }, '/tmp/harbor-notes', null)).toBeNull();
  });
  test('"from where it is" only when To is an agent that does not work in the worktree; never with no To', () => {
    const targets = [target('ses_main', '/work/harbor'), target('ses_notes', '/private/tmp/harbor-notes')];
    const shows = (to: Parameters<typeof reviewFromAfarShows>[4]) => reviewFromAfarShows(targets, 'prj_h', tree, '/tmp/harbor-notes', to);
    expect({
      inIt: shows({ session: 'ses_notes', start: null }),
      fellBack: shows({ session: 'ses_main', start: null }),
      startsInIt: shows({ session: null, start: { projectId: 'folder:/tmp/harbor-notes', folder: { path: '/tmp/harbor-notes' } } }),
      startsInItByRealPath: shows({ session: null, start: { projectId: 'prj_h', folder: { path: '/private/tmp/harbor-notes' } } }),
      startsInProject: shows({ session: null, start: { projectId: 'prj_h' } }),
      noTo: shows({ session: null, start: null }),
    }).toEqual({ inIt: false, fellBack: true, startsInIt: false, startsInItByRealPath: false, startsInProject: true, noTo: false });
  });
});

describe("the agent's words for a pick", () => {
  const base = { changes: 'uncommitted' as const, project: 'harbor', base: 'main', words: '' };
  const first = (input: Parameters<typeof localReviewMessage>[0]) => localReviewMessage(input).split('\n')[0];
  test('the default pick reads exactly as before', () => {
    expect(first({ ...base, branch: 'main' })).toBe('Please send me a guided review of the uncommitted changes in harbor (on main), using /review-curate.');
    expect(first({ ...base, changes: 'branch', branch: 'feat/own' })).toBe('Please send me a guided review of the whole branch in harbor (feat/own, against main), using /review-curate.');
  });
  test('a worktree on no branch says "no branch", and its review names no branch', () => {
    expect(first({ ...base, branch: 'HEAD', folder: NOTES })).toBe(`Please send me a guided review of the uncommitted changes in harbor (no branch, in ${NOTES}), using /review-curate.`);
    expect(first({ ...base, changes: 'branch', branch: 'HEAD', folder: NOTES })).toBe(`Please send me a guided review of the whole branch in harbor (no branch, against main, in ${NOTES}), using /review-curate.`);
    expect([reviewFolderBranch('HEAD', NOTES), reviewFolderBranch('release/0.9', NOTES), reviewFolderBranch('HEAD', null)]).toEqual([null, 'release/0.9', 'HEAD']);
  });
  test('a branch not checked out says so', () => {
    expect(first({ ...base, changes: 'last', branch: 'feat/tide-alerts', notOut: true })).toBe('Please send me a guided review of the last commit in harbor (on feat/tide-alerts, not checked out), using /review-curate.');
    expect(first({ ...base, changes: 'branch', branch: 'feat/tide-alerts', notOut: true })).toBe('Please send me a guided review of the whole branch in harbor (feat/tide-alerts, against main, not checked out), using /review-curate.');
  });
});
