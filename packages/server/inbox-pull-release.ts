import type { InboxThreadPullWire } from "@plannotator/core/inbox-types";
import { runtime } from "./git";

/** A local read of the checkout on the thread's computer. Never guess from when a PR was seen. */
export async function goalReleases(root: string, pulls: InboxThreadPullWire[]): Promise<void> {
  const git = async (...args: string[]) => {
    const read = await runtime.runGit(args, { cwd: root, timeoutMs: 2000, interaction: "forbid" });
    if (read.exitCode !== 0) throw new Error("History unavailable");
    return read.stdout.trim();
  };
  try {
    const stable = /^v\d+\.\d+\.\d+$/;
    const tags = (await git("tag", "--list", "v*", "--sort=version:refname")).split("\n").filter(t => stable.test(t));
    const latest = tags.at(-1);
    if (!latest) return;
    for (const pull of pulls) {
      if (pull.state !== "merged" || pull.host !== "github.com" || pull.repo.toLowerCase() !== "backnotprop/plannotator") continue;
      const main = "refs/remotes/origin/main";
      const sha = await git("log", "-1", "--merges", "--format=%H", `--grep=^Merge pull request #${pull.number} from `, main, "--");
      if (!sha) continue;
      const containing = (await git("tag", "--contains", sha, "--sort=version:refname", "--list", "v*")).split("\n").find(tag => stable.test(tag));
      if (containing) pull.release = containing;
      else if (await git("merge-base", latest, sha) === await git("rev-parse", `${latest}^{commit}`)) pull.release = "next";
    }
  } catch {
    // A shallow or offline checkout can still show the forge's state.
  }
}

/**
 * One merged Plannotator PR, for a coordinator's goals (inbox-coordinator-goal-facts.ts): the stable release it went out
 * in, or when it merged while it is in none yet. Null when the checkout cannot say: no tags, no merge of it on
 * origin/main, or git failing; the goal then goes by the merge, never waits on a read that cannot answer.
 */
export async function goalReleaseOf(root: string, number: number): Promise<{ release: string } | { since: number } | null> {
  const git = async (...args: string[]) => {
    const read = await runtime.runGit(args, { cwd: root, timeoutMs: 2000, interaction: "forbid" });
    if (read.exitCode !== 0) throw new Error("History unavailable");
    return read.stdout.trim();
  };
  try {
    const stable = /^v\d+\.\d+\.\d+$/;
    const latest = (await git("tag", "--list", "v*", "--sort=version:refname")).split("\n").filter((t) => stable.test(t)).at(-1);
    if (!latest) return null;
    const [sha, seconds] = (await git("log", "-1", "--merges", "--format=%H %ct", `--grep=^Merge pull request #${number} from `, "refs/remotes/origin/main", "--")).split(" ");
    if (!sha) return null;
    const containing = (await git("tag", "--contains", sha, "--sort=version:refname", "--list", "v*")).split("\n").find((tag) => stable.test(tag));
    if (containing) return { release: containing };
    const since = Number(seconds) * 1000;
    if (Number.isFinite(since) && (await git("merge-base", latest, sha)) === (await git("rev-parse", `${latest}^{commit}`))) return { since };
    return null;
  } catch {
    return null;
  }
}
