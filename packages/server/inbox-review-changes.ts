/**
 * New review's change summary ("3 files +42 -7"): the size of a project's local changes, read with the very diffs the
 * review page opens (inbox-local-work.ts, inbox-local-refs.ts), so the box and the page agree. Read only.
 * - Uncommitted and Last commit: `plannotator review`'s own diffs, in `root` (the project's checkout, or a worktree of it
 *   New review's Branch row picked, checked by the route).
 * - Whole branch: from the merge base with the base (`base`: a local branch's full ref the route checked; none: the
 *   default branch, `readDefaultBranch`, as the page's) to the branch, three dots as the page: a named `branch` (Reviews'
 *   "On this computer", or a branch the Branch row picked that is not checked out) by ref, else `root`'s HEAD.
 * - A named branch's Last commit: that branch's own last commit, by ref, checked out or not.
 * A branch diff git can't read, or one past its cap, throws (`BranchDiffTooLarge`), never reads as no changes.
 */

import { inboxReviewPatchSize, type InboxReviewChanges, type InboxReviewChangesAnswer } from "@plannotator/core/inbox-types";
import { getCurrentBranch, getDefaultBranch, runGitDiff, type DiffType } from "@plannotator/shared/review-core";
import { readBranchDiffFrom, readDefaultBranch } from "./inbox-branch-reports";
import { reviewBaseName } from "./inbox-review-where";
import { runtime as bunRuntime } from "./git";

const DIFF_OF: Record<InboxReviewChanges, DiffType> = { uncommitted: "uncommitted", last: "last-commit", branch: "branch" };

export async function readInboxReviewChanges(root: string, changes: InboxReviewChanges, branch: string | null = null, runtime = bunRuntime, base: string | null = null): Promise<InboxReviewChangesAnswer> {
  const inside = await runtime.runGit(["rev-parse", "--is-inside-work-tree"], { cwd: root });
  if (inside.exitCode !== 0) return { git: false, files: 0, additions: 0, deletions: 0, branch: null, base: null };
  if (branch && changes === "last") {
    const patch = await readBranchDiffFrom(runtime, root, `refs/heads/${branch}~1`, `refs/heads/${branch}`);
    return { git: true, ...inboxReviewPatchSize(patch), branch, base: null };
  }
  if (changes === "branch") {
    // Branch reviews' reads keep off the network and are short (`offlineGit`, inside both), as every other one of theirs.
    const ref = base ?? (await readDefaultBranch(runtime, root));
    const patch = await readBranchDiffFrom(runtime, root, ref, branch ? `refs/heads/${branch}` : "HEAD");
    return { git: true, ...inboxReviewPatchSize(patch), branch: branch ?? ((await getCurrentBranch(runtime, root)) || null), base: reviewBaseName(ref) };
  }
  const [current, defaultBase] = await Promise.all([getCurrentBranch(runtime, root), getDefaultBranch(runtime, root)]);
  const { patch } = await runGitDiff(runtime, DIFF_OF[changes], defaultBase, root);
  return { git: true, ...inboxReviewPatchSize(patch), branch: current || null, base: defaultBase.replace(/^origin\//, "") || null };
}
