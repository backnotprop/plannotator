/**
 * A repository the person forked lists only their own PRs. A clone of the person's fork whose `gh repo set-default` is
 * the original repository has the original as its project's repository (inbox-repos.ts, kept for `#123` links), so the
 * Others search would list every open PR of it, and those PRs fill the Others ceiling and the board. Such a repository
 * is read through the person's own lists only (`mine_only`): no Others search names it. Their own lists (requested,
 * authored, assigned, merged) still name it, and a search of their reviews there and a read by number of the PRs they
 * chose there (inbox-pulls.ts `MineOnlyReads`) keep the rest of theirs, in Reviews and on the board. Every other
 * repository reads as before.
 *
 * A project's repository is one the person forked when its `origin` names another repository on the same forge host
 * (SSH aliases folded), GitHub says that one is a fork whose parent is the project's repository (case aside), and the
 * person cannot push to, triage or maintain the parent: someone who maintains it sees every PR there, fork or not. A
 * read never waits for that answer; it is kept for this Inbox's run, and a failure counts as "not a fork" and is asked
 * again after `INBOX_REPO_TTL_MS`. GitLab and Bitbucket are never asked.
 */
import { classifyForgeHost, normalizeForgeHost } from "@plannotator/core/forge-refs";
import { inboxPullRepoKey, INBOX_REPO_TTL_MS } from "@plannotator/core/inbox-types";
import type { RefRunner } from "./ref-cards";

/** A repository's parent on GitHub (`owner/repo`) when the person only reads it, "" otherwise; throws when gh could not say. */
export type ForkParentReader = (host: string, repo: string) => Promise<string>;

/** Permissions that make the person one who looks after the parent's PRs: its every PR stays listed. */
const MAINTAINS = new Set(["ADMIN", "MAINTAIN", "WRITE", "TRIAGE"]);
const FORK_PARENT_QUERY = "query InboxForkParent($o: String!, $n: String!) { repository(owner: $o, name: $n) { parent { nameWithOwner viewerPermission } } }";

export function forkParentReader(run: RefRunner): ForkParentReader {
  return async (host, repo) => {
    const [owner, name, extra] = repo.split("/");
    if (!owner || !name || extra !== undefined) return "";
    const result = await run("gh", ["api", "graphql", "--hostname", host, "-f", `query=${FORK_PARENT_QUERY}`, "-f", `o=${owner}`, "-f", `n=${name}`]);
    if (result.exitCode !== 0) throw new Error(`gh api graphql ${repo}: exit ${result.exitCode}`);
    const parent = (JSON.parse(result.stdout) as { data?: { repository?: { parent?: { nameWithOwner?: unknown; viewerPermission?: unknown } | null } | null } }).data?.repository?.parent;
    if (!parent || typeof parent.nameWithOwner !== "string" || MAINTAINS.has(String(parent.viewerPermission))) return "";
    return parent.nameWithOwner;
  };
}

/** One project's repository and its `origin`'s when that is another remote (inbox-repos.ts `origin`). */
export interface ProjectForkOrigin {
  host: string;
  /** `owner/repo`: the project's repository. */
  repo: string;
  origin: { host: string | null; display: string } | null;
}

export interface ForkUpstreams {
  /**
   * The projects' repositories (`inboxPullRepoKey`) known to be ones the person forked, from the answers kept. Never
   * waits: a check not made yet starts in the background and counts as "not forked" until it lands.
   */
  known(projects: readonly ProjectForkOrigin[]): Set<string>;
  /** The checks under way, done (tests). */
  settled(): Promise<void>;
}

export function createForkUpstreams(options: {
  parent: ForkParentReader;
  /** A check landed that found a fork: the lists read again. */
  onFound?: () => void;
  now?: () => number;
  retryMs?: number;
}): ForkUpstreams {
  const now = options.now ?? Date.now;
  const retryMs = options.retryMs ?? INBOX_REPO_TTL_MS;
  // "" is "no fork", kept for the run; null is a failure, asked again after `retryMs`.
  const parents = new Map<string, { parent: string | null; at: number }>();
  const asking = new Map<string, Promise<void>>();

  /** The fork's parent as kept, lowercased; undefined while not known. */
  const parentOf = (host: string, repo: string): string | null | undefined => {
    const key = `${host}/${repo}`.toLowerCase();
    const kept = parents.get(key);
    if (kept && (kept.parent !== null || now() - kept.at < retryMs)) return kept.parent;
    if (!asking.has(key)) {
      const job = options
        .parent(host, repo)
        .then((parent) => parent.toLowerCase(), () => null)
        .then((parent) => {
          parents.set(key, { parent, at: now() });
          if (parent) options.onFound?.();
        })
        .finally(() => asking.delete(key));
      asking.set(key, job);
    }
    return kept?.parent;
  };

  return {
    known(projects) {
      const found = new Set<string>();
      for (const { host, repo, origin } of projects) {
        // SSH aliases (`github.com-work`, `ssh.github.com`) name the same forge as the project's host.
        const name = normalizeForgeHost(host);
        const forge = name ? classifyForgeHost(name) : null;
        if (!name || forge === "gitlab" || forge === "bitbucket" || normalizeForgeHost(origin?.host) !== name) continue;
        if (!origin || origin.display.toLowerCase() === repo.toLowerCase()) continue;
        if (parentOf(name, origin.display) === repo.toLowerCase()) found.add(inboxPullRepoKey(host, repo));
      }
      return found;
    },
    async settled() {
      while (asking.size > 0) await Promise.all([...asking.values()]);
    },
  };
}
