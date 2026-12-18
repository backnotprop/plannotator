/**
 * New review's Branch row (packages/inbox/compose/ReviewWhere.tsx): which checkout or branch a local review reads, and
 * the base a whole branch is against. The window names a branch, a base and a worktree folder; none goes to git as
 * given. A branch or base is a local branch of the project's repository (`refs/heads/<name>`, checked with
 * `rev-parse --verify` before any diff, and passed after `--end-of-options`); a folder is a worktree git itself lists
 * for that repository (`worktreeOf` in inbox-local-refs.ts). Never a shell. Bun only: the Inbox is.
 */
import { inboxLocalBranchOk } from "@plannotator/core/inbox-types";
import { getEmptyTreeSha, type ReviewGitRuntime } from "@plannotator/shared/review-core";
import { BRANCH_DIFF_MAX_BYTES, BranchDiffTooLarge, offlineGit, readBranchDiffFrom } from "./inbox-branch-reports";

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
  // The very rule the window's menu offers by (`inboxLocalBranchOk`): a branch it refuses is never in the menu.
  if (!inboxLocalBranchOk(name)) return null;
  const ref = `refs/heads/${name}`;
  const answer = await git.runGit(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], { cwd: top }).catch(() => null);
  return answer?.exitCode === 0 && /^[0-9a-f]{40,64}$/.test(answer.stdout.trim()) ? ref : null;
}

/**
 * A local branch's last commit, by ref (`branch` checked by the caller): its diff from its parent, or, for a branch
 * whose only commit has none (a repository's first commit), from the empty tree, as `plannotator review` shows it.
 */
export async function readBranchLastCommit(runtime: ReviewGitRuntime, top: string, branch: string): Promise<string> {
  const parent = await runtime.runGit(["rev-parse", "--verify", "--quiet", "--end-of-options", `refs/heads/${branch}~1^{commit}`], { cwd: top });
  if (parent.exitCode === 0) return readBranchDiffFrom(runtime, top, `refs/heads/${branch}~1`, `refs/heads/${branch}`);
  const git = offlineGit(runtime);
  const args = ["diff", "--no-ext-diff", "--no-textconv", "--no-relative", "--no-color", "--end-of-options", await getEmptyTreeSha(runtime, top), `refs/heads/${branch}`];
  const options = { cwd: top, timeoutMs: 5 * 60_000, maxOutputBytes: BRANCH_DIFF_MAX_BYTES };
  const answer = git.runGitBytes ? await git.runGitBytes(args, options) : await git.runGit(args, options);
  if (answer.truncated) throw new BranchDiffTooLarge();
  if (answer.exitCode !== 0) throw new Error(`git couldn't read ${branch}'s last commit.`);
  return typeof answer.stdout === "string" ? answer.stdout : new TextDecoder().decode(answer.stdout);
}
