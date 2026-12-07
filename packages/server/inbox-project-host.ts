/**
 * Where a short `group/project!45` lands (#4270). The short form names no host, and only GitLab writes it, so it is on
 * the GitLab the thread's project's `origin` uses (`shortGitlabHost` in packages/core/forge-ref-card.ts). This module
 * answers for a project with no usable remote host too: no `origin` (a folder that holds several clones), a remote
 * that names no host, or a dotless SSH alias (`git@work-gl:…`). Before, such a ref went to gitlab.com, the public site:
 * a wrong link, a glab sign-in prompt for gitlab.com, and a self-managed project's private path asked of gitlab.com.
 *
 * The guess, first that answers:
 * 1. The one GitLab this computer knows besides gitlab.com: the hosts under `hosts:` in glab's config file and the
 *    config-only `gitlabHosts` (inbox-gitlab-hosts.ts; a local file read, nothing asked of any server).
 * 2. The GitLab most of the person's projects' remotes are on, each listed project once (the window's rule for an
 *    `owner/repo#123` in a repoless thread, `defaultRefHost.ts`, over GitLab hosts only). A tie goes to the
 *    alphabetically first host that is not gitlab.com: when in doubt, a private path stays off the public site.
 * 3. None: gitlab.com, as before.
 *
 * A remote on GitHub or Bitbucket still means gitlab.com (`shortGitlabHost`), and a URL always keeps its own host.
 * A card or state is still fetched only from gitlab.com or a host glab is signed in to (`forgeHostTrusted`).
 */
import { classifyForgeHost, gitlabHostsSnapshot, normalizeForgeHost } from "@plannotator/core/forge-refs";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { ForgejoHosts } from "./inbox-forgejo-hosts";
import { unnamedForgeHost, type GitlabHosts } from "./inbox-gitlab-hosts";
import type { InboxRepoCache } from "./inbox-repos";
import type { ProjectHostOf } from "./inbox-thread-pulls";

const GITLAB = "gitlab.com";

/** The guess for a project with no usable remote host, or null (gitlab.com). `known`: the GitLabs glab and `gitlabHosts` name. */
export function shortRefHostWithoutRemote(known: Iterable<string>, remotes: Iterable<string | null | undefined>): string | null {
  const own = new Map<string, string[]>();
  for (const host of known) {
    const name = normalizeForgeHost(host);
    if (!name || name === GITLAB) continue;
    const platform = classifyForgeHost(name);
    if (platform === "github" || platform === "bitbucket") continue;
    own.set(name, [...(own.get(name) ?? []), host.toLowerCase()]);
  }
  if (own.size === 1) {
    const [[name, written]] = [...own];
    // Listed once, it keeps its port (`git.acme.com:8443`); listed with and without one, the name alone.
    return written!.length === 1 ? written![0]! : name!;
  }
  const counts = new Map<string, number>();
  for (const remote of remotes) {
    const host = normalizeForgeHost(remote);
    if (!host || classifyForgeHost(host) !== "gitlab") continue;
    counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  let best = 0;
  for (const count of counts.values()) best = Math.max(best, count);
  const tied = [...counts].filter(([, count]) => count === best).map(([host]) => host);
  const winner = tied.filter((host) => host !== GITLAB).sort()[0] ?? tied[0];
  return winner && winner !== GITLAB ? winner : null;
}

/**
 * The host a project's short `group/project!45` is read against (`ProjectHostOf`, inbox-thread-pulls.ts
 * `parseProjectPullRefs`): its remote's host, or `shortRefHostWithoutRemote`'s guess when it has no usable one. Waits
 * for the project's first remote read (at most INBOX_REPO_GIT_TIMEOUT_MS); the other projects' remotes are what the
 * cache holds (`peek`, no git). A short `owner/repo#123` is read against it too (#4700): the guess is always a GitLab
 * the Inbox has learned, and in a GitLab project that ref stays on github.com (`parseForgePullRef`) unless it names the
 * project's own path, which is why the remote's own host comes with its path.
 */
export function createProjectRepoHost(options: {
  store: Pick<InboxStore, "project" | "listProjects">;
  repos: Pick<InboxRepoCache, "get" | "refresh" | "peek">;
  gitlabHosts: GitlabHosts;
  /** Forgejo and Gitea hosts (inbox-forgejo-hosts.ts): a remote host no rule names is learned as one, or not, here. */
  forgejoHosts?: ForgejoHosts;
}): ProjectHostOf {
  const { store, repos, gitlabHosts, forgejoHosts } = options;
  const learn = () => gitlabHosts.refresh().catch(() => undefined);
  return async (projectId) => {
    const project = store.project(projectId);
    if (!project) return null;
    // A token added since counts now (read at most every 30 s).
    forgejoHosts?.tokenHosts();
    const repo = repos.get(project.root) ?? (await repos.refresh(project.root));
    if (unnamedForgeHost(repo?.host)) await learn();
    // Still no forge by name after glab's hosts: a Forgejo or Gitea only when a token or its own version answer says so
    // (#4700). A short `owner/repo#123` is then on it; else it stays refused (`parseForgePullRef`).
    const named = normalizeForgeHost(repo?.host);
    if (named && forgejoHosts && unnamedForgeHost(named)) await forgejoHosts.learn(named).catch(() => false);
    // The remote's own host comes with its path (a short `owner/repo#123` naming it on GitLab is refused, #4700); a
    // guess never does.
    if (named) return { host: repo!.host!, path: repo!.display };
    await learn();
    const guess = shortRefHostWithoutRemote(gitlabHostsSnapshot(), store.listProjects().map((one) => repos.peek(one.root)?.host));
    // A remote that names its host by an SSH nickname (`git@work:…`, `ssh://forgejo-host/…`): which forge that is is
    // not known here, so a short `owner/repo#123` is refused rather than sent to github.com by guess (#4700). The
    // nickname is not resolved: `ssh -G` would run the person's `Match exec` commands. `!45` keeps the GitLab guess.
    return sshNickname(repo?.host) ? { host: guess, path: null, alias: true } : guess;
  };
}

/** A remote host that is a local SSH nickname: a name with no dot (`work`, `forgejo-host`), never a DNS name. */
export function sshNickname(host: string | null | undefined): boolean {
  return typeof host === "string" && /^[A-Za-z0-9_-]+$/.test(host.trim()) && normalizeForgeHost(host) === null;
}
