import { describe, expect, test } from 'bun:test';
import { commitRangeFromMode, isCommitDiffType, resolveCommitExitDiff } from './commitViewRestore';

// isCommitDiffType must agree with App.tsx's worktree parse and the server's
// parseCommitDiffType about what the commit family IS — a divergence would
// capture/clear the leave-Commits restore memo on the wrong transitions.
describe('isCommitDiffType', () => {
  test('matches plain and worktree-composed commit diffs', () => {
    expect(isCommitDiffType('commit:36b855f57eb53531c1baa734586e2fb9981f9881')).toBe(true);
    expect(isCommitDiffType('commit:abcd')).toBe(true); // 4-char minimum, same as the parse
    expect(isCommitDiffType('worktree:/tmp/wt:commit:abcdef12')).toBe(true);
    // Worktree paths may contain colons; only the anchored tail decides.
    expect(isCommitDiffType('worktree:C:/work/tree:commit:abcdef12')).toBe(true);
    // A jj session's family (Commits rail in jj).
    expect(isCommitDiffType(`jj-commit:${'a'.repeat(40)}`)).toBe(true);
  });

  test('rejects every non-commit diff type', () => {
    for (const t of [
      'since-base',
      'uncommitted',
      'last-commit',
      'worktree:/tmp/wt:since-base',
      'worktree:/tmp/wt:uncommitted',
      'gitbutler:workspace',
      'commit:', // no sha
      'commit:xyz!', // non-hex
      'commit:abc', // below the 4-char minimum the parse enforces
      'my-commit-mode', // contains the word, not the family
      'jj-current',
      'jj-commit:main', // not an id
    ]) {
      expect(isCommitDiffType(t)).toBe(false);
    }
  });

  // A range picked in the panel is part of the family: entering one captures
  // the restore memo, and leaving Commits from one restores it.
  test('matches a picked range of commits, plain, worktree-composed and jj', () => {
    expect(isCommitDiffType('commits:abcd123..ef45678')).toBe(true);
    expect(isCommitDiffType('worktree:C:/work/tree:commits:abcd123..ef45678')).toBe(true);
    expect(isCommitDiffType(`jj-commits:${'a'.repeat(40)}..${'b'.repeat(40)}`)).toBe(true);
    for (const t of ['commits:abcd123', 'commits:abcd123..', 'commits:HEAD~2..HEAD', 'jj-commits:main..dev']) {
      expect(isCommitDiffType(t)).toBe(false);
    }
  });
});

describe('commitRangeFromMode', () => {
  test('splits a range into its ends and ignores single commits', () => {
    expect(commitRangeFromMode('commits:abcd123..ef45678')).toEqual({ oldest: 'abcd123', newest: 'ef45678' });
    expect(commitRangeFromMode('jj-commits:abcd123..ef45678')).toEqual({ oldest: 'abcd123', newest: 'ef45678' });
    expect(commitRangeFromMode('commit:abcd123')).toBeNull();
    expect(commitRangeFromMode(undefined)).toBeNull();
  });
});

describe('resolveCommitExitDiff', () => {
  const fallback = {
    preferredDefault: 'since-base',
    diffOptions: [{ id: 'since-base' }, { id: 'uncommitted' }],
    activeWorktreePath: null,
  };

  test('memo wins verbatim, base included', () => {
    const memo = { diffType: 'worktree:/tmp/wt:merge-base', base: 'origin/main' };
    expect(resolveCommitExitDiff(memo, fallback)).toEqual(memo);
  });

  test('no memo: preferred default used only when the session offers it', () => {
    expect(resolveCommitExitDiff(null, fallback)).toEqual({ diffType: 'since-base', base: null });
    // Offered but not first: must win over diffOptions[0].
    expect(
      resolveCommitExitDiff(null, { ...fallback, preferredDefault: 'uncommitted' }),
    ).toEqual({ diffType: 'uncommitted', base: null });
    expect(
      resolveCommitExitDiff(null, { ...fallback, preferredDefault: 'merge-base' }),
    ).toEqual({ diffType: 'since-base', base: null }); // first offered option
  });

  test('no memo, no options: uncommitted', () => {
    expect(
      resolveCommitExitDiff(null, { preferredDefault: undefined, diffOptions: [], activeWorktreePath: null }),
    ).toEqual({ diffType: 'uncommitted', base: null });
  });

  test('no memo in a worktree session: fallback composes the worktree prefix', () => {
    expect(
      resolveCommitExitDiff(null, { ...fallback, activeWorktreePath: '/tmp/wt' }),
    ).toEqual({ diffType: 'worktree:/tmp/wt:since-base', base: null });
  });
});
