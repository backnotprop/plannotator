/**
 * Browser-safe PR/MR types and pure helpers.
 *
 * Split out from pr-provider.ts so the review UI can import types,
 * label helpers, and URL parsing without dragging the GitHub/GitLab
 * server implementations (and their Node-only dependencies) through
 * the browser bundle. pr-provider.ts re-exports nothing from here;
 * server-side dispatch lives there.
 */

// --- Runtime Types ---

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Per-command options a runtime honors. `env` is ADDED to the process
 * environment for that one child (never replacing it): the GitHub provider
 * uses it to run `gh` as another signed-in account for one review
 * (pr-github-account.ts). A runtime that ignores it runs as the active account.
 */
export interface CommandOptions {
  env?: Record<string, string>;
  /**
   * When it aborts, the command and everything it started are ended (TERM, then KILL): a command given up on (a
   * Bitbucket token command that never answered) does not keep running.
   */
  signal?: AbortSignal;
}

/**
 * What a review startup's auth check learned. GitHub only today: when the
 * active gh account cannot see the PR and another signed-in account can,
 * `notice` says which account the review uses and `childEnv` carries its
 * token for the review's own children. Never print `childEnv`.
 */
export interface PRAuthResult {
  notice?: string;
  childEnv?: Record<string, string>;
}

export interface PRRuntime {
  runCommand: (
    cmd: string,
    args: string[],
    options?: CommandOptions,
  ) => Promise<CommandResult>;
  runCommandWithInput?: (
    cmd: string,
    args: string[],
    input: string,
    options?: CommandOptions,
  ) => Promise<CommandResult>;
  /**
   * HTTP client for platforms reached over REST rather than a CLI
   * (Bitbucket Cloud). Defaults to the global `fetch`; tests inject one.
   */
  fetch?: typeof fetch;
  /**
   * The API token configured for one Forgejo origin (`https://host[:port]`), or
   * null. Only the servers set it, from config.json and the environment:
   * browser code never sees a token. A token is returned only for the exact
   * origin it was configured for.
   */
  forgejoToken?: (origin: string) => string | null;
}

// --- Platform Types ---

export type Platform = "github" | "gitlab" | "bitbucket" | "forgejo";

/** GitHub PR reference */
export interface GithubPRRef {
  platform: "github";
  host: string;
  owner: string;
  repo: string;
  number: number;
}

/** GitLab MR reference */
export interface GitlabMRRef {
  platform: "gitlab";
  host: string;
  projectPath: string;
  iid: number;
}

/** Bitbucket Cloud PR reference (`bitbucket.org/{workspace}/{repo}/pull-requests/{id}`) */
export interface BitbucketPRRef {
  platform: "bitbucket";
  host: string;
  workspace: string;
  repo: string;
  number: number;
}

/** Forgejo PR reference (`{host}/{owner}/{repo}/pulls/{number}`) */
export interface ForgejoPRRef {
  platform: "forgejo";
  /** As written in the URL; may include `:port`. */
  host: string;
  /** Omitted means https; only `http` is ever stored. */
  scheme?: "http";
  owner: string;
  repo: string;
  number: number;
}

/** Discriminated union — auto-detected from URL */
export type PRRef = GithubPRRef | GitlabMRRef | BitbucketPRRef | ForgejoPRRef;

/** GitHub PR metadata */
export interface GithubPRMetadata {
  platform: "github";
  host: string;
  owner: string;
  repo: string;
  number: number;
  /** GraphQL node ID for the PR — used for markFileAsViewed mutations */
  prNodeId?: string;
  title: string;
  author: string;
  baseBranch: string;
  headBranch: string;
  /** Repository default branch, used to infer whether this PR targets another PR branch. */
  defaultBranch?: string;
  baseSha: string;
  headSha: string;
  /** Merge-base SHA — the common ancestor commit used to compute the PR diff. Differs from baseSha when the base branch has moved. */
  mergeBaseSha?: string;
  url: string;
}

/** GitLab MR metadata */
export interface GitlabMRMetadata {
  platform: "gitlab";
  host: string;
  projectPath: string;
  iid: number;
  title: string;
  author: string;
  baseBranch: string;
  headBranch: string;
  /** Project default branch, used to infer whether this MR targets another MR branch. */
  defaultBranch?: string;
  baseSha: string;
  headSha: string;
  /** Merge-base SHA — the common ancestor commit used to compute the MR diff. */
  mergeBaseSha?: string;
  url: string;
}

/** Bitbucket Cloud PR metadata */
export interface BitbucketPRMetadata {
  platform: "bitbucket";
  host: string;
  workspace: string;
  repo: string;
  number: number;
  title: string;
  author: string;
  baseBranch: string;
  headBranch: string;
  /** Repository main branch, used to infer whether this PR targets another PR branch. */
  defaultBranch?: string;
  /** Full destination-branch tip SHA (the API's short hash, resolved). */
  baseSha: string;
  /** Full source-branch tip SHA (the API's short hash, resolved). */
  headSha: string;
  /** Merge-base SHA — Bitbucket's PR diff is a three-dot diff from here. */
  mergeBaseSha?: string;
  /**
   * `workspace/repo` of the source repository when the PR comes from a fork.
   * Absent for same-repository PRs. Bitbucket has no `refs/pull/N/head`, so a
   * local checkout fetches the source branch from this repository.
   */
  sourceRepo?: string;
  url: string;
}

/** Forgejo PR metadata */
export interface ForgejoPRMetadata {
  platform: "forgejo";
  /** As written in the URL; may include `:port`. */
  host: string;
  /** Omitted means https; only `http` is ever stored. */
  scheme?: "http";
  owner: string;
  repo: string;
  number: number;
  title: string;
  author: string;
  baseBranch: string;
  headBranch: string;
  /** Repository default branch, used to infer whether this PR targets another PR branch. */
  defaultBranch?: string;
  baseSha: string;
  headSha: string;
  /** Merge-base SHA — the common ancestor commit used to compute the PR diff. Differs from baseSha when the base branch has moved. */
  mergeBaseSha?: string;
  /**
   * `owner/repo` of the source repository when the PR comes from a fork.
   * Absent for same-repository PRs.
   */
  sourceRepo?: string;
  url: string;
}

/** Discriminated union — downstream gets type narrowing for free */
export type PRMetadata = GithubPRMetadata | GitlabMRMetadata | BitbucketPRMetadata | ForgejoPRMetadata;

// --- PR Context Types (platform-agnostic) ---

export interface PRComment {
  id: string;
  author: string;
  /** Author avatar image URL, when available. */
  avatarUrl?: string;
  /** True when the author is a bot/automation account. */
  isBot?: boolean;
  body: string;
  createdAt: string;
  url: string;
}

export interface PRReview {
  id: string;
  author: string;
  /** Author avatar image URL, when available. */
  avatarUrl?: string;
  /** True when the author is a bot/automation account. */
  isBot?: boolean;
  state: string;
  body: string;
  submittedAt: string;
  url?: string;
}

export interface PRCheck {
  name: string;
  status: string;
  conclusion: string | null;
  workflowName: string;
  detailsUrl: string;
}

export interface PRLinkedIssue {
  number: number;
  url: string;
  repo: string;
}

export interface PRThreadComment {
  id: string;
  author: string;
  /** Author avatar image URL, when available. */
  avatarUrl?: string;
  /** True when the author is a bot/automation account. */
  isBot?: boolean;
  body: string;
  createdAt: string;
  url: string;
  diffHunk?: string;
  /** The forge hides it (GitHub's minimized comment). */
  isMinimized?: boolean;
  /** Why, in the forge's words ("OFF_TOPIC", "outdated"), when it is hidden and says. */
  minimizedReason?: string;
}

export interface PRReviewThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  startLine: number | null;
  diffSide: 'LEFT' | 'RIGHT' | null;
  /** The side of `startLine` (GitHub), when the forge says: a range can start on a removed line and end on an added one. */
  startDiffSide?: 'LEFT' | 'RIGHT' | null;
  comments: PRThreadComment[];
}

export interface PRContext {
  body: string;
  state: string;
  isDraft: boolean;
  labels: Array<{ name: string; color: string }>;
  reviewDecision: string;
  mergeable: string;
  mergeStateStatus: string;
  comments: PRComment[];
  reviews: PRReview[];
  reviewThreads: PRReviewThread[];
  /** The forge failed while `reviewThreads` was read: there may be more than this holds. */
  threadsIncomplete?: boolean;
  checks: PRCheck[];
  linkedIssues: PRLinkedIssue[];
  /** Who has been asked to review and has not yet, as far as the forge says. Absent when this read did not ask. */
  requestedReviewers?: PRRequestedReviewer[];
}

export interface PRRequestedReviewer {
  /** A person's or an app's login; a team as `org/team`. */
  login: string;
  avatarUrl?: string;
  isBot?: boolean;
  isTeam?: boolean;
}

export interface PRReviewFileComment {
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  body: string;
  start_line?: number;
  start_side?: "LEFT" | "RIGHT";
}

/**
 * The review event a platform submission carries. GitHub maps these to
 * `APPROVE` / `COMMENT` / `REQUEST_CHANGES`. GitLab posts a note plus
 * discussions, then `approve` or `request_changes` sets the decision separately.
 */
export type PRReviewAction = "approve" | "comment" | "request_changes";

/** Read the untrusted `action` field of a review request; null when invalid. */
export function parsePRReviewAction(value: unknown): PRReviewAction | null {
  return value === "approve" || value === "comment" || value === "request_changes" ? value : null;
}

/** What `/api/pr-action` answers (403) in a review opened with `--agent-only`. */
export const AGENT_ONLY_REFUSAL = {
  error: "This review was opened with --agent-only, so nothing is posted to the pull request. Send it to the agent instead.",
  code: "agent_only",
} as const;

/**
 * A comment on a whole file rather than a line (#1599). GitHub posts it as a
 * file-level review thread, GitLab as a file discussion; Bitbucket folds it into the body.
 */
export interface PRReviewFileLevelComment {
  path: string;
  body: string;
}

/**
 * Read the untrusted `fileLevelComments` field of a review request. Keeps only
 * entries with a non-empty string path and body; anything else is dropped.
 */
export function parseFileLevelComments(value: unknown): PRReviewFileLevelComment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): PRReviewFileLevelComment[] => {
    if (typeof item !== "object" || item === null) return [];
    const { path, body } = item as Record<string, unknown>;
    return typeof path === "string" && path.length > 0 && typeof body === "string" && body.trim().length > 0
      ? [{ path, body }]
      : [];
  });
}

/** A review's notes on the PR description and on PR comments, which are never in its `annotations`. */
export interface PRNoteLists {
  descriptionAnnotations?: unknown[];
  commentAnnotations?: unknown[];
}

/** The non-empty note lists of a decision, so a review without such notes gets no extra keys. */
export function readPRNoteLists(value: { descriptionAnnotations?: unknown; commentAnnotations?: unknown }): PRNoteLists {
  const { descriptionAnnotations, commentAnnotations } = value;
  return {
    ...(Array.isArray(descriptionAnnotations) && descriptionAnnotations.length > 0 && { descriptionAnnotations }),
    ...(Array.isArray(commentAnnotations) && commentAnnotations.length > 0 && { commentAnnotations }),
  };
}

/** The platform link of a PR comment, a review or a thread (its first comment's), when there is one. */
export function findPRCommentUrl(context: PRContext, commentId: string): string | undefined {
  const entry =
    [...context.comments, ...context.reviews, ...context.reviewThreads.flatMap((thread) => thread.comments)]
      .find((comment) => comment.id === commentId) ??
    context.reviewThreads.find((thread) => thread.id === commentId)?.comments[0];
  return entry?.url || undefined;
}

/** One inline comment that GitLab did not accept, paired with its safe error text. */
export interface PRReviewCommentFailure {
  comment: PRReviewFileComment;
  error: string;
}

/**
 * Exact mutation that is safe after a partial platform submission.
 *
 * The review body is absent unless the platform reports it was NOT posted
 * (`body`, Bitbucket only: the general comment goes after the inline ones, so
 * inline comments can land while the general comment fails).
 */
export interface PRReviewRetry {
  /**
   * `approve` / `request_changes` when the decision mutation itself failed
   * (GitLab or Bitbucket approve or request-changes); `comment` when only
   * inline comments (and possibly the unposted general comment) remain.
   */
  action: PRReviewAction;
  fileComments: PRReviewFileComment[];
  /** The general comment that still has to be posted (never one already posted). */
  body?: string;
}

/** A platform review for which every requested mutation completed. */
export interface PRReviewSubmissionComplete {
  status: "complete";
  /**
   * What went when it is not what was asked: `comment` when a GitLab older
   * than 18.9 has no request-changes, so the review stays a plain comment.
   */
  postedAs?: "comment";
}

/**
 * A GitLab review that mutated the MR but did not complete every requested
 * mutation. Callers must use `retry` instead of replaying the original review.
 */
export interface PRReviewSubmissionPartial {
  status: "partial";
  postedFileCommentCount: number;
  failedFileComments: PRReviewCommentFailure[];
  reviewBodyPosted: boolean;
  /** Outcome of the decision mutation (approve, or Bitbucket's request-changes). */
  approval: "not-requested" | "succeeded" | "failed";
  approvalError?: string;
  /** Why the general comment failed (Bitbucket; `retry.body` then carries it). */
  reviewBodyError?: string;
  recoveryFile?: string;
  /** As `PRReviewSubmissionComplete.postedAs`: the decision already went as a comment. */
  postedAs?: "comment";
  retry: PRReviewRetry;
}

/** Caller-visible result of posting a review to GitHub or GitLab. */
export type PRReviewSubmissionResult =
  | PRReviewSubmissionComplete
  | PRReviewSubmissionPartial;

export type PRDiffScope = "layer" | "full-stack";

export interface PRDiffScopeOption {
  id: PRDiffScope;
  label: string;
  description: string;
  enabled: boolean;
}

export interface PRStackInfo {
  isStacked: boolean;
  baseBranch: string;
  defaultBranch?: string;
  label: string;
  source: "branch-inferred" | "tree-discovered" | "github-native" | "gitlab-native" | "graphite" | "ghstack";
}

export interface PRStackNode {
  branch: string;
  number?: number;
  title?: string;
  url?: string;
  isCurrent: boolean;
  isDefaultBranch: boolean;
  state?: 'open' | 'merged' | 'closed';
}

export interface PRStackTree {
  nodes: PRStackNode[];
}

export interface PRListItem {
  id: string;
  number: number;
  title: string;
  author: string;
  url: string;
  baseBranch: string;
  state: 'open' | 'closed' | 'merged';
}

// --- Platform Capabilities ---

/**
 * What one PR platform supports. The review UI reads this instead of
 * branching on platform names, so a platform that lacks a feature has it
 * hidden rather than failing (#1583). Server dispatch lives in pr-provider.ts.
 */
export interface PRPlatformCapabilities {
  /** Human label: "GitHub", "GitLab", "Bitbucket". */
  label: string;
  /** "PR" or "MR". */
  changeLabel: "PR" | "MR";
  /** Prefix of the change number in labels: "#" or "!". */
  numberPrefix: "#" | "!";
  /**
   * The platform records a real request-changes decision. GitHub:
   * REQUEST_CHANGES review; GitLab: `mergeRequestRequestChanges`; Bitbucket:
   * `POST /request-changes`.
   */
  requestChanges: boolean;
  /** The platform always refuses approve from the PR author (GitHub only). */
  selfReviewBlocked: boolean;
  /** The platform refuses request-changes from the PR author (GitHub only). */
  selfRequestChangesBlocked: boolean;
  /** File-scoped comments post as file-level threads (else folded into the body). */
  fileLevelComments: boolean;
  /** Per-file "viewed" state syncs to the platform. */
  viewedSync: boolean;
  /**
   * The PR Artifacts panel (attachments from the PR description and
   * comments) is offered. Off where hosted attachments cannot be fetched.
   */
  artifacts: boolean;
  /** A COMMENT / REQUEST_CHANGES review needs a non-empty body (GitHub). */
  reviewBodyRequired: boolean;
  /**
   * Agent jobs can read the PR through a CLI they are allowed to run (gh /
   * glab). When false, agent prompts carry the diff inline instead of relying
   * on the PR URL.
   */
  agentCliAccess: boolean;
  /** CLI the platform is reached through, or null for a REST-only platform. */
  cli: { name: string; installUrl: string } | null;
}

const PLATFORM_CAPABILITIES: Record<Platform, PRPlatformCapabilities> = {
  github: {
    label: "GitHub",
    changeLabel: "PR",
    numberPrefix: "#",
    requestChanges: true,
    selfReviewBlocked: true,
    selfRequestChangesBlocked: true,
    fileLevelComments: true,
    viewedSync: true,
    artifacts: true,
    reviewBodyRequired: true,
    agentCliAccess: true,
    cli: { name: "gh", installUrl: "https://cli.github.com" },
  },
  gitlab: {
    label: "GitLab",
    changeLabel: "MR",
    numberPrefix: "!",
    requestChanges: true,
    // GitLab lets an author approve their own MR unless the project forbids
    // it; then GitLab refuses and the review shows its answer. Nothing mutes.
    selfReviewBlocked: false,
    // An MR author may mark their own MR as needing changes.
    selfRequestChangesBlocked: false,
    fileLevelComments: true,
    viewedSync: false,
    artifacts: true,
    reviewBodyRequired: false,
    agentCliAccess: true,
    cli: { name: "glab", installUrl: "https://gitlab.com/gitlab-org/cli" },
  },
  bitbucket: {
    label: "Bitbucket",
    changeLabel: "PR",
    numberPrefix: "#",
    requestChanges: true,
    // Bitbucket Cloud lets an author approve their own PR (the approval just
    // does not count toward merge checks), so nothing is muted.
    selfReviewBlocked: false,
    selfRequestChangesBlocked: false,
    // Bitbucket supports file comments, but posting them one by one outside the
    // partial-retry contract is not worth the risk yet: they fold into the body.
    fileLevelComments: false,
    viewedSync: false,
    // Bitbucket-hosted attachments need the API token, which the artifact
    // fetch path does not carry: no artifacts panel yet.
    artifacts: false,
    reviewBodyRequired: false,
    agentCliAccess: false,
    cli: null,
  },
  forgejo: {
    label: "Forgejo",
    changeLabel: "PR",
    numberPrefix: "#",
    // `event: "REQUEST_CHANGES"` on POST /pulls/{n}/reviews.
    requestChanges: true,
    // Forgejo answers 422 to approve and to request-changes on your own PR
    // ("approve your own pull is not allowed" / "reject your own pull ...").
    selfReviewBlocked: true,
    selfRequestChangesBlocked: true,
    // File-level comments fold into the body until the review post supports them.
    fileLevelComments: false,
    viewedSync: false,
    // Attachments and raw files load from the instance's own origin, with the
    // configured token when there is one (see pr-artifact-document.ts).
    artifacts: true,
    // REQUEST_CHANGES needs a body; COMMENT needs a body or an inline comment.
    reviewBodyRequired: true,
    agentCliAccess: false,
    cli: null,
  },
};

// --- Label Helpers ---
// Accept either PRRef or PRMetadata (both have `platform` discriminant)

type HasPlatform = PRRef | PRMetadata | { platform: Platform };

/** Capabilities of the platform a ref or metadata belongs to. */
export function getPRPlatformCapabilities(m: HasPlatform): PRPlatformCapabilities {
  return PLATFORM_CAPABILITIES[m.platform] ?? PLATFORM_CAPABILITIES.github;
}

/** "GitHub", "GitLab" or "Bitbucket" */
export function getPlatformLabel(m: HasPlatform): string {
  return getPRPlatformCapabilities(m).label;
}

/** "PR" or "MR" */
export function getMRLabel(m: HasPlatform): string {
  return getPRPlatformCapabilities(m).changeLabel;
}

/** The PR/MR number (GitLab's `iid`). */
export function getPRNumber(m: PRRef | PRMetadata): number {
  return m.platform === "gitlab" ? m.iid : m.number;
}

/** "#123" or "!42" */
export function getMRNumberLabel(m: PRRef | PRMetadata): string {
  return `${getPRPlatformCapabilities(m).numberPrefix}${getPRNumber(m)}`;
}

/** `scheme://host` of a Forgejo instance; the scheme is https unless the ref says http. */
export function getForgejoOrigin(m: ForgejoPRRef | ForgejoPRMetadata): string {
  return `${m.scheme ?? "https"}://${m.host}`;
}

/** "owner/repo", "group/project" or "workspace/repo" */
export function getDisplayRepo(m: PRRef | PRMetadata): string {
  if (m.platform === "github" || m.platform === "forgejo") return `${m.owner}/${m.repo}`;
  if (m.platform === "bitbucket") return `${m.workspace}/${m.repo}`;
  return m.projectPath;
}

/**
 * A link to lines of a file at the PR's head commit, for comments the
 * platform cannot take inline (lines outside the PR's diff): GitHub
 * `blob/<sha>/<path>#L10-L11`, GitLab `-/blob/<sha>/<path>#L10-11`, Bitbucket
 * `src/<sha>/<path>#lines-10:11`.
 */
export function prBlobPermalink(m: PRMetadata, path: string, lineStart: number, lineEnd: number): string {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const sha = encodeURIComponent(m.headSha);
  const host = m.host.replace(/\/+$/, "");
  const single = lineStart === lineEnd;
  if (m.platform === "github") {
    return `https://${host}/${m.owner}/${m.repo}/blob/${sha}/${encodedPath}#L${lineStart}${single ? "" : `-L${lineEnd}`}`;
  }
  if (m.platform === "gitlab") {
    return `https://${host}/${m.projectPath}/-/blob/${sha}/${encodedPath}#L${lineStart}${single ? "" : `-${lineEnd}`}`;
  }
  if (m.platform === "forgejo") {
    const origin = `${m.scheme ?? "https"}://${host}`;
    return `${origin}/${m.owner}/${m.repo}/src/commit/${sha}/${encodedPath}#L${lineStart}${single ? "" : `-L${lineEnd}`}`;
  }
  return `https://${host}/${m.workspace}/${m.repo}/src/${sha}/${encodedPath}#lines-${lineStart}${single ? "" : `:${lineEnd}`}`;
}

/** Reconstruct a PRRef from metadata */
export function prRefFromMetadata(m: PRMetadata): PRRef {
  if (m.platform === "github") {
    return { platform: "github", host: m.host, owner: m.owner, repo: m.repo, number: m.number };
  }
  if (m.platform === "bitbucket") {
    return { platform: "bitbucket", host: m.host, workspace: m.workspace, repo: m.repo, number: m.number };
  }
  if (m.platform === "forgejo") {
    return {
      platform: "forgejo",
      host: m.host,
      ...(m.scheme ? { scheme: m.scheme } : {}),
      owner: m.owner,
      repo: m.repo,
      number: m.number,
    };
  }
  return { platform: "gitlab", host: m.host, projectPath: m.projectPath, iid: m.iid };
}

export function isSameProject(a: PRRef, b: PRRef): boolean {
  if (a.platform !== b.platform) return false;
  if (a.platform === "github" && b.platform === "github") {
    return a.host === b.host && a.owner === b.owner && a.repo === b.repo;
  }
  if (a.platform === "gitlab" && b.platform === "gitlab") {
    return a.host === b.host && a.projectPath === b.projectPath;
  }
  if (a.platform === "bitbucket" && b.platform === "bitbucket") {
    // Bitbucket workspace and repository slugs are case-insensitive.
    return a.host === b.host
      && a.workspace.toLowerCase() === b.workspace.toLowerCase()
      && a.repo.toLowerCase() === b.repo.toLowerCase();
  }
  if (a.platform === "forgejo" && b.platform === "forgejo") {
    // Host names and Forgejo owner/repo names are case-insensitive; http and https are different instances.
    return a.host.toLowerCase() === b.host.toLowerCase()
      && (a.scheme ?? "https") === (b.scheme ?? "https")
      && a.owner.toLowerCase() === b.owner.toLowerCase()
      && a.repo.toLowerCase() === b.repo.toLowerCase();
  }
  return false;
}

/** CLI tool name for the platform ("" for a REST-only platform such as Bitbucket). */
export function getCliName(ref: PRRef): string {
  return getPRPlatformCapabilities(ref).cli?.name ?? "";
}

/** Install URL for the platform CLI ("" for a REST-only platform). */
export function getCliInstallUrl(ref: PRRef): string {
  return getPRPlatformCapabilities(ref).cli?.installUrl ?? "";
}

/**
 * Where a local checkout fetches the PR head from. GitHub and GitLab publish
 * the head as a ref on the base repository; Bitbucket has no such ref, so the
 * source branch is fetched — from the fork when the PR comes from one.
 * `remote` null means the base repository's `origin`.
 */
export function getPRHeadFetchSpec(m: PRMetadata): { remote: string | null; ref: string } {
  if (m.platform === "github") return { remote: null, ref: `refs/pull/${m.number}/head` };
  if (m.platform === "gitlab") return { remote: null, ref: `refs/merge-requests/${m.iid}/head` };
  // Forgejo publishes the head, forks included, as refs/pull/N/head on the base repository.
  if (m.platform === "forgejo") return { remote: null, ref: `refs/pull/${m.number}/head` };
  if (m.headBranch.startsWith("-") || m.headBranch.includes("..")) {
    throw new Error(`Invalid source branch: ${m.headBranch}`);
  }
  const ref = `refs/heads/${m.headBranch}`;
  if (m.sourceRepo && m.sourceRepo.toLowerCase() !== `${m.workspace}/${m.repo}`.toLowerCase()) {
    return { remote: `https://${m.host}/${m.sourceRepo}.git`, ref };
  }
  return { remote: null, ref };
}

/**
 * Command that clones the PR's base repository shallowly without a checkout
 * (the cross-repo `--local` path). `env` holds overrides to merge over the
 * process environment, or is absent when none are needed.
 */
export function getPRCloneCommand(
  m: PRMetadata,
  dest: string,
): { argv: string[]; env?: Record<string, string> } {
  if (m.platform === "bitbucket") {
    // Plain git: Bitbucket has no gh-like CLI. The user's own git credentials
    // (credential helper) authenticate private repositories; the API token is
    // never put on a command line. No terminal prompt: this runs in the
    // background.
    return {
      argv: ["git", "clone", "--depth=1", "--no-checkout", "--", `https://${m.host}/${m.workspace}/${m.repo}.git`, dest],
      env: { GIT_TERMINAL_PROMPT: "0" },
    };
  }
  if (m.platform === "forgejo") {
    // Plain git, like Bitbucket: no CLI, and the API token never goes on a command line.
    return {
      argv: ["git", "clone", "--depth=1", "--no-checkout", "--", `${getForgejoOrigin(m)}/${m.owner}/${m.repo}.git`, dest],
      env: { GIT_TERMINAL_PROMPT: "0" },
    };
  }
  const cli = m.platform === "github" ? "gh" : "glab";
  // gh/glab repo clone doesn't accept --hostname; set GH_HOST/GITLAB_HOST env instead
  const isDefaultHost = m.host === "github.com" || m.host === "gitlab.com";
  return {
    argv: [cli, "repo", "clone", getDisplayRepo(m), dest, "--", "--depth=1", "--no-checkout"],
    ...(isDefaultHost ? {} : { env: m.platform === "github" ? { GH_HOST: m.host } : { GITLAB_HOST: m.host } }),
  };
}

/**
 * One side of a PR file as raw bytes (code-review image preview). Transport
 * failures other than "not found" throw, so the endpoint can answer 502.
 */
export type PRFileBytesResult =
  | { kind: "ok"; bytes: Uint8Array; etag?: string }
  | { kind: "missing" }
  | { kind: "too-large"; size: number };

/** Every file path of one commit from a platform tree API (All files without a checkout). */
export interface PRTreeResult {
  paths: string[];
  /** The platform stopped listing before the end (GitHub's ~100k-entry cap). */
  truncated: boolean;
}

/** Decode a platform API base64 payload (GitHub wraps it at 60 columns). */
export function decodeBase64Bytes(value: string): Uint8Array {
  const clean = value.replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * True when a gh/glab failure is the API's "no such file at this ref" (HTTP
 * 404). A missing CLI ("gh: command not found") is a transport failure, not a
 * missing file, so only the status code counts.
 */
export function isNotFoundCommandFailure(stderr: string): boolean {
  return /\bHTTP 404\b|\b404 Not Found\b/i.test(stderr);
}

/** Encode a file path for use in platform API URLs */
export function encodeApiFilePath(filePath: string): string {
  return encodeURIComponent(filePath);
}

// --- URL Parsing ---

/** The public hosts of the other platforms: never a Forgejo instance. */
const NOT_FORGEJO_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org"]);
/** A Forgejo host as a URL may write it: a DNS name or IPv4 address, or a bracketed IPv6 literal, then an optional port. */
const FORGEJO_HOST = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;
/** A Forgejo owner or repository name. */
const FORGEJO_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * True when `host` is one the API origin is built from exactly as written:
 * only name characters (never a backslash, which a URL parser reads as `/`),
 * no trailing dot, the same host after the URL parser reads it (so no
 * shorthand IP form and no default port it would drop), and none of the other
 * platforms' public hosts.
 */
function isForgejoHost(scheme: string, host: string): boolean {
  if (!FORGEJO_HOST.test(host)) return false;
  const name = host.toLowerCase().replace(/:\d+$/, "");
  if (name.endsWith(".")) return false;
  try {
    if (new URL(`${scheme}://${host}`).host !== host.toLowerCase()) return false;
  } catch {
    return false;
  }
  return !NOT_FORGEJO_HOSTS.has(name.replace(/\.+$/, "").replace(/^www\./, ""));
}

const isForgejoName = (name: string) => FORGEJO_NAME.test(name) && name !== "." && name !== "..";

/**
 * Parse a PR/MR URL into its components. Auto-detects platform.
 *
 * Handles:
 * - GitHub: https://github.com/owner/repo/pull/123[/files|/commits]
 * - GitHub Enterprise: https://ghe.company.com/owner/repo/pull/123
 * - GitLab: https://gitlab.com/group/subgroup/project/-/merge_requests/42[/diffs]
 * - Self-hosted GitLab: https://gitlab.mycompany.com/group/project/-/merge_requests/42
 *
 * - Bitbucket Cloud: https://bitbucket.org/workspace/repo/pull-requests/7[/diff|/overview]
 * - Forgejo / Gitea, any host but the three above: https://codeberg.org/owner/repo/pulls/5
 *
 * GitLab is checked first because `/-/merge_requests/` is unambiguous,
 * while `/pull/` could theoretically appear on any host. Bitbucket is matched
 * only on bitbucket.org (Bitbucket Data Center uses a different URL shape
 * and API, and is not supported).
 */
export function parsePRUrl(url: string): PRRef | null {
  if (!url) return null;

  // Bitbucket Cloud: https://bitbucket.org/{workspace}/{repo}/pull-requests/{id}[/...]
  const bbMatch = url.match(
    /^https?:\/\/(?:www\.)?bitbucket\.org\/([^/?#]+)\/([^/?#]+)\/pull-requests\/(\d+)(?:[/?#]|$)/i,
  );
  if (bbMatch) {
    return {
      platform: "bitbucket",
      host: "bitbucket.org",
      workspace: bbMatch[1],
      repo: bbMatch[2],
      number: parseInt(bbMatch[3], 10),
    };
  }

  // GitLab: https://{host}/{projectPath}/-/merge_requests/{iid}[/...]
  // Checked first — `/-/merge_requests/` is the most specific pattern.
  const glMatch = url.match(
    /^https?:\/\/([^/]+)\/(.+?)\/-\/merge_requests\/(\d+)/,
  );
  if (glMatch) {
    return {
      platform: "gitlab",
      host: glMatch[1],
      projectPath: glMatch[2],
      iid: parseInt(glMatch[3], 10),
    };
  }

  // GitHub (including GHE): https://{host}/{owner}/{repo}/pull/{number}[/...]
  const ghMatch = url.match(
    /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)/,
  );
  if (ghMatch) {
    return {
      platform: "github",
      host: ghMatch[1],
      owner: ghMatch[2],
      repo: ghMatch[3],
      number: parseInt(ghMatch[4], 10),
    };
  }

  // Forgejo / Gitea: {scheme}://{host}[:{port}]/{owner}/{repo}/pulls/{number}[/...]
  // `/pulls/` (plural) cannot collide with GitHub's `/pull/`. Read last, so
  // every URL another platform reads parses exactly as it did before. The host
  // and names are checked strictly (isForgejoHost, isForgejoName) because the
  // API URL and a checkout folder are built from them: no credentials, no
  // backslash, no `..`, and never github.com, gitlab.com or bitbucket.org,
  // where such a path is no Forgejo PR and stays unparsed, as it always was.
  const fjMatch = url.match(
    /^(https?):\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/pulls\/(\d+)(?:[/?#]|$)/,
  );
  if (fjMatch && isForgejoHost(fjMatch[1], fjMatch[2]) && isForgejoName(fjMatch[3]) && isForgejoName(fjMatch[4])) {
    const ref: ForgejoPRRef = {
      platform: "forgejo",
      host: fjMatch[2],
      owner: fjMatch[3],
      repo: fjMatch[4],
      number: parseInt(fjMatch[5], 10),
    };
    if (fjMatch[1] === "http") ref.scheme = "http";
    return ref;
  }

  return null;
}
