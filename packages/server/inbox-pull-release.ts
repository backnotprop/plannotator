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
