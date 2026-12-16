import type { DiffOption } from '@plannotator/shared/types';

/** The diff a Commits-view exit should switch the session back to. */
export interface CommitViewRestoreTarget {
  /** FULL diff type, worktree prefix included when one applies. */
  diffType: string;
  /** Base to send with the switch; null means "let the server keep its own". */
  base: string | null;
}

// Same sha rule App.tsx's worktree parse and the server's parseCommitDiffType
// enforce: the commit family is exactly `commit:<bare-hex>` — either the whole
// diff type or the tail of a `worktree:<path>:commit:<sha>` composition (the
// path may itself contain colons, so only the anchored tail is trusted) — plus
// a jj session's `jj-commit:<commit id>` (parseJjCommitDiffType; jj sessions
// have no worktree composition).
const COMMIT_FAMILY_RE = /(?:(?:^|:)commit:|^jj-commit:)[0-9a-f]{4,64}$/i;
// A run of commits picked in the panel (`commits:<oldest>..<newest>`, plain or
// worktree-composed, and jj's `jj-commits:`): parseCommitRangeDiffType's rule.
const COMMIT_RANGE_RE = /(?:(?:^|:)commits:|^jj-commits:)[0-9a-f]{4,64}\.\.[0-9a-f]{4,64}$/i;

/** True for the commit-family diff types (`commit:<sha>`, plain or
 * worktree-composed, and `jj-commit:<commit id>`), ranges of commits
 * included. Takes the FULL diff type, unlike commitShaFromMode which reads the
 * already-parsed base mode. */
export function isCommitDiffType(fullDiffType: string): boolean {
  return COMMIT_FAMILY_RE.test(fullDiffType) || COMMIT_RANGE_RE.test(fullDiffType);
}

/** The picked range when the base mode is a commit range, else null. */
export function commitRangeFromMode(mode: string | undefined): { oldest: string; newest: string } | null {
  const match = mode ? /^(?:commits|jj-commits):([0-9a-f]{4,64})\.\.([0-9a-f]{4,64})$/i.exec(mode) : null;
  return match ? { oldest: match[1], newest: match[2] } : null;
}

/**
 * The line heading a picked range's diff, "3 commits · 1b6e4a0..7518285":
 * the count and both ends' short ids as the Commits panel shows them (git's
 * short sha, jj's short change id). Null when either end is not on the rail.
 */
export function commitRangeLine(
  commits: ReadonlyArray<{ sha: string; shortSha: string }>,
  range: { oldest: string; newest: string } | null,
): string | null {
  if (!range) return null;
  const top = commits.findIndex((c) => c.sha === range.newest);
  const bottom = commits.findIndex((c) => c.sha === range.oldest);
  if (top === -1 || bottom === -1 || bottom < top) return null;
  return `${bottom - top + 1} commits · ${commits[bottom].shortSha}..${commits[top].shortSha}`;
}

/**
 * Resolve the diff to switch to when the panel view leaves Commits while a
 * commit diff is active. The memo — captured when the session first entered
 * the commit family — wins verbatim (full diff type + base, so the restore
 * lands exactly where the reviewer was). Without one (the page reloaded while
 * a commit diff was active; refs don't survive), fall back to the session
 * default with the SAME resolution handleWorktreeSwitch applies when it
 * abandons a commit diff: the configured default when the session offers it,
 * else the first offered option, else uncommitted — composed against the
 * active worktree so a worktree session stays in its worktree.
 */
export function resolveCommitExitDiff(
  memo: CommitViewRestoreTarget | null,
  fallback: {
    preferredDefault: string | null | undefined;
    diffOptions: ReadonlyArray<Pick<DiffOption, 'id'>>;
    activeWorktreePath: string | null;
  },
): CommitViewRestoreTarget {
  if (memo) return memo;
  const { preferredDefault, diffOptions, activeWorktreePath } = fallback;
  const resolved = diffOptions.some((o) => o.id === preferredDefault)
    ? (preferredDefault as string)
    : (diffOptions[0]?.id ?? 'uncommitted');
  return {
    diffType: activeWorktreePath ? `worktree:${activeWorktreePath}:${resolved}` : resolved,
    base: null,
  };
}
