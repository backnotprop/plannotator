/**
 * A repository the person forked lists only their own PRs. A clone of the person's fork whose `gh repo set-default` is
 * the original repository has the original as its project's repository (inbox-repos.ts, kept for `#123` links), so the
 * Others search would list every open PR of it, and those PRs fill the Others ceiling and the board. Such a repository
 * is read through the person's own lists only (`mine_only`): no Others search names it. Their own lists (requested,
 * authored, assigned, merged) still name it, and searches of their reviews and of the PRs they took part in there
 * (`involves:@me`), and a read by number of the PRs they chose there (inbox-pulls.ts `MineOnlyReads`, newest first,
 * `chosenPullKeys`), keep the rest of theirs, in Reviews and on the board. The automatic agents consider exactly those
 * (inbox-pulls.ts `othersCovered`). Every other repository reads as before.
 *
 * A project's repository is one the person forked when its `origin` names another repository on the same forge host
 * (SSH aliases folded), GitHub says that one is a fork whose parent is the project's repository (case aside), and
 * GitHub says the person can only read the parent (`viewerPermission` exactly READ). Anything else keeps every PR
 * there: someone who can push to, triage or maintain it sees them all, and so does anyone whose permission GitHub does
 * not name (gh signed in as an app, some enterprise hosts). A read never waits for that answer. "Not a fork" is kept for
 * this Inbox's run; "a fork" is asked again after `FORK_RECHECK_MS`, so access granted meanwhile brings the whole list
 * back (the answer stands while it is asked); a failure counts as "not a fork", unless an earlier answer said it is one,
 * and is asked again after `INBOX_REPO_TTL_MS`. GitLab and Bitbucket are never asked.
 */
import { classifyForgeHost, normalizeForgeHost } from "@plannotator/core/forge-refs";
import { inboxPullRepoKey, INBOX_REPO_TTL_MS } from "@plannotator/core/inbox-types";
import type { RefRunner } from "./ref-cards";

/** A repository's parent on GitHub (`owner/repo`) when the person only reads it, "" otherwise; throws when gh could not say. */
export type ForkParentReader = (host: string, repo: string) => Promise<string>;

/** How long a "fork" answer is kept before it is asked again. */
export const FORK_RECHECK_MS = 60 * 60_000;
const FORK_PARENT_QUERY = "query InboxForkParent($o: String!, $n: String!) { repository(owner: $o, name: $n) { parent { nameWithOwner viewerPermission } } }";

export function forkParentReader(run: RefRunner): ForkParentReader {
  return async (host, repo) => {
    const [owner, name, extra] = repo.split("/");
    if (!owner || !name || extra !== undefined) return "";
    const result = await run("gh", ["api", "graphql", "--hostname", host, "-f", `query=${FORK_PARENT_QUERY}`, "-f", `o=${owner}`, "-f", `n=${name}`]);
    if (result.exitCode !== 0) throw new Error(`gh api graphql ${repo}: exit ${result.exitCode}`);
    const parent = (JSON.parse(result.stdout) as { data?: { repository?: { parent?: { nameWithOwner?: unknown; viewerPermission?: unknown } | null } | null } }).data?.repository?.parent;
    // Only a plain reader is hidden others' PRs: a permission GitHub does not name (null, missing, a new value) keeps them.
    if (!parent || typeof parent.nameWithOwner !== "string" || parent.viewerPermission !== "READ") return "";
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
  /** A check landed that changed the answer (a fork found, or one no longer): the lists read again. */
  onChange?: () => void;
  now?: () => number;
  retryMs?: number;
  /** How long a "fork" answer stands before it is asked again (`FORK_RECHECK_MS`). */
  recheckMs?: number;
}): ForkUpstreams {
  const now = options.now ?? Date.now;
  const retryMs = options.retryMs ?? INBOX_REPO_TTL_MS;
  const recheckMs = options.recheckMs ?? FORK_RECHECK_MS;
  // `parent`: "" is "no fork", kept for the run; a name is a fork, asked again after `recheckMs`; null is a failure,
  // asked again after `retryMs`. `next`: when it is asked again.
  const parents = new Map<string, { parent: string | null; next: number }>();
  const asking = new Map<string, Promise<void>>();

  /** The fork's parent as kept, lowercased; undefined while not known. */
  const parentOf = (host: string, repo: string): string | null | undefined => {
    const key = `${host}/${repo}`.toLowerCase();
    const kept = parents.get(key);
    if (kept && now() < kept.next) return kept.parent;
    if (!asking.has(key)) {
      const job = options
        .parent(host, repo)
        .then((parent) => parent.toLowerCase(), () => null)
        .then((parent) => {
          const before = parents.get(key)?.parent ?? null;
          // A failure after a "fork" answer keeps it (no jump to everyone's PRs on a blip) and is asked again soon.
          const kept = parent === null && before ? before : parent;
          const next = parent === null ? now() + retryMs : parent ? now() + recheckMs : Number.POSITIVE_INFINITY;
          parents.set(key, { parent: kept, next });
          if ((kept || null) !== (before || null)) options.onChange?.();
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

/**
 * The PRs the person chose, by key, newest first: docketed (`docket`, when) or handed to a review thread (`owners`, when),
 * for the read by number of the repositories read through their own lists only, which keeps the first
 * `GH_BY_NUMBER_MAX`. Left out: a PR known to have merged or closed (`landed`; the hand-offs file keeps those for ever)
 * and one whose thread is gone (`threadKept`), so old ones never crowd out the newest.
 */
export function chosenPullKeys(
  docket: Readonly<Record<string, { at: string }>>,
  owners: ReadonlyMap<string, { thread_id: string; at: string }>,
  landed: readonly { key: string }[],
  threadKept: (threadId: string) => boolean,
): string[] {
  const gone = new Set(landed.map((landing) => landing.key.toLowerCase()));
  const newest = new Map<string, number>();
  const add = (key: string, at: string) => {
    if (gone.has(key.toLowerCase())) return;
    const ms = Date.parse(at);
    const when = Number.isFinite(ms) ? ms : 0;
    if ((newest.get(key) ?? -1) < when) newest.set(key, when);
  };
  for (const [key, entry] of Object.entries(docket)) add(key, entry.at);
  for (const [key, owner] of owners) if (threadKept(owner.thread_id)) add(key, owner.at);
  return [...newest].sort((a, b) => b[1] - a[1]).map(([key]) => key);
}
