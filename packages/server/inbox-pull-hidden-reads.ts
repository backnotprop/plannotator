/**
 * What a hidden repository is not read for (the owner's ask, 2026-12-02: "from now on out, don't track that repository
 * ever again"). A repository the person hid from the Pull requests board or Reviews (inbox-pull-hidden.ts `repos`)
 * leaves the repositories the lists ask the forge about: no Others search names it, no search is scoped to it, so it
 * takes no part of the Others ceiling or the "Showing N of M" counts. It stays in the projects' map, so its threads,
 * its project's name and the Hidden fold still know it. Show again puts it back in the next list read.
 *
 * The person's own PRs in it can still come back from the searches that are not scoped to any repository (written,
 * assigned, asked to review): they stay hidden as before, and get no details read, no state read and no risk run.
 * A PR hidden on its own keeps its repository read.
 */
import { inboxPullRepoKey } from "@plannotator/core/inbox-types";
import type { InboxPullRepo } from "./inbox-pulls";

/** One project and the repository its origin is on. */
export interface PullProjectOrigin {
  project_id: string;
  host: string;
  /** `owner/repo` (GitLab: the full path). */
  repo: string;
}

/**
 * Every project on a repository (two clones are two projects: the first one found names it), the repositories to ask
 * the forge about: every one not hidden (`repoHidden`, by `inboxPullRepoKey`), and the projects' hosts, hidden
 * repositories' too: a host whose every repository is hidden is still asked (the person's own lists only), so the
 * list never reads as signed out. `mineOnly`: a repository read through the person's own lists only (one the person
 * forked, with "Repos you forked: only mine" on; inbox-pull-upstream.ts), marked `mine_only`.
 */
export function pullProjectsOf(origins: readonly PullProjectOrigin[], repoHidden: (repo: string) => boolean, mineOnly: (repo: string) => boolean = () => false): { projectsByRepo: Map<string, string[]>; wanted: InboxPullRepo[]; hosts: string[] } {
  const projectsByRepo = new Map<string, string[]>();
  const wanted: InboxPullRepo[] = [];
  const hosts = new Set<string>();
  for (const { project_id, host, repo } of origins) {
    const key = inboxPullRepoKey(host, repo);
    hosts.add(host.toLowerCase());
    const ids = projectsByRepo.get(key);
    if (ids) {
      if (!ids.includes(project_id)) ids.push(project_id);
      continue;
    }
    projectsByRepo.set(key, [project_id]);
    if (!repoHidden(key)) wanted.push({ host: host.toLowerCase(), repo, project_id, ...(mineOnly(key) ? { mine_only: true as const } : {}) });
  }
  return { projectsByRepo, wanted, hosts: [...hosts] };
}

/**
 * The repositories a hide write really changed (hidden now and not before, or shown again): only theirs are forgotten
 * by the automatic agents and the risk queue. A hide of one already hidden, a Show again of one not hidden (a second
 * window's stale list, an Undo of nothing) changes nothing.
 */
export function reposChangedOf(before: Iterable<string>, after: Iterable<string>): string[] {
  const was = new Set(before);
  const now = new Set(after);
  return [...[...now].filter((repo) => !was.has(repo)), ...[...was].filter((repo) => !now.has(repo))];
}

/**
 * Reviews' "On this computer": a project on a hidden repository lists nothing there (the person said they do not care
 * about it). `repoOf`: a project folder's origin repository (`inboxPullRepoKey`), or null when not known.
 */
export function localProjectsShown<P extends { root: string }>(projects: readonly P[], repoOf: (root: string) => string | null, repoHidden: (repo: string) => boolean): P[] {
  return projects.filter((project) => {
    const repo = repoOf(project.root);
    return !repo || !repoHidden(repo);
  });
}

/**
 * Whether the last Reviews read left a project folder's repository out (it was hidden then): until a read lists its
 * PRs, a branch of it with a PR can't be told from one with none, so "On this computer" lists none of its branches.
 * `repo`: the folder's own origin (`inboxPullRepoKey`), never its combined project's, so a project combined across a
 * hidden and a shown repository keeps the shown clone's branches.
 */
export function localRepoUnread(read: { projectsByRepo: ReadonlyMap<string, readonly string[]>; wanted: readonly InboxPullRepo[] } | null, repo: string | null): boolean {
  if (!read || !repo || !read.projectsByRepo.has(repo)) return false;
  return !read.wanted.some((wanted) => inboxPullRepoKey(wanted.host, wanted.repo) === repo);
}
