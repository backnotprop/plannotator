import { inboxThreadPullWire, type InboxThreadPull, type InboxThreadPullWire } from "@plannotator/core/inbox-types";
import { runtime } from "./git";

/** A local read of the checkout on the thread's computer. Never guess from when a PR was seen. Past `until` the rest stay unknown. */
export async function goalReleases(root: string, pulls: InboxThreadPullWire[], until = Infinity): Promise<void> {
  const git = async (...args: string[]) => {
    if (Date.now() > until) throw new Error("Out of time");
    const read = await runtime.runGit(args, { cwd: root, timeoutMs: 2000, interaction: "forbid" });
    if (read.exitCode !== 0) throw new Error("History unavailable");
    return read.stdout.trim();
  };
  try {
    const stable = /^v\d+\.\d+\.\d+$/;
    const tags = (await git("tag", "--list", "v*", "--sort=version:refname")).split("\n").filter(t => stable.test(t));
    const latest = tags.at(-1);
    if (!latest) return;
    const main = "refs/remotes/origin/main";
    // Two reads for every pull request there is, so a long list costs no more than one. The newest merge of a number counts.
    const merges = new Map<number, string>();
    for (const line of (await git("log", "--merges", "--format=%H %s", main, "--")).split("\n")) {
      const merge = /^(\w+) Merge pull request #(\d+) from /.exec(line);
      if (merge && !merges.has(Number(merge[2]))) merges.set(Number(merge[2]), merge[1]!);
    }
    const next = new Set((await git("log", "--merges", "--ancestry-path", "--format=%H", `${latest}..${main}`, "--")).split("\n"));
    const merged = pulls.filter(p => p.state === "merged" && p.host === "github.com" && p.repo.toLowerCase() === "backnotprop/plannotator" && merges.has(p.number));
    for (const pull of merged) if (next.has(merges.get(pull.number)!)) pull.release = "next";
    for (const pull of merged) {
      if (pull.release) continue;
      const containing = (await git("tag", "--contains", merges.get(pull.number)!, "--sort=version:refname", "--list", "v*")).split("\n").find(tag => stable.test(tag));
      if (containing) pull.release = containing;
    }
  } catch {
    // A shallow or offline checkout can still show the forge's state.
  }
}

/** A pull request's first release never changes; "next" and unknown are read again. */
const out = new Map<string, string>();
const READ_FOR_MS = 8_000;

/** Each thread's merged pull requests' releases (a tag, "next", or null: unknown), each checkout read once. */
export async function pullReleases(threads: readonly { id: string; root: string; pulls: readonly InboxThreadPull[] }[], forMs = READ_FOR_MS): Promise<Map<string, (string | null)[]>> {
  const until = Date.now() + forMs;
  const merged = threads.map(({ id, root, pulls }) => ({ id, root, pulls: pulls.filter((p) => p.state === "merged").map((p) => inboxThreadPullWire(p)) }));
  for (const root of new Set(merged.map((t) => t.root))) {
    const ask = merged.flatMap((t) => (t.root === root ? t.pulls : [])).filter((p) => !out.has(p.url));
    if (ask.length) await goalReleases(root, ask, until);
    for (const p of ask) if (p.release && p.release !== "next") out.set(p.url, p.release);
  }
  return new Map(merged.map(({ id, pulls }) => [id, pulls.map((p) => out.get(p.url) ?? p.release ?? null)]));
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
