/**
 * Hover cards for issue, pull request and merge request links.
 *
 * A link the UI already draws (a bare `#123` linked through `forgeRefLinks`,
 * or a pasted `https://github.com/o/r/pull/123`,
 * `https://gitlab.com/g/p/-/merge_requests/7` or
 * `https://bitbucket.org/w/r/pull-requests/3`) is read back into a
 * `ForgeRef`; a host fetches the card's data for it. Browser-safe and
 * dependency-free: the UI parses hrefs with it and the server checks the same
 * shape before it runs anything.
 */

import { classifyForgeHost, FORGE_SPECS, forgejoHostsSnapshot, gitlabHostsSnapshot, normalizeForgeHost, readGitlabShortMr, type ForgePlatform } from "./forge-refs";
import type { Problem } from "./problem";

export type { ForgePlatform } from "./forge-refs";

/**
 * One issue or pull/merge request, as a link names it. On GitHub `kind` is a
 * hint (GitHub redirects /issues/N to /pull/N, so the answer decides); on
 * GitLab and Bitbucket issues and pull requests are numbered apart, so it is
 * exact.
 */
export interface ForgeRef {
  platform: ForgePlatform;
  host: string;
  /** GitHub: the owner. GitLab: the namespace (`group/sub`). Bitbucket: the workspace. */
  owner: string;
  repo: string;
  number: number;
  kind: "issue" | "pull";
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const NUMBER = /^[1-9]\d{0,9}$/;

/**
 * Read an href back into a ref, or null:
 * - GitHub: `https://<host>/<owner>/<repo>/(issues|pull|pulls)/<n>`
 * - GitLab: `https://<host>/<namespace>/<project>/-/(issues|work_items|merge_requests)/<n>`
 * - Bitbucket Cloud: `https://bitbucket.org/<workspace>/<repo>/(issues|pull-requests)/<n>`
 * A trailing `/files`, `?query` or `#fragment` is ignored. Only https, no
 * credentials, no port on github.com, gitlab.com or bitbucket.org.
 */
export function parseForgeRefUrl(href: string): ForgeRef | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const forge = forgeOfUrl(url);
  if (!forge) return null;
  const { host, platform } = forge;
  const parts = url.pathname.split("/").filter(Boolean);
  let owner: string;
  let repo: string | undefined;
  let kindPart: string | undefined;
  let num: string | undefined;
  if (platform !== "gitlab") {
    [owner, repo, kindPart, num] = parts as [string, string?, string?, string?];
  } else {
    const dash = parts.indexOf("-");
    if (dash < 2) return null;
    owner = parts.slice(0, dash - 1).join("/");
    repo = parts[dash - 1];
    kindPart = parts[dash + 1];
    num = parts[dash + 2];
  }
  if (!owner || !repo || !kindPart || !num || !NUMBER.test(num)) return null;
  if (!owner.split("/").every((p) => NAME.test(p)) || !NAME.test(repo)) return null;
  const kind = refKindOf(platform, kindPart);
  if (!kind) return null;
  return { platform, host, owner, repo, number: Number(num), kind };
}

/**
 * A web link's host, exactly as written. Not `normalizeForgeHost`: its folding of SSH aliases
 * (`github.com-work`, `ssh.github.com`) is for git remotes, and in a web link it would read
 * `https://github.com-evil.example/o/r/pull/1` as github.com. A host that only starts like a
 * public forge (`github.com-…`, `github.com.…`) is no forge at all.
 */
export function webForgeHost(hostname: string): string | null {
  const h = hostname.toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(h) || !h.includes(".")) return null;
  if (/^(github\.com|gitlab\.com|bitbucket\.org)[.-]/.test(h)) return null;
  return h;
}

/** Each forge's public site; a Forgejo or Gitea has none (every one is self-hosted). */
const PUBLIC_FORGE_HOSTS: Readonly<Partial<Record<ForgePlatform, string>>> = { github: "github.com", gitlab: "gitlab.com", bitbucket: "bitbucket.org" };
const GITLAB_REF_PATHS = new Set(["merge_requests", "issues", "work_items"]);

export function forgeOfUrl(url: URL): { host: string; platform: ForgePlatform } | null {
  const name = webForgeHost(url.hostname);
  if (!name) return null;
  if (url.port && Object.values(PUBLIC_FORGE_HOSTS).includes(name)) return null;
  const host = url.port ? `${name}:${url.port}` : name;
  const parts = url.pathname.split("/").filter(Boolean);
  const dash = parts.indexOf("-");
  // `/<owner>/<repo>/pulls/<n>` on a host no rule names is a Forgejo or Gitea pull request: GitHub writes `/pull/`
  // (the review app's `parsePRUrl` reads it the same way). Its issue links need the host learned.
  const platform =
    classifyForgeHost(host) ?? (dash >= 2 && GITLAB_REF_PATHS.has(parts[dash + 1] ?? "") ? "gitlab" : parts.length >= 4 && parts[2] === "pulls" ? "forgejo" : null);
  return platform ? { host, platform } : null;
}

/** A host a card or state may be read from: the forge's public site, or one this computer is signed in to (a Forgejo: holds a token for). */
export function forgeHostTrusted(ref: Pick<ForgeRef, "platform" | "host">, signedIn: ReadonlySet<string>): boolean {
  return ref.host === PUBLIC_FORGE_HOSTS[ref.platform] || signedIn.has(ref.host);
}

function refKindOf(platform: ForgePlatform, part: string): ForgeRef["kind"] | null {
  switch (platform) {
    case "github":
      return part === "issues" ? "issue" : part === "pull" || part === "pulls" ? "pull" : null;
    case "gitlab":
      return part === "issues" || part === "work_items" ? "issue" : part === "merge_requests" ? "pull" : null;
    case "bitbucket":
      return part === "issues" ? "issue" : part === "pull-requests" ? "pull" : null;
    case "forgejo":
      return part === "issues" ? "issue" : part === "pulls" ? "pull" : null;
  }
}

/**
 * One cache entry per ref. On GitHub an issue link to a PR is the same item, so the kind is not part of it there;
 * GitLab and Bitbucket number them apart (`:pull`, `:issue`). A ref card provider's ref (the Inbox's Linear issues, ui
 * `utils/refCardProviders`) names a platform with no spec here: no kind in its key.
 */
export function forgeRefKey(ref: Pick<ForgeRef, "platform" | "host" | "owner" | "repo" | "number" | "kind">): string {
  const kind = (FORGE_SPECS as Partial<typeof FORGE_SPECS>)[ref.platform]?.numbersByKind ? `:${ref.kind}` : "";
  return `${ref.host}/${ref.owner}/${ref.repo}#${ref.number}${kind}`.toLowerCase();
}

/** How the forge itself writes the number: `!7` for a GitLab merge request, `#7` otherwise. */
export function forgeRefLabel(ref: Pick<ForgeRef, "platform" | "kind" | "number">): string {
  return `${ref.kind === "pull" ? FORGE_SPECS[ref.platform].pullMark : "#"}${ref.number}`;
}

export interface ForgeRefPerson {
  login: string;
  /** A `data:` image (the server inlines it) or null: the card draws the initial. */
  avatarUrl: string | null;
}

export interface ForgeRefLabel {
  name: string;
  /** Six hex digits, no `#`. */
  color: string;
}

export interface ForgeRefLinked {
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  url: string;
}

export interface ForgeRefChecks {
  /** The overall verdict; null when the forge reported none. */
  state: "success" | "failure" | "pending" | null;
  passed: number;
  failed: number;
  pending: number;
  total: number;
}

/** What the card shows. Text fields are untrusted (written by anyone who can comment on the repo). */
export interface ForgeRefCardData {
  platform: ForgePlatform;
  kind: "issue" | "pull";
  /** `owner/repo`, or a GitLab project's full path. */
  repo: string;
  number: number;
  url: string;
  title: string;
  /** Issue: open | completed | not_planned | closed. Pull/merge request: open | draft | merged | closed. */
  state: "open" | "draft" | "merged" | "closed" | "completed" | "not_planned";
  author: ForgeRefPerson | null;
  createdAt: string;
  updatedAt: string;
  /** When it closed or merged, or null. */
  closedAt: string | null;
  labels: ForgeRefLabel[];
  assignees: ForgeRefPerson[];
  comments: number;
  /** Markdown, cut at `FORGE_REF_BODY_MAX` characters (`bodyCut` says so). */
  body: string;
  bodyCut: boolean;
  /** The latest comment by a person (never a system note), cut at `FORGE_REF_COMMENT_MAX`. */
  lastComment: { author: ForgeRefPerson | null; at: string; body: string } | null;
  /** Issues it closes (a PR) or PRs that close it (an issue). GitHub only; empty when the forge does not say. */
  linked: ForgeRefLinked[];
  pull?: {
    base: string;
    head: string;
    additions: number;
    deletions: number;
    files: number;
    review: "approved" | "changes_requested" | "review_required" | null;
    /** GitHub: the head commit's checks. GitLab: the head pipeline's jobs. Bitbucket: the head commit's build statuses. */
    checks: ForgeRefChecks | null;
  };
}

export type ForgeRefCardError =
  /** No forge CLI (gh, glab) on this computer. */
  | "cli_missing"
  /** The CLI is not signed in to that host. */
  | "signed_out"
  /** No signed-in account can see it (private, or the number is wrong). */
  | "not_found"
  /** Rate limited: try later. */
  | "rate_limited"
  /** A host this computer does not fetch from: the card is not shown. */
  | "unsupported"
  /** Anything else (offline, a timeout). */
  | "unavailable";

export type ForgeRefCardResult =
  | { ok: true; data: ForgeRefCardData; fetchedAt: number }
  /**
   * `problem` (newer servers): the tool's state in the one table's words (problem-words.ts); `error` stays the older
   * code every window reads.
   */
  | { ok: false; error: ForgeRefCardError; problem?: Problem; fetchedAt: number };

export const FORGE_REF_BODY_MAX = 4000;
export const FORGE_REF_COMMENT_MAX = 600;

const SHORT_GITHUB_PULL = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})#([1-9]\d{0,9})$/;

/**
 * A pull or merge request as an agent or the person names one for a thread
 * (the Inbox's PR coupling), or null: `owner/repo#123` (GitHub),
 * `group/sub/project!45`, or the PR's or MR's URL on any GitHub or GitLab
 * host or on bitbucket.org. Bitbucket has no short form of its own
 * (`workspace/repo#3` reads as GitHub). An issue link, a bare `#123` and
 * anything else are not one.
 *
 * `projectHost` is the host of the thread's project's git remote. A
 * `group/sub/project!45` is on that host unless it is GitHub's or Bitbucket's
 * (GitLab reads the short form on its own instance; `shortGitlabHost`), else
 * on gitlab.com. An `owner/repo#123` is on a GitHub project's own host, on a
 * Forgejo or Gitea project's own host once the Inbox has learned it as one
 * (`shortForgejoHost`), and is no ref at all in a project on a host that is no
 * known forge, or when it names the project's own path on GitLab or Bitbucket
 * (`shortGithubHost`). A URL keeps its own host.
 */
export function parseForgePullRef(text: string, projectHost?: ForgeProjectRemote | null): ForgeRef | null {
  const value = text.trim();
  if (/^https:\/\//i.test(value)) {
    const ref = parseForgeRefUrl(value);
    // A `/pulls/N` link is taken as a Forgejo PR only on a host the Inbox has learned as one (a stored row is read
    // back with `parseForgeRefUrl`).
    if (ref?.platform === "forgejo" && !forgejoHostsSnapshot().has(ref.host)) return null;
    return ref && ref.kind === "pull" ? ref : null;
  }
  const remote = projectHost && typeof projectHost === "object" ? projectHost : { host: projectHost as string | null | undefined, path: null };
  // Only the remote's own host (never a guess for a project with none) is a Forgejo or Gitea.
  const forgejo = projectHost && typeof projectHost === "object" ? shortForgejoHost(projectHost.host) : null;
  const github = SHORT_GITHUB_PULL.exec(value);
  if (github && github[1] !== "." && github[1] !== ".." && github[2] !== "." && github[2] !== "..") {
    if (forgejo) return { platform: "forgejo", host: forgejo, owner: github[1]!, repo: github[2]!, number: Number(github[3]), kind: "pull" };
    const host = shortGithubHost(remote, github[1]!, github[2]!);
    return host ? { platform: "github", host, owner: github[1]!, repo: github[2]!, number: Number(github[3]), kind: "pull" } : null;
  }
  const gitlab = readGitlabShortMr(value);
  // Only GitLab writes `!45`: in a project on a Forgejo or Gitea it names nothing.
  if (gitlab && forgejo) return null;
  if (gitlab) {
    const gitlabTarget = "gitlabHost" in remote && remote.gitlabHost !== undefined ? remote.gitlabHost : remote.host;
    return { platform: "gitlab", host: shortGitlabHost(gitlabTarget), owner: gitlab.namespace, repo: gitlab.project, number: gitlab.number, kind: "pull" };
  }
  return null;
}

/**
 * The thread's project's git remote a short ref is read against: its host, or its host and its path (`owner/repo`, a
 * GitLab project's full path) when the host is the remote's own (never a guess for a project with no usable host).
 * `gitlabHost` is set when `host` is a dotless SSH alias and a GitLab guess was resolved for short `!45` refs.
 */
export type ForgeProjectRemote =
  | string
  | {
      host: string | null | undefined;
      path: string | null | undefined;
      gitlabHost?: string | null | undefined;
    };

/**
 * Whether `owner/repo` is the project's own path while its remote is on a host that is not GitHub's (#4700): such a
 * project's PR is never github.com's, so a short `owner/repo#123` for it is refused and a github.com row an older
 * Inbox stored for it is never asked of github.com (inbox-thread-pulls.ts, inbox-decision-post.ts). The whole path is
 * compared, case aside: `platform/api` is not `acme/platform/api`.
 */
export function ownPathOffGithub(owner: string, repo: string, projectRemote: ForgeProjectRemote | null | undefined): boolean {
  if (!projectRemote || typeof projectRemote === "string" || !projectRemote.path) return false;
  const raw = projectRemote.host?.trim();
  if (!raw) return false;
  const host = normalizeForgeHost(raw);
  if (host && classifyForgeHost(host) === "github") return false;
  return `${owner}/${repo}`.toLowerCase() === projectRemote.path.replace(/\/+$/, "").toLowerCase();
}

/**
 * Only GitLab writes `!45`, so a short ref in a project whose remote is on any host but GitHub's or Bitbucket's is on
 * that host, whatever it is called: never gitlab.com for a self-managed project, which would send its private path to
 * a public site. gitlab.com only when the project has no usable remote host or is on GitHub or Bitbucket (the Inbox
 * passes the person's own GitLab for a project with none: packages/server/inbox-project-host.ts, #4270). A host the
 * Inbox knows as a GitLab with a port (`gitlabHosts: ["git.acme.com:8443"]`; a remote host never has one) keeps it.
 */
function shortGitlabHost(projectHost: string | null | undefined): string {
  const host = normalizeForgeHost(projectHost);
  if (!host) return "gitlab.com";
  const platform = classifyForgeHost(host);
  if (platform === "github" || platform === "bitbucket") return "gitlab.com";
  if (platform === "gitlab") return host;
  const withPort = [...gitlabHostsSnapshot()].filter((known) => known.startsWith(`${host}:`));
  return withPort.length === 1 ? withPort[0]! : host;
}

/**
 * Where a short `owner/repo#123` is (#4700), or null when it names nothing the Inbox can read. In a project on
 * github.com or a GitHub Enterprise host (`github.*`) it is on that host. In a project on GitLab (where `#` is an issue,
 * never a merge request) or Bitbucket, or with no remote host at all, it is on github.com, as before (a GitLab project
 * may cite an upstream GitHub PR), except the project's own path (`ownPathOffGithub`), which is no ref. In a project on
 * any other host (a self-hosted Forgejo or Gitea, or a dotless SSH alias such as `forgejo-host` whose real host is
 * unknown) it is no ref: never github.com, which would ask a public site about the project's private path on every read.
 */
function shortGithubHost(remote: { host: string | null | undefined; path: string | null | undefined }, owner: string, repo: string): string | null {
  const raw = remote.host?.trim();
  if (!raw) return "github.com";
  const host = normalizeForgeHost(raw);
  if (!host) return null;
  const platform = classifyForgeHost(host);
  if (platform === "github") return host;
  if (!platform && ![...gitlabHostsSnapshot()].some((known) => known.startsWith(`${host}:`))) return null;
  return ownPathOffGithub(owner, repo, remote) ? null : "github.com";
}

/**
 * A project's own Forgejo or Gitea (#4700): its remote's host when the Inbox has learned it as one, with the port of
 * the one learned origin on that name (`git.acme.dev:3000`; an SSH remote's port is never the web one), else null.
 */
function shortForgejoHost(projectHost: string | null | undefined): string | null {
  const host = normalizeForgeHost(projectHost);
  if (!host) return null;
  const known = [...forgejoHostsSnapshot()];
  if (known.includes(host)) return host;
  const withPort = known.filter((one) => one.startsWith(`${host}:`));
  return withPort.length === 1 ? withPort[0]! : null;
}

/** A pull or merge request's web address. */
export function forgePullUrl(ref: Pick<ForgeRef, "platform" | "host" | "owner" | "repo" | "number">): string {
  return `https://${ref.host}/${ref.owner}/${ref.repo}/${FORGE_SPECS[ref.platform].pullPath}/${ref.number}`;
}

/**
 * How an agent writes a pull or merge request back: `owner/repo#123` on
 * github.com, `group/project!45` on gitlab.com, the URL on any other host
 * and on Bitbucket (the short forms name only those two).
 */
export function forgePullRefText(ref: Pick<ForgeRef, "platform" | "host" | "owner" | "repo" | "number">): string {
  if (ref.platform === "github" && ref.host === "github.com") return `${ref.owner}/${ref.repo}#${ref.number}`;
  if (ref.platform === "gitlab" && ref.host === "gitlab.com") return `${ref.owner}/${ref.repo}!${ref.number}`;
  return forgePullUrl(ref);
}

/**
 * A PR as a person reads it on screen: `owner/repo#12`, `group/project!45`, with the host in front only off
 * github.com and gitlab.com (`gitlab.example.dev/group/project!45`). Never the URL: that is `forgePullRefText`'s, for
 * what an agent writes back.
 */
export function forgePullRefShort(ref: Pick<ForgeRef, "platform" | "host" | "owner" | "repo" | "number">): string {
  const text = `${ref.owner}/${ref.repo}${ref.platform === "gitlab" ? "!" : "#"}${ref.number}`;
  return ref.host === (ref.platform === "gitlab" ? "gitlab.com" : "github.com") ? text : `${ref.host}/${text}`;
}
