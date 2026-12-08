/**
 * New review's Branch row (packages/inbox/compose/ReviewWhere.tsx): which checkout or branch a local review reads, and
 * the base a whole branch is against. The window names a branch, a base and a worktree folder; none goes to git as
 * given. A branch or base is a local branch of the project's repository (`refs/heads/<name>`, checked with
 * `rev-parse --verify` before any diff, and passed after `--end-of-options`); a folder is a worktree git itself lists
 * for that repository (`worktreeOf` in inbox-local-refs.ts). Never a shell. Bun only: the Inbox is.
 */
import { inboxPullSafeBranch } from "@plannotator/core/inbox-types";
import type { ReviewGitRuntime } from "@plannotator/shared/review-core";

/** A refusal the routes answer with 400 and these words. */
export const REVIEW_WHERE_BRANCH_REFUSED = "That isn't a local branch of this project.";
export const REVIEW_WHERE_BASE_REFUSED = "The base isn't a local branch of this project.";
export const REVIEW_WHERE_FOLDER_REFUSED = "That folder isn't a worktree of this project.";

/** A base as words: `refs/heads/release/0.9` and `origin/main` read `release/0.9` and `main`. */
export const reviewBaseName = (ref: string): string => ref.replace(/^refs\/heads\//, "").replace(/^origin\//, "");

/**
 * `name`'s full ref when it is a local branch of the repository at `top`; null for anything else: a value that reads
 * as an option or a path, a range, a remote branch, a tag, a commit, a branch that is not there.
 */
export async function localBranchRef(git: ReviewGitRuntime, top: string, name: string | null | undefined): Promise<string | null> {
  if (!name || name.length > 255 || !inboxPullSafeBranch(name) || name.includes("\\") || name.endsWith("/")) return null;
  const ref = `refs/heads/${name}`;
  const answer = await git.runGit(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], { cwd: top }).catch(() => null);
  return answer?.exitCode === 0 && /^[0-9a-f]{40,64}$/.test(answer.stdout.trim()) ? ref : null;
}
