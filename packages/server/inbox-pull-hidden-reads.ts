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
 * list never reads as signed out.
 */
export function pullProjectsOf(origins: readonly PullProjectOrigin[], repoHidden: (repo: string) => boolean): { projectsByRepo: Map<string, string[]>; wanted: InboxPullRepo[]; hosts: string[] } {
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
    if (!repoHidden(key)) wanted.push({ host: host.toLowerCase(), repo, project_id });
  }
  return { projectsByRepo, wanted, hosts: [...hosts] };
}
