import { inboxRepoOfRemote } from "@plannotator/core/inbox-cloud";
import { childEnv } from "@plannotator/shared/child-env";
import { runWithTimeout } from "./inbox-agents";

const git = async (root: string, ...args: string[]): Promise<string | null> => {
  const ran = await runWithTimeout(["git", "-C", root, ...args], childEnv(), 5_000);
  return (ran.exitCode === 0 && ran.stdout.trim()) || null;
};

/** The repository `claude --cloud` starts from: `origin`, also in a fork that has an `upstream` too. */
export async function originOf(root: string): Promise<{ repo: string | null; github: boolean }> {
  const remote = await git(root, "remote", "get-url", "origin");
  const repo = remote ? inboxRepoOfRemote(remote) : null;
  return { repo, github: !!repo && /(^|[@/])github\.com[:/]/.test(remote!) };
}

/**
 * A checkout's `owner/name` (from `origin`) and current branch, each left out when git can't say, and whether `origin`
 * is on github.com: without that, `claude --cloud` may upload the folder to start a session.
 */
export async function cloudCheckoutOf(root: string): Promise<{ repo?: string; branch?: string; github: boolean }> {
  const [{ repo, github }, branch] = await Promise.all([originOf(root), git(root, "branch", "--show-current")]);
  return { ...(repo ? { repo } : {}), ...(branch ? { branch } : {}), github };
}
