import { inboxRepoOfRemote } from "@plannotator/core/inbox-cloud";
import { childEnv } from "@plannotator/shared/child-env";

const git = (root: string, ...args: string[]): string | null => {
  try {
    const ran = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "ignore", timeout: 5000, env: childEnv(), windowsHide: true });
    return (ran.exitCode === 0 && ran.stdout.toString().trim()) || null;
  } catch {
    return null;
  }
};

/**
 * A checkout's `owner/name` (from `origin`) and current branch, each left out when git can't say, and whether `origin`
 * is on github.com: without that, `claude --cloud` uploads the folder to start a session.
 */
export function cloudCheckoutOf(root: string): { repo?: string; branch?: string; github: boolean } {
  const remote = git(root, "remote", "get-url", "origin");
  const repo = remote ? inboxRepoOfRemote(remote) : null;
  const branch = git(root, "branch", "--show-current");
  return { ...(repo ? { repo } : {}), ...(branch ? { branch } : {}), github: !!remote && /(^|[@/])github\.com[:/]/.test(remote) };
}
