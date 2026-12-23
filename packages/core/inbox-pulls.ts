/**
 * Pull requests in the Inbox (approval "inbox-code-review-direction", items 4
 * and 5; concept B, take 1): the shapes the server answers and the pure rules
 * the window and the server share. Browser-safe, no dependencies. Reached
 * through `@plannotator/core/inbox-types`, so core's export map is unchanged.
 *
 * - A pull request (GitHub) or merge request (GitLab) as the Inbox reads it
 *   from the person's own `gh` / `glab` (`InboxPull`).
 * - Stacks (`inboxPullStacks`): a PR whose base branch is another open PR's
 *   head branch, in the same repository, is the next layer of that PR's
 *   stack. A merged PR whose head is still the base of a stack's lowest open
 *   layer sits under it. Every other open PR is a stack of one.
 * - Whose move it is (`inboxPullMove`, `inboxPullItems`, `inboxPullGroups`):
 *   On you, Ready to land, or waiting on others.
 */

import { forgeRefKey } from "./forge-ref-card";
import type { InboxPullRiskJudgment } from "./inbox-pull-risk";

export type InboxPullPlatform = "github" | "gitlab" | "bitbucket";
export type InboxPullState = "open" | "draft" | "merged" | "closed";
export type InboxPullChecks = "success" | "failure" | "pending";
export type InboxPullReview = "approved" | "changes_requested" | "review_required";

/** One pull request (or merge request) the person's CLI found for them. */
export interface InboxPull {
  /** `host/owner/repo#n` lowercased (GitLab adds `:pull`): the hover cards' key (`forgeRefKey`). */
  key: string;
  platform: InboxPullPlatform;
  host: string;
  /** `owner/repo` (GitLab: the project's full path). */
  repo: string;
  number: number;
  url: string;
  title: string;
  /** The author's login, or null when the forge did not say. */
  author: string | null;
  /** The person (the CLI's signed-in account) wrote it. */
  mine: boolean;
  author_member?: true;
  /** Review was requested from the person (or one of their teams). */
  requested: boolean;
  /** The person is one of its assignees (GitHub `assignee:@me`, GitLab `assignedMergeRequests`); absent from an older Inbox. */
  assigned?: boolean;
  state: InboxPullState;
  /** The branch it merges into. */
  base: string;
  /** Its own branch. */
  head: string;
  /** The repository its head branch lives in (`owner/repo`); another one is a fork. Null when unknown. */
  head_repo: string | null;
  /**
   * Its head commit as the list read it (GitHub `headRefOid`, GitLab `diffHeadSha`): a review posted to the forge
   * from the Inbox is pinned to it. Absent or null when unknown (an older Inbox, a forge that did not say).
   */
  head_sha?: string | null;
  additions: number;
  deletions: number;
  files: number;
  review: InboxPullReview | null;
  /** Who approved it first, when someone did. */
  approved_by: string | null;
  /** The people (or teams) asked to review who have not yet, at most a few. */
  reviewers: string[];
  /** The latest commit's checks (GitHub's rollup, GitLab's head pipeline); null when none ran. */
  checks: InboxPullChecks | null;
  /** The forge says it conflicts with its base branch (GitHub `mergeable: CONFLICTING`, GitLab `conflicts`); absent when unknown. */
  conflicts?: boolean;
  /** Its repository's default branch as the forge answered it (GitHub `defaultBranchRef`, GitLab `rootRef`); absent when unknown. */
  default_branch?: string;
  updated_at: string;
  merged_at: string | null;
  /**
   * The merged board only (`?machines=1`): the `ibx_` id of the linked machine that listed it, whose gh / glab reads
   * and changes it. Absent on this Inbox's own, and on a PR both list.
   */
  machine?: string;
  /** The head the person last opened this PR at, on the machine that lists it (server's inbox-pull-looked.ts); absent when never. */
  looked?: InboxPullLooked;
}

/** A look at a PR: the head commit shown and when, in ms since the epoch. */
export interface InboxPullLooked {
  sha: string;
  at: number;
}

/**
 * How a PR was tied to an agent's thread: `owner`, the person handed it to an agent (or launched one for it) and
 * the Inbox keeps that choice; `url`, the PR's link in an agent's own message in a project of the PR's repository
 * (the agent opened it). Nothing else ties a PR to a thread: no branch guess, and the Board is never needed.
 */
export type InboxPullLinkVia = "owner" | "url";

/** A Board card that links a PR: a quiet extra, only while the Board is on. */
export interface InboxPullCard {
  id: string;
  title: string;
  column: string;
}

/** The agent's thread a PR is tied to, read on this computer only. */
export interface InboxPullLink {
  via: InboxPullLinkVia;
  thread_id: string;
  thread_subject: string | null;
  project_id: string;
  /**
   * The agent that last wrote in the thread. `ended`: its session sent with a wake (it polls while it runs) and is not
   * live now, or the session the person handed it to is gone: it stays named, marked ended.
   */
  agent: { host: string | null; session: string | null; name: string | null; ended?: boolean } | null;
  /** The person's hand-off (`via: "owner"`): the session it went to, which Hand again for leaves out with `agent`. */
  handed_to?: string | null;
  /** The agent's last message there: what Reply answers, and its words, cut. */
  last: { message_id: string; preview: string; at: string } | null;
  /**
   * The thread's latest Guided Review, when the agent sent one; `review`: sent for a verdict (it opens as Start review);
   * `session`: the session that sent it (absent from an older Inbox).
   */
  guide: { message_id: string; title: string; steps: number; review: boolean; session?: string | null } | null;
  picture_it_asked_at?: string;
  picture_it_page?: { message_id: string; title: string; at: string; seen?: true };
  /**
   * `owner` only: what the hand-off asked for first (a guided review, or the person's own curation), or `thread`: nothing
   * (a PR page's Start a thread; the thread is the PR's page from then on). Absent for an older choice.
   */
  ask?: InboxPullAsk;
  /**
   * `owner` only: the thread was started from the PR's page (Start a thread), so it is the PR's page; kept when that
   * thread later asks for a guided review (`ask` then `guide`). Absent otherwise.
   */
  page?: true;
}

/** One host the Inbox asked, and as whom. */
export interface InboxPullHost {
  /** `bitbucket`: Bitbucket Cloud, read with its API token (it has no CLI). */
  cli: "gh" | "glab" | "bitbucket";
  host: string;
  login: string | null;
  /**
   * Why this host gave nothing this time; absent when it answered. `refused`: Bitbucket refused its API token;
   * `token_command`: the command that prints that token failed (no PRs shown for either).
   */
  error?: "rate_limited" | "unavailable" | "refused" | "token_command";
  /** With `error`: when the answer still shown for this host was read; absent when there is none (its PRs are not shown). */
  last_read?: string;
  /**
   * Why the Others read (every open PR of the projects' repositories, a read of its own) gave nothing this time; the
   * person's own lists are unaffected. Absent when it answered.
   */
  others_error?: "rate_limited" | "unavailable";
  /** With `others_error`: when the Others answer still shown was read; absent when there is none (Others is not shown). */
  others_last_read?: string;
  /** The Others read is running in the background (the list never waits for it): ask again shortly for its answer. */
  others_pending?: true;
  /**
   * The reads found more open PRs than they take: `shown`, the host's open PRs in this list; `total`, how many there
   * are. Null `total`: not known (the person's own searches were not limited to the projects' repositories, or Others
   * searched only the most active ones). `of: "others"`: only Others left PRs out; the person's own lists are whole.
   * `url`: the forge's own page of the search (or repository) that stopped at its ceiling; absent from an older Inbox.
   * `partly`: the forge refused one of the person's own searches (a renamed or deleted repository): its rows are the
   * last read, so not every PR was read (`total` null); with `of: "others"` instead, only Others' search was refused.
   */
  capped?: { shown: number; total: number | null; of?: "others"; url?: string; partly?: true };
}

/** A CLI as the Inbox found it: not installed, installed and signed in to no host, or signed in to at least one. */
export type InboxPullCliState = "missing" | "signed_out" | "signed_in";

/** `GET /api/inbox/pulls`. */
export interface InboxPullsAnswer {
  /** When the oldest of the hosts' answers was read; null when no host was asked. */
  fetched_at: string | null;
  hosts: InboxPullHost[];
  pulls: InboxPull[];
  /** By pull key: the agent's thread, when one is tied to it. */
  links: Record<string, InboxPullLink>;
  /** `host/repo` (lowercased) → the Inbox projects on it (two clones of one origin are two projects). */
  projects: Record<string, string[]>;
  /** By pull key: the Board card that links it. Empty while the Board is off (no Board UI then). */
  cards: Record<string, InboxPullCard>;
  /** The CLIs asked which hosts they are signed in to, as found. Absent on an older Inbox. */
  clis?: Partial<Record<"gh" | "glab", InboxPullCliState>>;
  /** Hosts of the projects' origins that no CLI here is signed in to (never asked). Absent on an older Inbox. */
  unsigned?: string[];
  /**
   * The merged board only (`?machines=1`, a machine linked): each linked machine that takes `pulls`, by `ibx_` id.
   * `read_at`: when its board was last read (its PRs are that read's); `pending`: a read is under way, so ask again;
   * `name`: what the person calls it (the bulk Merge confirm says which machine merges).
   * `looked`: it keeps the PR page's look at its PRs (mark `pulls-looked`); an older one is not sent it.
   */
  machines?: Record<string, { read_at: string | null; pending: boolean; name?: string; looked?: true }>;
  /** The merged board only: the linked machines' risk judgments of the PRs they list, by pull key. */
  far_risk?: Record<string, InboxPullRiskJudgment>;
  /**
   * The PRs the person hid on this machine (server's inbox-pull-hidden.ts), newest first: left out of `pulls`, kept
   * here so Reviews can list them with Show again. Absent from an older Inbox.
   */
  hidden?: InboxPullHidden[];
  /** The repositories hidden (every PR in them left out): Hidden lists them too. Absent from an older Inbox. */
  hidden_repos?: InboxRepoHidden[];
  /**
   * The PRs the person marked reviewed on this machine (server's inbox-pull-reviewed.ts), by key: the window's only.
   * Absent from an older Inbox and from a linked machine's read.
   */
  marked_reviewed?: Record<string, InboxPullReviewedMark>;
  /**
   * The person's docket on this machine (server's inbox-pull-docket.ts): the PRs they put in it, by key, with when.
   * The window's only; absent from an older Inbox and from a linked machine's read.
   */
  docket?: Record<string, InboxPullDocketEntry>;
}

/** A PR in the person's docket: when it was put in, ISO. */
export interface InboxPullDocketEntry {
  at: string;
}

/**
 * The person's Reviewed mark on a PR (not a review on the forge, not a review thread): when, ISO, and the head commit
 * it was made at (null when unknown). A PR whose head is another now has new commits since.
 */
export interface InboxPullReviewedMark {
  at: string;
  sha: string | null;
}

/** A PR the person hid from their lists: nothing is done on the forge. `at`: when, ISO. */
export interface InboxPullHidden {
  key: string;
  title: string;
  url: string;
  at: string;
  /** The Inbox thread it belongs to (its review, hand-off or the thread's own PR list), when one does: Hidden opens it. */
  thread_id?: string;
  /** Its head repository (`owner/repo`) when it came from a fork, as the list knew it at hide time: the project rule's fork case. */
  head_repo?: string;
}

/** A repository the person hid from their lists (every PR in it, new ones too): nothing is done on the forge. */
export interface InboxRepoHidden {
  /** `inboxPullRepoKey`: `host/owner/repo`, lowercased. */
  key: string;
  /** Its name as the board showed it. */
  label: string;
  at: string;
}

/** A PR key's repository key (`host/owner/repo#12` → `host/owner/repo`; GitLab's `…#12:pull` too). */
export function inboxPullRepoOfKey(key: string): string {
  return key.replace(/#\d+(?::[a-z]+)?$/, "").toLowerCase();
}

/** `GET /api/inbox/pulls/diff`: the patch of one layer, or of the stack up to that layer. */
/** Where a reviewer stands: their last review that counts, or asked and not yet. */
export type InboxPullReviewState = 'approved' | 'changes' | 'commented' | 'waiting';
export type InboxPullCheckState = 'pass' | 'fail' | 'pending';

export interface InboxPullReviewer {
  /** A person's or an app's login; a team as `org/team`. */
  login: string;
  state: InboxPullReviewState;
  bot?: boolean;
  team?: boolean;
}

export interface InboxPullCheck {
  name: string;
  /** The workflow it belongs to, when the forge names one. */
  workflow?: string;
  state: InboxPullCheckState;
  /** Set when it passed by not running: "Skipped", "Neutral". */
  note?: string;
  /** Its page on the forge: https only. */
  url?: string;
}

export interface InboxPullDetailComment {
  id: string;
  /** Empty when the account is gone. */
  author: string;
  bot?: boolean;
  /** When: ISO 8601, or empty when the forge did not say. */
  at: string;
  body: string;
  url: string;
  /** A comment on a line of a file. */
  file?: string;
  line?: number;
  /** The forge hides this comment (GitHub's "minimized"): its reason in lower case ("off-topic", "outdated"), or "" when it gave none. */
  hidden?: string;
}

/**
 * A discussion on the PR's code, as the forge keeps it: where it is and its comments in order. Drawn on the line it is
 * about in the PR page (`line` on `side`, `start_line` first when it spans lines); one with no line there sits at the
 * top of its file.
 */
export interface InboxPullThread {
  id: string;
  file: string;
  /** Its last line on the PR's current code; null when a push moved past it (`outdated`) or it is on the whole file. */
  line: number | null;
  start_line: number | null;
  /** `old`: a removed line (the PR's base); `new`: an added or unchanged line (its head). */
  side: 'old' | 'new';
  resolved: boolean;
  /** A push changed its lines since it was written (GitHub only; GitLab does not say). */
  outdated: boolean;
  /** In order, never empty. `file` and `line` are the thread's. */
  comments: InboxPullDetailComment[];
}

/** `GET /api/inbox/pulls/details`: what the forge has about a PR beside its diff. */
export interface InboxPullDetailsAnswer {
  key: string;
  description: string | null;
  labels: string[];
  reviewers: InboxPullReviewer[];
  checks: InboxPullCheck[];
  comments: InboxPullDetailComment[];
  /** The discussions on the code, each with its comments (also in `comments`, in time order). Absent on an older Inbox. */
  threads?: InboxPullThread[];
  /** The comments on lines could not all be read: the forge failed partway. Not kept; the next opening asks again. */
  threads_incomplete?: boolean;
}

export interface InboxPullDiffAnswer {
  key: string;
  scope: InboxPullDiffScope;
  /** What the diff runs from and to, for the header ("main...retry-schedule"). */
  base: string;
  head: string;
  patch: string;
  /**
   * The head commit this patch is of, read from the forge just before and just after the patch (null when they differ
   * or the forge did not say). The window keeps comments per this head; a review posted from the patch is pinned to it.
   */
  head_sha?: string | null;
  /** The PR's own description as Markdown (a stack's whole diff too: this layer's): null when it has none or the forge did not say. */
  description?: string | null;
  /** The PR's state as the forge said at this read: one merged or closed elsewhere shows so on its open page. Absent: not read. */
  state?: InboxPullState;
  merged_at?: string | null;
}

/**
 * `layer`: the PR's own diff. `stack`: from the branch the lowest open layer is based on to this layer's head.
 * `range` (with `from`, the range's lowest layer's key): from the branch that layer is based on to this layer's head,
 * "Layers i–j" as one diff. `since` (with `from`, the head the person last opened): from that commit to this layer's head.
 */
export type InboxPullDiffScope = "layer" | "stack" | "range" | "since";

/**
 * One changed file's whole text at both ends of its diff, so the viewer's gaps can open. Both null when there is
 * nothing to open into (see `GET /api/inbox/pulls/file`): the diff then shows as it came, with no arrows.
 */
export interface InboxFileContents {
  /** The forge did not answer (rate limited, offline): both texts are null for now, and asking again may work. */
  failed?: true;
  oldContent: string | null;
  newContent: string | null;
}

/** The CLI's answers are this many PRs per search at most. */
export const INBOX_PULLS_SEARCH_MAX = 50;
/** Merged PRs are asked back this many days (to put a stack's merged layers under it). */
export const INBOX_PULLS_MERGED_DAYS = 14;

/**
 * A reopen (the board's Close, then Undo) is taken only for a PR this Inbox closed this recently. The server refuses
 * one past it; the board's Undo line goes when it ends.
 */
export const INBOX_PULL_REOPEN_WINDOW_MS = 5 * 60_000;

/** `#412` on GitHub, `!61` on GitLab. */
export function inboxPullLabel(pull: Pick<InboxPull, "platform" | "number">): string {
  return `${pull.platform === "gitlab" ? "!" : "#"}${pull.number}`;
}

const repoKey = (pull: Pick<InboxPull, "host" | "repo">) => `${pull.host}/${pull.repo}`.toLowerCase();

/** At most this many PRs are handed to one agent at once (a stack's open layers): the owner route refuses more. */
export const INBOX_PULL_OWNER_KEYS_MAX = 20;

const BRANCH_NAME = /^[A-Za-z0-9._\/-]{1,250}$/;
/**
 * A branch name safe to put in a command (a compare) or in words an agent reads: letters, digits and `._/-` only,
 * no `..`, never starting with `-` or `/`. A forge's branch name is its author's text: anything else is left out.
 */
export function inboxPullSafeBranch(name: string): boolean {
  return BRANCH_NAME.test(name) && !name.includes("..") && !name.startsWith("-") && !name.startsWith("/");
}

/**
 * A branch name the Inbox may compare on the forge (the Whole stack diff): any name git itself takes as a branch
 * (`check-ref-format`), so `übersetzung/fehlermeldungen` is one; never starting with `-`, and without the
 * bidirectional and zero-width characters that make one name read as another. It goes into the compare's URL
 * percent-encoded; it is never put in words an agent reads (`inboxPullSafeBranch` decides that).
 */
export function inboxPullCompareBranch(name: string): boolean {
  if (name.length === 0 || new TextEncoder().encode(name).length > 255) return false;
  if (/[\u0000- \u007F~^:?*[\\]/.test(name)) return false;
  if (/[؜​-‏‪-‮⁠-⁩﻿]/.test(name)) return false;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return false;
  if (name.includes("..") || name.includes("//") || name.includes("@{") || name === "@") return false;
  return name.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** The key of a repository on a host, as `InboxPullsAnswer.projects` holds it. */
export function inboxPullRepoKey(host: string, repo: string): string {
  return `${host}/${repo}`.toLowerCase();
}

/** Open or a draft: a PR still to land (a merged or closed one is done). The one open-PR rule: the server, the stacks, the window. */
export function inboxPullIsOpen(pull: Pick<InboxPull, "state">): boolean {
  return pull.state === "open" || pull.state === "draft";
}
/** A head branch in the repository itself (a fork's branch of the same name is another branch). */
const ownHead = (pull: InboxPull) => pull.head_repo === null || pull.head_repo.toLowerCase() === pull.repo.toLowerCase();

/** A stack: its layers from the bottom (merged first, then the lowest open layer) to the top. */
export interface InboxPullStack {
  /** The top layer's key: one stack, one id, while its top stays. */
  id: string;
  platform: InboxPullPlatform;
  host: string;
  repo: string;
  /** Bottom to top: depth order, siblings by number (a fork's second branch may come after the first's upper layers). */
  layers: InboxPull[];
  /**
   * By layer key: the key of the layer it sits on (its base is that layer's head, a merged layer between included),
   * null for the bottom layer. The one source of the stack's shape: never read it from `layers`' order.
   */
  parents: Record<string, string | null>;
  /** The branch the bottom layer merges into (`main`). */
  base: string;
  /**
   * The branch the lowest open layer is based on: "Whole stack" runs from it, so layers already merged (a squash
   * merge leaves their commits under the open ones) are not read again. `base` when no layer is merged.
   */
  open_base: string;
}

/** Long-lived branches: a merged PR from one of them (a release `develop → main`) is never a stack's bottom layer. */
const LONG_LIVED = /^(main|master|trunk|develop|dev|staging|production|release([/-].*)?)$/;
/** A repository's usual trunk names, when the forge did not say its default branch. */
const TRUNK = /^(main|master)$/;
const MERGED_STACK_LOOKBACK = 5;

/** A long-lived branch (`main`, `develop`, `release/…`): what a stack's bottom layer lands on. */
export function inboxPullLongLived(branch: string): boolean {
  return LONG_LIVED.test(branch);
}

/**
 * The stacks among the PRs: one per chain of open PRs where each one's base is
 * the head of the one under it, in the same repository; every other open PR is
 * a stack of one. Merged PRs whose head is still the base of a stack's lowest
 * open layer go under it (at most 5), unless that head is a long-lived branch
 * or the base of another open PR outside the stack (then it is a shared
 * branch, not a layer). A merged PR in the middle (merged into the branch of a
 * PR still open) keeps the layers above it on that open PR: the stack runs
 * from the open one up, the merged one between. Closed PRs, and merged PRs
 * under no stack, are left out. A branch with two PRs on it (a tree) is one
 * stack, its layers in depth order, siblings by number. Two open PRs from one
 * branch (a backport): the layers based on that branch sit on the one into a
 * long-lived branch, else on the lower number. Stacks come in the PRs' order
 * of their top layers.
 */
export function inboxPullStacks(pulls: readonly InboxPull[]): InboxPullStack[] {
  const seen = new Set<string>();
  const unique = pulls.filter((pull) => (seen.has(pull.key) ? false : (seen.add(pull.key), true)));
  const open = unique.filter(inboxPullIsOpen);
  const merged = unique.filter((pull) => pull.state === "merged");
  const headOf = new Map<string, InboxPull>();
  // The PR a branch's layers sit on, when two open PRs come from one branch (a backport: a second PR from the same
  // branch, into a release branch): the one into the repository's trunk (its default branch when the forge said,
  // else main or master), then into another long-lived branch, then the lowest number, whatever the order.
  const rank = (pull: InboxPull) => ((pull.default_branch ? pull.base === pull.default_branch : TRUNK.test(pull.base)) ? 0 : LONG_LIVED.test(pull.base) ? 1 : 2);
  // A PR from the default branch (a bot's back-merge `release → testing-env`) is never a layer: the default branch is
  // a stack's base, so the PRs into it are not stacked on that PR, and that PR sits on no other.
  const fromDefault = (pull: InboxPull) => ownHead(pull) && (pull.default_branch ? pull.head === pull.default_branch : TRUNK.test(pull.head));
  for (const pull of open) {
    if (!ownHead(pull) || fromDefault(pull)) continue;
    const at = `${repoKey(pull)}\u0000${pull.head}`;
    const was = headOf.get(at);
    if (!was || rank(pull) < rank(was) || (rank(pull) === rank(was) && pull.number < was.number)) headOf.set(at, pull);
  }
  /** The open PR a PR sits on, through the merged layers between (a layer merged into an open PR's branch). */
  const parentOf = (pull: InboxPull): { parent: InboxPull; via: InboxPull[] } | null => {
    if (fromDefault(pull)) return null;
    const via: InboxPull[] = [];
    let base = pull.base;
    for (let i = 0; i <= MERGED_STACK_LOOKBACK; i++) {
      const parent = headOf.get(`${repoKey(pull)}\u0000${base}`);
      if (parent) return parent.key !== pull.key ? { parent, via } : null;
      if (i === MERGED_STACK_LOOKBACK) return null;
      const between = merged.find((m) => ownHead(m) && repoKey(m) === repoKey(pull) && m.head === base && !LONG_LIVED.test(m.head) && !via.includes(m));
      if (!between) return null;
      via.unshift(between);
      base = between.base;
    }
    return null;
  };
  const parentPull = (pull: InboxPull) => parentOf(pull)?.parent ?? null;
  const children = new Map<string, { pull: InboxPull; via: InboxPull[] }[]>();
  const roots: InboxPull[] = [];
  for (const pull of open) {
    const found = parentOf(pull);
    // A loop (a's base is b's head and b's base a's head) has no root: its lowest number roots it.
    if (found && !loops(pull, parentPull)) {
      const list = children.get(found.parent.key) ?? [];
      list.push({ pull, via: found.via });
      children.set(found.parent.key, list);
    } else roots.push(pull);
  }
  const stacks: InboxPullStack[] = [];
  for (const root of roots) {
    // Depth order, siblings by number: a chain reads bottom to top, a merged layer in the middle under the one above it.
    const layers: InboxPull[] = [];
    const parents: Record<string, string | null> = {};
    let level: { pull: InboxPull; via: InboxPull[]; parent: string | null }[] = [{ pull: root, via: [], parent: null }];
    while (level.length > 0) {
      for (const { pull, via, parent } of level) {
        // The merged layers between sit one on the other, from the open parent up; this layer on the last of them.
        let under = parent;
        for (const m of via) {
          if (!layers.includes(m)) {
            layers.push(m);
            parents[m.key] = under;
          }
          under = m.key;
        }
        layers.push(pull);
        parents[pull.key] = under;
      }
      level = level.flatMap(({ pull }) => [...(children.get(pull.key) ?? [])].sort((a, b) => a.pull.number - b.pull.number).map((c) => ({ ...c, parent: pull.key })));
    }
    const under: InboxPull[] = [];
    let base = root.base;
    for (let i = 0; i < MERGED_STACK_LOOKBACK; i++) {
      const below = merged.find(
        (pull) =>
          ownHead(pull) &&
          repoKey(pull) === repoKey(root) &&
          pull.head === base &&
          !under.includes(pull) &&
          !layers.includes(pull) &&
          !LONG_LIVED.test(pull.head) &&
          !open.some((other) => repoKey(other) === repoKey(root) && other.base === pull.head && !layers.includes(other)),
      );
      if (!below) break;
      under.unshift(below);
      base = below.base;
    }
    // The merged layers under the root sit one on the other, the root on the last of them.
    under.forEach((pull, i) => (parents[pull.key] = i > 0 ? under[i - 1]!.key : null));
    if (under.length > 0) parents[root.key] = under[under.length - 1]!.key;
    const all = [...under, ...layers];
    stacks.push({ id: all[all.length - 1]!.key, platform: root.platform, host: root.host, repo: root.repo, layers: all, parents, base: all[0]!.base, open_base: root.base });
  }
  const order = new Map(unique.map((pull, i) => [pull.key, i]));
  return stacks.sort((a, b) => Math.min(...a.layers.map((l) => order.get(l.key)!)) - Math.min(...b.layers.map((l) => order.get(l.key)!)));
}

/** In a loop of PRs (each one's base the next one's head), the lowest number is the bottom: it takes no parent. */
function loops(pull: InboxPull, parentOf: (pull: InboxPull) => InboxPull | null): boolean {
  const path = [pull];
  let at = parentOf(pull);
  while (at && !path.some((p) => p.key === at!.key)) {
    path.push(at);
    at = parentOf(at);
  }
  if (!at || at.key !== pull.key) return false;
  return pull.number === Math.min(...path.map((p) => p.number));
}

/** The lowest layer still open: the next to land. Null when none is. */
export function inboxPullLandsNext(stack: InboxPullStack): InboxPull | null {
  return stack.layers.find(inboxPullIsOpen) ?? null;
}

/** The layer a layer sits on (`parents`), or null for the bottom one (or a key not in the stack). */
export function inboxPullParent(stack: Pick<InboxPullStack, "layers" | "parents">, key: string): InboxPull | null {
  const parent = stack.parents[key];
  return parent ? (stack.layers.find((l) => l.key === parent) ?? null) : null;
}

/** The layers under a layer, nearest first, down to the bottom: its own line of the stack, never a sibling's. */
export function inboxPullAncestors(stack: Pick<InboxPullStack, "layers" | "parents">, key: string): InboxPull[] {
  const out: InboxPull[] = [];
  let at = inboxPullParent(stack, key);
  while (at && !out.includes(at)) {
    out.push(at);
    at = inboxPullParent(stack, at.key);
  }
  return out;
}

export type InboxPullMove = "on_you" | "ready" | "waiting";

/**
 * Why a PR is where it is; the window turns it into words:
 * - `requested`: a teammate asked for the person's review;
 * - `assigned`: a teammate's PR the person is assigned to;
 * - `agent_ready`: the person's agent opened it (not a draft, its checks done), so the person reviews it;
 * - `running`: the person's agent opened it and its checks still run;
 * - `changes`: a reviewer asked for changes on the person's PR;
 * - `failing`: its checks failed;
 * - `conflicts`: the person's PR conflicts with its base branch (it can't land until that is resolved);
 * - `approved`: approved, checks passed (or none ran);
 * - `approved_running`: approved, checks still running;
 * - `draft`: still a draft;
 * - `review`: the person's PR, waiting on reviewers;
 * - `others`: a teammate's PR in a stack, not asked of the person;
 * - `merged` / `closed`.
 */
export type InboxPullReason =
  | "requested"
  | "assigned"
  | "agent_ready"
  | "running"
  | "changes"
  | "failing"
  | "conflicts"
  | "approved"
  | "approved_running"
  | "draft"
  | "review"
  | "others"
  | "merged"
  | "closed";

/** Whose move one PR is, and why. `linked`: an agent's thread is tied to it. */
export function inboxPullMove(pull: InboxPull, linked: boolean): { move: InboxPullMove; reason: InboxPullReason } {
  if (pull.state === "merged") return { move: "waiting", reason: "merged" };
  if (pull.state === "closed") return { move: "waiting", reason: "closed" };
  if (pull.state === "draft") return { move: "waiting", reason: "draft" };
  if (pull.requested && !pull.mine) return { move: "on_you", reason: "requested" };
  if (pull.assigned && !pull.mine) return { move: "on_you", reason: "assigned" };
  if (!pull.mine) return { move: "waiting", reason: "others" };
  if (pull.review === "changes_requested") return { move: "on_you", reason: "changes" };
  if (pull.checks === "failure") return { move: "on_you", reason: "failing" };
  if (pull.conflicts === true) return { move: "on_you", reason: "conflicts" };
  if (pull.review === "approved") return pull.checks === "pending" ? { move: "waiting", reason: "approved_running" } : { move: inboxPullChecksKnown(pull) ? "ready" : "waiting", reason: "approved" };
  if (linked) return pull.checks === "pending" ? { move: "waiting", reason: "running" } : { move: "on_you", reason: "agent_ready" };
  return { move: "waiting", reason: "review" };
}

/** One row of the list: a stack (one PR or several), whose move it is, and the layer the row speaks of. */
export interface InboxPullItem {
  stack: InboxPullStack;
  move: InboxPullMove;
  /** The layer the row's words are about: the first that is on the person, else the next to land. */
  focus: InboxPull;
  reason: InboxPullReason;
  /** The latest update of any layer. */
  updated_at: string;
}

/**
 * Each stack as one row. A stack is on the person when any open layer is; it
 * is ready to land when its next layer to land is ready; else it waits on
 * others.
 */
export function inboxPullItems(stacks: readonly InboxPullStack[], linked: (pull: InboxPull) => boolean): InboxPullItem[] {
  return stacks.map((stack) => {
    const next = inboxPullLandsNext(stack) ?? stack.layers[stack.layers.length - 1]!;
    // A link on any layer of the stack is the stack's agent.
    const agent = stack.layers.some(linked);
    const moves = stack.layers.filter(inboxPullIsOpen).map((pull) => ({ pull, ...inboxPullMove(pull, agent || linked(pull)) }));
    const onYou = moves.find((m) => m.move === "on_you");
    const lands = moves.find((m) => m.pull.key === next.key) ?? { pull: next, ...inboxPullMove(next, agent) };
    const pick = onYou ?? lands;
    const move: InboxPullMove = onYou ? "on_you" : lands.move === "ready" ? "ready" : "waiting";
    const updated_at = stack.layers.map((l) => l.updated_at).sort().at(-1) ?? next.updated_at;
    return { stack, move, focus: pick.pull, reason: pick.reason, updated_at };
  });
}

export interface InboxPullGroups {
  on_you: InboxPullItem[];
  ready: InboxPullItem[];
  waiting: InboxPullItem[];
}

/** The rows by whose move it is, the latest update first in each group. */
export function inboxPullGroups(items: readonly InboxPullItem[]): InboxPullGroups {
  const byNewest = (a: InboxPullItem, b: InboxPullItem) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0);
  return {
    on_you: items.filter((i) => i.move === "on_you").sort(byNewest),
    ready: items.filter((i) => i.move === "ready").sort(byNewest),
    waiting: items.filter((i) => i.move === "waiting").sort(byNewest),
  };
}

/** A repository path as a forge names one: `owner/repo`, GitLab's groups included. Never `.` or `..`, nor anything a URL could smuggle in. */
const INBOX_PULL_REPO = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/;

/** A pull or merge request's parts from its web address (`/pull/N`, `/pulls/N`, `/-/merge_requests/N`), its key included; null for anything else. */
export function inboxPullRefOfUrl(url: string): { key: string; platform: InboxPull["platform"]; host: string; repo: string; number: number } | null {
  const match = /^https:\/\/([A-Za-z0-9.-]+)\/([^?#]+?)\/(pulls?|-\/merge_requests)\/(\d+)(?:[/?#].*)?$/.exec(url);
  if (!match || !INBOX_PULL_REPO.test(match[2]!)) return null;
  const host = match[1]!.toLowerCase();
  const repo = match[2]!;
  const number = Number(match[4]);
  const platform = match[3] === "-/merge_requests" ? "gitlab" : "github";
  const at = repo.lastIndexOf("/");
  // The key the list gives the same PR.
  const key = forgeRefKey({ platform, host, owner: repo.slice(0, at), repo: repo.slice(at + 1), number, kind: "pull" });
  return { key, platform, host, repo, number };
}

/** A pull key's parts (`host/repo#number`, GitLab's and Bitbucket Cloud's with `:pull`); null for anything else. */
export function inboxPullRefOfKey(key: string): { key: string; platform: InboxPull["platform"]; host: string; repo: string; number: number } | null {
  const match = /^([A-Za-z0-9.-]+)\/(.+)#(\d+)(:pull)?$/.exec(key);
  if (!match || !INBOX_PULL_REPO.test(match[2]!)) return null;
  const host = match[1]!.toLowerCase();
  return { key, platform: match[4] ? (host === "bitbucket.org" ? "bitbucket" : "gitlab") : "github", host, repo: match[2]!, number: Number(match[3]) };
}

/** A pull key's web address, for reading one PR that isn't on the list. */
export function inboxPullUrlOfKey(key: string): string | null {
  const ref = inboxPullRefOfKey(key);
  return ref && `https://${ref.host}/${ref.repo}/${ref.platform === "gitlab" ? "-/merge_requests" : ref.platform === "bitbucket" ? "pull-requests" : "pull"}/${ref.number}`;
}

/**
 * Bitbucket's list says nothing of a PR's size (its diffstat is a read per PR): no "+0 −0" is drawn for it until a read
 * of its diff fills the size in.
 */
export function inboxPullSizeKnown(pull: Pick<InboxPull, "platform" | "files">): boolean {
  return pull.platform !== "bitbucket" || pull.files > 0;
}

/** Bitbucket's checks are not read (`checks` null means unknown there, not "none ran"): it is never "ready to land". */
export function inboxPullChecksKnown(pull: Pick<InboxPull, "platform">): boolean {
  return pull.platform !== "bitbucket";
}

/**
 * Pull and merge request URLs in a message's text, in order, each once, as
 * `host/owner/repo#n` keys' parts. Only https links that name a pull or merge
 * request (`/pull/N`, `/pulls/N`, `/-/merge_requests/N`).
 */
export function inboxPullUrlsIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/https:\/\/[A-Za-z0-9.-]+\/[^\s)<>\]"'`]+?\/(?:pulls?|-\/merge_requests)\/\d+/g)) {
    if (!found.includes(match[0])) found.push(match[0]);
  }
  return found;
}

/** How a PR hand-off's details begin (the window's `pullHandoffMessage` opening): what tells them apart from the words. */
export type InboxPullAsk = "guide" | "custom" | "thread" | "picture_it";
export const INBOX_PULL_ASKS: readonly InboxPullAsk[] = ["guide", "custom", "thread", "picture_it"];
export const isInboxPullAsk = (value: unknown): value is InboxPullAsk => INBOX_PULL_ASKS.includes(value as InboxPullAsk);

export const PULL_DETAILS_START = "You're being asked to help me review and understand a ";
/** How the opening message of one review thread for several PRs begins (the window's `pullsHandoffMessage`). */
export const PULLS_DETAILS_START = "You're being asked to help me review and discuss ";
/** Only a Start a thread's details have this step (`pullHandoffMessage`'s `thread` kind). */
export const PULL_THREAD_STEP = "We discuss it in this thread.";

/**
 * A person's message split into their words and the PR's details that went with them (a PR page's Start a thread),
 * or null for any other message. The details are the LAST block that starts with the hand-off's opening after a blank
 * line and holds the thread's step, so words that quote it stay words, and a hand-off with nothing before it (New
 * review's) is not split. The window folds the details; the server finds the PR a started thread is about by them.
 */
export function splitPullThreadDetails(body: string): { words: string; details: string } | null {
  const at = body.lastIndexOf(`\n\n${PULL_DETAILS_START}`);
  if (at <= 0) return null;
  const words = body.slice(0, at).trimEnd();
  const details = body.slice(at + 2).trimEnd();
  if (!words.trim() || !details.includes(`\nWhat to do\n${PULL_THREAD_STEP}`)) return null;
  return { words, details };
}
