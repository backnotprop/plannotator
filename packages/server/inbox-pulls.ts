/**
 * Pull requests in the Inbox (approval "inbox-code-review-direction", items 4
 * and 5): the PRs and MRs that matter to the person, read with their own
 * `gh` and `glab`, only while the Pull requests page is open and Settings →
 * Capabilities → Code review is on. The route (`GET /api/inbox/pulls`)
 * refuses before anything runs while the switch is off.
 *
 * Read only, and kept to what the hover cards already allow (ref-cards.ts):
 * - Hosts: only the hosts of the Inbox projects' `origin` remotes, and only
 *   those the person's own `gh` or `glab` reports as signed in
 *   (`readSignedInHosts`), github.com and gitlab.com included. `--hostname`
 *   is always named, so neither GH_HOST nor a folder's remote picks it.
 * - GraphQL `query`s only (refused to load otherwise). The person's own lists:
 *   the PRs whose review was requested from the person, the ones assigned to
 *   them, the ones they opened, the ones they merged in the last
 *   `INBOX_PULLS_MERGED_DAYS` (to put a stack's merged layers under it). Others,
 *   a separate optional read that never fails them: every open PR of the
 *   projects' repositories, the most active first, every
 *   `INBOX_PULLS_OTHERS_FRESH_MS` unless the Others view is open; never an
 *   unscoped search. GitHub's are read in light pages, their costly fields
 *   apart (inbox-pulls-github-pages.ts); every list call under
 *   `INBOX_PULLS_LIST_TIMEOUT_MS`. Only PRs of the projects' repositories are
 *   kept. A GraphQL error that names no search is a failed read; one that
 *   names a search fails that search alone (its repositories keep their last
 *   rows).
 * - Cache per host: fresh for `INBOX_PULLS_FRESH_MS`; a `refresh` (the window
 *   got its focus back, or the person asked) reads again what is older than
 *   `INBOX_PULLS_REFRESH_MS`; with an answer to show, a due read runs behind
 *   it (never waited for); a failure backs off and is told only when
 *   sustained, the last answer on screen (inbox-pulls-health.ts), and the last
 *   answers are kept past a restart (inbox-pulls-saved.ts); a rate-limit answer holds the host for
 *   `REF_RATE_LIMIT_MS`; GitHub's GraphQL budget under
 *   `INBOX_PULLS_RATE_FLOOR` holds list reads (not diffs) until it fills. One
 *   read per host at a time, and one read for both of the person's own lists
 *   (Reviews' scoped one and the Pull requests board's everywhere one).
 * - A layer's diff (`diff`) is read only for a PR the last list named: the
 *   PR's own diff, or the compare from the stack's base to that layer's head.
 *
 * Linking a PR to its agent (`linkInboxPulls`) runs here, on this computer,
 * with no forge call: a Board card that links the PR, the PR's URL in an
 * agent's message, or (the person's own PRs only) the PR's head branch being
 * the branch checked out in an agent thread's folder (one `git rev-parse`
 * per folder, cached).
 */

import { isAgentAuthor, isPersonAuthor } from "@plannotator/core/inbox-types";
import { createHash } from "node:crypto";
import type { PatchBlobIds } from "@plannotator/core/diff-files";
import { gitlabCompareEndpoint, gitlabForkProjects, textsFitPatch, type GitlabForkProjects } from "./inbox-gitlab-stack";
import { pullDiffBases } from "./inbox-pull-diff-scope";
import { replaceBracketLinks, withoutCodeTicks, withoutPairedMarkers } from "./inbox-preview-markers";
import { forgeRefKey } from "@plannotator/core/forge-ref-card";
import {
  INBOX_PULLS_MERGED_DAYS,
  INBOX_PULLS_SEARCH_MAX,
  inboxCardRefsOf,
  inboxPullRepoKey,
  inboxPullRefOfKey,
  inboxPullRepoOfKey,
  inboxPullStacks,
  inboxPullUrlsIn,
  splitPullThreadDetails,
  type InboxCard,
  type InboxFileContents,
  type InboxMessage,
  type InboxPull,
  type InboxPullChecks,
  type InboxPullCliState,
  inboxPullCompareBranch,
  type InboxPullDetailsAnswer,
  type InboxPullDiffAnswer,
  type InboxPullDiffScope,
  type InboxPullHost,
  inboxPullLabel,
  inboxPullSafeBranch,
  type InboxPullAsk,
  type InboxPullCard,
  type InboxPullLink,
  type InboxPullReview,
  type InboxPullStack,
  type InboxPullState,
} from "@plannotator/core/inbox-types";
import { parseForgeRefUrl } from "@plannotator/core/forge-ref-card";
import { fetchPRContextWithReviewers, fetchPRFileBytes, fetchPRFileContent, fetchPRTree, ghEntryMissingContent, glEntryMissingContent, parsePaginatedArray, reconstructGhPatch, reconstructGitlabPatch, type GitHubFileEntry, type GitLabDiffEntry } from "@plannotator/shared/pr-provider";
import type { PRContext, PRRef, PRRuntime } from "@plannotator/shared/pr-types";
import { glVersionOf, glVersionsEndpoint } from "@plannotator/shared/pr-gitlab-versions";
import { pullDetailsOf, type PullDetailsRead } from "./inbox-pull-details";
import { MAX_REPO_FILE_BYTES } from "@plannotator/shared/repo-file";
import { compareRepoPaths, MAX_REVIEW_FILE_CONTENT_BYTES, prepareGitCommand, readGitObjectBytes, validateFilePath, type FileBytesRead, type RepoFileListing } from "@plannotator/shared/review-core";
import { handleRepoFileRequest, handleRepoFilesRequest, type HandlerResult, type RepoFileRead } from "@plannotator/shared/repo-files";
import { readRepoWorkingTreeFile } from "@plannotator/shared/repo-files-node";
import { childEnv } from "@plannotator/shared/child-env";
import { forgeCliSpawn } from "@plannotator/shared/cli-lookup";
import { killGitTree, runtime as gitRuntime, trackIsolatedGitGroup } from "./git";
import { createBunRefCliRunner, REF_AUTH_HOSTS_MS, REF_FAILURE_MS, REF_RATE_LIMIT_MS, readCliHosts, refCliRunner, refErrorOf, refRunnerKill, type RefCli, type RefCommandResult, type RefRunner } from "./ref-cards";
import { backoffAllows, failureKind, freshHealth, healthLogLine, noteFailure, noteSuccess, reportedAnswerAt, reportedError, type ReadHealth } from "./inbox-pulls-health";
import { createDetailsKeep, githubPagedQuery, githubPager, hasGithubDetails, nodeIdOf, readGithubDetails, readGithubPullsByNumber, type GithubPager, type PagedSearch, type SearchPages } from "./inbox-pulls-github-pages";
import { createSavedPullLists, SAVED_MAX_AGE_MS } from "./inbox-pulls-saved";
import { cliAnsweredPlainly, createSignedKeep } from "./inbox-pull-signed-keep";
import { createDepartedPulls } from "./inbox-pull-departed";
import { type ForgePullRead, forgePullState, readForgePull, saysNotFound } from "./inbox-pull-forge";
import { createLastDiffs, lastDiffId, withNewerState } from "./inbox-pull-last-diff";
import { join as joinPath } from "node:path";
import { BITBUCKET_HOST, createBitbucketPulls, patchSize } from "./inbox-pulls-bitbucket";
import { prCommandRuntime } from "./pr";

/** GitHub's PR as the diff read asks for it around the patch: its head, its description, and its state now. */
export const INBOX_PULL_NOW_JQ = "{sha: .head.sha, body: .body, state: .state, merged: .merged, merged_at: .merged_at, draft: .draft} | tojson";

/** A host's answer is fresh this long. */
export const INBOX_PULLS_FRESH_MS = 60_000;
/** A refresh reads again what is older than this. */
export const INBOX_PULLS_REFRESH_MS = 20_000;
/** How long a PR merged from this Inbox shows merged whatever the forge's reads still say (`markMerged`). */
export const INBOX_PULLS_MERGED_HOLD_MS = 10 * 60_000;
/** How long a PR closed from this Inbox shows closed whatever the forge's reads still say (`markClosed`). */
export const INBOX_PULLS_CLOSED_HOLD_MS = 10 * 60_000;
/** GitHub's GraphQL budget below this many points: the host is not read again until it fills (`rateLimit.resetAt`). */
export const INBOX_PULLS_RATE_FLOOR = 100;
/** A patch larger than this is refused (the review says to open it on the forge). */
export const INBOX_PULL_DIFF_MAX_BYTES = 8 * 1024 * 1024;
/** A PR's details are kept this long (keyed by the PR's last update too): opening the page again does not ask again. */
const INBOX_PULL_DETAILS_FRESH_MS = 60_000;
/** How long the people a read named stay allowed for their pictures: as long as a page is likely to stay open. */
const INBOX_PULL_DETAILS_KEEP_MS = 60 * 60_000;
/** A layer's diff is kept this long (keyed by the PR's last update too). */
export const INBOX_PULL_DIFF_FRESH_MS = 5 * 60_000;

/** The longest description kept: over GitHub's own limit, so only a GitLab description past it is cut. */
export const INBOX_PULL_DESCRIPTION_MAX_CHARS = 66_000;

/**
 * The body as a reader of it on the forge sees it: no HTML comments (an unfilled PR template is mostly these, and one
 * with a blank line in it would otherwise draw as text), outside code. A comment that starts a line and never closes
 * runs to the end, as it does on the forge; one that starts mid-line and never closes is plain text.
 */
function withoutHtmlComments(text: string): string {
  const lines = text.split("\n");
  const lastClose = lines.reduce((last, line, index) => (line.includes("-->") ? index : last), -1);
  const out: string[] = [];
  let fence: string | null = null;
  let inComment = false;
  lines.forEach((whole, index) => {
    let line = whole;
    if (inComment) {
      const end = line.indexOf("-->");
      if (end < 0) return;
      line = line.slice(end + 3);
      inComment = false;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.trim().slice(marker.length)) fence = null;
      out.push(line);
      return;
    }
    if (marker) {
      fence = marker;
      out.push(line);
      return;
    }
    if (/^(?: {4}|\t)/.test(line) && !out[out.length - 1]?.trim()) {
      out.push(line);
      return;
    }
    let kept = "";
    let at = 0;
    while (at < line.length) {
      if (line[at] === "`") {
        let run = at;
        while (line[run] === "`") run++;
        const tick = line.slice(at, run);
        const close = line.indexOf(tick, run);
        const end = close < 0 ? run : close + tick.length;
        kept += line.slice(at, end);
        at = end;
      } else if (line.startsWith("<!--", at)) {
        // From the opening's own dashes: `<!-->` and `<!--->` are whole comments.
        const close = line.indexOf("-->", at + 2);
        if (close >= 0) {
          at = close + 3;
        } else if (!kept.trim() || index < lastClose) {
          inComment = true;
          at = line.length;
        } else {
          kept += line.slice(at);
          at = line.length;
        }
      } else {
        kept += line[at];
        at++;
      }
    }
    out.push(kept.trim() ? kept : "");
  });
  return out.join("\n");
}

/** A PR's description as the forge answered it, or null when it has none: no words left is none, a lone rule too. */
function descriptionOf(value: unknown): string | null {
  const text = typeof value === "string" ? withoutHtmlComments(value).trim() : "";
  if (text.split("\n").every((line) => !line.trim() || /^ {0,3}([-*_])(?: *\1){2,} *$/.test(line))) return null;
  return text.length > INBOX_PULL_DESCRIPTION_MAX_CHARS ? `${text.slice(0, INBOX_PULL_DESCRIPTION_MAX_CHARS)}\n\n…` : text;
}

/** One file's text larger than this is not read (the diff stays as it came): the review's own expansion cap. */
export const INBOX_PULL_FILE_MAX_BYTES = MAX_REVIEW_FILE_CONTENT_BYTES;
/** Texts kept in memory, across files: past this the oldest go. A commit's file never changes, so nothing else ages them. */
export const INBOX_PULL_FILE_CACHE_BYTES = 64 * 1024 * 1024;
/** And at most this many (a missing or binary file's answer weighs nothing). */
const INBOX_PULL_FILE_CACHE_ENTRIES = 2048;
/** At most this many reads at once: a PR's first screen asks for every file on it together. */
const INBOX_PULL_FILE_READS_AT_ONCE = 6;

/** A commit id as the forge answered it (40 or 64 hex digits), or null. */
function shaOf(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(value) ? value.toLowerCase() : null;
}

// --- the queries ---

const GH_WRITERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/**
 * A list call's own deadline (the person's own lists, Others; GitHub and GitLab), apart from a hover card's 8 s
 * (`REF_TIMEOUT_MS`): a light page of 25 is sized to answer in a few seconds (one PR's card answers in about 2), and
 * this leaves room for a slow link without letting a stuck call hold the list.
 */
export const INBOX_PULLS_LIST_TIMEOUT_MS = 15_000;
/** Each search's ceiling, in PRs read across its pages: the person's open lists, and their merged ones. */
export const INBOX_PULLS_OWN_CEILING = 150;
export const INBOX_PULLS_MERGED_CEILING = 50;
/** Searches to one first-page call of the person's own lists (one repository group's four, or the everywhere four). */
const OWN_SEARCHES_PER_CALL = 8;

const OWN_KINDS = ["requested", "authored", "assigned", "merged"] as const;
const everyAlias = (kind: string) => `every${kind[0]!.toUpperCase()}${kind.slice(1)}`;

/** The person's own lists' first page for one GitHub host: the viewer, the rate limit, and the four searches. */
export const GITHUB_PULLS_QUERY = githubPagedQuery("InboxPulls", OWN_KINDS.map((alias) => ({ alias })));

/**
 * Reviews' list and the Pull requests board in one call (the person's own lists, scoped to the projects' repositories,
 * and the same searches everywhere, `every…`): opening Reviews, which shows the board, is one read per host.
 */
export const GITHUB_PULLS_BOTH_QUERY = githubPagedQuery("InboxPulls", [...OWN_KINDS, ...OWN_KINDS.map(everyAlias)].map((alias) => ({ alias })));

// --- Others: every open PR of the projects' repositories, a separate, optional, bounded read ---

/** At most this many GitLab Others queries per host per read: the most active projects first. */
export const INBOX_PULLS_OTHERS_CALLS_MAX = 3;
/** At most this many GitHub Others searches (repository groups under GitHub's length limit), the most active first. */
export const INBOX_PULLS_OTHERS_GROUPS_MAX = 12;
/** GitHub Others reads this many PRs at most, across its searches' pages, newest first. */
export const INBOX_PULLS_OTHERS_CEILING = 300;
/** Others is read again this often at most, unless the person has the Others view open (then as the list is). */
export const INBOX_PULLS_OTHERS_FRESH_MS = 5 * 60_000;
/** One Others call is given up on after this long, whatever its runner does (the runner's own deadline is shorter). */
export const INBOX_PULLS_OTHERS_DEADLINE_MS = INBOX_PULLS_LIST_TIMEOUT_MS + 2_000;

/**
 * The Others query for one GitHub host's first page: the viewer (whose PRs are the person's own), the rate limit, and
 * `n` searches (`others0`, …), each a group of the projects' repositories.
 */
export function githubOthersQuery(n: number): string {
  return githubPagedQuery(
    "InboxPullsOthers",
    Array.from({ length: n }, (_, i) => ({ alias: `others${i}` })),
  );
}

const GL_MR = `iid title webUrl state draft updatedAt mergedAt sourceBranch targetBranch diffHeadSha approved detailedMergeStatus conflicts
      diffStatsSummary { additions deletions fileCount } headPipeline { status }
      project { fullPath repository { rootRef } } sourceProject { fullPath } author { username avatarUrl }
      approvedBy(first: 3) { nodes { username avatarUrl } } reviewers(first: 5) { nodes { username avatarUrl } }`;

/**
 * A GitLab query asks this many projects' open MRs at most: GitLab refuses a query past its complexity limit (250 for a
 * signed-in user), and each project's 50 MRs score about 85 (four were about 340).
 */
export const GITLAB_PROJECTS_PER_QUERY = 2;

/** A project's full path as a GraphQL string (only the characters a GitLab path may hold; anything else is dropped). */
function gqlPath(path: string): string {
  return JSON.stringify(path.replace(/[^A-Za-z0-9._/-]/g, ""));
}

const GL_OWN_LISTS: [alias: string, list: string][] = [
  ["requested", `reviewRequestedMergeRequests(state: opened, first: ${INBOX_PULLS_SEARCH_MAX}) { count nodes { ${GL_MR} } }`],
  ["authored", `authoredMergeRequests(state: opened, first: ${INBOX_PULLS_SEARCH_MAX}) { count nodes { ${GL_MR} } }`],
  ["assigned", `assignedMergeRequests(state: opened, first: ${INBOX_PULLS_SEARCH_MAX}) { count nodes { ${GL_MR} } }`],
  ["merged", `authoredMergeRequests(state: merged, first: 20, sort: MERGED_AT_DESC) { nodes { ${GL_MR} } }`],
];

/**
 * The current user's requested, opened, assigned and merged MRs, a query each, asked together (their answers merge
 * into one, `parseGitlabPulls`): the four in one query scored about 300, over GitLab's complexity limit (250 for a
 * signed-in user), and GitLab answered it with an error only.
 */
export const GITLAB_PULLS_QUERIES: readonly string[] = GL_OWN_LISTS.map(([alias, list]) => `query InboxPulls {\n  currentUser {\n    username\n    ${alias}: ${list}\n  }\n}`);

/**
 * The Others queries for one GitLab host: the projects (full paths, the most active first) `GITLAB_PROJECTS_PER_QUERY`
 * to a query, at most `INBOX_PULLS_OTHERS_CALLS_MAX` queries; each asks the user's name and its projects' open MRs
 * (`p0`, `p1`, … numbered across them, so the answers merge into one). `covered`: the projects asked.
 */
export function gitlabOthersQueries(projects: readonly string[]): { queries: string[]; covered: string[] } {
  const paths = [...new Set(projects.map((p) => p.toLowerCase()))];
  const covered = paths.slice(0, GITLAB_PROJECTS_PER_QUERY * INBOX_PULLS_OTHERS_CALLS_MAX);
  const alias = (path: string, i: number) => `\n  p${i}: project(fullPath: ${gqlPath(path)}) { mergeRequests(state: opened, first: ${INBOX_PULLS_SEARCH_MAX}, sort: UPDATED_DESC) { count nodes { ${GL_MR} } } }`;
  const queries: string[] = [];
  for (let at = 0; at < covered.length; at += GITLAB_PROJECTS_PER_QUERY) {
    const chunk = covered.slice(at, at + GITLAB_PROJECTS_PER_QUERY).map((p, i) => alias(p, at + i)).join("");
    queries.push(`query InboxPullsOthers {\n  currentUser { username }${chunk}\n}`);
  }
  return { queries, covered };
}

for (const q of [GITHUB_PULLS_QUERY, GITHUB_PULLS_BOTH_QUERY, ...GITLAB_PULLS_QUERIES, githubOthersQuery(2), githubPagedQuery("InboxPulls", [{ alias: "authored", after: true }]), ...gitlabOthersQueries(["a/b"]).queries]) {
  if (!/^query\b/.test(q)) throw new Error("inbox-pulls: every query must be a query");
}

/**
 * The repositories, the most recently active first (the latest update of any PR the Inbox has read of each), then
 * those it knows nothing of, by name: the Others read spends its few searches on where work is happening.
 */
export function byActivity(repos: readonly string[], pulls: readonly Pick<InboxPull, "repo" | "updated_at">[]): string[] {
  const latest = new Map<string, string>();
  for (const p of pulls) {
    const key = p.repo.toLowerCase();
    if ((latest.get(key) ?? "") < p.updated_at) latest.set(key, p.updated_at);
  }
  return [...new Set(repos.map((r) => r.toLowerCase()))].sort((a, b) => {
    const at = latest.get(a) ?? "";
    const bt = latest.get(b) ?? "";
    return at !== bt ? (at < bt ? 1 : -1) : a < b ? -1 : a > b ? 1 : 0;
  });
}

/** GitHub's search refuses a query past this many characters. */
export const GITHUB_SEARCH_MAX_CHARS = 256;

/** The person's own GitHub searches, by alias. */
export interface GithubPersonalSearches {
  requested: string;
  authored: string;
  assigned: string;
  merged: string;
}

/** At most this many repository groups for the person's own scoped searches (the everywhere searches cover the rest). */
export const INBOX_PULLS_OWN_GROUPS_MAX = 6;

/**
 * Repositories as `repo:` qualifier groups, each fitting beside `longest` characters under GitHub's limit, at most
 * `max` groups (in the order given, each once). `covered`: the repositories in a group.
 */
function repoGroups(repos: readonly string[], longest: number, max: number): { groups: string[]; covered: string[] } {
  const groups: string[] = [];
  const covered: string[] = [];
  for (const repo of [...new Set(repos.map((r) => r.toLowerCase()))]) {
    const q = `repo:${repo}`;
    const fits = groups.findIndex((g) => longest + 1 + g.length + 1 + q.length <= GITHUB_SEARCH_MAX_CHARS);
    if (fits >= 0) groups[fits] = `${groups[fits]} ${q}`;
    else if (groups.length < max && longest + 1 + q.length <= GITHUB_SEARCH_MAX_CHARS) groups.push(q);
    else continue;
    covered.push(repo);
  }
  return { groups, covered };
}

/**
 * The person's own GitHub searches (the merged one goes back `INBOX_PULLS_MERGED_DAYS` from `now`), newest first, one
 * set per group of the projects' repositories (`owner/repo`): `repo:` qualifiers that fit GitHub's length limit in
 * the longest search, split across groups when they don't, so a search is never widened to all of GitHub while there
 * are projects (at most `INBOX_PULLS_OWN_GROUPS_MAX` groups; the everywhere searches, read with them, find the
 * person's PRs in any repository). No repositories: one unscoped set.
 */
export function githubPullSearches(now: number, repos: readonly string[] = []): GithubPersonalSearches[] {
  const since = new Date(now - INBOX_PULLS_MERGED_DAYS * 86_400_000).toISOString().slice(0, 10);
  const bare: GithubPersonalSearches = {
    requested: "is:pr is:open archived:false review-requested:@me sort:updated-desc",
    authored: "is:pr is:open archived:false author:@me sort:updated-desc",
    assigned: "is:pr is:open archived:false assignee:@me sort:updated-desc",
    merged: `is:pr is:merged author:@me merged:>=${since} sort:updated-desc`,
  };
  const longest = Math.max(...Object.values(bare).map((q) => q.length));
  const sorted = [...new Set(repos.map((r) => r.toLowerCase()))].sort();
  const { groups } = repoGroups(sorted, longest, INBOX_PULLS_OWN_GROUPS_MAX);
  if (groups.length === 0) return [bare];
  return groups.map((scope) => ({
    requested: `${bare.requested} ${scope}`,
    authored: `${bare.authored} ${scope}`,
    assigned: `${bare.assigned} ${scope}`,
    merged: `${bare.merged} ${scope}`,
  }));
}

/**
 * The Others searches for one GitHub host: every open PR of the repositories (`owner/repo`, the most active first),
 * packed into at most `INBOX_PULLS_OTHERS_GROUPS_MAX` searches under GitHub's length limit. Never unscoped (that would
 * search all of GitHub): no repositories, no search. `covered`: the repositories searched; the rest are not read.
 */
export function githubOthersSearches(repos: readonly string[]): { searches: string[]; covered: string[] } {
  const bare = "is:pr is:open archived:false sort:updated-desc";
  const { groups, covered } = repoGroups(repos, bare.length, INBOX_PULLS_OTHERS_GROUPS_MAX);
  return { searches: groups.map((g) => `${bare} ${g}`), covered };
}

/**
 * The person's reviews in the repositories read through their own lists only (inbox-pull-upstream.ts): GitHub
 * drops a review request once the review is in, so `review-requested:@me` alone loses a PR they approved. And the PRs
 * there they took part in (`involves:@me`: commented on, mentioned in), a search of its own: qualifiers in one search
 * all apply. Both open PRs of those repositories only.
 */
export function githubReviewedSearches(repos: readonly string[]): string[] {
  const names = [...new Set(repos.map((r) => r.toLowerCase()))].sort();
  return ["reviewed-by:@me", "involves:@me"].flatMap((who) => {
    const bare = `is:pr is:open archived:false ${who} sort:updated-desc`;
    return repoGroups(names, bare.length, INBOX_PULLS_OWN_GROUPS_MAX).groups.map((g) => `${bare} ${g}`);
  });
}

/** What a scoped list reads of the repositories it reads through the person's own lists only, on one host. */
export interface MineOnlyReads {
  /** `owner/repo`: searched for the person's reviews too (`githubReviewedSearches`). */
  repos: readonly string[];
  /** The PRs there the person chose (docketed, handed to a review thread), read by number. */
  kept: readonly { repo: string; number: number }[];
}

const NO_MINE_ONLY: MineOnlyReads = { repos: [], kept: [] };

/** The part of an own answer's `repos` key that names its mine-only reads: empty when there are none. */
const mineOnlyKeyOf = (mine: MineOnlyReads): string =>
  mine.repos.length === 0 ? "" : ` ~mine:${mine.repos.map((r) => r.toLowerCase()).sort().join(",")}~kept:${mine.kept.map((k) => `${k.repo.toLowerCase()}#${k.number}`).sort().join(",")}`;
const mineOnlyPartOf = (key: string): string => {
  const at = key.indexOf(" ~mine:");
  return at < 0 ? "" : key.slice(at);
};

// --- reading the answers ---

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : 0);
const nodes = (v: unknown): Json[] => (Array.isArray(obj(v).nodes) ? (obj(v).nodes as unknown[]).map(obj) : []);

function splitPath(path: string): { owner: string; repo: string } | null {
  const at = path.lastIndexOf("/");
  if (at <= 0 || at === path.length - 1) return null;
  return { owner: path.slice(0, at), repo: path.slice(at + 1) };
}

/** A host's answer: the login, its PRs, and how many open ones its searches found past what one read takes. */
export interface ParsedPulls {
  login: string | null;
  pulls: InboxPull[];
  /** The person's open searches (requested, authored, assigned) found more than they answered: how many came back, of how many. */
  capped?: { shown: number; total: number };
  /**
   * An Others answer (`part: "others"`): every open PR of the repositories it searched, as it counted them (GitHub
   * `issueCount`, GitLab `count`).
   */
  open_total?: number;
  cut?: number[];
  /** GitHub's GraphQL budget after this read: what is left, and when it fills again (ISO). */
  rate?: { remaining: number; reset_at: string };
  /**
   * By author login: the profile picture's URL as the forge answered it (absolute; GitLab's relative `/uploads/…`
   * resolved on the host). Kept on the server: the window asks the Inbox for the picture, never the forge.
   */
  avatars: Record<string, string>;
}

/** An author's avatar URL as the forge gave it, absolute; "" when it gave none or it is not a URL. */
function avatarOf(value: unknown, host: string): string {
  const raw = str(value);
  if (!raw) return "";
  try {
    return new URL(raw, `https://${host}/`).href;
  } catch {
    return "";
  }
}

/** The open searches' counts (GitHub `issueCount`, GitLab `count`) against the nodes they answered; undefined when nothing was left out. */
function cappedOf(lists: unknown[], countKey: "issueCount" | "count"): ParsedPulls["capped"] {
  let shown = 0;
  let total = 0;
  for (const list of lists) {
    const got = nodes(list).length;
    const count = obj(list)[countKey];
    shown += got;
    total += typeof count === "number" && Number.isFinite(count) && count > got ? count : got;
  }
  return total > shown ? { shown, total } : undefined;
}

/** The Others reads' total count (GitHub `issueCount`, GitLab `count`). */
function totalOf(lists: unknown[], countKey: "issueCount" | "count"): number {
  return lists.reduce<number>((sum, list) => sum + Math.max(num(obj(list)[countKey]), nodes(list).length), 0);
}

function cutOf(lists: [string, unknown][], countKey: "issueCount" | "count"): number[] {
  return lists.filter(([, list]) => typeof obj(list)[countKey] !== "number" || num(obj(list)[countKey]) > nodes(list).length).map(([name]) => Number(name.replace(/^\D+/, "")));
}

/** Which lists an answer is read for: the person's own (requested, authored, assigned, merged), or Others. */
/** `every`: the everywhere half of `GITHUB_PULLS_BOTH_QUERY`'s answer (its `every…` searches). */
export type PullsPart = "own" | "others" | "every";

/** A GraphQL answer that reports any error is a failed read: a part left out would read as "nothing there". */
function hasErrors(parsed: unknown): boolean {
  const errors = obj(parsed).errors;
  return Array.isArray(errors) && errors.length > 0;
}

/** A GitHub answer (the person's own lists, or Others) as the viewer's login and PRs; null when it is not one. */
export function parseGithubPulls(stdout: string, host: string, part: PullsPart = "own"): ParsedPulls | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (hasErrors(parsed)) return null;
  const data = obj(obj(parsed).data);
  if (!data.viewer && !data.authored && !data.requested) return null;
  const login = str(obj(data.viewer).login) || null;
  const out = new Map<string, InboxPull>();
  const avatars: Record<string, string> = {};
  const read = (list: unknown, flag: "requested" | "assigned" | null) => {
    for (const item of nodes(list)) {
      const repo = str(obj(item.repository).nameWithOwner);
      const parts = splitPath(repo);
      const number = num(item.number);
      if (!parts || number < 1) continue;
      const key = forgeRefKey({ platform: "github", host, owner: parts.owner, repo: parts.repo, number, kind: "pull" });
      const author = str(obj(item.author).login) || null;
      const avatar = author ? avatarOf(obj(item.author).avatarUrl, host) : "";
      if (author && avatar) avatars[author] = avatar;
      const defaultBranch = str(obj(obj(item.baseRepository).defaultBranchRef).name);
      const state: InboxPullState = item.state === "MERGED" ? "merged" : item.state === "CLOSED" ? "closed" : item.isDraft === true ? "draft" : "open";
      const rollup = str(obj(obj(obj(nodes(item.commits)[0]).commit).statusCheckRollup).state);
      const checks: InboxPullChecks | null = rollup === "SUCCESS" ? "success" : rollup === "PENDING" || rollup === "EXPECTED" ? "pending" : rollup === "FAILURE" || rollup === "ERROR" ? "failure" : null;
      const review: InboxPullReview | null =
        item.reviewDecision === "APPROVED" ? "approved" : item.reviewDecision === "CHANGES_REQUESTED" ? "changes_requested" : item.reviewDecision === "REVIEW_REQUIRED" ? "review_required" : null;
      const approver = nodes(item.latestReviews).find((r) => r.state === "APPROVED");
      // The reviewers' and approvers' pictures too: their names show with a face (the owner, q-331c0466). A team has none.
      for (const who of [...nodes(item.reviewRequests).map((n) => obj(n.requestedReviewer)), ...nodes(item.latestReviews).map((n) => obj(n.author))]) {
        const name = str(who.login);
        const url = name ? avatarOf(who.avatarUrl, host) : "";
        if (name && url) avatars[name] ??= url;
      }
      const reviewers = nodes(item.reviewRequests)
        .map((r) => obj(r.requestedReviewer))
        .map((r) => str(r.login) || str(r.slug))
        .filter((name) => name !== "" && name !== login);
      const earlier = out.get(key);
      out.set(key, {
        key,
        platform: "github",
        host,
        repo,
        number,
        url: str(item.url),
        title: str(item.title),
        author,
        mine: login !== null && author === login,
        ...(GH_WRITERS.has(str(item.authorAssociation)) ? { author_member: true as const } : {}),
        requested: flag === "requested" || earlier?.requested === true,
        ...(flag === "assigned" || earlier?.assigned === true ? { assigned: true } : {}),
        state,
        base: str(item.baseRefName),
        head: str(item.headRefName),
        head_repo: str(obj(item.headRepository).nameWithOwner) || null,
        head_sha: shaOf(item.headRefOid),
        additions: num(item.additions),
        deletions: num(item.deletions),
        files: num(item.changedFiles),
        review,
        approved_by: approver ? str(obj(approver.author).login) || null : null,
        reviewers,
        checks,
        // `UNKNOWN` (GitHub has not worked it out yet) says nothing.
        ...(state === "open" || state === "draft" ? (item.mergeable === "CONFLICTING" ? { conflicts: true } : item.mergeable === "MERGEABLE" ? { conflicts: false } : {}) : {}),
        ...(defaultBranch ? { default_branch: defaultBranch } : {}),
        updated_at: str(item.updatedAt),
        merged_at: str(item.mergedAt) || null,
      });
    }
  };
  const rate = obj(data.rateLimit);
  const reset = str(rate.resetAt);
  const budget = typeof rate.remaining === "number" && reset ? { rate: { remaining: rate.remaining, reset_at: reset } } : {};
  if (part === "others") {
    const named = Object.keys(data)
      .filter((k) => /^others\d+$/.test(k))
      .map((k): [string, unknown] => [k, data[k]]);
    const others = named.map(([, list]) => list);
    for (const list of others) read(list, null);
    return { login, pulls: [...out.values()], avatars, open_total: totalOf(others, "issueCount"), cut: cutOf(named, "issueCount"), ...budget };
  }
  const list = (name: "authored" | "merged" | "assigned" | "requested") => (part === "every" ? data[`every${name[0]!.toUpperCase()}${name.slice(1)}`] : data[name]);
  read(list("authored"), null);
  read(list("merged"), null);
  read(list("assigned"), "assigned");
  read(list("requested"), "requested");
  // Scoped to the repositories read through the person's own lists only, so the same rows serve both parts.
  read(data.reviewed, null);
  read(data.kept, null);
  const capped = cappedOf([list("requested"), list("authored"), list("assigned")], "issueCount");
  return { login, pulls: [...out.values()], avatars, ...(capped ? { capped } : {}), ...budget };
}

const GL_FAIL = new Set(["FAILED", "CANCELED"]);
const GL_QUIET = new Set(["SKIPPED", "MANUAL"]);

/**
 * A GitLab answer (the person's own lists, or the answers of one host's Others queries, `gitlabOthersQueries`) as the
 * current user's name and MRs; null when it is not one, or when any of them is not. `readAt`: when each answer was
 * read; an MR in two lists takes its row from the newer answer (a kept answer never overwrites a fresh one).
 */
export function parseGitlabPulls(stdout: string | readonly string[], host: string, part: PullsPart = "own", readAt?: readonly number[]): ParsedPulls | null {
  const data: Json = {};
  /** Each own list's answer's read time. */
  const listAt: Record<string, number> = {};
  for (const [i, one] of (typeof stdout === "string" ? [stdout] : stdout).entries()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(one);
    } catch {
      return null;
    }
    if (hasErrors(parsed) || !obj(parsed).data) return null;
    const part = obj(obj(parsed).data);
    // Each own-lists query answers its list under `currentUser`: the users merge, the lists with them.
    Object.assign(data, part, part.currentUser ? { currentUser: { ...obj(data.currentUser), ...obj(part.currentUser) } } : {});
    for (const name of Object.keys(obj(part.currentUser))) listAt[name] = readAt?.[i] ?? 0;
  }
  const user = obj(data.currentUser);
  if (!user.username) return null;
  const login = str(user.username) || null;
  const out = new Map<string, InboxPull>();
  const avatars: Record<string, string> = {};
  const read = (list: unknown, flag: "requested" | "assigned" | null) => {
    for (const item of nodes(list)) {
      const repo = str(obj(item.project).fullPath);
      const parts = splitPath(repo);
      const number = num(item.iid);
      if (!parts || number < 1) continue;
      const key = forgeRefKey({ platform: "gitlab", host, owner: parts.owner, repo: parts.repo, number, kind: "pull" });
      const author = str(obj(item.author).username) || null;
      const avatar = author ? avatarOf(obj(item.author).avatarUrl, host) : "";
      if (author && avatar) avatars[author] = avatar;
      const defaultBranch = str(obj(obj(item.project).repository).rootRef);
      const state: InboxPullState = item.state === "merged" ? "merged" : item.state === "opened" ? (item.draft === true ? "draft" : "open") : "closed";
      const status = str(obj(item.headPipeline).status);
      const checks: InboxPullChecks | null = !status || GL_QUIET.has(status) ? null : status === "SUCCESS" ? "success" : GL_FAIL.has(status) ? "failure" : "pending";
      const merge = str(item.detailedMergeStatus);
      const review: InboxPullReview | null = merge === "REQUESTED_CHANGES" ? "changes_requested" : item.approved === true ? "approved" : merge === "NOT_APPROVED" ? "review_required" : null;
      const stats = obj(item.diffStatsSummary);
      const approvers = nodes(item.approvedBy).map((n) => str(n.username)).filter(Boolean);
      for (const who of [...nodes(item.approvedBy), ...nodes(item.reviewers)]) {
        const name = str(who.username);
        const url = name ? avatarOf(who.avatarUrl, host) : "";
        if (name && url) avatars[name] ??= url;
      }
      const earlier = out.get(key);
      out.set(key, {
        key,
        platform: "gitlab",
        host,
        repo,
        number,
        url: str(item.webUrl),
        title: str(item.title),
        author,
        mine: login !== null && author === login,
        requested: flag === "requested" || earlier?.requested === true,
        ...(flag === "assigned" || earlier?.assigned === true ? { assigned: true } : {}),
        state,
        base: str(item.targetBranch),
        head: str(item.sourceBranch),
        head_repo: str(obj(item.sourceProject).fullPath) || null,
        head_sha: shaOf(item.diffHeadSha),
        additions: num(stats.additions),
        deletions: num(stats.deletions),
        files: num(stats.fileCount),
        review: state === "merged" || state === "closed" ? null : review,
        approved_by: approvers[0] ?? null,
        reviewers: nodes(item.reviewers)
          .map((n) => str(n.username))
          .filter((name) => name !== "" && name !== login && !approvers.includes(name)),
        checks,
        ...(state === "open" || state === "draft" ? (typeof item.conflicts === "boolean" ? { conflicts: item.conflicts } : {}) : {}),
        ...(defaultBranch ? { default_branch: defaultBranch } : {}),
        updated_at: str(item.updatedAt),
        merged_at: str(item.mergedAt) || null,
      });
    }
  };
  if (part === "others") {
    const named = Object.keys(data)
      .filter((k) => /^p\d+$/.test(k))
      .map((k): [string, unknown] => [k, obj(data[k]).mergeRequests]);
    const projects = named.map(([, list]) => list);
    for (const list of projects) read(list, null);
    return { login, pulls: [...out.values()], avatars, open_total: totalOf(projects, "count"), cut: cutOf(named, "count") };
  }
  // The last list read gives an MR's row, so the oldest answers are read first (sort is stable: the same age keeps
  // this order).
  const own: [name: string, flag: "requested" | "assigned" | null][] = [
    ["authored", null],
    ["merged", null],
    ["assigned", "assigned"],
    ["requested", "requested"],
  ];
  for (const [name, flag] of own.sort(([a], [b]) => (listAt[a] ?? 0) - (listAt[b] ?? 0))) read(user[name], flag);
  const capped = cappedOf([user.requested, user.authored, user.assigned], "count");
  return { login, pulls: [...out.values()], avatars, ...(capped ? { capped } : {}) };
}

// --- the reader ---

/** A repository the Inbox works in: an Inbox project's `origin`. */
export interface InboxPullRepo {
  host: string;
  /** `owner/repo` (GitLab: the full path). */
  repo: string;
  project_id: string;
  /** Read through the person's own lists only: no Others search names it (inbox-pull-upstream.ts). */
  mine_only?: true;
}

interface HostAnswer {
  at: number;
  login: string | null;
  pulls: InboxPull[];
  /** The open searches' raw counts: how many nodes came back, of how many they found. */
  capped?: { shown: number; total: number };
  /** Whether the searches were limited to the projects' repositories (GitHub `repo:` qualifiers that fit). */
  scoped: boolean;
  avatars: Record<string, string>;
  /** The repositories the searches were scoped to (lowercased, sorted, space-separated). */
  repos: string;
  /** With `capped`: the forge's own page of the search that stopped at its ceiling. */
  cut_url?: string;
  /** Kept from before a restart: shown until this Inbox's first read answers, which runs whatever its age. */
  restored?: true;
  /** GitHub refused a search of this read by name: the forge's own page of it (the list says not every PR was read). */
  refused_url?: string;
  /** The rows kept from a refused search's earlier answers (`keptForFailed`), by key: when each was last read. */
  carried?: Record<string, number>;
  /** Hidden repositories whose rows this read read no details of: shown again, the answer is read again. */
  undetailed?: string[];
}

/** A host's last good Others answer: every open PR of the repositories it searched. */
interface OthersAnswer {
  at: number;
  pulls: InboxPull[];
  avatars: Record<string, string>;
  /** How many open PRs the searched repositories have; null when not every repository was searched (capped). */
  total: number | null;
  /** The projects' repositories when it was read (as `HostAnswer.repos`). */
  repos: string;
  /** The repositories (lowercased) whose every open PR this answer holds: none of a search that came back cut. */
  covered: string[];
  /** The forge's own page of a search that stopped at the ceiling. */
  cut_url?: string;
  /** Its first pages only, the rest still being read: its counts say nothing yet. */
  paging?: true;
  /** Kept from before a restart (as `HostAnswer.restored`). */
  restored?: true;
  /** As `HostAnswer.refused_url` (its repositories also leave `covered`). */
  refused_url?: string;
  /** As `HostAnswer.carried`. */
  carried?: Record<string, number>;
}

/** The Others read of a host: separate from the person's own lists, which never fail with it. */
interface OthersState {
  answer: OthersAnswer | null;
  health: ReadHealth;
  /** The whole read: its pages, then their details. */
  pending: Promise<void> | null;
  /** Its first pages, after which its answer is on screen. */
  first: Promise<void> | null;
}

/** One read of the person's own lists: scoped to the projects' repositories (the Reviews page), or everywhere. */
interface OwnState {
  answer: HostAnswer | null;
  pending: Promise<void> | null;
}

interface HostState extends OwnState {
  cli: RefCli;
  /** The person's own lists' failures in a row (one read fills both, so one count). */
  health: ReadHealth;
  /** Their later pages and details, read after the first answer is on screen; no other read starts meanwhile. */
  more: Promise<void> | null;
  /** The answer on screen has no earlier rows standing in for the later pages: the window asks again until they land. */
  moreTail?: boolean;
  /** A read asked while `more` ran: it starts when they are in (with the newest repositories asked). */
  again?: { cli: RefCli; repos: readonly string[]; mine: MineOnlyReads };
  /** GitLab: each of `GITLAB_PULLS_QUERIES`' last good answer and when it was read, in their order. */
  gitlabParts?: ({ stdout: string; at: number } | undefined)[];
  others: OthersState;
  /**
   * The person's own lists read everywhere (the Pull requests board, `everywhere`): the same searches with no `repo:`
   * qualifier, answered apart from the scoped list but by the same read (`read` fills both; its `pending` is shared).
   */
  wide: OwnState;
}

export class InboxPullsError extends Error {
  constructor(
    readonly code: "pull_unknown" | "pull_details_failed" | "pull_details_held" | "pull_diff_failed" | "pull_diff_too_large" | "pull_diff_fork" | "validation_error",
    message: string,
    /** For `pull_details_held`: when the forge may be asked again (ms since the epoch). */
    readonly retryAt?: number,
  ) {
    super(message);
  }
}

const READ_CLOSED = new InboxPullsError("pull_diff_failed", "The request was closed.");

export interface InboxPulls {
  /**
   * The PRs of these repositories, with the hosts asked, what each CLI asked was found to be (`clis`), and the
   * repositories' hosts no CLI here is signed in to (`unsigned`). Never throws.
   */
  list(
    repos: readonly InboxPullRepo[],
    /**
     * `others`: the person has the Others view open, so Others is read as often as the list (else every 5 min at most).
     * `everywhere`: the Pull requests page: the person's own lists in any repository on any host a CLI here is signed in
     * to (requested of them, theirs, assigned to them), plus every open PR of the projects' repositories as always.
     * `wait`: a read the person's own lists are due is waited for even with an answer to show (a caller that needs the
     * forge's answer now, as a code hover needs a PR's head); else that answer is served at once and the read lands on
     * a later list. `hosts`: hosts asked even with none of their repositories here (every one hidden): the host still
     * answers, from the person's own lists, so the list never reads as signed out.
     */
    options?: { refresh?: boolean; others?: boolean; everywhere?: boolean; wait?: boolean; hosts?: readonly string[] },
  ): Promise<{ fetched_at: string | null; hosts: InboxPullHost[]; pulls: InboxPull[]; clis: Partial<Record<RefCli, InboxPullCliState>>; unsigned: string[] }>;
  /**
   * The projects' repositories (`host/owner/repo`, lowercased) whose every open PR that list answer holds, Others'
   * included; one read through the person's own lists only (`mine_only`) when it holds every one listed for them.
   */
  othersCovered(listed: object): readonly string[];
  /** A PR the last list named, by key. */
  find(key: string): InboxPull | null;
  stack(key: string): InboxPullStack | null;
  /**
   * This Inbox merged the PR (the Pull requests page's Merge): every list from now on shows it merged, even a cached
   * answer read before the merge or a forge read that still says open (GitHub's search lags), for
   * `INBOX_PULLS_MERGED_HOLD_MS` or until a read says it is no longer open.
   */
  markMerged(key: string): void;
  /**
   * This Inbox closed the PR (the board's Close): every list shows it closed, as `markMerged` does, for
   * `INBOX_PULLS_CLOSED_HOLD_MS` or until a read says it is no longer open.
   */
  markClosed(key: string): void;
  /** This Inbox reopened a PR it closed (Close's Undo): the hold ends and the list shows it as it was before. */
  markReopened(key: string): void;
  /** Whether this CLI says it's signed in to the host: nothing is asked of a host it isn't. */
  signedInTo(cli: RefCli, host: string): Promise<boolean>;
  /**
   * Waits for the reads in flight (the person's own lists' first pages, Others'), each within its own deadline (at once
   * when none is), so a caller that needs a key a read may bring (an Inbox just restarted, its kept answer served while
   * the read runs) can list again after. Never throws.
   */
  othersSettled(): Promise<void>;
  /** Code review is off: the lists kept past a restart leave the disk (inbox-pulls-saved.ts). */
  forgetSaved(): void;
  /** The profile pictures' URLs of the authors of the PRs the last list showed on this host, by login. */
  avatarUrls(host: string): Record<string, string>;
  /**
   * One layer's patch, or a compare up to that layer (`InboxPullDiffScope`; `from` for a range or a commit). Throws
   * InboxPullsError. A PR no list names whose forge read fails (offline, a 404, a rate limit) answers the last patch
   * read of it, kept past a restart (inbox-pull-last-diff.ts): the page open on it shows its last read. `repos` (the
   * projects' repositories): a restart that has not read the list yet reads it once first, as `pull` does.
   */
  diff(key: string, scope: InboxPullDiffScope, from?: string, pinnedHead?: string, repos?: InboxPullRepo[]): Promise<InboxPullDiffAnswer>;
  /** What the forge has beside the diff: reviewers, checks, labels, comments. Only for a PR the last list named. */
  details(key: string): Promise<InboxPullDetailsAnswer>;
  /** The PR's own text as the details read answered it, for the PR media route. Throws InboxPullsError. */
  text(key: string): Promise<{ pull: InboxPull; context: PRContext; runtime: PRRuntime }>;
  /**
   * One layer's diff for an agent to read: no limit of ours on its size, and when the forge won't serve it as one
   * document, whatever its per-file read gives; `partial` when that is known to be less than the whole diff.
   * When that read is partial or empty and `roots` holds a clone of the PR's repository on this computer, git reads
   * the whole diff there instead (`localWholeDiff`), and it is not partial; `held_back` is then the forge's own read
   * (its held-back files as their headers), for an agent the whole is too long for.
   * `per_file` when the forge would not serve the diff as one document (the per-file read or a clone gave it): the
   * PR's diff on screen (`diff`) reads only that document, so it shows none of this.
   * `head_sha` as `diff`'s. Throws InboxPullsError when there is nothing.
   */
  wholeDiff(key: string, signal?: AbortSignal, roots?: readonly string[]): Promise<{ patch: string; head_sha: string | null; partial: boolean; held_back?: string; per_file?: true }>;
  /** The head commit of the last patch read for this PR, either scope (`diff`'s `head_sha`), or null. */
  readHead(key: string): string | null;
  /**
   * One PR for a page open on it, listed or not: the list's copy while it names it, else the forge's answer now (a
   * merged or closed PR is still readable there), else the copy kept when it left the list. Only a PR of a repository
   * the lists show, or one kept; never one the person hid. `pull` null when none. `unreadable` when the forge did not
   * answer (offline, down, signed out): that says nothing of the PR, and `pull` is the copy kept, if any. `missing`
   * when the forge answered that it has no such PR (deleted, or this login no longer sees it): `pull` is the copy kept,
   * if any, now only a last read. `repos` (the projects' repositories): a restart that has not read the list yet reads
   * it once first, so a PR kept from before (its repository still a project's) is not answered none. Never throws.
   */
  pull(key: string, repos?: InboxPullRepo[], ask?: { fresh?: boolean }): Promise<ForgePullRead>;
  /** The copy of a PR kept since it left the list (`pull`'s or a list's), for an action on it: it is no longer open. */
  held(key: string): InboxPull | null;
  /**
   * A file as this PR has it at its head commit, read from the forge with the person's own CLI, so it needs no checkout.
   * Null when the PR is not in the last list, has no known head, or has no such text file there. Never throws.
   */
  file(key: string, path: string, repos?: InboxPullRepo[]): Promise<InboxPullFile | null>;
  /**
   * `file`'s answer from memory alone: never the forge, never a list read. The file; null when the forge said there is
   * no such text file at the PR's head; undefined when nothing kept says (the PR, its head or that path never read).
   */
  cachedFile(key: string, path: string): InboxPullFile | null | undefined;
  /** Whether a PR still has this commit (a force-push takes it off); null when the forge did not say. */
  hasCommit(key: string, sha: string): Promise<boolean | null>;
  /** Whether a GitLab MR has a version whose head is this commit; null when the forge did not say. */
  hasVersion(key: string, sha: string): Promise<boolean | null>;
  /**
   * The rail's All files: every file of the PR's repository at a head commit this Inbox read for it (`snapshot`, the
   * head the patch on screen was read at, or the list's), as the review app's `GET /api/repo-files` answers
   * (`RepoFilesResponse`), from the forge's tree API. Any other commit is refused as stale (409).
   */
  repoFiles(key: string, params: URLSearchParams): Promise<HandlerResult>;
  /** One file of that listing as text, as the review app's `GET /api/repo-file` answers (`RepoFileResponse`). */
  repoFile(key: string, params: URLSearchParams): Promise<HandlerResult>;
  /**
   * One file's whole text at the commits this PR's diff runs between, for the viewer's expand arrows: read from the
   * first of `roots` (local clones of the repository) that has the commit, else from the forge, a fork's commits too:
   * they are reachable by id from the base repository. `oldPath`: a renamed file's old side. Both sides null when either
   * is missing, binary or too large, with `failed` when the forge did not answer. Throws InboxPullsError only for a PR
   * the last list did not name.
   */
  /** `ids` are the blobs the patch on screen names: a text that does not hash to them is not that patch's file, and no arrows open. */
  fileContents(key: string, scope: InboxPullDiffScope, path: string, roots: readonly string[], ids: PullFileCheck | null, oldPath?: string, from?: string, signal?: AbortSignal): Promise<InboxFileContents>;
  /**
   * One side of a changed file as bytes, for the image preview (inbox-review-image.ts): the new side at `head` (the
   * head the patch on screen was read at; absent, the last one read), the old at the commit its diff runs from (as the expand arrows read them), from the first of
   * `roots` that has it, else from the forge. `oldPath`: a renamed or deleted file's old side. Capped at `maxBytes`.
   * Throws InboxPullsError for a PR the last list did not name, and for a forge that is holding its reads.
   */
  fileBytes(key: string, scope: InboxPullDiffScope, side: "old" | "new", path: string, oldPath: string | undefined, roots: readonly string[], maxBytes: number, from?: string, head?: string): Promise<FileBytesRead>;
}

export type PullFileCheck = PatchBlobIds | { patch: string };

/** The most listings All files keeps (one per PR and head). */
const REPO_LISTINGS_KEPT = 8;

/** A file at a PR's head commit: its text, and its address on the forge. */
export interface InboxPullFile {
  contents: string;
  label: string;
  platform: InboxPull["platform"];
  url: string;
}

/** The files read at a head commit, kept while the Inbox runs: a commit never changes, so nor do they. */
const INBOX_PULL_FILES_KEPT = 64;
/** A file's read stops here: the local limit, as the base64 GitHub answers with. */
const INBOX_PULL_FILE_READ_BYTES = Math.ceil((MAX_REPO_FILE_BYTES * 4) / 3) + 1024 * 1024;

/** A local clone's read of one file at one commit (`<sha>:<path>`), capped. Null: this clone can't say. "none": it has the commit but no usable text. */
export type PullFileGitReader = (root: string, sha: string, path: string, maxBytes: number) => Promise<string | "none" | null>;

/** The id git gives a blob of these bytes. */
export function gitBlobId(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.byteLength}\u0000`).update(bytes).digest("hex");
}

/** This text is the blob a patch's `index` line names (the line carries a prefix of the id). */
function isBlob(text: string, id: string): boolean {
  return gitBlobId(Buffer.from(text, "utf8")).startsWith(id);
}

/** The text in these bytes, or null when they are binary (a NUL early on, git's own test). */
export function textOfBytes(bytes: Uint8Array): string | null {
  if (bytes.subarray(0, 8000).includes(0)) return null;
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
}

const pullFileGitRead: PullFileGitReader = async (root, sha, path, maxBytes) => {
  const read = await readGitObjectBytes(gitRuntime, `${sha}:${path}`, maxBytes, root);
  if (read.kind === "too-large") return "none";
  if (read.kind !== "ok") return null;
  return textOfBytes(read.bytes) ?? "none";
};

/** A GitHub owner as `owner:branch` takes it in a compare (a fork's head). */
/** The most commits GitHub lists for a pull request. */
const PULL_COMMITS_LISTED_MAX = 250;
const FORK_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** Core's branch check for words (`inboxPullSafeBranch`): the hand-off names a branch only when it passes. */
export const safeBranch = inboxPullSafeBranch;
/** Core's branch check for the compare (`inboxPullCompareBranch`): any branch name git takes, percent-encoded into the URL. */
export const compareBranch = inboxPullCompareBranch;

/** A branch in a compare's path: each character percent-encoded but the `/` between its parts (`übersetzung/x` → `%C3%BCbersetzung/x`). */
function compareRef(name: string): string {
  return name.split("/").map(encodeURIComponent).join("/");
}

/** A diff read: the CLI's answer, or `tooLarge` once its output passed `maxBytes` (it is stopped there). */
export type PullDiffRunner = (cli: RefCli, args: string[], maxBytes: number, reading?: { timeoutMs: number; signal?: AbortSignal }) => Promise<RefCommandResult & { tooLarge?: boolean }>;

/**
 * A git command in a clone on this computer, for an agent's diff read. Ends at `timeoutMs` and at `signal`, and, with
 * `maxBytes`, once its output passes that (`tooLarge`, its output dropped).
 */
export type PullGitRunner = (root: string, args: string[], reading: { timeoutMs: number; signal?: AbortSignal; maxBytes?: number }) => Promise<RefCommandResult & { tooLarge?: boolean }>;

/**
 * The most a clone's git diff is read to, well past any model's context (about 4 MB of prompt): past it the read
 * stops, and the forge's own read stands, rather than an agent run that is sure to fail.
 */
export const INBOX_PULL_GIT_DIFF_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Whether a network git call to this remote URL (`git remote get-url`, so `insteadOf` already applied) may go through
 * ssh, or a transport we don't know: an SSH agent can ask for approval there (1Password, a Touch ID key), and
 * `BatchMode` doesn't stop it. Only https, http, git, file and a local path are quiet.
 */
export function pullRemoteMayPrompt(url: string): boolean {
  const remote = url.trim();
  if (!remote) return true;
  if (/^(https?|git|file):\/\//i.test(remote)) return false;
  // Any other URL scheme (ssh://, git+ssh://) or a remote helper (ext::, <helper>::<address>).
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(remote) || /^[a-z][a-z0-9+.-]*::/i.test(remote)) return true;
  // A local path: absolute, relative, or a Windows drive or share.
  if (remote.startsWith("/") || remote.startsWith(".") || /^[a-z]:[\\/]/i.test(remote) || remote.startsWith("\\\\")) return false;
  // scp-like `[user@]host:path` (a colon before any slash) is ssh; anything else is a local path.
  const colon = remote.indexOf(":");
  const slash = remote.indexOf("/");
  return colon > 0 && (slash < 0 || colon < slash);
}

/**
 * git with no way to ask anything (no credential or SSH prompt: `prepareGitCommand`'s "forbid"), and no automatic gc
 * or maintenance started by a fetch. It runs in its own process group, as git.ts's `runGit` does, so the timeout and
 * `signal` stop what it started too (ssh, git-remote-https), and no window opens on Windows. `environment`: tests
 * give git a scratch HOME.
 */
export function createPullGitRunner(environment: () => Readonly<Record<string, string | undefined>> = () => childEnv()): PullGitRunner {
  return async (root, args, reading) => {
    if (reading.signal?.aborted) return { stdout: "", stderr: "git: stopped", exitCode: 130 };
    const prepared = prepareGitCommand(args, { interaction: "forbid", timeoutMs: reading.timeoutMs, config: { "maintenance.auto": "false", "gc.auto": "0" } }, environment());
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn(["git", ...prepared.args], {
        cwd: root,
        detached: prepared.isolateProcessGroup,
        env: { ...environment(), ...prepared.env },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
    } catch {
      return { stdout: "", stderr: "git: could not start", exitCode: 127 };
    }
    const untrack = prepared.isolateProcessGroup ? trackIsolatedGitGroup(proc.pid) : undefined;
    const stop = () => killGitTree(proc, prepared.isolateProcessGroup);
    const timer = setTimeout(stop, reading.timeoutMs);
    reading.signal?.addEventListener("abort", stop, { once: true });
    const readOut = async (): Promise<string | null> => {
      if (reading.maxBytes === undefined) return new Response(proc.stdout as ReadableStream).text();
      // Counted as it comes: past the cap, git is stopped and nothing more is held.
      const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks).toString("utf8");
        bytes += value.byteLength;
        if (bytes > reading.maxBytes) {
          stop();
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    };
    try {
      const [stdout, stderr, exitCode] = await Promise.all([readOut(), new Response(proc.stderr as ReadableStream).text(), proc.exited]);
      if (stdout === null) return { stdout: "", stderr, exitCode: exitCode || 1, tooLarge: true };
      return { stdout, stderr, exitCode };
    } finally {
      clearTimeout(timer);
      reading.signal?.removeEventListener("abort", stop);
      untrack?.();
    }
  };
}

/** A diff can take longer than a card's query. */
export const INBOX_PULL_DIFF_TIMEOUT_MS = 30_000;
/** An agent's read of a whole diff has the time the agent has. */
export const INBOX_PULL_WHOLE_DIFF_TIMEOUT_MS = 5 * 60_000;
/** GitHub's files API stops listing here, whatever the PR holds. */
const GITHUB_FILES_API_STOP = 3000;
/**
 * For a judgment, where wrongly calling a read complete costs more: older GitLab sends neither flag, so an empty added
 * or deleted file may be one it held back. A review shows such a file as it is, so its own check doesn't count it.
 */
const glMayBeHeldBack = (d: GitLabDiffEntry): boolean =>
  glEntryMissingContent(d) || (d.diff.trim() === "" && d.too_large == null && d.collapsed == null && (d.new_file || d.deleted_file));

/**
 * gh / glab for a diff, read as a stream: the bytes are counted as they come and the CLI is stopped past
 * `maxBytes`, so a huge diff is never held whole in memory.
 */
export const pullDiffCliRunner: PullDiffRunner = async (cli, args, maxBytes, reading) => {
  // Its own process group (POSIX), so the deadline ends everything the CLI started too (refRunnerKill: TERM, then
  // KILL): a CLI that catches TERM, or a child holding the pipes, can never keep this read open.
  const group = process.platform !== "win32";
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    // The CLI by absolute path, also from a folder the Inbox's PATH lacks (packages/shared/cli-lookup.ts).
    const { command, env: forgeEnv } = forgeCliSpawn(cli, childEnv({ GH_PROMPT_DISABLED: "1", NO_COLOR: "1", NO_PROMPT: "1" }));
    proc = Bun.spawn([command, ...args], {
      env: forgeEnv,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: group,
      windowsHide: true,
    });
  } catch {
    return { stdout: "", stderr: `${cli}: not found`, exitCode: 127 };
  }
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  const end = () => {
    refRunnerKill((signal) => (group ? process.kill(-proc.pid, signal) : proc.kill(signal)));
    void reader.cancel().catch(() => {});
  };
  if (reading?.signal?.aborted) end();
  reading?.signal?.addEventListener("abort", end, { once: true });
  const timer = setTimeout(end, reading?.timeoutMs ?? INBOX_PULL_DIFF_TIMEOUT_MS);
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    let tooLarge = false;
    const stderr = new Response(proc.stderr as ReadableStream).text();
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true as const, value: undefined }));
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        tooLarge = true;
        end();
        break;
      }
      chunks.push(value);
    }
    const exitCode = await proc.exited;
    if (tooLarge) return { stdout: "", stderr: "", exitCode: 1, tooLarge: true };
    return { stdout: Buffer.concat(chunks).toString("utf8"), stderr: await stderr, exitCode };
  } finally {
    clearTimeout(timer);
    reading?.signal?.removeEventListener("abort", end);
  }
};

/** A runner that buffers (the tests' scripted one) under the same byte cap. */
function cappedDiffRunner(run: RefRunner): PullDiffRunner {
  return async (cli, args, maxBytes) => {
    const result = await run(cli, args);
    return Buffer.byteLength(result.stdout, "utf8") > maxBytes ? { stdout: "", stderr: "", exitCode: 1, tooLarge: true } : result;
  };
}

/**
 * One host's list: the person's own PRs first (they say what a PR is to them), then Others' (every open PR of the
 * projects' repositories) that the own lists did not find, each PR once. Scoped (the Reviews page) keeps only the
 * projects' repositories; `everywhere` (the Pull requests page) keeps the person's own PRs in any repository, and
 * Others only in the projects' repositories it still searches (`othersWanted`, Others never reads anything else): not
 * one read through the person's own lists only, whose rows an earlier Others answer may still hold.
 */
export function mergeListedPulls(own: readonly InboxPull[], others: readonly InboxPull[], wanted: ReadonlySet<string>, everywhere = false, othersWanted: ReadonlySet<string> = wanted): InboxPull[] {
  const out = new Map<string, InboxPull>();
  for (const pull of own) {
    if ((everywhere || wanted.has(inboxPullRepoKey(pull.host, pull.repo))) && !out.has(pull.key)) out.set(pull.key, pull);
  }
  for (const pull of others) {
    if (othersWanted.has(inboxPullRepoKey(pull.host, pull.repo)) && !out.has(pull.key)) out.set(pull.key, pull);
  }
  return [...out.values()];
}

/** A local clone's read of one object (`<sha>:<path>`) as bytes, capped (`readGitObjectBytes`). */
export type PullFileBytesGitReader = (root: string, spec: string, maxBytes: number) => Promise<FileBytesRead>;

/** The forge's own page for a search: one repository's pull requests, or the search across them. */
export function searchPageUrl(host: string, cli: RefCli, query: string): string {
  const repos = query.match(/(?:^|\s)repo:(\S+)/g)?.map((q) => q.trim().slice(5)) ?? [];
  if (cli === "glab") return repos.length === 1 ? `https://${host}/${repos[0]}/-/merge_requests` : `https://${host}/dashboard/merge_requests`;
  if (repos.length === 1) return `https://${host}/${repos[0]}/pulls?q=${encodeURIComponent(query.replace(/(?:^|\s)repo:\S+/, "").trim())}`;
  return `https://${host}/pulls?q=${encodeURIComponent(query)}`;
}

/**
 * The rows of an earlier answer a first page has not reached yet: not in the new rows, and older than the last row of
 * a search still being paged (`cutoff`, ISO; "" when none is). They stay until the later pages answer for them.
 */
function notReachedYet(before: readonly InboxPull[] | undefined, rows: readonly InboxPull[], cutoff: string): InboxPull[] {
  if (!before || !cutoff) return [];
  const have = new Set(rows.map((p) => p.key));
  return before.filter((p) => !have.has(p.key) && p.updated_at < cutoff);
}

/** The repositories (lowercased) a search is scoped to; `*` for one that is not (it may find any). */
function searchRepos(search: { query: string }): string[] {
  const repos = [...search.query.matchAll(/(?:^|\s)repo:(\S+)/g)].map((m) => m[1]!.toLowerCase());
  return repos.length > 0 ? repos : ["*"];
}

/**
 * The rows of an earlier answer in the repositories whose searches failed this time (`lost`, from `searchRepos`) that
 * the new rows do not hold: they stay as last read, so one search GitHub refuses (a renamed or deleted repository)
 * never empties the others' repositories or reads as "nothing open" in its own. Not for ever: a row last read longer
 * ago than a kept answer lives (`SAVED_MAX_AGE_MS`) goes. `carried`: when each kept row was last read. `lostKeys`
 * (lowercased): single PRs whose read failed (the read by number, `MineOnlyReads.kept`), kept the same way.
 */
function keptForFailed(
  before: { at: number; pulls: readonly InboxPull[]; carried?: Record<string, number> } | null | undefined,
  rows: readonly InboxPull[],
  lost: ReadonlySet<string>,
  at: number,
  lostKeys: ReadonlySet<string> = new Set(),
): { rows: InboxPull[]; carried: Record<string, number> } {
  const carried: Record<string, number> = {};
  if (!before || (lost.size === 0 && lostKeys.size === 0)) return { rows: [], carried };
  const have = new Set(rows.map((p) => p.key));
  const kept = before.pulls.filter((p) => {
    if (have.has(p.key) || !(lost.has("*") || lost.has(p.repo.toLowerCase()) || lostKeys.has(p.key.toLowerCase()))) return false;
    const read = before.carried?.[p.key] ?? before.at;
    if (at - read > SAVED_MAX_AGE_MS) return false;
    carried[p.key] = read;
    return true;
  });
  return { rows: kept, carried };
}

/** The forge's own page of the first search GitHub refused by name, or nothing. */
function refusedUrl(host: string, searches: readonly SearchPages[]): { refused_url?: string } {
  const refused = searches.find((s) => s.refused);
  return refused ? { refused_url: searchPageUrl(host, "gh", refused.query) } : {};
}

/**
 * Whether a GitHub read's first pages failed it, and with which call's result: a rate limit in any failed call (it
 * holds the host), a call with no answer at all (a timeout: as before the searches were split, it fails the read, so a
 * call that never answers is told once sustained), or every search failed. Null: at most some searches were refused.
 */
function firstPagesFailed(first: { failed: RefCommandResult | null; unanswered: RefCommandResult | null; failures: readonly RefCommandResult[]; all: boolean }): { result: RefCommandResult | null } | null {
  const limited = first.failures.find((f) => refErrorOf("gh", { ...f, exitCode: f.exitCode || 1 }) === "rate_limited");
  if (limited) return { result: limited };
  if (first.unanswered) return { result: first.unanswered };
  return first.all ? { result: first.failed } : null;
}

/** Each PR once, the first row of it kept. */
function oncePerKey(rows: readonly InboxPull[]): InboxPull[] {
  const seen = new Set<string>();
  return rows.filter((p) => !seen.has(p.key) && !!seen.add(p.key));
}

/** The keys of the open rows no details read of their head reached (none read now, none kept for it): their checks are not known. */
function detailsUnknown(host: string, nodes: readonly Record<string, unknown>[]): Set<string> {
  const keys = new Set<string>();
  for (const node of nodes) {
    if (node.state !== "OPEN" || hasGithubDetails(node)) continue;
    const parts = splitPath(str(obj(node.repository).nameWithOwner));
    const number = num(node.number);
    if (parts && number > 0) keys.add(forgeRefKey({ platform: "github", host, owner: parts.owner, repo: parts.repo, number, kind: "pull" }));
  }
  return keys;
}

/**
 * Rows whose details no read reached take the earlier answer's row of the same PR: its reviews, and its checks and
 * conflicts only while the head is the same. With nothing to take, the checks read as running: a row is never "no
 * checks, no review" (an approved PR of the person's never "ready") only because its details are not read yet.
 */
function carryDetails(rows: InboxPull[], unknown: ReadonlySet<string>, before: readonly InboxPull[] | undefined): InboxPull[] {
  if (unknown.size === 0) return rows;
  const earlier = new Map((before ?? []).map((p) => [p.key, p]));
  return rows.map((row) => {
    if (!unknown.has(row.key)) return row;
    const was = earlier.get(row.key);
    const sameHead = !!was && !!row.head_sha && was.head_sha === row.head_sha;
    const { conflicts: _unknown, ...rest } = row;
    return {
      ...rest,
      ...(was ? { review: was.review, approved_by: was.approved_by, reviewers: was.reviewers } : {}),
      checks: sameHead ? was!.checks : "pending",
      ...(sameHead && was!.conflicts !== undefined ? { conflicts: was!.conflicts } : {}),
    };
  });
}

export function createInboxPulls(
  options: {
    run?: RefRunner;
    /** The list reads' runner (default: the real CLIs under `INBOX_PULLS_LIST_TIMEOUT_MS`; `run` when a test passes one). */
    listRun?: RefRunner;
    /** The Inbox's own log (inbox.log): one line per failed list read. */
    log?: (line: string) => void;
    diffRun?: PullDiffRunner;
    gitRead?: PullFileGitReader;
    gitBytes?: PullFileBytesGitReader;
    gitRun?: PullGitRunner;
    now?: () => number;
    hidden?: (key: string) => boolean;
    /**
     * A repository the person hid (`inboxPullRepoKey`): the caller leaves it out of the repositories it lists, and the
     * person's own PRs in it that the searches not scoped to any repository bring get no details read
     * (inbox-pull-hidden-reads.ts).
     */
    repoHidden?: (repo: string) => boolean;
    dir?: string;
    /** Whether the lists may be kept on disk now (Code review is on): asked before each write, so a read still running when it is turned off never writes them back. */
    keepOn?: () => boolean;
    /**
     * The PRs the person chose (docketed, handed to a review thread), by key: in a repository read through their own
     * lists only (`mine_only`), each is read by number, so it stays listed (inbox-pull-upstream.ts).
     */
    kept?: () => Iterable<string>;
    /** Bitbucket Cloud's reads, through the review app's API token (default: the real API). */
    bitbucketRuntime?: PRRuntime;
  } = {},
): InboxPulls {
  const run = options.run ?? refCliRunner;
  const listRun = options.listRun ?? options.run ?? createBunRefCliRunner(INBOX_PULLS_LIST_TIMEOUT_MS);
  const log = options.log ?? (() => {});
  /** The lists' last good answers, kept past a restart (inbox-pulls-saved.ts). */
  const saved = createSavedPullLists({ now: options.now ?? Date.now, ...(options.dir ? { file: joinPath(options.dir, "pull-lists.json") } : {}) });
  /** Each PR's last details (reviews, checks), for its row until a read brings its own. */
  const detailsKeep = createDetailsKeep();
  const gitRun = options.gitRun ?? createPullGitRunner();
  const diffRun = options.diffRun ?? (options.run ? cappedDiffRunner(options.run) : pullDiffCliRunner);
  const gitRead = options.gitRead ?? pullFileGitRead;
  const gitBytes = options.gitBytes ?? ((root, spec, maxBytes) => readGitObjectBytes(gitRuntime, spec, maxBytes, root));
  const now = options.now ?? Date.now;
  const bitbucketRuntime = options.bitbucketRuntime ?? prCommandRuntime;
  const bitbucket = createBitbucketPulls({ runtime: bitbucketRuntime, now, log });
  const hosts = new Map<string, HostState>();
  const coveredOf = new WeakMap<object, string[]>();
  const holdUntil = new Map<string, number>();
  const fileHoldUntil = new Map<string, number>();
  /** GitHub's GraphQL budget nearly spent: list reads of the host wait until `resetAt` (diffs do not). */
  const budgetHold = new Map<string, number>();
  /** `out`: whether the CLI's last check said for certain it has no login for a host (inbox-pull-signed-keep.ts). */
  const signed = new Map<RefCli, { at: number; ttl: number; set: Promise<Set<string>>; missing: boolean; out: (host: string) => boolean }>();
  const signedKeep = createSignedKeep(now);
  const diffs = new Map<string, { at: number; answer: InboxPullDiffAnswer }>();
  const diffsInFlight = new Map<string, Promise<InboxPullDiffAnswer>>();
  const readHeads = new Map<string, string>();
  /** One read a PR, while it is fresh; the people's pictures it named stay allowed while the PR is on the list. */
  const detailReads = new Map<string, { at: number; updated: string; read: Promise<PullDetailsRead>; avatars?: Record<string, string>; partial?: boolean; context?: PRContext }>();
  /**
   * A PR's whole diff at `head`, read with git in a clone of its repository on this computer (its `origin` is the
   * PR's repository: that is how the clone is one of its projects). What the clone lacks is fetched by the PR's own
   * ref and the base branch, with no ref written: no branch, remote-tracking ref, tag or FETCH_HEAD changes, and the
   * worktree, index and stash are never touched. The diff runs from where the head left the base's tip, as the
   * forge's does. Null when no clone gives it, or the diff passes `INBOX_PULL_GIT_DIFF_MAX_BYTES`; the forge's read
   * stands then.
   *
   * An `origin` reached over ssh (`pullRemoteMayPrompt`) gets no network git at all: this runs in the background, and
   * an SSH agent could ask the person to approve a key they never chose to use. The forge gives the base's tip
   * instead, and only a clone that already has both commits is read.
   */
  const localWholeDiff = async (pull: InboxPull, head: string, roots: readonly string[], cli: RefCli, signal?: AbortSignal): Promise<string | null> => {
    if (!compareBranch(pull.base)) return null;
    const baseRef = `refs/heads/${pull.base}`;
    const pullRef = pull.platform === "github" ? `refs/pull/${pull.number}/head` : `refs/merge-requests/${pull.number}/head`;
    const deadline = Date.now() + INBOX_PULL_WHOLE_DIFF_TIMEOUT_MS;
    let forgeBase: Promise<string | null> | undefined;
    for (const root of new Set(roots)) {
      if (signal?.aborted) return null;
      const reading = () => ({ timeoutMs: Math.max(1_000, deadline - Date.now()), signal });
      const git = async (args: string[]) => {
        const result = await gitRun(root, args, reading()).catch(() => null);
        return result && result.exitCode === 0 ? result.stdout : null;
      };
      const quiet = !pullRemoteMayPrompt((await git(["remote", "get-url", "origin"])) ?? "");
      let base: string | null;
      if (quiet) {
        const listed = await git(["ls-remote", "--refs", "origin", baseRef]);
        base = shaOf(listed?.split("\n").map((line) => line.split("\t")).find(([, ref]) => ref === baseRef)?.[0]);
      } else {
        base = await (forgeBase ??= readBaseNow(pull, cli));
      }
      if (!base) continue;
      const tip = base;
      const has = async (sha: string) => (await git(["cat-file", "-e", `${sha}^{commit}`])) !== null;
      const both = async () => (await has(head)) && (await has(tip));
      if (!(await both())) {
        if (!quiet) continue;
        // `--refmap=` with no destination: nothing but objects is written, not even the remote-tracking branch.
        await git(["fetch", "--no-write-fetch-head", "--refmap=", "--no-tags", "--no-prune", "--no-recurse-submodules", "--quiet", "origin", pullRef, baseRef]);
        if (!(await both())) continue;
      }
      const from = shaOf((await git(["merge-base", tip, head]))?.trim());
      if (!from) continue;
      // The person's own diff settings never apply: no external diff or textconv runs, and the prefixes are the forge's.
      const diff = await gitRun(root, ["diff", "--no-ext-diff", "--no-textconv", "--no-relative", "--find-renames", "--src-prefix=a/", "--dst-prefix=b/", from, head, "--"], { ...reading(), maxBytes: INBOX_PULL_GIT_DIFF_MAX_BYTES }).catch(() => null);
      // Past any model's context: another clone has the same diff, so the forge's read stands.
      if (diff?.tooLarge) return null;
      if (diff && diff.exitCode === 0 && diff.stdout.trim()) return diff.stdout;
    }
    return null;
  };
  /** The tip of a PR's base branch, from the forge (over its API, never ssh). */
  const readBaseNow = async (pull: InboxPull, cli: RefCli): Promise<string | null> => {
    const parts = splitPath(pull.repo)!;
    const github = pull.platform === "github";
    const endpoint = github ? `repos/${parts.owner}/${parts.repo}/git/ref/heads/${compareRef(pull.base)}` : `projects/${encodeURIComponent(pull.repo)}/repository/branches/${encodeURIComponent(pull.base)}`;
    const read = await run(cli, ["api", "--hostname", pull.host, endpoint, ...(github ? ["--jq", ".object.sha"] : [])]).catch(() => null);
    if (!read || read.exitCode !== 0) return null;
    if (github) return shaOf(read.stdout.trim());
    try {
      return shaOf(obj(obj(JSON.parse(read.stdout)).commit).id);
    } catch {
      return null;
    }
  };
  const readHeadNow = async (pull: InboxPull, cli: RefCli): Promise<string | null> => {
    const parts = splitPath(pull.repo)!;
    const endpoint = pull.platform === "github" ? `repos/${parts.owner}/${parts.repo}/pulls/${pull.number}` : `projects/${encodeURIComponent(pull.repo)}/merge_requests/${pull.number}`;
    const read = await run(cli, ["api", "--hostname", pull.host, endpoint, ...(pull.platform === "github" ? ["--jq", ".head.sha"] : [])]).catch(() => null);
    if (!read || read.exitCode !== 0) return null;
    if (pull.platform === "github") return shaOf(read.stdout.trim());
    try {
      const mr = obj(JSON.parse(read.stdout));
      return shaOf(mr.sha) ?? shaOf(obj(mr.diff_refs).head_sha);
    } catch {
      return null;
    }
  };
  const headFiles = new Map<string, string | null>();
  let known = new Map<string, InboxPull>();
  let lastRepos = new Set<string>();
  /** Reviews' list was read since this Inbox started: until then `lastRepos` knows no project's repository. */
  let reposRead = false;
  /** The last everywhere list's PRs and repositories (the Pull requests page): `find` and All files take them too. */
  let knownWide = new Map<string, InboxPull>();
  let lastWideRepos = new Set<string>();
  /** The PRs each list (Reviews', the Pull requests page's) stopped naming, for an open page's reads (`hidden`: the person hid it). */
  // On disk too (`dir`, the Inbox's own folder): a page reopened after a reload or a restart still reads its PR.
  const departed = createDepartedPulls({ now, hidden: options.hidden, ...(options.dir ? { file: joinPath(options.dir, "pull-departed.json") } : {}) });
  const departedWide = createDepartedPulls({ now, hidden: options.hidden, ...(options.dir ? { file: joinPath(options.dir, "pull-departed-wide.json") } : {}) });
  /** The forge's answer for one PR (`pull`), for a short while: a page and its reload ask once. */
  const forgeReads = new Map<string, { at: number; pull: Promise<ForgePullRead> }>();
  /** Each PR's last patch, for a page open on one no list names whose forge read fails (inbox-pull-last-diff.ts). */
  const lastDiffs = createLastDiffs({ now, hidden: options.hidden, ...(options.dir ? { file: joinPath(options.dir, "pull-last-diffs.json") } : {}) });
  /**
   * Each PR's state as last learned outside a list (a read of the PR itself, a diff's head read, an action here), and
   * when: a patch read before it (the read cache, a kept last patch) says this state instead (`withNewerState`).
   */
  const statesSeen = new Map<string, { at: number; state: InboxPullState; merged_at: string | null }>();
  const noteState = (key: string, state: InboxPullState, merged_at: string | null) => {
    statesSeen.delete(key);
    statesSeen.set(key, { at: now(), state, merged_at });
    while (statesSeen.size > 200) statesSeen.delete(statesSeen.keys().next().value!);
  };
  const findKnown = (key: string): InboxPull | undefined => known.get(key) ?? knownWide.get(key);
  /** The stack a listed PR is a layer of, from the list that names it (Reviews' first, as `findKnown`). */
  const stackOf = (pull: InboxPull) => {
    const from = known.has(pull.key) ? known : knownWide;
    return inboxPullStacks([...from.values()].filter((p) => p.host === pull.host && p.repo === pull.repo)).find((s) => s.layers.some((l) => l.key === pull.key));
  };
  /** PRs merged from this Inbox, by key: when (`markMerged`). */
  const mergedHere = new Map<string, number>();
  const asMerged = (pull: InboxPull, at: number): InboxPull => ({ ...pull, state: "merged", merged_at: pull.merged_at ?? new Date(at).toISOString() });
  /** PRs closed from this Inbox, by key: when, and the state they had (`markClosed`; `markReopened` puts it back). */
  const closedHere = new Map<string, { at: number; was: InboxPull["state"] }>();
  /** A list's PRs with the ones this Inbox merged or closed shown so (a read that says they are not open any more ends the hold). */
  const withMergedHere = (pulls: InboxPull[]): InboxPull[] => {
    if (mergedHere.size === 0 && closedHere.size === 0) return pulls;
    return pulls.map((pull) => {
      const open = pull.state === "open" || pull.state === "draft";
      const at = mergedHere.get(pull.key);
      if (at !== undefined) {
        if (now() - at <= INBOX_PULLS_MERGED_HOLD_MS && open) return asMerged(pull, at);
        mergedHere.delete(pull.key);
      }
      const closed = closedHere.get(pull.key);
      if (closed !== undefined) {
        if (now() - closed.at <= INBOX_PULLS_CLOSED_HOLD_MS && open) return { ...pull, state: "closed" };
        closedHere.delete(pull.key);
      }
      return pull;
    });
  };
  /** A repository one of the last lists (scoped or everywhere) showed. */
  const listedRepo = (pull: InboxPull): boolean => lastRepos.has(inboxPullRepoKey(pull.host, pull.repo)) || lastWideRepos.has(inboxPullRepoKey(pull.host, pull.repo));
  /**
   * A PR that left the list, for the reads of a page still open on it (never `find`, never a list): Reviews' while its
   * repository is still a project's, the Pull requests page's while its host is still asked.
   */
  const departedOf = (key: string): InboxPull | undefined => {
    const own = departed.get(key);
    if (own && lastRepos.has(inboxPullRepoKey(own.host, own.repo))) return own;
    return departedWide.get(key) ?? askedOf(key);
  };
  /**
   * PRs of a hidden repository the person opened by hand (a thread's referenced file, a diff, its details): the lists no
   * longer read that repository, so each is read on its own when asked, and its answer held `INBOX_PULLS_REFRESH_MS`.
   * Only while the repository stays hidden; never from a list read.
   */
  const asked = new Map<string, { at: number; pull: InboxPull | null }>();
  const inHiddenRepo = (key: string) => !!options.repoHidden?.(inboxPullRepoOfKey(key));
  /** The last answer held, of any age: what a page open on the PR keeps. The reads the person starts go to `askHidden`. */
  const askedOf = (key: string): InboxPull | undefined => (inHiddenRepo(key) ? (asked.get(key)?.pull ?? undefined) : undefined);
  /**
   * The person's reads (details, diff, file) ask here first: undefined unless the repository is hidden; the held answer
   * while it is fresh; an older one is read again, so the PR's head and state move while the repository stays hidden.
   */
  const askHidden = async (key: string): Promise<InboxPull | undefined> => {
    if (!inHiddenRepo(key)) return undefined;
    const hit = asked.get(key);
    const ref = inboxPullRefOfKey(key);
    if ((hit && now() - hit.at < INBOX_PULLS_REFRESH_MS) || !ref) return hit?.pull ?? undefined;
    const { host, repo, number, platform } = ref;
    if (now() < (holdUntil.get(host) ?? 0)) return hit?.pull ?? undefined;
    const cli: RefCli = hosts.get(host)?.cli ?? (platform === "gitlab" ? "glab" : "gh");
    const read = await readForgePull(run, cli, cli === "glab" ? "gitlab" : "github", host, repo, number, hit?.pull ?? null);
    if (read.limited) holdUntil.set(host, now() + REF_RATE_LIMIT_MS);
    if (read.pull) noteState(key, read.pull.state, read.pull.merged_at);
    asked.delete(key);
    asked.set(key, { at: now(), pull: read.pull ?? hit?.pull ?? null });
    while (asked.size > 50) asked.delete(asked.keys().next().value!);
    return asked.get(key)!.pull ?? undefined;
  };
  /** A file's text at a PR's head, with its label and its address on the forge. */
  const headFileOf = (pull: InboxPull, sha: string, path: string, contents: string): InboxPullFile => {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const url = `https://${pull.host}/${pull.repo}/${pull.platform === "gitlab" ? "-/" : ""}blob/${sha}/${encoded}`;
    return { contents, label: inboxPullLabel(pull), platform: pull.platform, url };
  };
  /** The PR a diff, details or file read is for: one the last lists name in a repository they showed, or one that left. */
  const readable = (key: string): InboxPull | undefined => {
    const listed = findKnown(key);
    if (listed) return listedRepo(listed) ? listed : undefined;
    return departedOf(key);
  };
  let avatars = new Map<string, Record<string, string>>();
  const listings = new Map<string, Promise<RepoFileListing | null>>();
  // A diff's base commit, by its head (a pushed head has its own), and each file's text by commit: a commit's file
  // never changes, so a settled answer stays until the bound. A failed read is forgotten, for the next look to retry.
  const mergeBases = new Map<string, Promise<string | null>>();
  const fileTexts = new Map<string, { read: Promise<string | null>; bytes: number; callers: (AbortSignal | undefined)[]; settled: boolean }>();
  let fileTextBytes = 0;
  let readsRunning = 0;
  const readsWaiting: (() => void)[] = [];
  const inTurn = async <T>(task: () => Promise<T>): Promise<T> => {
    if (readsRunning >= INBOX_PULL_FILE_READS_AT_ONCE) await new Promise<void>((resolve) => readsWaiting.push(resolve));
    readsRunning++;
    try {
      return await task();
    } finally {
      readsRunning--;
      readsWaiting.shift()?.();
    }
  };

  const signedIn = (cli: RefCli): Promise<Set<string>> => {
    const hit = signed.get(cli);
    if (hit && now() - hit.at < hit.ttl) return hit.set;
    // The same calls `readSignedInHosts` makes, watched: a CLI that is not installed is told apart from one signed out.
    const entry = { at: now(), ttl: REF_AUTH_HOSTS_MS, set: Promise.resolve(new Set<string>()), missing: false, out: (_host: string) => false };
    const results: RefCommandResult[] = [];
    const watched: RefRunner = async (c, args, env) => {
      const result = await run(c, args, env);
      results.push(result);
      if (refErrorOf(c, result) === "cli_missing") entry.missing = true;
      return result;
    };
    // A host signed in a moment ago whose check failed now stays signed in for a while (inbox-pull-signed-keep.ts).
    const set = readCliHosts(watched, cli)
      .then((found) => signedKeep.settle(cli, found, cliAnsweredPlainly(results)))
      .catch(() => signedKeep.settle(cli, null, false))
      .then(({ set: hosts, kept, out }) => {
        if (hosts.size === 0 || kept) entry.ttl = REF_FAILURE_MS;
        entry.out = (host) => entry.missing || out(host);
        return hosts;
      });
    entry.set = set;
    signed.set(cli, entry);
    return set;
  };

  /**
   * The CLI signed in to a host, or null: nothing is asked of a host no CLI here is signed in to. What each CLI asked
   * turned out to be goes into `states`, the one list call's own (two lists at once never share it).
   */
  const cliFor = async (host: string, states: Partial<Record<RefCli, InboxPullCliState>>): Promise<RefCli | null> => {
    const order: RefCli[] = /gitlab/i.test(host) ? ["glab", "gh"] : ["gh", "glab"];
    for (const cli of order) {
      const set = await signedIn(cli);
      states[cli] = signed.get(cli)?.missing ? "missing" : set.size > 0 ? "signed_in" : "signed_out";
      if (set.has(host)) return cli;
    }
    return null;
  };

  /**
   * The CLI whose lists of a host are kept said for certain it has no login there (not installed, or plainly none),
   * whatever the other forge's CLI answered (a glab whose own check is unclear never keeps gh's lists on disk).
   */
  const signedOutForCertain = (host: string): boolean => {
    const kept = saved.get(host, "gh") ? "gh" : saved.get(host, "glab") ? "glab" : null;
    return !!kept && (signed.get(kept)?.out(host) ?? false);
  };

  // --- All files (the rail's "All files"): the forge's tree at a head this Inbox read ---
  const snapshot = (params: URLSearchParams): string => (params.get("snapshot") ?? "").toLowerCase();
  /** The heads All files may list for a PR: the one its patch was read at, and the list's. */
  const headsOf = (key: string): Set<string> => {
    const heads = new Set<string>();
    const read = readHeads.get(key);
    if (read) heads.add(read);
    const listed = (findKnown(key) ?? departedOf(key))?.head_sha;
    if (listed) heads.add(listed.toLowerCase());
    return heads;
  };
  const forgeRef = (pull: InboxPull): PRRef | null => {
    // Bitbucket's files are not read here (a CLI's reads): its diff shows as it came.
    if (pull.platform === "bitbucket") return null;
    if (pull.platform === "github") {
      const parts = splitPath(pull.repo);
      return parts ? { platform: "github", host: pull.host, owner: parts.owner, repo: parts.repo, number: pull.number } : null;
    }
    return { platform: "gitlab", host: pull.host, projectPath: pull.repo, iid: pull.number };
  };
  /** The CLI the list reads the host with, watched: a rate limit holds the host's reads as a diff's does. */
  const forgeRuntime = (pull: InboxPull): PRRuntime => ({
    runCommand: async (cmd, args, options) => {
      const cli = cmd as RefCli;
      const result = await run(cli, args, options?.env);
      if (result.exitCode !== 0 && refErrorOf(cli, result) === "rate_limited") holdUntil.set(pull.host, now() + REF_RATE_LIMIT_MS);
      return result;
    },
  });
  /** A forge read for a file of `pull`: the command's output, null when the forge says there is none, and a throw for anything passing. */
  const forgeFileAsk = (pull: InboxPull, cli: RefCli) => async (endpoint: string, extra: string[] = []): Promise<string | null> => {
    if (now() < Math.max(holdUntil.get(pull.host) ?? 0, fileHoldUntil.get(pull.host) ?? 0)) throw new InboxPullsError("pull_diff_failed", "rate limited");
    const result = await diffRun(cli, ["api", "--hostname", pull.host, endpoint, ...extra], INBOX_PULL_FILE_MAX_BYTES);
    if (result.tooLarge) return null;
    if (result.exitCode === 0) return result.stdout;
    // Its own hold: scrolling a big PR must not refuse the next layer's diff.
    if (refErrorOf(cli, result) === "rate_limited") fileHoldUntil.set(pull.host, now() + REF_RATE_LIMIT_MS);
    else if (/\b404\b|not found/i.test(`${result.stderr}\n${result.stdout}`)) return null;
    throw new InboxPullsError("pull_diff_failed", `${cli} could not read this file.`);
  };
  /** The commit a PR's diff in `scope` runs from: where `head` left its base branch, not the branch's tip. */
  const pullMergeBase = (key: string, pull: InboxPull, scope: InboxPullDiffScope, from: string | undefined, head: string, ask: (endpoint: string, extra?: string[]) => Promise<string | null>): Promise<string | null> => {
    const parts = splitPath(pull.repo)!;
    const project = encodeURIComponent(pull.repo);
    const found = pullDiffBases(stackOf(pull), pull, scope, from);
    if ("error" in found) return Promise.resolve(null);
    const bases = found.bases;
    // With the bases: a retarget keeps the head and moves where the diff runs from.
    const baseKey = `${key}\u0000${scope}\u0000${head}\u0000${bases.join("\u0000")}`;
    const hit = mergeBases.get(baseKey);
    if (hit) return hit;
    const read = (async () => {
      if (pull.platform === "gitlab" && scope === "layer") {
        const answer = await ask(`projects/${project}/merge_requests/${pull.number}`);
        return answer === null ? null : shaOf(obj(obj(JSON.parse(answer)).diff_refs).base_sha);
      }
      for (const base of bases) {
        const answer =
          pull.platform === "github"
            ? await ask(`repos/${parts.owner}/${parts.repo}/compare/${compareRef(base)}...${head}?per_page=1`, ["--jq", ".merge_base_commit.sha"])
            : await ask(`projects/${project}/repository/merge_base?refs%5B%5D=${encodeURIComponent(base)}&refs%5B%5D=${head}`);
        if (answer === null) continue;
        return pull.platform === "github" ? shaOf(answer.trim()) : shaOf(obj(JSON.parse(answer)).id);
      }
      return null;
    })();
    mergeBases.set(baseKey, read);
    // Only a commit is kept: "no base" can be a passing sign-in problem, and the next click asks again.
    const drop = () => {
      if (mergeBases.get(baseKey) === read) mergeBases.delete(baseKey);
    };
    read.then((base) => {
      if (!base) drop();
    }, drop);
    while (mergeBases.size > 64) mergeBases.delete(mergeBases.keys().next().value!);
    return read;
  };
  const repoAt = (key: string): { pull: InboxPull | null; unavailable: { reason: "unsupported" | "failed"; message: string } | null } => {
    const pull = readable(key);
    if (!pull) {
      return { pull: null, unavailable: { reason: "unsupported", message: "That pull request is not in the list. Refresh the list and try again." } };
    }
    if (!forgeRef(pull)) return { pull: null, unavailable: { reason: "unsupported", message: "The repository's files could not be listed." } };
    return { pull, unavailable: null };
  };
  /** One listing per PR and head, kept while it holds (a failure is asked again next time). */
  const listingOf = (pull: InboxPull, sha: string): Promise<RepoFileListing | null> => {
    const id = `${pull.key}\u0000${sha}`;
    const hit = listings.get(id);
    if (hit) return hit;
    if (now() < (holdUntil.get(pull.host) ?? 0)) return Promise.resolve(null);
    const pending = fetchPRTree(forgeRuntime(pull), forgeRef(pull)!, sha)
      .then((tree): RepoFileListing | null =>
        tree
          ? { paths: [...tree.paths].sort(compareRepoPaths), revision: { kind: "commit", label: sha.slice(0, 7) }, live: false, ...(tree.truncated ? { truncated: true } : {}) }
          : null,
      )
      .catch(() => null);
    listings.set(id, pending);
    void pending.then((listing) => {
      if (!listing) listings.delete(id);
    });
    while (listings.size > REPO_LISTINGS_KEPT) listings.delete(listings.keys().next().value!);
    return pending;
  };

  /**
   * GitLab's own lists: its queries (`GITLAB_PULLS_QUERIES`) at once, merged. A query that fails is answered by its
   * last good answer when it has one: the read is then `stale` (that failure), as old as its oldest answer. One with
   * none, or a rate limit, fails the read, as the single query did.
   */
  const readGitlabOwn = async (host: string, cli: RefCli, state: HostState): Promise<{ parsed: ParsedPulls; at: number; stale: RefCommandResult | null } | { failed: RefCommandResult }> => {
    const results = await Promise.all(GITLAB_PULLS_QUERIES.map((query) => listCall(cli)(["api", "--hostname", host, "graphql", "-f", `query=${query}`])));
    const kept = (state.gitlabParts ??= []);
    const at = now();
    const failed = results.filter((result, i) => {
      if (result.exitCode !== 0 || !parseGitlabPulls(result.stdout, host)) return true;
      kept[i] = { stdout: result.stdout, at };
      return false;
    });
    const limited = failed.find((r) => refErrorOf(cli, { ...r, exitCode: r.exitCode || 1 }) === "rate_limited");
    if (limited) return { failed: limited };
    const stale = failed[0] ?? null;
    if (stale && GITLAB_PULLS_QUERIES.some((_, i) => !kept[i])) return { failed: stale };
    const parts = GITLAB_PULLS_QUERIES.map((_, i) => kept[i]!);
    const parsed = parseGitlabPulls(
      parts.map((p) => p.stdout),
      host,
      "own",
      parts.map((p) => p.at),
    );
    return parsed ? { parsed, at: Math.min(...parts.map((p) => p.at)), stale } : { failed: stale ?? { stdout: "", stderr: "", exitCode: 1 } };
  };

  /**
   * The person's own lists for one host, for Reviews (scoped to the projects' repositories, `state`) and the Pull
   * requests board (everywhere, `state.wide`) in one read: Reviews shows the board, so whichever asks first reads
   * both, and the other is answered by the same read (in flight, or cached). GitHub: one GraphQL call with both sets of
   * searches (`GITHUB_PULLS_BOTH_QUERY`), or one set when the repositories don't fit the scope (the searches are the
   * same then). GitLab: its own lists are never scoped, so one answer serves both.
   */
  const read = (host: string, cli: RefCli, state: HostState, repos: readonly string[], mine: MineOnlyReads = NO_MINE_ONLY): Promise<void> => {
    if (state.pending) return state.pending;
    // The last read's later pages still run: a new read now would be overwritten by them (an older answer landing on a
    // newer one), so one is queued to start when they are in (`again`), and the window is told to ask again meanwhile.
    // A caller that waits gets the queued read.
    if (state.more) {
      state.again = { cli, repos, mine };
      return state.more.then(() => state.pending ?? undefined);
    }
    const wide = state.wide;
    const reposKey = [...repos].map((r) => r.toLowerCase()).sort().join(" ") + mineOnlyKeyOf(mine);
    const started = performance.now();
    const job = (async () => {
      if (listHeld(host)) {
        fail(host, state.health, cli, { stdout: "", stderr: "held", exitCode: 1 }, "own", 0, "rate_limited");
        return;
      }
      if (cli !== "gh") {
        // GitLab's own lists are the user's, never limited to the projects: one answer serves both.
        const own = await readGitlabOwn(host, cli, state);
        if ("failed" in own) {
          fail(host, state.health, cli, own.failed, "own", performance.now() - started);
          return;
        }
        state.answer = { at: own.at, login: own.parsed.login, pulls: own.parsed.pulls, avatars: own.parsed.avatars, scoped: false, repos: reposKey, ...(own.parsed.capped ? { capped: own.parsed.capped } : {}) };
        wide.answer = { ...state.answer, repos: "" };
        // One list failed and its last good answer stands in: a failure in a row all the same.
        if (own.stale) fail(host, state.health, cli, own.stale, "own", performance.now() - started);
        else noteSuccess(state.health);
        keep(host, state);
        return;
      }
      await readGithubOwn(host, state, repos, reposKey, started, mine);
    })()
      .catch(() => fail(host, state.health, cli, null, "own", performance.now() - started))
      .finally(() => {
        state.pending = null;
        wide.pending = null;
      });
    state.pending = job;
    wide.pending = job;
    return job;
  };

  /**
   * Keep a host's answers past a restart. Others while it is still paging: the one kept before, else what it has so far
   * (an Others answer is never left off the file only because a read of it runs).
   */
  const keep = (host: string, state: HostState) => {
    // Code review turned off while this read ran: the file was cleared, and stays so.
    if (options.keepOn && !options.keepOn()) return;
    const current = state.others.answer;
    const others = current && !current.paging ? current : (saved.get(host, state.cli)?.others ?? current ?? undefined);
    saved.put(host, { cli: state.cli, ...(state.answer ? { own: state.answer } : {}), ...(state.wide.answer ? { wide: state.wide.answer } : {}), ...(others ? { others } : {}) });
  };

  /** A runner for list calls of `cli`; Others' calls also give up after `INBOX_PULLS_OTHERS_DEADLINE_MS` whatever the runner does. */
  const listCall = (cli: RefCli, guard = false) => (args: string[]): Promise<RefCommandResult> => {
    const call = listRun(cli, args);
    if (!guard) return call;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<RefCommandResult>((done) => {
      timer = setTimeout(() => done({ stdout: "", stderr: `${cli}: timed out`, exitCode: 1, timedOut: true }), INBOX_PULLS_OTHERS_DEADLINE_MS);
    });
    return Promise.race([call, late]).finally(() => clearTimeout(timer));
  };

  /**
   * Read the details of the open rows these searches hold and lay them on (a row whose details fail keeps its last,
   * else its earlier answer's row's: `carryDetails`). Details not read write one line to the log. A row of a hidden
   * repository gets none read; its repository goes in `skipped`.
   */
  const layDetails = async (host: string, cli: RefCli, pages: GithubPager, list: "own" | "others", health: ReadHealth, from?: readonly number[], skipped?: Set<string>): Promise<void> => {
    const rows = pages.searches.flatMap((s, i) => s.nodes.slice(from?.[i] ?? 0));
    const hiddenRepo = (n: Record<string, unknown>) => {
      const repo = inboxPullRepoKey(host, str(obj(n.repository).nameWithOwner));
      if (!options.repoHidden?.(repo)) return false;
      skipped?.add(repo);
      return true;
    };
    const wanted = rows.filter((n) => n.state === "OPEN" && nodeIdOf(n) && !hiddenRepo(n));
    const t = performance.now();
    const { details, rate, failed, missing } = wanted.length > 0 ? await readGithubDetails(listCall(cli), host, wanted.map((n) => nodeIdOf(n)!)) : { details: new Map(), rate: null, failed: null, missing: 0 };
    for (const node of rows) detailsKeep.lay(node, details.get(nodeIdOf(node) ?? ""));
    if (rate) spent(host, { login: null, pulls: [], avatars: {}, rate: { remaining: Number(rate.remaining), reset_at: String(rate.resetAt ?? "") } });
    if (failed || missing > 0) log(healthLogLine({ list, host, kind: failed ? failureKind(failed, "unavailable") : "not_answered", ms: performance.now() - t, health, details: { missing, of: wanted.length } }));
  };

  /**
   * GitHub's own lists: every search's first page (one call for the first group and the everywhere searches, as one
   * query always was; one more per further group), their details, and the answer; the later pages and theirs after it
   * is on screen (`state.more`), rows an earlier answer had past the first page kept until then.
   */
  const readGithubOwn = async (host: string, state: HostState, repos: readonly string[], reposKey: string, started: number, mine: MineOnlyReads): Promise<void> => {
    const wide = state.wide;
    const groups = githubPullSearches(now(), repos);
    const scoped = repos.length > 0;
    const every = scoped ? githubPullSearches(now(), [])[0]! : null;
    const ceiling = (kind: string) => (kind === "merged" ? INBOX_PULLS_MERGED_CEILING : INBOX_PULLS_OWN_CEILING);
    const searchesOf = (set: GithubPersonalSearches, alias: (kind: string) => string): PagedSearch[] => OWN_KINDS.map((kind) => ({ alias: alias(kind), query: set[kind], ceiling: ceiling(kind) }));
    const reviewed = githubReviewedSearches(mine.repos).map((query, i): PagedSearch => ({ alias: i === 0 ? "reviewed" : `reviewed${i}`, query, ceiling: INBOX_PULLS_OWN_CEILING }));
    const searches = [...searchesOf(groups[0]!, (k) => k), ...(every ? searchesOf(every, everyAlias) : []), ...groups.slice(1).flatMap((g, i) => searchesOf(g, (k) => `${k}${i + 1}`)), ...reviewed];
    const pages = githubPager({ call: listCall("gh"), host, name: "InboxPulls", searches, perCall: OWN_SEARCHES_PER_CALL });
    // Whether the answer on screen has earlier rows to stand in for the later pages (`moreTail`).
    const hadAnswer = !!state.answer && !!wide.answer;
    const first = await pages.first();
    // Every search failed, a call had no answer at all (a timeout), or GitHub asked to slow down: the read failed. Only
    // a search GitHub refuses by name (a repository renamed, deleted or out of reach) fails alone: the others' rows are
    // read, its repositories keep their last rows.
    const firstFailed = firstPagesFailed(first);
    if (firstFailed) {
      fail(host, state.health, "gh", firstFailed.result, "own", performance.now() - started);
      return;
    }
    const unanswered = pages.searches.filter((s) => s.failed);
    if (first.failed) log(healthLogLine({ list: "own", host, kind: failureKind(first.failed, "unavailable"), ms: performance.now() - started, health: state.health, groups: unanswered.length }));
    const lostOf = (pick: (s: SearchPages) => boolean) => new Set(unanswered.filter(pick).flatMap(searchRepos));
    // The PRs the person chose in a repository read through their own lists only: no search reads them, so they are
    // read by number and laid in beside the searches, as one more answered search (`kept`). That read failing keeps
    // their last rows, as a failed search keeps its repositories' (`keptLost`).
    let keptLost: ReadonlySet<string> = new Set();
    if (mine.kept.length > 0) {
      const kept = await readGithubPullsByNumber(listCall("gh"), host, mine.kept);
      pages.searches.push({ alias: "kept", query: "", ceiling: kept.nodes.length, issueCount: kept.nodes.length, nodes: kept.nodes, hasNext: false, cursor: null, paged: true, failed: kept.failed !== null });
      if (kept.failed) keptLost = new Set(mine.kept.map(({ repo, number }) => `${host}/${repo}#${number}`.toLowerCase()));
    }
    const undetailed = new Set<string>();
    await layDetails(host, "gh", pages, "own", state.health, undefined, undetailed);
    const isEvery = (alias: string) => alias.startsWith("every");
    const kindOf = (alias: string) => (alias.startsWith("reviewed") ? "reviewed" : alias === "kept" ? "kept" : (OWN_KINDS.find((k) => alias.replace(/\d+$/, "").toLowerCase().endsWith(k)) ?? "merged"));
    /** The searches as one answer, each kind's groups together, for the parser: its rows, flags and counts as ever. */
    const answerOf = () => {
      const data: Record<string, unknown> = { viewer: { login: pages.viewer() }, ...(pages.rate() ? { rateLimit: pages.rate() } : {}) };
      for (const s of pages.searches) {
        const alias = isEvery(s.alias) ? everyAlias(kindOf(s.alias)) : kindOf(s.alias);
        const was = (data[alias] ?? { issueCount: 0, nodes: [] }) as { issueCount: number; nodes: unknown[] };
        data[alias] = { issueCount: was.issueCount + (s.issueCount ?? s.nodes.length), nodes: [...was.nodes, ...s.nodes] };
      }
      return JSON.stringify({ data });
    };
    const publish = (done: boolean) => {
      const text = answerOf();
      const parsed = parseGithubPulls(text, host);
      const parsedWide = every ? parseGithubPulls(text, host, "every") : parsed;
      if (!parsed || !parsedWide) return false;
      spent(host, parsed);
      const at = now();
      const open = (s: (typeof pages.searches)[number]) => kindOf(s.alias) !== "merged";
      const cutOf = (mine: (s: (typeof pages.searches)[number]) => boolean) => (done ? pages.searches.find((s) => mine(s) && open(s) && pages.cut(s)) : undefined);
      // Rows not reached yet: past the pages read of a search still being paged, or of one whose later page failed.
      const tailOf = (mine: (s: (typeof pages.searches)[number]) => boolean) =>
        pages.searches.filter((s) => mine(s) && s.hasNext && (done ? s.failed : !s.failed)).reduce((max, s) => (String(s.nodes.at(-1)?.updatedAt ?? "") > max ? String(s.nodes.at(-1)?.updatedAt ?? "") : max), "");
      const ownCut = cutOf((s) => !isEvery(s.alias));
      const wideCut = every ? cutOf((s) => isEvery(s.alias)) : ownCut;
      // The scoped list takes the everywhere rows too: a project past the groups' limit still has the person's PRs.
      const unknown = detailsUnknown(host, pages.searches.flatMap((s) => s.nodes));
      const scopedRows = carryDetails(every ? [...parsed.pulls, ...parsedWide.pulls.filter((p) => !parsed.pulls.some((q) => q.key === p.key))] : parsed.pulls, unknown, state.answer?.pulls);
      const wideFresh = carryDetails(parsedWide.pulls, unknown, wide.answer?.pulls);
      const wideOf = (s: SearchPages) => (every ? isEvery(s.alias) : true);
      const ownKept = keptForFailed(state.answer, scopedRows, lostOf(() => true), at, keptLost);
      const wideKept = keptForFailed(wide.answer, wideFresh, lostOf(wideOf), at, keptLost);
      const ownRows = oncePerKey([...scopedRows, ...notReachedYet(state.answer?.pulls, scopedRows, tailOf(() => true)), ...ownKept.rows]);
      const wideRows = oncePerKey([...wideFresh, ...notReachedYet(wide.answer?.pulls, wideFresh, tailOf(wideOf)), ...wideKept.rows]);
      // A search GitHub refused: its rows are the last read, and the list says not every PR was read.
      const refusedOf = (mine: (s: SearchPages) => boolean, kept: Record<string, number>) => ({ ...refusedUrl(host, pages.searches.filter(mine)), ...(Object.keys(kept).length > 0 ? { carried: kept } : {}) });
      const skipped = undetailed.size > 0 ? { undetailed: [...undetailed] } : {};
      state.answer = { at, login: parsed.login, pulls: ownRows, avatars: { ...parsedWide.avatars, ...parsed.avatars }, scoped, repos: reposKey, ...(ownCut && parsed.capped ? { capped: parsed.capped, cut_url: searchPageUrl(host, "gh", ownCut.query) } : {}), ...refusedOf(() => true, ownKept.carried), ...skipped };
      wide.answer = { at, login: parsedWide.login, pulls: wideRows, avatars: parsedWide.avatars, scoped: false, repos: "", ...(wideCut && parsedWide.capped ? { capped: parsedWide.capped, cut_url: searchPageUrl(host, "gh", wideCut.query) } : {}), ...refusedOf(wideOf, wideKept.carried), ...skipped };
      noteSuccess(state.health);
      if (done) keep(host, state);
      return true;
    };
    const more = pages.searches.some((s) => s.hasNext);
    if (!publish(!more)) {
      fail(host, state.health, "gh", { stdout: "", stderr: "", exitCode: 0 }, "own", performance.now() - started);
      return;
    }
    if (!more) return;
    const firstRead = pages.searches.map((s) => s.nodes.length);
    // With earlier rows standing in for the later pages, the window need not ask again every 2 s until they land: the
    // next list (on focus, on its tick) brings them.
    state.moreTail = !hadAnswer;
    const background = (async () => {
      const t = performance.now();
      const rest = await pages.more(Number.POSITIVE_INFINITY);
      await layDetails(host, "gh", pages, "own", state.health, firstRead, undetailed);
      publish(true);
      if (rest.failed) log(healthLogLine({ list: "own", host, kind: failureKind(rest.failed, "unavailable"), ms: performance.now() - t, health: state.health, partial: true }));
    })()
      .catch(() => {})
      .finally(() => {
        if (state.more !== background) return;
        state.more = null;
        // A read asked while these pages ran (a refresh, a merge on the board): it starts now, on what GitHub says now.
        const again = state.again;
        state.again = undefined;
        if (again) void read(host, again.cli, state, again.repos, again.mine);
      });
    state.more = background;
  };

  /** A list read (own or Others) is held: the forge asked to slow down, or GitHub's GraphQL budget is nearly spent. */
  const heldUntil = (host: string): number => Math.max(holdUntil.get(host) ?? 0, budgetHold.get(host) ?? 0);
  const listHeld = (host: string): boolean => now() < heldUntil(host);

  /**
   * A failed list read: a rate-limit answer holds the host (diffs too); anything else is "unavailable". One more
   * failure in a row (its backoff grows), and one line in the Inbox's own log: the list, the host, what went wrong and
   * how long the read took, never anything it answered. `held`: the host was held, so nothing ran.
   */
  const fail = (host: string, health: ReadHealth, cli: RefCli, result: RefCommandResult | null, list: "own" | "others", ms: number, held?: "rate_limited") => {
    const error = held ?? (result && refErrorOf(cli, { ...result, exitCode: result.exitCode || 1 }) === "rate_limited" ? "rate_limited" : "unavailable");
    if (error === "rate_limited" && !held) holdUntil.set(host, now() + REF_RATE_LIMIT_MS);
    noteFailure(health, now(), error);
    log(healthLogLine({ list, host, kind: held ? "held" : failureKind(result, error), ms, health }));
  };

  /** GitHub's GraphQL budget nearly spent: no list read of this host until it fills again (diffs are REST: not held). */
  const spent = (host: string, parsed: ParsedPulls) => {
    if (!parsed.rate || parsed.rate.remaining >= INBOX_PULLS_RATE_FLOOR) return;
    const reset = Date.parse(parsed.rate.reset_at);
    if (Number.isFinite(reset) && reset > now()) budgetHold.set(host, reset);
  };

  /**
   * Others for one host: every open PR of its repositories, the most active first, at most
   * `INBOX_PULLS_OTHERS_CALLS_MAX` searches (GitHub, one request) or queries (GitLab, one after the other), all within
   * `INBOX_PULLS_OTHERS_DEADLINE_MS`. Apart from the person's own lists: a failure here keeps the last Others answer
   * and never touches them.
   */
  const readOthers = (host: string, state: HostState, repos: readonly string[]): Promise<void> => {
    const others = state.others;
    if (others.pending) return others.pending;
    const reposKey = [...repos].map((r) => r.toLowerCase()).sort().join(" ");
    if (repos.length === 0) {
      // No repositories (the board's host with no project): nothing to read, answered now, so no answer says a read runs.
      others.answer = { at: now(), pulls: [], avatars: {}, total: 0, repos: reposKey, covered: [] };
      noteSuccess(others.health);
      return Promise.resolve();
    }
    const started = performance.now();
    let firstDone: () => void = () => {};
    others.first = new Promise<void>((done) => (firstDone = done));
    const job = (async () => {
      const cli = state.cli;
      if (listHeld(host)) {
        fail(host, others.health, cli, { stdout: "", stderr: "held", exitCode: 1 }, "others", 0, "rate_limited");
        return;
      }
      const ordered = byActivity(repos, [...(state.answer?.pulls ?? []), ...(others.answer?.pulls ?? [])]);
      if (cli === "gh") return await readGithubOthers(host, state, repos, ordered, reposKey, started, firstDone);
      const plan = gitlabOthersQueries(ordered);
      if (plan.queries.length === 0) {
        others.answer = { at: now(), pulls: [], avatars: {}, total: 0, repos: reposKey, covered: [] };
        noteSuccess(others.health);
        return;
      }
      // GitLab: its few queries in turn, each under the list deadline; any failure fails the read (its last answer stays).
      const outputs: string[] = [];
      for (const query of plan.queries) {
        const result = await listCall(cli, true)(["api", "--hostname", host, "graphql", "-f", `query=${query}`]);
        if (result.exitCode !== 0) {
          fail(host, others.health, cli, result, "others", performance.now() - started);
          return;
        }
        outputs.push(result.stdout);
      }
      const parsed = parseGitlabPulls(outputs, host, "others");
      if (!parsed) {
        fail(host, others.health, cli, { stdout: "", stderr: "", exitCode: 0 }, "others", performance.now() - started);
        return;
      }
      const all = plan.covered.length >= new Set(repos.map((r) => r.toLowerCase())).size;
      const cut = new Set(parsed.cut ?? []);
      const whole = plan.covered.filter((_, i) => !cut.has(i)).map((r) => r.toLowerCase());
      others.answer = { at: now(), pulls: parsed.pulls, avatars: parsed.avatars, total: all ? (parsed.open_total ?? 0) : null, repos: reposKey, covered: whole };
      noteSuccess(others.health);
      keep(host, state);
    })()
      .catch(() => fail(host, others.health, state.cli, null, "others", performance.now() - started))
      .finally(() => {
        firstDone();
        others.pending = null;
        others.first = null;
      });
    others.pending = job;
    return job;
  };

  /**
   * GitHub's Others: each repository group's first page (two groups to a call), and the answer at once, rows an
   * earlier answer had past those pages kept; then their details; then the later pages, newest first, up to
   * `INBOX_PULLS_OTHERS_CEILING` PRs, and theirs. A first page that fails fails the read (the last answer stays); a
   * later one ends the paging and keeps what came before it.
   */
  const readGithubOthers = async (host: string, state: HostState, repos: readonly string[], ordered: readonly string[], reposKey: string, started: number, firstDone: () => void): Promise<void> => {
    const others = state.others;
    const plan = githubOthersSearches(ordered);
    if (plan.searches.length === 0) {
      others.answer = { at: now(), pulls: [], avatars: {}, total: 0, repos: reposKey, covered: [] };
      noteSuccess(others.health);
      return;
    }
    const groups = plan.searches.map((q) => q.split(" ").filter((t) => t.startsWith("repo:")).map((t) => t.slice(5).toLowerCase()));
    const pages = githubPager({ call: listCall("gh", true), host, name: "InboxPullsOthers", searches: plan.searches.map((query, i) => ({ alias: `others${i}`, query, ceiling: INBOX_PULLS_OTHERS_CEILING })), perCall: 2 });
    const first = await pages.first();
    // As the person's own lists: only a search GitHub refuses by name fails alone (its repositories keep their last
    // rows and leave `covered`); every search failing, a call with no answer, or a rate limit fails the read.
    const firstFailed = firstPagesFailed(first);
    if (firstFailed) {
      fail(host, others.health, "gh", firstFailed.result, "others", performance.now() - started);
      return;
    }
    const lost = new Set(pages.searches.filter((s) => s.failed).flatMap(searchRepos));
    if (first.failed) log(healthLogLine({ list: "others", host, kind: failureKind(first.failed, "unavailable"), ms: performance.now() - started, health: others.health, groups: pages.searches.filter((s) => s.failed).length }));
    const all = plan.covered.length >= new Set(repos.map((r) => r.toLowerCase())).size;
    const before = others.answer?.repos === reposKey ? others.answer : null;
    const publish = (done: boolean) => {
      const data: Record<string, unknown> = { viewer: { login: pages.viewer() }, ...(pages.rate() ? { rateLimit: pages.rate() } : {}) };
      for (const s of pages.searches) data[s.alias] = { issueCount: s.issueCount ?? s.nodes.length, nodes: s.nodes };
      const parsed = parseGithubPulls(JSON.stringify({ data }), host, "others");
      if (!parsed) return false;
      spent(host, parsed);
      // Rows not reached yet: past the pages read of a search still being paged, or of one whose later page failed.
      const tail = pages.searches.filter((s) => s.hasNext && (done ? s.failed : !s.failed)).reduce((max, s) => (String(s.nodes.at(-1)?.updatedAt ?? "") > max ? String(s.nodes.at(-1)?.updatedAt ?? "") : max), "");
      const cut = pages.searches.map((s) => pages.cut(s));
      const whole = groups.flatMap((group, i) => (cut[i] || pages.searches[i]!.failed || pages.searches[i]!.hasNext ? [] : group));
      const cutSearch = pages.searches.find((_, i) => cut[i]);
      const rows = carryDetails(parsed.pulls, detailsUnknown(host, pages.searches.flatMap((s) => s.nodes)), before?.pulls);
      const at = now();
      const kept = keptForFailed(before, rows, lost, at);
      others.answer = {
        at,
        pulls: oncePerKey([...rows, ...notReachedYet(before?.pulls, rows, tail), ...kept.rows]),
        ...refusedUrl(host, pages.searches),
        ...(Object.keys(kept.carried).length > 0 ? { carried: kept.carried } : {}),
        avatars: { ...(done ? {} : (before?.avatars ?? {})), ...parsed.avatars },
        total: all ? (parsed.open_total ?? 0) : null,
        repos: reposKey,
        // An answer kept from before a restart covers nothing (as `othersCovered`), also while this read pages.
        covered: done ? whole : before && !before.restored ? before.covered : [],
        ...(done && cutSearch ? { cut_url: searchPageUrl(host, "gh", cutSearch.query) } : {}),
        ...(done ? {} : { paging: true as const }),
      };
      noteSuccess(others.health);
      if (done) keep(host, state);
      return true;
    };
    const more = pages.searches.some((s) => s.hasNext);
    const hasIds = pages.searches.some((s) => s.nodes.some((n) => nodeIdOf(n)));
    // Until their own details are read, the rows take the ones last read (a row never loses its checks between reads).
    for (const s of pages.searches) for (const node of s.nodes) detailsKeep.lay(node, undefined);
    if (!publish(!more && !hasIds)) {
      fail(host, others.health, "gh", { stdout: "", stderr: "", exitCode: 0 }, "others", performance.now() - started);
      return;
    }
    firstDone();
    if (!more && !hasIds) return;
    await layDetails(host, "gh", pages, "others", others.health);
    // The first pages' details on screen now, not only once every later page is read.
    if (more) publish(false);
    const read = pages.searches.map((s) => s.nodes.length);
    const t = performance.now();
    const rest = more ? await pages.more(INBOX_PULLS_OTHERS_CEILING) : { failed: null };
    if (more) await layDetails(host, "gh", pages, "others", others.health, read);
    publish(true);
    if (rest.failed) log(healthLogLine({ list: "others", host, kind: failureKind(rest.failed, "unavailable"), ms: performance.now() - t, health: others.health, partial: true }));
  };

  /** The person's own lists need a read: none yet, a failure to try again, or an answer this old; the backoff allows it. */
  const due = (answer: { at: number; restored?: true } | null, health: ReadHealth, refresh: boolean): boolean => {
    const needs = !answer || !!answer.restored || health.failures > 0 || now() - answer.at >= (refresh ? INBOX_PULLS_REFRESH_MS : INBOX_PULLS_FRESH_MS);
    return needs && backoffAllows(health, now(), refresh);
  };

  /** Others is read every `INBOX_PULLS_OTHERS_FRESH_MS` at most, or as the list is while the Others view is open (`eager`). */
  const othersDue = (others: OthersState, reposKey: string, refresh: boolean, eager: boolean): boolean => {
    const answer = others.answer;
    const age = answer ? now() - answer.at : 0;
    const needs = !answer || !!answer.restored || answer.repos !== reposKey || others.health.failures > 0 || (eager ? age >= (refresh ? INBOX_PULLS_REFRESH_MS : INBOX_PULLS_FRESH_MS) : age >= INBOX_PULLS_OTHERS_FRESH_MS);
    return needs && backoffAllows(others.health, now(), refresh);
  };

  return {
    async list(repos, { refresh = false, others: eager = false, everywhere = false, wait = false, hosts: alsoHosts = [] } = {}) {
      const wanted = new Set(repos.map((r) => inboxPullRepoKey(r.host, r.repo)));
      const othersWanted = new Set(repos.filter((r) => !r.mine_only).map((r) => inboxPullRepoKey(r.host, r.repo)));
      const byHost = new Map<string, InboxPullRepo[]>();
      for (const repo of repos) {
        const host = repo.host.toLowerCase();
        byHost.set(host, [...(byHost.get(host) ?? []), repo]);
      }
      for (const host of alsoHosts) if (!byHost.has(host.toLowerCase())) byHost.set(host.toLowerCase(), []);
      const asked: { host: string; state: HostState; own: OwnState; reposKey: string; othersKey: string }[] = [];
      const unsigned: string[] = [];
      const cliStates: Partial<Record<RefCli, InboxPullCliState>> = {};
      if (everywhere) {
        // Any host a CLI here is signed in to, not only the projects' (the projects' hosts no CLI is signed in to stay
        // "unsigned", as always).
        for (const cli of ["gh", "glab"] as const) {
          for (const host of await signedIn(cli)) if (!byHost.has(host)) byHost.set(host, []);
        }
      }
      // Bitbucket Cloud has no CLI: its own reader, through the API token (inbox-pulls-bitbucket.ts).
      const bitbucketRepos = byHost.get(BITBUCKET_HOST);
      byHost.delete(BITBUCKET_HOST);
      const bitbucketRead = bitbucketRepos ? bitbucket.list(bitbucketRepos.map((r) => r.repo), { refresh, freshMs: INBOX_PULLS_FRESH_MS, refreshMs: INBOX_PULLS_REFRESH_MS }) : null;
      await Promise.all(
        [...byHost.keys()].map(async (host) => {
          const cli = await cliFor(host, cliStates);
          if (!cli) {
            unsigned.push(host);
            // Signed out for certain: its lists kept past a restart leave the disk (never shown while it is signed out).
            // A check that failed (offline right after a restart: `gh` cannot check the token) keeps them, so they are
            // shown at once when the network is back.
            if (signedOutForCertain(host)) saved.drop(host);
            return;
          }
          let state = hosts.get(host);
          if (!state || state.cli !== cli) {
            // A restart: the answers kept from before are shown (with their time) while the first read runs.
            const kept = saved.get(host, cli);
            const restored = <T extends object>(answer: object | undefined): T | null => (answer ? ({ ...answer, restored: true } as T) : null);
            state = {
              cli,
              answer: restored<HostAnswer>(kept?.own),
              health: freshHealth(),
              pending: null,
              more: null,
              others: { answer: restored<OthersAnswer>(kept?.others), health: freshHealth(), pending: null, first: null },
              wide: { answer: restored<HostAnswer>(kept?.wide), pending: null },
            };
            hosts.set(host, state);
          }
          const repoNames = byHost.get(host)!.map((r) => r.repo);
          const mineNames = byHost.get(host)!.filter((r) => r.mine_only).map((r) => r.repo);
          const mineSet = new Set(mineNames.map((r) => r.toLowerCase()));
          const kept = mineSet.size === 0 ? [] : [...(options.kept?.() ?? [])].flatMap((key) => {
            const ref = inboxPullRefOfKey(key);
            return ref && ref.platform === "github" && ref.host === host && mineSet.has(ref.repo.toLowerCase()) ? [{ repo: ref.repo, number: ref.number }] : [];
          });
          const mine: MineOnlyReads = { repos: mineNames, kept };
          // The searches are scoped to the projects' repositories (and what is read of the mine-only ones): a new set
          // of them reads again.
          const reposKey = [...repoNames].map((r) => r.toLowerCase()).sort().join(" ") + mineOnlyKeyOf(mine);
          const othersNames = byHost.get(host)!.filter((r) => !r.mine_only).map((r) => r.repo);
          const othersKey = othersNames.map((r) => r.toLowerCase()).sort().join(" ");
          const own: OwnState = everywhere ? state.wide : state;
          // One read serves both lists (`read`). A read in its backoff is not tried (the last answer stands). An answer to
          // show (this Inbox's, or one kept from before a restart) is served at once and the read lands on a later list
          // (`others_pending` meanwhile): a slow or unreachable forge never holds the page. Only a list with nothing
          // to show waits for its read.
          // An answer that read no details of a repository hidden then, shown again now, is read again too.
          const shownAgain = (answer: HostAnswer | null) => !!answer?.undetailed?.some((repo) => !options.repoHidden?.(repo));
          // What is read of the mine-only repositories changed (a fork found, a docketing): the board reads again too.
          const mineChanged = !!state.answer && mineOnlyPartOf(state.answer.repos) !== mineOnlyKeyOf(mine);
          const ownDue = everywhere
            ? due(own.answer, state.health, refresh) || ((shownAgain(own.answer) || mineChanged) && backoffAllows(state.health, now(), false))
            : due(state.answer, state.health, refresh) || (!!state.answer && (state.answer.repos !== reposKey || shownAgain(state.answer)) && backoffAllows(state.health, now(), false));
          if (ownDue) {
            const job = read(host, cli, state, repoNames, mine);
            // A change of what is read of the mine-only repositories is waited for: the answer before it lacks the
            // person's reviews there, which Others no longer brings.
            if (!own.answer || wait || mineChanged) await job;
          }
          // Others after the person's own lists (its order follows their activity), on its own path and clock, and never
          // waited for: this answer carries its last answer (and `others_pending`); a new one lands on the next list.
          if (othersDue(state.others, othersKey, refresh, eager)) void readOthers(host, state, othersNames);
          asked.push({ host, state, own, reposKey, othersKey });
        }),
      );
      asked.sort((a, b) => a.host.localeCompare(b.host));
      const bitbucketAnswer = await bitbucketRead;
      if (bitbucketRepos && !bitbucketAnswer) unsigned.push(BITBUCKET_HOST);
      const listed: InboxPull[] = [];
      for (const { state, own } of asked) listed.push(...mergeListedPulls(own.answer?.pulls ?? [], state.others.answer?.pulls ?? [], wanted, everywhere, othersWanted));
      // The person's own PRs outside the projects' repositories only on the everywhere board, as GitHub's (mergeListedPulls).
      if (bitbucketAnswer) listed.push(...bitbucketAnswer.pulls, ...(everywhere ? bitbucketAnswer.elsewhere : []));
      const pulls = withMergedHere(listed);
      // What this read no longer names stays readable for a page still open on it (inbox-pull-departed.ts).
      // A host not asked this time (its sign-in check failed) drops none of them: only their age does.
      if (everywhere) {
        const before = knownWide;
        knownWide = new Map(pulls.map((p) => [p.key, p]));
        departedWide.note(before, knownWide);
        lastWideRepos = new Set(pulls.map((p) => inboxPullRepoKey(p.host, p.repo)));
      } else {
        const before = known;
        known = new Map(pulls.map((p) => [p.key, p]));
        departed.note(before, known);
        lastRepos = wanted;
        reposRead = true;
      }
      // The last patch of each PR no list names now is kept past a restart (written only when that set changed).
      lastDiffs.save((key) => !findKnown(key));
      // Only the people this list names (a PR's author, its reviewers, who approved it): the window may ask for their
      // pictures, no one else's.
      const nextAvatars = new Map<string, Record<string, string>>();
      for (const { host, state, own } of asked) {
        const urls: Record<string, string> = {};
        for (const pull of pulls) {
          if (pull.host.toLowerCase() !== host) continue;
          for (const who of [pull.author, ...pull.reviewers, pull.approved_by]) {
            if (!who || urls[who]) continue;
            const url = own.answer?.avatars[who] ?? state.others.answer?.avatars[who];
            if (url) urls[who] = url;
          }
        }
        // Both pages read in turn (the sidebar's count, the Pull requests page): an everywhere list keeps the other's.
        nextAvatars.set(host, everywhere ? { ...(avatars.get(host) ?? {}), ...urls } : urls);
      }
      if (bitbucketAnswer) nextAvatars.set(BITBUCKET_HOST, everywhere ? { ...(avatars.get(BITBUCKET_HOST) ?? {}), ...bitbucketAnswer.avatars } : bitbucketAnswer.avatars);
      avatars = nextAvatars;
      /**
       * What the list shows of a host whose reads left PRs out: its open PRs in this list (`shown`), and how many there
       * are (`total`): Others' count when it searched every repository, or the person's own searches' count when they
       * were limited to the projects' repositories (the larger); null when that is not known (Others searched only
       * the most active repositories, or the own searches were not limited and Others has no answer). `of: "others"`:
       * only Others left PRs out (the person's own lists are whole). An Others answer read for another set of
       * repositories counts nothing: no count from the old set until Others answers for this one.
       */
      // An Others answer still being paged counts nothing yet: its first pages are not the whole.
      const cappedOfHost = (host: string, state: HostState, own: OwnState, othersKey: string): InboxPullHost["capped"] | undefined => {
        const { answer } = own;
        const others = state.others.answer?.repos === othersKey && !state.others.answer.paging ? state.others.answer : null;
        const shown = pulls.filter((p) => p.host.toLowerCase() === host && (p.state === "open" || p.state === "draft")).length;
        // GitHub refused a search by name (a renamed or deleted repository): its rows are the last read, kept a while, so
        // the list says not every PR was read (`partly`: of the person's own lists too, not only Others).
        if (answer?.refused_url) return { shown, total: null, partly: true, url: answer.refused_url };
        // Others' only once its paging has ended (as its counts: no "Not every" line while it is still being read).
        if (others?.refused_url) return { shown, total: null, of: "others", url: others.refused_url };
        if (!answer && !others) return undefined;
        const ownCut = !!answer?.capped && answer.capped.total > answer.capped.shown;
        // The search that stopped at its ceiling, on the forge: the notice's link (the window's own default without one).
        const ownUrl = answer?.cut_url ? { url: answer.cut_url } : {};
        const othersUrl = others?.cut_url ? { url: others.cut_url } : {};
        // The person's own searches cut and not limited to the projects (and no whole Others count): the cut is theirs.
        if (ownCut && !answer!.scoped && (!others || others.total === null)) return { shown, total: null, ...ownUrl };
        const ownTotal = ownCut && answer!.scoped ? shown + (answer!.capped!.total - answer!.capped!.shown) : shown;
        if (others && others.total === null) return ownTotal > shown ? { shown, total: ownTotal, ...ownUrl } : { shown, total: null, of: "others", ...othersUrl };
        const othersTotal = others?.total ?? 0;
        if (ownTotal >= othersTotal) return ownTotal > shown ? { shown, total: ownTotal, ...ownUrl } : undefined;
        return othersTotal > shown ? { shown, total: othersTotal, of: "others", ...othersUrl } : undefined;
      };
      const times = asked.map((a) => a.own.answer?.at).filter((t): t is number => typeof t === "number");
      const result = {
        fetched_at: times.length > 0 ? new Date(Math.min(...times)).toISOString() : null,
        hosts: asked.map(({ host, state, own, reposKey, othersKey }): InboxPullHost => {
          const capped = cappedOfHost(host, state, own, othersKey);
          const others = state.others;
          // Said only when sustained, or when there is nothing at all to show (inbox-pulls-health.ts): a recent good
          // answer is shown with no word of a failure since. An answer of another set of repositories (a new project's
          // PRs are not in it), or one kept from before a restart and no longer recent, is told at the first failure.
          const ownError = reportedError(state.health, reportedAnswerAt(own.answer, everywhere ? "" : reposKey, now()), now());
          const othersError = reportedError(others.health, reportedAnswerAt(others.answer, othersKey, now()), now());
          return {
            cli: state.cli,
            host,
            login: own.answer?.login ?? null,
            // A host that failed still shows its last answer, when there is one: the window says so.
            ...(ownError ? { error: ownError, ...(own.answer ? { last_read: new Date(own.answer.at).toISOString() } : {}) } : {}),
            // Others failed on its own: the person's own lists stand; the window says Others is the last read, or missing.
            ...(othersError ? { others_error: othersError, ...(others.answer ? { others_last_read: new Date(others.answer.at).toISOString() } : {}) } : {}),
            // A read runs in the background whose answer the window waits for (Others; the person's own lists, served
            // from their last answer meanwhile; their later pages when no earlier rows stand in, or when a read waits to
            // start after them): it asks again shortly.
            ...(others.pending || state.pending || (state.more && (state.moreTail || state.again)) ? { others_pending: true as const } : {}),
            ...(capped ? { capped } : {}),
          };
        }).concat(bitbucketAnswer ? [bitbucketAnswer.host] : []),
        pulls,
        clis: { ...cliStates },
        unsigned: unsigned.sort(),
      };
      // Covered: read whole by this Inbox. An answer kept from before a restart misses what opened since, and the
      // risk pick's watermark (inbox-pull-risk-auto.ts) would take those PRs for new ones and start agents unasked.
      const coveredNow = (answer: OthersAnswer | null) => (answer && !answer.restored ? answer.covered : []);
      // A repository read through the person's own lists only is covered by their own answer, read whole by this Inbox
      // for its present set (no later pages still to come, none cut, refused or carried): the automatic agents consider
      // exactly the PRs listed for the person there (inbox-pull-upstream.ts), as they did when Others read it.
      const mineCovered = (host: string, state: HostState, reposKey: string) => {
        const answer = state.answer;
        if (!answer || answer.restored || answer.repos !== reposKey || state.more || answer.capped || answer.refused_url || answer.carried) return [];
        return byHost.get(host)!.filter((r) => r.mine_only).map((r) => inboxPullRepoKey(host, r.repo));
      };
      coveredOf.set(result, asked.flatMap(({ host, state, reposKey }) => [...coveredNow(state.others.answer).filter((repo) => othersWanted.has(inboxPullRepoKey(host, repo))).map((repo) => inboxPullRepoKey(host, repo)), ...mineCovered(host, state, reposKey)]));
      return result;
    },
    othersCovered(listed) {
      return coveredOf.get(listed) ?? [];
    },
    find(key) {
      return findKnown(key) ?? null;
    },
    stack(key) {
      const pull = findKnown(key);
      return (pull && stackOf(pull)) ?? null;
    },
    markMerged(key) {
      const at = now();
      mergedHere.set(key, at);
      noteState(key, "merged", new Date(at).toISOString());
      for (const map of [known, knownWide]) {
        const pull = map.get(key);
        if (pull) map.set(key, asMerged(pull, at));
      }
    },
    markClosed(key) {
      const was = findKnown(key)?.state;
      if (was !== "open" && was !== "draft") return;
      closedHere.set(key, { at: now(), was });
      noteState(key, "closed", null);
      for (const map of [known, knownWide]) {
        const pull = map.get(key);
        if (pull) map.set(key, { ...pull, state: "closed" });
      }
    },
    markReopened(key) {
      const closed = closedHere.get(key);
      closedHere.delete(key);
      noteState(key, closed?.was === "draft" ? "draft" : "open", null);
      for (const map of [known, knownWide]) {
        const pull = map.get(key);
        if (pull && pull.state === "closed") map.set(key, { ...pull, state: closed?.was ?? "open" });
      }
    },
    signedInTo: async (cli, host) => (await signedIn(cli)).has(host),
    async othersSettled() {
      // The own lists' first pages (served from the last answer while they run) and Others' first pages: their rows are
      // what a route waiting on a key needs; later pages and details may run on.
      await Promise.all([...hosts.values()].flatMap((state) => [state.pending, state.others.first ?? state.others.pending]));
    },
    forgetSaved() {
      saved.clear();
    },
    avatarUrls(host) {
      const named: Record<string, string> = {};
      const asked = host.toLowerCase();
      for (const [key, entry] of detailReads) {
        const pull = findKnown(key);
        if (!pull || now() - entry.at > INBOX_PULL_DETAILS_KEEP_MS) {
          detailReads.delete(key);
          continue;
        }
        if (pull.host.toLowerCase() === asked && entry.avatars) Object.assign(named, entry.avatars);
      }
      return { ...named, ...(avatars.get(asked) ?? {}) };
    },
    async details(key) {
      const pull = (await askHidden(key)) ?? readable(key);
      if (!pull) throw new InboxPullsError("pull_unknown", "That pull request is not in the list.");
      const forge = pull.platform === "github" ? "GitHub" : pull.platform === "bitbucket" ? "Bitbucket" : "GitLab";
      const failed = () => new InboxPullsError("pull_details_failed", `${forge} did not answer. Try again in a minute.`);
      const hit = detailReads.get(key);
      if (hit && !hit.partial && hit.updated === pull.updated_at && now() - hit.at < INBOX_PULL_DETAILS_FRESH_MS) {
        try {
          return (await hit.read).answer;
        } catch {
          // Another asker's read, still in flight when it failed: the same answer, not an internal error.
          throw failed();
        }
      }
      // Held (a rate limit: a minute; GitHub's budget spent: until it fills, up to an hour): the window says until when.
      if (listHeld(pull.host)) throw new InboxPullsError("pull_details_held", `${pull.host} asked to slow down.`, heldUntil(pull.host));
      const parts = splitPath(pull.repo);
      if (!parts) throw failed();
      const ref: PRRef = pull.platform === "github"
        ? { platform: "github", host: pull.host, owner: parts.owner, repo: parts.repo, number: pull.number }
        : pull.platform === "bitbucket"
          ? { platform: "bitbucket", host: pull.host, workspace: parts.owner, repo: parts.repo, number: pull.number }
          : { platform: "gitlab", host: pull.host, projectPath: pull.repo, iid: pull.number };
      const runtime = pull.platform === "bitbucket" ? bitbucketRuntime : forgeRuntime(pull);
      const entry: { at: number; updated: string; read: Promise<PullDetailsRead>; avatars?: Record<string, string>; partial?: boolean; context?: PRContext } = {
        at: now(),
        updated: pull.updated_at,
        read: fetchPRContextWithReviewers(runtime, ref).then((context) => {
          entry.context = context;
          return pullDetailsOf(key, context, pull.author);
        }),
        // The faces already shown stay allowed while the next read is out.
        ...(hit?.avatars ? { avatars: hit.avatars } : {}),
      };
      detailReads.set(key, entry);
      try {
        const read = await entry.read;
        entry.avatars = { ...entry.avatars, ...read.avatars };
        // Part of an answer is shown, and asked again on the next opening; its faces stay allowed meanwhile.
        if (read.answer.threads_incomplete) entry.partial = true;
        return read.answer;
      } catch {
        // A failure is not kept: the next opening asks again.
        if (detailReads.get(key) === entry) detailReads.delete(key);
        throw failed();
      }
    },
    async text(key) {
      // No forge read per picture while the PR has not moved.
      const known = findKnown(key) ?? departedOf(key);
      const kept = detailReads.get(key);
      if (!known || !kept?.context || kept.updated !== known.updated_at) await this.details(key);
      const pull = findKnown(key) ?? departedOf(key);
      const context = detailReads.get(key)?.context;
      if (!pull || !context) throw new InboxPullsError("pull_unknown", "That pull request is not in the list.");
      return { pull, context, runtime: forgeRuntime(pull) };
    },
    readHead: (key) => readHeads.get(key) ?? null,
    held: (key) => (findKnown(key) ? null : (departedOf(key) ?? null)),
    async pull(key, repos, ask) {
      if (options.hidden?.(key)) return { pull: null };
      // Restarted, and the window's page asked before any list read (a focus, back online): until one, no repository
      // is known as a project's, and a PR kept from before the restart read as none. Read the list once first.
      if (repos && !reposRead) await this.list(repos, { refresh: false }).catch(() => {});
      const listed = findKnown(key);
      // One list stopped naming it while the other still does (Reviews' and the Pull requests page's are read on
      // their own clocks): the one still naming it may be the older read, so the forge says which is right. Before,
      // the older list's open copy answered, and the page held on a teammate's PR merged elsewhere never said so.
      const left = listed ? (departed.get(key) ?? departedWide.get(key)) : undefined;
      if (listed && (!left || !listedRepo(listed))) return { pull: listedRepo(listed) ? listed : null };
      const was = departedOf(key) ?? listed ?? null;
      const parsed = /^([^/#]+)\/([^#]+)#(\d+)$/.exec(key);
      if (!parsed) return { pull: was };
      const [, host, repo, number] = parsed as unknown as [string, string, string, string];
      const repoKey = inboxPullRepoKey(host, repo);
      if (!was && !lastRepos.has(repoKey) && !lastWideRepos.has(repoKey)) return { pull: null };
      // The forge not answering is not "not yours": the copy kept (or none) with `unreadable`, so the page stays. The
      // forge saying it has no such PR is told too (`missing`): the copy kept is then only a last read, never current.
      const answer = (read: ForgePullRead): ForgePullRead =>
        read.unreadable ? { pull: was, unreadable: true } : read.missing ? { pull: was, missing: true } : { pull: read.pull ?? was };
      // Every answer is held for the same 20 s, one that did not answer too: during a rate limit each window's ask (each
      // list read, each focus) would otherwise reach the forge again. `fresh` (a write about to go from a kept copy:
      // inbox-pull-missing.ts) asks the forge now; its answer is held as any.
      const hit = forgeReads.get(key);
      if (hit && !ask?.fresh && now() - hit.at < INBOX_PULLS_REFRESH_MS) return answer(await hit.pull);
      // The host asked to slow down (a 429 to any read of it, this one's too): not asked again until its hold ends.
      if (now() < (holdUntil.get(host) ?? 0)) return answer({ pull: null, unreadable: true });
      const platform = was?.platform ?? [...known.values(), ...knownWide.values()].find((p) => p.host === host)?.platform ?? (hosts.get(host)?.cli === "glab" ? "gitlab" : "github");
      const cli: RefCli = hosts.get(host)?.cli ?? (platform === "github" ? "gh" : "glab");
      const entry = { at: now(), pull: Promise.resolve<ForgePullRead>({ pull: null }) };
      entry.pull = readForgePull(run, cli, platform, host, repo, Number(number), was).then((read) => {
        if (read.limited) holdUntil.set(host, now() + REF_RATE_LIMIT_MS);
        // Kept as one that left, so its diff, details and files read too (after a restart as well).
        if (read.pull && !options.hidden?.(key)) (lastRepos.has(repoKey) ? departed : departedWide).put(read.pull);
        // Its state now, for a patch read before (a reopened PR's kept patch says open).
        if (read.pull) noteState(key, read.pull.state, read.pull.merged_at);
        return read;
      });
      forgeReads.set(key, entry);
      while (forgeReads.size > 50) forgeReads.delete(forgeReads.keys().next().value!);
      return answer(await entry.pull);
    },
    async file(key, path, repos) {
      // The PR may have moved since the last read of the list: its head is what the code is read at (a due read is
      // waited for).
      if (repos) await this.list(repos, { refresh: false, wait: true }).catch(() => {});
      const pull = (await askHidden(key)) ?? findKnown(key) ?? departedOf(key);
      const sha = pull ? (pull.head_sha ?? readHeads.get(key)) : null;
      const parts = pull ? splitPath(pull.repo) : null;
      if (!pull || !sha || !parts || pull.platform === "bitbucket") return null;
      const kept = `${pull.host}/${pull.repo}@${sha}:${path}`;
      let contents = headFiles.get(kept);
      if (contents === undefined) {
        if (now() < (holdUntil.get(pull.host) ?? 0)) return null;
        const ref: PRRef =
          pull.platform === "github"
            ? { platform: "github", host: pull.host, owner: parts.owner, repo: parts.repo, number: pull.number }
            : { platform: "gitlab", host: pull.host, projectPath: pull.repo, iid: pull.number };
        // Only a real answer is kept: a read that failed says nothing about the file, and asks again next time.
        let failed = false;
        // The host always named, as for every read here: neither GH_HOST nor a folder's remote picks it.
        const runtime: PRRuntime = {
          runCommand: async (cli, args) => {
            const result = await diffRun(cli as RefCli, args.includes("--hostname") ? args : [...args, "--hostname", pull.host], INBOX_PULL_FILE_READ_BYTES);
            if (result.exitCode !== 0 && !result.tooLarge && !/\b404\b/.test(`${result.stderr} ${result.stdout}`)) failed = true;
            return result;
          },
        };
        const read = await fetchPRFileContent(runtime, ref, sha, path).catch(() => {
          failed = true;
          return null;
        });
        // Text only, and no larger than a file on this computer: what is not, the preview cannot show.
        contents = read === null || read.includes("\0") || Buffer.byteLength(read, "utf8") > MAX_REPO_FILE_BYTES ? null : read;
        if (!failed) {
          headFiles.set(kept, contents);
          while (headFiles.size > INBOX_PULL_FILES_KEPT) headFiles.delete(headFiles.keys().next().value!);
        }
      }
      return contents === null ? null : headFileOf(pull, sha, path, contents);
    },
    cachedFile(key, path) {
      const pull = findKnown(key) ?? departedOf(key);
      const sha = pull ? (pull.head_sha ?? readHeads.get(key)) : null;
      if (!pull || !sha || !splitPath(pull.repo)) return undefined;
      const contents = headFiles.get(`${pull.host}/${pull.repo}@${sha}:${path}`);
      return contents === undefined ? undefined : contents === null ? null : headFileOf(pull, sha, path, contents);
    },
    async hasCommit(key, sha) {
      const pull = findKnown(key) ?? departedOf(key);
      const parts = pull ? splitPath(pull.repo) : null;
      if (!pull || !parts) return null;
      const read =
        pull.platform === "github"
          ? await run("gh", ["api", "--hostname", pull.host, `repos/${parts.owner}/${parts.repo}/pulls/${pull.number}/commits?per_page=100`, "--paginate", "--jq", ".[].sha"]).catch(() => null)
          : await run("glab", ["api", "--hostname", pull.host, `projects/${encodeURIComponent(pull.repo)}/merge_requests/${pull.number}/commits?per_page=100`, "--paginate"]).catch(() => null);
      if (!read || read.exitCode !== 0) return null;
      let commits: string[];
      try {
        commits =
          pull.platform === "github"
            ? read.stdout.split("\n").map((line) => line.trim().toLowerCase()).filter(Boolean)
            : parsePaginatedArray<{ id?: unknown }>(read.stdout).flatMap((commit) => (typeof commit.id === "string" ? [commit.id.toLowerCase()] : []));
      } catch {
        return null;
      }
      if (commits.includes(sha.toLowerCase())) return true;
      // GitHub lists at most 250: past that, not listed says nothing.
      return commits.length >= PULL_COMMITS_LISTED_MAX ? null : false;
    },
    async hasVersion(key, sha) {
      const pull = findKnown(key) ?? departedOf(key);
      if (!pull || pull.platform !== "gitlab") return null;
      const read = await run("glab", ["api", "--hostname", pull.host, `${glVersionsEndpoint({ host: pull.host, projectPath: pull.repo, iid: pull.number })}?per_page=100`, "--paginate"]).catch(() => null);
      if (!read || read.exitCode !== 0) return null;
      try {
        return glVersionOf(read.stdout, sha) !== null;
      } catch {
        return null;
      }
    },
    async repoFiles(key, params) {
      const at = repoAt(key);
      return handleRepoFilesRequest({
        params,
        unavailable: at.unavailable,
        isCurrentSnapshot: (snapshot) => !!at.pull && headsOf(key).has(snapshot.toLowerCase()),
        loadListing: () => listingOf(at.pull!, snapshot(params)),
      });
    },
    async repoFile(key, params) {
      const at = repoAt(key);
      const sha = snapshot(params);
      return handleRepoFileRequest({
        params,
        unavailable: at.unavailable,
        isCurrentSnapshot: (asked) => !!at.pull && headsOf(key).has(asked.toLowerCase()),
        loadListing: () => listingOf(at.pull!, sha),
        read: (path, maxBytes): Promise<RepoFileRead> => {
          const pull = at.pull!;
          if (now() < (holdUntil.get(pull.host) ?? 0)) return Promise.resolve({ kind: "unavailable" });
          return fetchPRFileBytes(forgeRuntime(pull), forgeRef(pull)!, sha, path, maxBytes);
        },
        // A forge's listing is never on disk; the shared reader keeps the one way in should that change.
        readWorkingTree: readRepoWorkingTreeFile,
      });
    },
    async diff(key, scope, from, pinnedHead, repos) {
      // Restarted, and a page open on a PR no list names reads its diff before any list read: read the list once first.
      if (repos && !reposRead) await this.list(repos, { refresh: false }).catch(() => {});
      const pull = (await askHidden(key)) ?? readable(key);
      if (!pull) throw new InboxPullsError("pull_unknown", "That pull request is not in the list. Refresh the list and try again.");
      // Whole stack: from the branch the lowest open layer is based on (merged layers are not read again), and from
      // the stack's own base when that branch is gone (a merged layer's branch, deleted). A range likewise.
      const found = pullDiffBases(stackOf(pull), pull, scope, from);
      if ("error" in found) throw new InboxPullsError("pull_diff_failed", found.error);
      const bases = found.bases;
      const compare = scope !== "layer";
      // A layer from a fork: its branch lives in the fork, never under the same name upstream.
      const fork = !!pull.head_repo && pull.head_repo.toLowerCase() !== pull.repo.toLowerCase();
      let head = pull.head;
      // The compare's head as its URL takes it: the branch percent-encoded, a fork's owner before it.
      let headRef = compareRef(pull.head);
      if (compare && fork) {
        const owner = splitPath(pull.head_repo!)?.owner ?? "";
        if (pull.platform === "github" ? !FORK_OWNER.test(owner) : !owner) {
          throw new InboxPullsError("pull_diff_fork", "This layer comes from a fork, which the forge can't compare with the stack here. Review it layer by layer, or open it on the forge.");
        }
        head = `${owner}:${pull.head}`;
        headRef = `${owner}:${compareRef(pull.head)}`;
      }
      // By what makes the diff: a label or a comment moves `updated_at` and costs no read.
      const cacheKey = `${key}\u0000${scope}\u0000${bases[0]}\u0000${pull.head_sha ?? pull.updated_at}`;
      const hit = diffs.get(cacheKey);
      // Only an answer naming the head last read here: a list gone back to an older head reads the forge, and so does a
      // head the forge did not pin down. Its state as last learned since (a PR reopened since its read says open).
      if (hit && now() - hit.at < INBOX_PULL_DIFF_FRESH_MS && readHeads.get(key) === hit.answer.head_sha) return withNewerState(hit.answer, hit.at, statesSeen.get(key));
      if (hit && pinnedHead && hit.answer.head_sha === pinnedHead) return withNewerState(hit.answer, hit.at, statesSeen.get(key));
      const lastId = lastDiffId(key, scope, bases[0]!);
      const flying = diffsInFlight.get(cacheKey);
      if (flying) return flying;
      const reading = (async (): Promise<InboxPullDiffAnswer> => {
        if (pull.platform === "bitbucket") {
          if (compare) throw new InboxPullsError("pull_diff_failed", "A Bitbucket stack opens one pull request at a time here. Open each layer on its own.");
          const { partial, ...read } = await bitbucket.diff(pull).catch(() => {
            throw new InboxPullsError("pull_diff_failed", "Bitbucket could not read this diff. Try again, or open it on Bitbucket.");
          });
          if (!partial) bitbucket.sized(pull, patchSize(read.patch));
          const answer: InboxPullDiffAnswer = { key, scope, ...read };
          if (answer.head_sha) readHeads.set(key, answer.head_sha);
          diffs.set(cacheKey, { at: now(), answer });
          return answer;
        }
        if (compare && (!bases.every(compareBranch) || !compareBranch(pull.head))) throw new InboxPullsError("pull_diff_failed", "This stack's branch names can't be compared here. Open it on the forge.");
        const state = hosts.get(pull.host);
        const cli: RefCli = state?.cli ?? (pull.platform === "github" ? "gh" : "glab");
        if (now() < (holdUntil.get(pull.host) ?? 0)) throw new InboxPullsError("pull_diff_failed", `${pull.host} asked to slow down. Try again in a minute.`);
        const parts = splitPath(pull.repo)!;
        const gitlabMergeRequest = `projects/${encodeURIComponent(pull.repo)}/merge_requests/${pull.number}`;
        let forkProjects: GitlabForkProjects | null = null;
        const argsFor = (base: string): string[] => {
          if (pull.platform === "github") {
            const endpoint = scope === "layer" ? `repos/${parts.owner}/${parts.repo}/pulls/${pull.number}` : `repos/${parts.owner}/${parts.repo}/compare/${compareRef(base)}...${headRef}`;
            return ["api", "--hostname", pull.host, endpoint, "-H", "Accept: application/vnd.github.v3.diff"];
          }
          const endpoint = scope === "layer" ? `${gitlabMergeRequest}/raw_diffs` : gitlabCompareEndpoint(pull.repo, base, pull.head, forkProjects);
          return ["api", "--hostname", pull.host, endpoint];
        };
        // The PR as the forge has it now, one call: its head commit, read around the patch (a push between the two reads
        // leaves it unknown; a layer posts nothing), and its description.
        // `tojson`: gh colours an object answer under CLICOLOR_FORCE, whatever NO_COLOR says, and prints a string raw.
        const pullNow = async (): Promise<{ sha: string | null; description: string | null; fork?: GitlabForkProjects | null; state: InboxPullState | null; merged_at: string | null; changes_count?: string | null } | null> => {
          const endpoint = pull.platform === "github" ? `repos/${parts.owner}/${parts.repo}/pulls/${pull.number}` : gitlabMergeRequest;
          const read = await run(cli, ["api", "--hostname", pull.host, endpoint, ...(pull.platform === "github" ? ["--jq", INBOX_PULL_NOW_JQ] : [])]).catch(() => null);
          if (!read || read.exitCode !== 0) return null;
          try {
            const answer = obj(JSON.parse(read.stdout));
            // Its state as the forge has it now: a PR merged or closed elsewhere says so on its open page.
            const state = forgePullState(pull.platform, answer);
            const merged_at = typeof answer.merged_at === "string" ? answer.merged_at : null;
            if (pull.platform === "github") return { sha: shaOf(answer.sha), description: descriptionOf(answer.body), state, merged_at };
            // GitLab's own count of the files in the merge request's latest diff, a string ("1000+" past its limit).
            const changes_count = typeof answer.changes_count === "string" || typeof answer.changes_count === "number" ? String(answer.changes_count) : null;
            return { sha: shaOf(answer.sha) ?? shaOf(obj(answer.diff_refs).head_sha), description: descriptionOf(answer.description), fork: gitlabForkProjects(answer), state, merged_at, changes_count };
          } catch {
            return null;
          }
        };
        const before = await pullNow();
        if (compare && fork && pull.platform === "gitlab") {
          forkProjects = before?.fork ?? null;
          if (!forkProjects) throw new InboxPullsError("pull_diff_failed", `${cli} could not read where this layer's fork is. Try again, or open it on the forge.`);
        }
        let base = bases[0]!;
        let result = await diffRun(cli, argsFor(base), INBOX_PULL_DIFF_MAX_BYTES);
        if (result.exitCode !== 0 && !result.tooLarge && bases.length > 1 && /\b404\b|not found|no common ancestor|could not compare/i.test(`${result.stderr}\n${result.stdout}`)) {
          base = bases[1]!;
          result = await diffRun(cli, argsFor(base), INBOX_PULL_DIFF_MAX_BYTES);
        }
        // A readable merge request can still lack raw_diffs on a self-managed GitLab.
        const paginatedGitlab = pull.platform === "gitlab" && cli === "glab" && scope === "layer" && before?.sha &&
          result.exitCode !== 0 && !result.tooLarge &&
          saysNotFound(result.stderr) &&
          refErrorOf(cli, { ...result, stdout: "" }) === "refused";
        if (paginatedGitlab) {
          result = await diffRun(cli, ["api", "--hostname", pull.host, `${gitlabMergeRequest}/diffs?per_page=100`, "--paginate"], INBOX_PULL_DIFF_MAX_BYTES);
        }
        if (result.tooLarge) throw new InboxPullsError("pull_diff_too_large", "This diff is too large to read here. Open it on the forge.");
        if (result.exitCode !== 0) {
          const stdout = paginatedGitlab ? "" : result.stdout;
          const error = refErrorOf(cli, { ...result, stdout });
          if (error === "rate_limited") holdUntil.set(pull.host, now() + REF_RATE_LIMIT_MS);
          if (/too_large|maximum number of (lines|files)|diff is taking too long|\b406\b/i.test(`${result.stderr}\n${stdout}`)) {
            throw new InboxPullsError("pull_diff_too_large", "This diff is too large to read here. Open it on the forge.");
          }
          throw new InboxPullsError("pull_diff_failed", error === "signed_out" ? `${cli} is not signed in to ${pull.host}.` : `${cli} could not read this diff. Try again, or open it on the forge.`);
        }
        let patch = result.stdout;
        if (paginatedGitlab) {
          patch = "";
          try {
            const pages = result.stdout.trim();
            const entries = pages.startsWith("[") && pages.endsWith("]") ? parsePaginatedArray<GitLabDiffEntry>(pages) : [];
            // A cached file count describes only the head that was listed with it. GitLab's own count comes with the head
            // read just now; "1000+" means it stopped storing files. With no count at all, nothing says no page is missing.
            const listedFiles = pull.head_sha === before?.sha ? pull.files : 0;
            const counted = before?.changes_count?.trim() ?? "";
            const expected = Math.max(listedFiles, /^\d+$/.test(counted) ? Number(counted) : 0);
            // The paged diffs carry no flags before GitLab 18.4: an empty diff there may be one it held back, whatever
            // the file's kind (a renamed file's held-back changes would show as a pure rename).
            // Files, not entries: a page that repeats an entry cannot stand in for one that is missing.
            const files = new Set(entries.map((entry) => `${entry.old_path}\u0000${entry.new_path}`)).size;
            if (!counted.endsWith("+") && expected > 0 && files >= expected && entries.every((entry) =>
              typeof entry.old_path === "string" && typeof entry.new_path === "string" && !glMayBeHeldBack(entry) &&
              !(entry.diff.trim() === "" && entry.too_large == null && entry.collapsed == null)
            )) patch = reconstructGitlabPatch(entries);
          } catch {
            // An invalid page cannot supply the layer's complete diff.
          }
          if (!patch) throw new InboxPullsError("pull_diff_failed", "glab did not return a complete diff. Open it on the forge.");
          if (Buffer.byteLength(patch, "utf8") > INBOX_PULL_DIFF_MAX_BYTES) {
            throw new InboxPullsError("pull_diff_too_large", "This diff is too large to read here. Open it on the forge.");
          }
        } else if (pull.platform === "gitlab" && compare) {
          try {
            const diffsOf = obj(JSON.parse(result.stdout)).diffs;
            patch = reconstructGitlabPatch((Array.isArray(diffsOf) ? diffsOf : []) as GitLabDiffEntry[]);
          } catch {
            throw new InboxPullsError("pull_diff_failed", "glab answered something other than a compare.");
          }
        }
        const headBefore = before?.sha ?? null;
        const headAfter = headBefore ? ((await pullNow())?.sha ?? null) : null;
        const head_sha = headBefore && headBefore === headAfter ? headBefore : null;
        // The paged read is many requests: a new diff version (the merge request's head moved) during it may mix two.
        if (paginatedGitlab && !head_sha) throw new InboxPullsError("pull_diff_failed", "glab could not read this diff. Try again, or open it on the forge.");
        const description = before?.description ?? null;
        if (head_sha) readHeads.set(key, head_sha);
        const answer: InboxPullDiffAnswer = { key, scope, base, head, patch, description, head_sha, ...(before?.state ? { state: before.state, merged_at: before.merged_at } : {}) };
        diffs.set(cacheKey, { at: now(), answer });
        // Bounded: only the last few diffs are kept.
        while (diffs.size > 24) diffs.delete(diffs.keys().next().value!);
        if (before?.state) noteState(key, before.state, before.merged_at);
        // Its last read, for when the forge no longer answers for it; on disk at once for a PR no list names.
        lastDiffs.put(lastId, answer);
        if (!findKnown(key)) lastDiffs.save((k) => !findKnown(k));
        return answer;
      })();
      diffsInFlight.set(cacheKey, reading);
      try {
        return await reading;
      } catch (cause) {
        // A PR no list names whose forge read failed (offline, a 404, a rate limit): its last read, as its page says.
        const last = cause instanceof InboxPullsError && cause.code === "pull_diff_failed" && !findKnown(key) ? lastDiffs.get(lastId) : undefined;
        if (last) return withNewerState(last.answer, last.at, statesSeen.get(key));
        throw cause;
      } finally {
        diffsInFlight.delete(cacheKey);
      }
    },
    async wholeDiff(key, signal, roots = []) {
      const pull = readable(key);
      if (!pull) throw new InboxPullsError("pull_unknown", "That pull request is not in the list. Refresh the list and try again.");
      if (pull.platform === "bitbucket") {
        const read = await bitbucket.diff(pull).catch(() => {
          throw new InboxPullsError("pull_diff_failed", "Bitbucket could not read this diff. Try again, or open it on Bitbucket.");
        });
        if (!read.partial) bitbucket.sized(pull, patchSize(read.patch));
        return { patch: read.patch, head_sha: read.head_sha ?? null, partial: read.partial };
      }
      const cli: RefCli = hosts.get(pull.host)?.cli ?? (pull.platform === "github" ? "gh" : "glab");
      if (now() < (holdUntil.get(pull.host) ?? 0)) throw new InboxPullsError("pull_diff_failed", `${pull.host} asked to slow down. Try again in a minute.`);
      const github = pull.platform === "github";
      const parts = splitPath(pull.repo)!;
      const project = `projects/${encodeURIComponent(pull.repo)}/merge_requests/${pull.number}`;
      const read = (endpoint: string, ...more: string[]) => diffRun(cli, ["api", "--hostname", pull.host, endpoint, ...more], Number.POSITIVE_INFINITY, { timeoutMs: INBOX_PULL_WHOLE_DIFF_TIMEOUT_MS, signal });
      /** Not the forge's limit on one document: asking it again some other way wouldn't help. */
      const stopFor = (result: RefCommandResult) => {
        // By stderr alone, where gh and glab write their errors: stdout here is a diff, and a diff can say anything.
        const error = refErrorOf(cli, { ...result, stdout: "" });
        if (error === "rate_limited") holdUntil.set(pull.host, now() + REF_RATE_LIMIT_MS);
        if (error === "signed_out") return `${cli} is not signed in to ${pull.host}.`;
        return error === "rate_limited" || error === "cli_missing" ? `${cli} could not read this diff. Try again, or open it on the forge.` : null;
      };
      const headBefore = await readHeadNow(pull, cli);
      const whole = github
        ? await read(`repos/${parts.owner}/${parts.repo}/pulls/${pull.number}`, "-H", "Accept: application/vnd.github.v3.diff")
        : await read(`${project}/raw_diffs`);
      let patch = whole.exitCode === 0 ? whole.stdout : "";
      let partial = false;
      let heldBack: string | undefined;
      const perFile = !patch.trim();
      if (perFile) {
        const stop = whole.exitCode === 0 ? null : stopFor(whole);
        if (stop) throw new InboxPullsError("pull_diff_failed", stop);
        // The forge's per-file read: a file it holds back still comes by name, and a page that failed leaves the ones before it.
        const paged = github ? await read(`repos/${parts.owner}/${parts.repo}/pulls/${pull.number}/files?per_page=100`, "--paginate") : await read(`${project}/diffs?per_page=100`, "--paginate");
        const gather = <Entry,>(entries: Entry[], rebuild: (all: Entry[]) => string, heldBack: (one: Entry) => boolean) => {
          patch = rebuild(entries);
          partial = paged.exitCode !== 0 || entries.length < pull.files || (github && entries.length >= GITHUB_FILES_API_STOP) || entries.some(heldBack);
        };
        try {
          if (github) gather(parsePaginatedArray<GitHubFileEntry>(paged.stdout), reconstructGhPatch, ghEntryMissingContent);
          else gather(parsePaginatedArray<GitLabDiffEntry>(paged.stdout), reconstructGitlabPatch, glMayBeHeldBack);
        } catch {
          patch = "";
        }
        // Less than the whole diff, or nothing: a clone on this computer gives the whole of it, when there is one.
        const local = (partial || !patch.trim()) && headBefore && roots.length > 0 ? await localWholeDiff(pull, headBefore, roots, cli, signal) : null;
        if (local) {
          if (patch.trim()) heldBack = patch;
          patch = local;
          partial = false;
        }
        if (!patch.trim()) {
          if (paged.exitCode !== 0) throw new InboxPullsError("pull_diff_failed", stopFor(paged) ?? `${cli} could not read this diff. Try again, or open it on the forge.`);
          throw new InboxPullsError("pull_diff_failed", "The forge returned no diff for this pull request.");
        }
      }
      const headAfter = headBefore ? await readHeadNow(pull, cli) : null;
      return { patch, partial, head_sha: headBefore && headBefore === headAfter ? headBefore : null, ...(heldBack ? { held_back: heldBack } : {}), ...(perFile ? { per_file: true as const } : {}) };
    },
    async fileBytes(key, scope, side, path, oldPath, roots, maxBytes, from, at) {
      const missing: FileBytesRead = { kind: "missing" };
      // The paths come from the patch: neither may walk out of the repository or the forge's route.
      try {
        validateFilePath(path);
        if (oldPath !== undefined) validateFilePath(oldPath);
      } catch {
        return missing;
      }
      const pull = readable(key);
      if (!pull) throw new InboxPullsError("pull_unknown", "That pull request is not in the list. Refresh the list and try again.");
      const ref = forgeRef(pull);
      const head = shaOf(at ?? readHeads.get(key) ?? pull.head_sha);
      if (!head || !ref) return missing;
      const cli: RefCli = hosts.get(pull.host)?.cli ?? (pull.platform === "github" ? "gh" : "glab");
      const sha = side === "new" ? head : await pullMergeBase(key, pull, scope, from, head, forgeFileAsk(pull, cli));
      if (!sha) return missing;
      const filePath = side === "old" ? (oldPath ?? path) : path;
      for (const root of roots) {
        const local = await gitBytes(root, `${sha}:${filePath}`, maxBytes).catch(() => null);
        if (local && (local.kind === "ok" || local.kind === "too-large")) return local;
      }
      if (now() < Math.max(holdUntil.get(pull.host) ?? 0, fileHoldUntil.get(pull.host) ?? 0)) throw new InboxPullsError("pull_diff_failed", "rate limited");
      return fetchPRFileBytes(forgeRuntime(pull), ref, sha, filePath, maxBytes);
    },
    async fileContents(key, scope, path, roots, ids, oldPath, from, signal) {
      const none: InboxFileContents = { oldContent: null, newContent: null };
      if (!ids) return none;
      // A rename's old path comes from the patch, which a guide's author wrote: it must not walk out of the forge's route.
      if (oldPath !== undefined) {
        try {
          validateFilePath(oldPath);
        } catch {
          return none;
        }
      }
      const pull = readable(key);
      if (!pull) throw new InboxPullsError("pull_unknown", "That pull request is not in the list. Refresh the list and try again.");
      // The commit the patch on screen was read at, when the Inbox read one, else the list's. A patch whose head moved
      // during its read is the client's to catch (its answer has no head_sha, so it asks nothing); the blob ids catch the rest.
      const head = shaOf(readHeads.get(key) ?? pull.head_sha);
      if (!head) return none;
      const cli: RefCli = hosts.get(pull.host)?.cli ?? (pull.platform === "github" ? "gh" : "glab");
      const parts = splitPath(pull.repo)!;
      const project = encodeURIComponent(pull.repo);
      const ask = forgeFileAsk(pull, cli);
      const mergeBase = () => pullMergeBase(key, pull, scope, from, head, ask);
      const stillWanted = (read: Promise<string | null>, sha: string, filePath: string): Promise<string | null> =>
        read.catch((cause: unknown) => (cause === READ_CLOSED && !signal?.aborted ? textAt(sha, filePath) : Promise.reject(cause)));
      const textAt = (sha: string, filePath: string): Promise<string | null> => {
        const textKey = `${pull.host}/${pull.repo}\u0000${sha}\u0000${filePath}`;
        const hit = fileTexts.get(textKey);
        if (hit) {
          // Used again: the last to go.
          fileTexts.delete(textKey);
          fileTexts.set(textKey, hit);
          if (!hit.settled) hit.callers.push(signal);
          return stillWanted(hit.read, sha, filePath);
        }
        const callers: (AbortSignal | undefined)[] = [signal];
        const read = inTurn(async () => {
          if (callers.every((caller) => caller?.aborted)) throw READ_CLOSED;
          for (const root of roots) {
            const local = await gitRead(root, sha, filePath, INBOX_PULL_FILE_MAX_BYTES).catch(() => null);
            if (local === "none") return null;
            if (local !== null) return local;
          }
          const endpoint =
            pull.platform === "github"
              ? `repos/${parts.owner}/${parts.repo}/contents/${compareRef(filePath)}?ref=${sha}`
              : `projects/${project}/repository/files/${encodeURIComponent(filePath)}/raw?ref=${sha}`;
          const text = await ask(endpoint, pull.platform === "github" ? ["-H", "Accept: application/vnd.github.v3.raw"] : []);
          return text === null || text.slice(0, 8000).includes("\u0000") ? null : text;
        });
        const entry = { read, bytes: 0, callers, settled: false };
        fileTexts.set(textKey, entry);
        read.then(
          (text) => {
            entry.settled = true;
            entry.callers.length = 0;
            // Still the one kept (the bound may have dropped it while it ran).
            if (fileTexts.get(textKey) !== entry) return;
            // Only a text is kept: an empty answer or a 404 can be a passing sign-in problem, and the next click asks again.
            if (!text) {
              fileTexts.delete(textKey);
              return;
            }
            entry.bytes = Buffer.byteLength(text, "utf8");
            fileTextBytes += entry.bytes;
            for (const [oldest, kept] of fileTexts) {
              if (fileTextBytes <= INBOX_PULL_FILE_CACHE_BYTES && fileTexts.size <= INBOX_PULL_FILE_CACHE_ENTRIES) break;
              if (oldest === textKey) continue;
              fileTexts.delete(oldest);
              fileTextBytes -= kept.bytes;
            }
          },
          () => {
            entry.settled = true;
            entry.callers.length = 0;
            if (fileTexts.get(textKey) === entry) fileTexts.delete(textKey);
          },
        );
        return stillWanted(read, sha, filePath);
      };
      try {
        const newContent = await textAt(head, path);
        if (newContent === null || ("newId" in ids && !isBlob(newContent, ids.newId))) return none;
        const base = await mergeBase();
        if (!base) return none;
        const oldContent = await textAt(base, oldPath ?? path);
        if (oldContent === null) return none;
        // The list can be behind the patch, and a merged PR's base can be its head: only the patch's own blobs open.
        const fits = "patch" in ids ? textsFitPatch(ids.patch, oldContent, newContent) : isBlob(oldContent, ids.oldId);
        return fits ? { oldContent, newContent } : none;
      } catch {
        // A forge that did not answer (rate limited, offline, signed out, not JSON): the next click asks again.
        return { ...none, failed: true };
      }
    },
  };
}

// --- linking a PR to its agent ---

/** The parts of the store linking reads. */
export interface InboxPullLinkStore {
  threadsOf(projectId: string): { thread_id: string; last_at: string }[];
  threadMessageIds(threadId: string): readonly string[];
  message(id: string): InboxMessage | null;
  messageSeq?(id: string): number | null;
  threadSubject(threadId: string): string | null;
  /** The project a thread is in (canonical id), or null when there is no such thread. */
  threadProject(threadId: string): string | null;
  /** Whether an agent session polls now (the live sessions); absent: every agent is taken as live. */
  sessionLive?(session: string): boolean;
  /** A launched thread whose start failed, or whose agent never connected. */
  launchDead?(threadId: string): boolean;
  /**
   * Which threads may own a PR now, read once per call: the rule the person's hand-offs follow (`pullOwnersNow`): not
   * archived, unless it holds a review. Absent: every thread may.
   */
  ownable?(): (threadId: string) => boolean;
}

/**
 * The PR a thread started from a PR's page is about (Start a thread): from its first message's details, only their
 * `- Link: ` line, and only when that line is the whole link and the `- Number: ` and `- Repository: ` lines name the
 * same PR. Nothing else in the details (a title may hold another PR's link) or in the person's words counts.
 */
export function startedThreadPullKey(details: string, byKey: ReadonlyMap<string, InboxPull>): string | null {
  const lines = details.split("\n");
  const value = (name: string) => {
    const found = lines.filter((line) => line.startsWith(`- ${name}: `));
    return found.length === 1 ? found[0]!.slice(name.length + 4).trim() : null;
  };
  const link = value("Link");
  const ref = link ? parseForgeRefUrl(link) : null;
  if (!link || !ref || ref.kind !== "pull" || inboxPullUrlsIn(link)[0] !== link) return null;
  const pull = byKey.get(forgeRefKey(ref));
  if (!pull) return null;
  const repository = pull.host === "github.com" ? pull.repo : `${pull.host}/${pull.repo}`;
  if (value("Number") !== inboxPullLabel(pull) || value("Repository")?.toLowerCase() !== repository.toLowerCase()) return null;
  return pull.key;
}

/**
 * An agent message's words as one line for the stack view: Markdown's own markers out (code fences, images, link
 * targets, headings, quotes, list bullets, emphasis and code ticks), the words and code inside them kept as written
 * (`settle_batch()` stays `settle_batch()`, "from `main`." stays "from main."), cut at 240 characters. Every step is one
 * forward scan of the whole body (inbox-preview-markers.ts for images, links, code ticks and paired emphasis).
 */
export function previewOf(body: string): string {
  const fenced = body.replace(/```[\s\S]*?```/g, " ");
  const linked = replaceBracketLinks(replaceBracketLinks(fenced, "![", () => " "), "[", (words) => words);
  const lines = linked
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}(?:>[ \t]?)+/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "");
  const text = withoutPairedMarkers(withoutCodeTicks(lines))
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?![\w_])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 240 ? `${text.slice(0, 240).replace(/\s+\S*$/, "")}…` : text;
}

/** What a thread says about the agent behind it. */
function threadFacts(store: InboxPullLinkStore, threadId: string, pictureItSince: string | null = null) {
  const ids = store.threadMessageIds(threadId);
  let last: InboxMessage | null = null;
  let guide: InboxMessage | null = null;
  let pictureIt: InboxMessage | null = null;
  let replied = false;
  let pictureItSeen = false;
  let looking = pictureItSince !== null;
  for (let i = ids.length - 1; i >= 0 && (!last || !guide || looking); i--) {
    const message = store.message(ids[i]!);
    if (!message) continue;
    if (looking && message.created_at < pictureItSince!) looking = false;
    if (looking && isPersonAuthor(message.author)) replied = true;
    if (!isAgentAuthor(message.author)) continue;
    if (!last) last = message;
    if (!guide && message.guide) guide = message;
    if (looking && message.picture_it) {
      pictureIt = message;
      looking = false;
      const seq = store.messageSeq?.(message.id) ?? null;
      pictureItSeen = replied || (seq !== null && (store.message(threadId)?.person_seen_seq ?? 0) >= seq);
    }
  }
  return { last, guide, pictureIt, pictureItSeen };
}

/**
 * Which agent thread each PR is tied to: the owner the person chose (Hand to
 * an agent, Launch an agent; `owners`, kept by inbox-pull-links.ts), else the
 * PR's link in an agent's own message in a project of the PR's repository (the
 * agent opened it; the latest such message). A link in another project's
 * thread ("depends on org/a#7") is not that project's PR. `projectsByRepo`:
 * every Inbox project whose origin is that repository (two clones are two
 * projects). Nothing else ties a PR to a thread: no branch guess, no Board card.
 */
/**
 * The agent working in a thread. A thread the person just handed over: its agent has not written yet, so it is the
 * session the first message went to. Ended: a session that sent with a wake polls while it runs, so one not polling now
 * has ended; the session a hand-off went to was live then. An agent that only reads the Inbox (no wake) is never called ended.
 */
export function threadAgent(store: InboxPullLinkStore, threadId: string): InboxPullLink["agent"] {
  const { last } = threadFacts(store, threadId);
  const root = store.message(threadId);
  const to = last ? null : (root?.to ?? null);
  const ended = (session: string | null, wakes: boolean): boolean => !!store.sessionLive && !!session && wakes && !store.sessionLive(session);
  if (last && last.author.kind === "agent") return { host: last.author.host, session: last.author.session, name: last.author.name, ...(ended(last.author.session, last.wakes === true) ? { ended: true } : {}) };
  // A session the Inbox launched polls only once it has started: until it writes, not polling isn't ended, its run state is.
  return to ? { host: to.host, session: to.session, name: null, ...((root?.launch ? store.launchDead?.(threadId) : ended(to.session, true)) ? { ended: true } : {}) } : null;
}

export function linkInboxPulls(
  pulls: readonly InboxPull[],
  store: InboxPullLinkStore,
  projectsByRepo: ReadonlyMap<string, readonly string[]>,
  owners: ReadonlyMap<string, { thread_id: string; ask?: InboxPullAsk; picture_it_at?: string; page?: true }> = new Map(),
): Record<string, InboxPullLink> {
  const links: Record<string, InboxPullLink> = {};
  if (pulls.length === 0) return links;
  const wanted = new Set(pulls.map((p) => p.key));
  const projectsOf = (pull: InboxPull) => projectsByRepo.get(inboxPullRepoKey(pull.host, pull.repo)) ?? [];
  const byKey = new Map(pulls.map((p) => [p.key, p]));
  const keyOfUrl = (url: string) => {
    const ref = parseForgeRefUrl(url);
    return ref && ref.kind === "pull" ? forgeRefKey(ref) : null;
  };

  // The PR links in agents' own messages, per project of the PR's repository.
  const urlThread = new Map<string, { thread: string; project: string; at: string }>();
  // Threads the person started from a PR's page (Start a thread): their first message carries that PR's details with
  // the thread's step (`splitPullThreadDetails`), the PR named by their Link line (`startedThreadPullKey`). The PR's own
  // thread even when the window could not keep it as the PR's owner (a failed tie, a window reloaded or closed before
  // the tie), so no second thread starts. The first one counts. Never one the person took back (its message is a draft
  // again), nor one a hand-off could not own either (archived with no review: archiving frees the PR).
  const startedThread = new Map<string, { thread: string; project: string; at: string }>();
  const ownable = store.ownable?.() ?? (() => true);
  for (const projectId of new Set([...projectsByRepo.values()].flat())) {
    for (const summary of store.threadsOf(projectId)) {
      const root = store.message(summary.thread_id);
      const details = root && isPersonAuthor(root.author) && !root.taken_back_at ? splitPullThreadDetails(root.body)?.details : undefined;
      const key = details ? startedThreadPullKey(details, byKey) : null;
      if (key && projectsOf(byKey.get(key)!).includes(projectId) && ownable(summary.thread_id)) {
        const seen = startedThread.get(key);
        if (!seen || root!.created_at < seen.at) startedThread.set(key, { thread: summary.thread_id, project: projectId, at: root!.created_at });
      }
      for (const id of store.threadMessageIds(summary.thread_id)) {
        const message = store.message(id);
        if (!message || !isAgentAuthor(message.author)) continue;
        for (const url of inboxPullUrlsIn(message.body)) {
          const key = keyOfUrl(url);
          if (!key || !wanted.has(key)) continue;
          if (!projectsOf(byKey.get(key)!).includes(projectId)) continue;
          const seen = urlThread.get(key);
          if (!seen || seen.at <= message.created_at) urlThread.set(key, { thread: summary.thread_id, project: projectId, at: message.created_at });
        }
      }
    }
  }

  const linkOf = (via: InboxPullLink["via"], threadId: string, projectId: string, pictureItSince: string | null = null) => pullLinkOf(store, via, threadId, projectId, pictureItSince);

  for (const pull of pulls) {
    const owner = owners.get(pull.key);
    const ownerProject = owner ? store.threadProject(owner.thread_id) : null;
    if (owner && ownerProject) {
      links[pull.key] = ownerLinkOf(store, owner, ownerProject);
      continue;
    }
    const started = startedThread.get(pull.key);
    if (started) {
      links[pull.key] = { ...linkOf("owner", started.thread, started.project), ask: "thread", page: true };
      continue;
    }
    const url = urlThread.get(pull.key);
    if (url) links[pull.key] = linkOf("url", url.thread, url.project);
  }
  return links;
}

/**
 * The PRs off the list a thread still owns by the person's tie (a merged ship's teammate PR: the list keeps only the
 * person's own merged PRs), linked as `linkInboxPulls` links a listed one. A key already linked, or with no tie, or
 * whose thread has no project, is left alone.
 */
export function linkUnlistedPulls(
  keys: Iterable<string>,
  links: Record<string, InboxPullLink>,
  store: InboxPullLinkStore,
  owners: ReadonlyMap<string, { thread_id: string; ask?: InboxPullAsk; picture_it_at?: string; page?: true }>,
): void {
  for (const key of keys) {
    const owner = links[key] ? undefined : owners.get(key);
    const project = owner ? store.threadProject(owner.thread_id) : null;
    if (owner && project) links[key] = ownerLinkOf(store, owner, project);
  }
}

function ownerLinkOf(store: InboxPullLinkStore, owner: { thread_id: string; ask?: InboxPullAsk; picture_it_at?: string; page?: true }, projectId: string): InboxPullLink {
  return { ...pullLinkOf(store, "owner", owner.thread_id, projectId, owner.picture_it_at ?? null), ...(owner.ask ? { ask: owner.ask } : {}), ...(owner.picture_it_at ? { picture_it_asked_at: owner.picture_it_at } : {}), ...(owner.page ? { page: true as const } : {}) };
}

function pullLinkOf(store: InboxPullLinkStore, via: InboxPullLink["via"], threadId: string, projectId: string, pictureItSince: string | null = null): InboxPullLink {
  const { last, guide, pictureIt, pictureItSeen } = threadFacts(store, threadId, pictureItSince);
  const root = store.message(threadId)?.to ?? null;
  return {
    via,
    ...(via === "owner" && root?.session ? { handed_to: root.session } : {}),
    thread_id: threadId,
    thread_subject: store.threadSubject(threadId),
    project_id: projectId,
    agent: threadAgent(store, threadId),
    last: last ? { message_id: last.id, preview: previewOf(last.body), at: last.created_at } : null,
    guide: guide?.guide
      ? { message_id: guide.id, title: guide.guide.title, steps: guide.guide.sections, review: guide.guide.review === true, session: guide.author.kind === "agent" ? guide.author.session : null }
      : null,
    ...(pictureIt?.picture_it ? { picture_it_page: { message_id: pictureIt.id, title: pictureIt.picture_it.title, at: pictureIt.created_at, ...(pictureItSeen ? { seen: true as const } : {}) } } : {}),
  };
}

/** The Board cards that link the PRs (a card's `pr` or `ref`), by pull key: read only while the Board is on. */
export function pullCards(pulls: readonly InboxPull[], cards: readonly InboxCard[]): Record<string, InboxPullCard> {
  const wanted = new Set(pulls.map((p) => p.key));
  const out: Record<string, InboxPullCard> = {};
  for (const card of cards) {
    for (const ref of inboxCardRefsOf(card)) {
      if (ref.kind !== "pr") continue;
      const parsed = parseForgeRefUrl(ref.url);
      const key = parsed && parsed.kind === "pull" ? forgeRefKey(parsed) : null;
      if (key && wanted.has(key) && !out[key]) out[key] = { id: card.id, title: card.title, column: card.column };
    }
  }
  return out;
}
