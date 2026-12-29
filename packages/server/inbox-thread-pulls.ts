/**
 * A thread's PRs on the Inbox server (approval "inbox-pr-binding",
 * 2026-11-08): the state reader that keeps each coupled PR's state current,
 * and the window's read and edit.
 *
 *   GET  /api/inbox/threads/:id/pulls → { serverSession, pulls, groups, removed }
 *   POST /api/inbox/threads/:id/pulls { add?, remove?, serverSession } → the same, after the person's change
 *
 * The state reader, kept cheap and safe like the Board's lane marks
 * (inbox-card-marks.ts), whose rules it follows:
 * - GitHub: one `gh api graphql` query per repository for up to
 *   THREAD_PULLS_BATCH (6) of its coupled PRs being read (aliases
 *   `n<number>: pullRequest(number: <number>)`), asking
 *   for the state, title, base and head (stacks are found from those), the
 *   review decision and the head commit's checks. `--hostname` is always
 *   named, and a host other than github.com is asked only when this
 *   computer's own gh is signed in to it (#2187's rule).
 *   Run as gh's active account; when GitHub refuses it, each other account
 *   signed in on that host is tried once through its own token for that
 *   query only, and the one that saw a repo is remembered for it in memory
 *   (the hover cards' rule, #2157).
 * - GitLab, Bitbucket Cloud, Forgejo and Gitea: the hover cards' lookup
 *   (`RefCards`), with its own cap, cache and rate-limit hold. Bitbucket reads
 *   through the review app's API token (`fetchBbPRCard`), since Bitbucket has
 *   no CLI; a Forgejo or Gitea through the review app's token for that host
 *   (`fetchFjPRCard`), and only a host with one (#4700).
 * - Only PRs still in play (open, a draft, or not read yet) are read: merged
 *   and closed are final (one stored without its end is read once more, `ends`). Only on view: when the window lists threads (the
 *   threads not archived), when it reads one thread's PRs, and when an agent
 *   reads the thread (read_thread, `thread_pulls`: inbox-mcp-pulls.ts).
 * - Cache per PR: an answer is fresh for 5 min, a failure for 1 min, and the
 *   window's read of one thread (it opened, or got its focus back) reads what
 *   is older than 30 s. At most 2 forge calls at once, one query per batch at
 *   a time, so a slow GitHub times out one batch, not every PR of a repository;
 *   a failed PR is read again on the first view a minute after. A rate-limit
 *   answer holds that host: 60 s, doubling with each
 *   rate-limit answer in a row up to 15 min, back to 60 s after a read gets
 *   through (Try again reads through the hold).
 * - Why a PR is not read is logged (inbox.log) once when it appears, changes
 *   or clears, failures that set no problem too (inbox-thread-pull-log.ts).
 * - A changed state, title or branch is written on the coupling (the store's
 *   `setThreadPullState`), so rows paint without a forge call and phones and
 *   the device door see it. Checks and the review verdict are kept here only;
 *   a change to them tells the windows (`onLiveChange`, `event: thread-pulls`).
 * - No gh or glab, no Bitbucket token, signed out, a failure or a timeout: nothing is written, the
 *   PR keeps its last state (`unknown` until a first answer), the failure is
 *   kept for 1 min, and nothing nags. Why it failed is kept as a problem
 *   (inbox-thread-pull-problem.ts: one of six tool states in the one table's
 *   words) that the window's card shows under what is known, with the last
 *   answer's checks and review beside it; an agent's text and Grid show no
 *   checks then. A new or cleared problem tells the windows like checks do.
 *   The person's Try again (`GET …/pulls?retry=1`) reads a held failure again
 *   at once. A number GitHub answers is not a pull request (an issue) is read
 *   again only every CLOSED_REREAD_MS.
 * - A PR on several threads (`borrow`): a coupling made after its read, or
 *   while reads failed, takes the state another thread holds before it is
 *   shown; merged there is merged here with no read, any other state still
 *   gets its read.
 * - The window's read never waits on a forge: it answers what is known at
 *   once and reads behind it (a hover once said "Loading" for as long as a
 *   stuck glab ran). Every CLI has a hard deadline (the runner) and no slot is
 *   held forever (`createRefSlots`).
 */

import { goalReleases } from "./inbox-pull-release";
import { forgePullUrl, forgeRefKey, forgeRefLabel, parseForgeRefUrl, type ForgePlatform, type ForgeProjectRemote, type ForgeRefCardData } from "@plannotator/core/forge-ref-card";
import {
  ownGithubRowOffGithub,
  inboxThreadPullGroups,
  inboxThreadPullText,
  inboxThreadPullWire,
  INBOX_THREAD_PULLS_REMOVED_MS,
  parseInboxThreadPullRef,
  parseInboxThreadPullRefs,
  type InboxThreadPull,
  type InboxThreadPullActor,
  type InboxThreadPullChecks,
  type InboxThreadPullRef,
  type InboxThreadPullReview,
  type InboxThreadPullsAnswer,
  type InboxThreadPullState,
} from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { commandByOf, commandSenderOf } from "./inbox-command-by";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { CARD_MARK_FAILURE_MS, CARD_MARK_FRESH_MS, CARD_MARK_REFRESH_MS, CARD_MARKS_MAX_CONCURRENT } from "./inbox-card-marks";
import { sessionLastSawThread } from "./inbox-session-reads";
import type { ProblemDiag } from "@plannotator/core/problem";
import { createToolStatus, type ToolStatus } from "@plannotator/shared/tool-state";
import { githubPullFailure, gitlabPullFailure, type ThreadPullFailure } from "./inbox-thread-pull-problem";
import { threadPullLogLine, threadPullLogState, type ThreadPullSilentFailure } from "./inbox-thread-pull-log";
import { createRefSlots, readOtherGithubAccounts, REF_AUTH_HOSTS_MS, REF_FAILURE_MS, REF_RATE_LIMIT_MS, REF_REPO_ACCOUNTS_MAX, REF_SLOT_BUSY, readCliHosts, refCliRunner, refErrorOf, remember, touch, type CliHosts, type RefCards, type RefCli, type RefRunner } from "./ref-cards";

/** What the reader learns about one PR. */
export interface ThreadPullRead {
  state: InboxThreadPullState;
  title: string | null;
  base: string | null;
  head: string | null;
  checks: InboxThreadPullChecks | null;
  review: InboxThreadPullReview | null;
  /** Merged or closed: when, as the forge says. */
  ended_at?: string | null;
}

/** The batch query for one repository's coupled PRs: what the mark, the stacks and the popover need, nothing else. */
export function githubThreadPullsQuery(numbers: readonly number[]): string {
  const items = numbers
    .map((n) => {
      if (!Number.isSafeInteger(n) || n < 1) throw new Error("thread pulls: a PR number is a whole number");
      return `n${n}: pullRequest(number: ${n}) { state isDraft title baseRefName headRefName reviewDecision mergedAt closedAt commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }`;
    })
    .join("\n    ");
  return `query ThreadPulls($owner: String!, $repo: String!) {\n  repository(owner: $owner, name: $repo) {\n    ${items}\n  }\n}`;
}
if (!/^query\b/.test(githubThreadPullsQuery([1]))) throw new Error("thread pulls: the query must be a query");

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** The repository object of a batch answer, or null when the answer has none (a refusal, or not JSON). */
function githubRepositoryOf(stdout: string): Json | null {
  try {
    const r = obj(obj(JSON.parse(stdout)).data).repository;
    return r && typeof r === "object" ? (r as Json) : null;
  } catch {
    return null;
  }
}

/** One PR from the batch answer's node; null when the node is not a PR the answer describes. */
export function githubThreadPullRead(node: unknown): ThreadPullRead | null {
  const n = obj(node);
  const state: InboxThreadPullState | null = n.state === "MERGED" ? "merged" : n.state === "CLOSED" ? "closed" : n.state === "OPEN" ? (n.isDraft === true ? "draft" : "open") : null;
  if (!state) return null;
  const rollup = obj(obj(obj(obj((obj(n.commits).nodes as unknown[] | undefined)?.[0]).commit).statusCheckRollup)).state;
  const checks: InboxThreadPullChecks | null =
    rollup === "SUCCESS" ? "passing" : rollup === "FAILURE" || rollup === "ERROR" ? "failing" : rollup === "PENDING" || rollup === "EXPECTED" ? "running" : null;
  const review: InboxThreadPullReview | null =
    n.reviewDecision === "APPROVED" ? "approved" : n.reviewDecision === "CHANGES_REQUESTED" ? "changes_requested" : n.reviewDecision === "REVIEW_REQUIRED" ? "review_required" : null;
  return { state, title: str(n.title), base: str(n.baseRefName), head: str(n.headRefName), checks, review, ended_at: str(n.mergedAt) ?? str(n.closedAt) };
}

/** The hover card's data as a read (GitLab, Bitbucket). */
export function cardDataThreadPullRead(data: ForgeRefCardData): ThreadPullRead | null {
  if (data.kind !== "pull") return null;
  const state: InboxThreadPullState | null = data.state === "open" || data.state === "draft" || data.state === "merged" || data.state === "closed" ? data.state : null;
  if (!state) return null;
  const checks = data.pull?.checks?.state;
  return {
    state,
    title: data.title || null,
    base: data.pull?.base || null,
    head: data.pull?.head || null,
    checks: checks === "success" ? "passing" : checks === "failure" ? "failing" : checks === "pending" ? "running" : null,
    review: data.pull?.review ?? null,
    ended_at: data.closedAt || null,
  };
}

/**
 * A sandboxed test's stand-in for the forges (PLANNOTATOR_TEST_FORGE_STATES):
 * each PR's read by its key or by how an agent writes it. Nothing runs.
 */
export type ThreadPullFixture = Readonly<Record<string, Partial<ThreadPullRead>>>;

export interface ThreadPullStates {
  /**
   * What the reader knows now about a PR beyond the stored state (checks, review), or undefined. After a failed read
   * the checks and review are null, unless `kept`: then the last answer's, for a surface that shows them beside the
   * problem (the window's card, `threadPullsAnswer`). An agent's text and Grid never take them as current.
   * `checks_at`: when this Inbox saw the checks change (`CHECKS_SEEN_GAP_MS`), on a read that answered; kept through
   * the failed, silent and "not a PR" reads after it (with null checks), since it is a past observation.
   */
  live(key: string, options?: { kept?: boolean }): { checks: InboxThreadPullChecks | null; review: InboxThreadPullReview | null; checks_at?: string; problem?: ThreadPullFailure["problem"] } | undefined;
  /**
   * What another thread knows of these PRs, written now on the couplings that lack it (no read, no gh): an `unknown`
   * coupling takes the state another thread holds, and any coupling takes merged. The records as they now are.
   */
  borrow(pulls: readonly InboxThreadPull[]): InboxThreadPull[];
  /** The private detail of a PR's last failed read (the tool's last line, exit, time), never sent; undefined when none. */
  diag(key: string): ProblemDiag | null | undefined;
  /**
   * Read the PRs still in play among `pulls` whose answer is not fresh, and
   * write each change on every thread that holds that PR. `refresh`: a read
   * older than 30 s counts as stale (a thread opened, the window's focus);
   * `retry`: the person's Try again, so a held failure is read again too.
   * `ends`: the threads whose merged and closed PRs say when they ended (the Done list's unread rows): one stored
   * without that, by an older Inbox, is read once more. Never throws.
   */
  refresh(pulls: readonly InboxThreadPull[], options?: { refresh?: boolean; retry?: boolean; ends?: ReadonlySet<string> }): Promise<void>;
}

/**
 * Grid's movement (approval "inbox-agent-grid", round 4): a change of a PR's checks is kept with a time only when the
 * read before it was at most this long before, so the time is right to within minutes. A change found after a longer
 * gap (no window looking, an Inbox restart) has no time: when it happened is not known, and none is made up.
 */
export const CHECKS_SEEN_GAP_MS = 2 * CARD_MARK_FRESH_MS;

interface Cached {
  read: ThreadPullRead | null;
  at: number;
  /** The last read that answered, kept through the failures after it: its checks and review stay what is known. */
  known?: ThreadPullRead;
  /** When a read last found the checks changed from the read before, that read close enough (`CHECKS_SEEN_GAP_MS`). */
  checksAt?: number;
  /** Why the last read failed (read null), when known. */
  failure?: ThreadPullFailure;
  /** GitHub answered, and this number is not a pull request there (an issue): read again only every CLOSED_REREAD_MS. */
  notPull?: true;
  /** What the log last said of this PR (`threadPullLogState`): a line is written only when it changes. */
  logged: string | null;
}

/** How the reader's answer for one PR was reached, for the log: a failure that sets no problem, the host's hold. */
interface LandNote {
  silent?: ThreadPullSilentFailure;
  holdMs?: number | null;
  /** A sandboxed test's stand-in read: nothing is logged. */
  quiet?: boolean;
}

export function createThreadPullStates(options: {
  store: InboxStore;
  run?: RefRunner;
  refCards?: RefCards;
  /** The gh / glab status check (default: the hover cards', else one of its own). */
  tools?: ToolStatus;
  now?: () => number;
  fixture?: (() => ThreadPullFixture | null) | null;
  /**
   * A read changed what only this reader keeps (checks, the review verdict) for these threads' PRs: the windows'
   * streams say so (`event: thread-pulls`), since no record is written for it. A changed state, title or branch is
   * a `thread_pull` record already.
   */
  onLiveChange?: (threadIds: readonly string[]) => void;
  /** A project's own origin host (cached; null when not known yet): a host a sign-in command may name. */
  projectHostOf?: (projectId: string) => string | null;
  /** A project's own origin, host and path (cached; null when not known yet): which github.com rows are never read (`ownPathOffGithub`). */
  projectRemoteOf?: (projectId: string) => ForgeProjectRemote | null;
  /** The Inbox's own log (inbox.log): one line when why a PR is not read appears, changes or clears (inbox-thread-pull-log.ts). */
  log?: (line: string) => void;
}): ThreadPullStates {
  const { store } = options;
  const run = options.run ?? refCliRunner;
  const now = options.now ?? Date.now;
  const cache = new Map<string, Cached>();
  const pending = new Map<string, Promise<void>>();
  const holdUntil = new Map<string, number>();
  // PRs a coupling took a state other than merged for from another thread, not read since: they get the read an
  // `unknown` coupling gets (a copied closed, with its old time, is not held to the closed cadence).
  const unread = new Set<string>();
  // A rate-limit answer holds its host, longer each time in a row (60 s, doubling to 15 min), so the reader does not
  // try again into the same burst every minute for hours; the first read that gets through starts it at 60 s again.
  const holdFor = new Map<string, number>();
  /** host/owner/repo → the env of the other GitHub account that could see it (a token, in memory only). */
  const accountFor = new Map<string, Record<string, string>>();
  const rateLimited = (host: string) => {
    // A batch beside it already held the host for this burst: one answer, one step.
    if (now() < (holdUntil.get(host) ?? 0)) return;
    const prev = holdFor.get(host);
    const ms = prev ? Math.min(prev * 2, THREAD_PULLS_RATE_LIMIT_MAX_MS) : REF_RATE_LIMIT_MS;
    holdFor.set(host, ms);
    holdUntil.set(host, now() + ms);
  };
  const tools = options.tools ?? options.refCards?.tools ?? createToolStatus({ run, now });
  const hostsOf = new Map<RefCli, { at: number; ttl: number; hosts: Promise<CliHosts> }>();
  // At most CARD_MARKS_MAX_CONCURRENT reads; never stuck (createRefSlots): a stalled queue fails its reads, kept as failures.
  const slots = createRefSlots(CARD_MARKS_MAX_CONCURRENT);
  const slot = <T>(job: () => Promise<T>): Promise<T> => slots.run(job);

  /** What a CLI says about its hosts, read once per REF_AUTH_HOSTS_MS (none signed in: REF_FAILURE_MS); Try again reads it now. */
  const cliHosts = (cli: RefCli): Promise<CliHosts> => {
    const hit = hostsOf.get(cli);
    if (hit && now() - hit.at < hit.ttl) return hit.hosts;
    const hosts = readCliHosts(run, cli).catch((): CliHosts => ({ signedIn: new Set(), configured: new Set(), missing: false }));
    const entry = { at: now(), ttl: REF_AUTH_HOSTS_MS, hosts };
    hostsOf.set(cli, entry);
    void hosts.then((found) => {
      if (found.signedIn.size === 0) entry.ttl = REF_FAILURE_MS;
    });
    return hosts;
  };

  const fresh = (hit: Cached | undefined, refresh: boolean, retry = false): boolean => {
    if (!hit) return false;
    const age = now() - hit.at;
    if (!hit.read) return !retry && age < (hit.notPull ? CLOSED_REREAD_MS : CARD_MARK_FAILURE_MS);
    return age < (refresh ? CARD_MARK_REFRESH_MS : CARD_MARK_FRESH_MS);
  };

  /** A closed PR is read again while it closed in the last week, and its last read is older than CLOSED_REREAD_MS. */
  const closedDue = (pull: InboxThreadPull, hit: Cached | undefined): boolean => {
    const closedAt = Date.parse(pull.read_at ?? pull.added_at);
    if (!Number.isFinite(closedAt) || now() - closedAt > CLOSED_REREAD_FOR_MS) return false;
    return !hit || now() - hit.at >= CLOSED_REREAD_MS;
  };

  const tellWindows = (key: string) => {
    if (!options.onLiveChange) return;
    const threads = [...new Set(store.threadPullsOfKey(key).map((pull) => pull.thread_id))];
    if (threads.length > 0) options.onLiveChange(threads);
  };

  /** One answer kept, and written on every live coupling of that PR. A failure keeps why (`failure`), when known. */
  const land = (key: string, read: ThreadPullRead | null, failure?: ThreadPullFailure, note: LandNote = {}) => {
    const prev = cache.get(key);
    const before = prev?.read ?? prev?.known;
    const problemBefore = prev?.failure?.problem.code ?? null;
    // Checks seen to change (a push starts a run, a run ends): now, when the last read answered and was close enough
    // to say so. A failed read on either side is not known to have changed: the last change's time stays.
    const lastRead = prev?.read;
    const seen = read && lastRead && lastRead.checks !== read.checks && now() - prev!.at <= CHECKS_SEEN_GAP_MS ? now() : undefined;
    const checksAt = seen ?? (!read || !lastRead || lastRead.checks === read.checks ? prev?.checksAt : undefined);
    const loggedBefore = prev?.logged ?? null;
    const silent = read || failure ? null : (note.silent ?? null);
    const holdMs = read ? null : (note.holdMs ?? null);
    const logged = note.quiet ? loggedBefore : threadPullLogState(read ? null : failure?.problem, silent, holdMs);
    // A failed read never erases what the last answer said: it is kept beside the failure.
    const known = read ?? prev?.known;
    const notPull = !read && !failure && note.silent === "no_entry";
    cache.set(key, { read, at: now(), ...(known ? { known } : {}), ...(failure ? { failure } : {}), ...(notPull ? { notPull: true as const } : {}), ...(checksAt !== undefined ? { checksAt } : {}), logged });
    if (read) unread.delete(key);
    // Why it is not read appeared, changed or cleared: one line in the Inbox's own log, never one per read.
    const line = options.log ? threadPullLogLine({ key, before: loggedBefore, now: logged, problem: read ? null : failure?.problem, silent, holdMs, diag: failure?.diag }) : null;
    if (line) {
      try {
        options.log!(line);
      } catch {
        // A log that cannot be written never stops a read.
      }
    }
    // A problem that appeared, changed or cleared reaches the windows (the card shows it under what is known).
    const problemNow = read ? null : (failure?.problem.code ?? null);
    if (!read) {
      if (problemNow !== problemBefore) tellWindows(key);
      return;
    }
    if ((before?.checks ?? null) !== read.checks || (before?.review ?? null) !== read.review || problemBefore !== null) tellWindows(key);
    for (const pull of store.threadPullsOfKey(key)) {
      try {
        store.setThreadPullState(pull.thread_id, key, read);
      } catch {
        // A write that fails leaves the last state; the next read tries again.
      }
    }
  };

  const readGithub = (host: string, owner: string, repo: string, items: readonly { key: string; number: number; url: string; projectHost: string | null }[], retry: boolean): Promise<void> => {
    const batchKey = `${host}/${owner}/${repo}`.toLowerCase() + "#" + items.map((i) => i.number).sort((a, b) => a - b).join(",");
    const inFlight = pending.get(batchKey);
    if (inFlight) return inFlight;
    const failAll = (error: unknown) => {
      for (const item of items) land(item.key, null, undefined, { silent: error === REF_SLOT_BUSY ? "slot_refused" : "read_threw" });
    };
    /** Every PR of the batch failed: why, per PR (its own page for "Open on GitHub"), outside the slot. */
    const failWhy = async (run: Parameters<typeof githubPullFailure>[0]["run"], rateLimited = false, hosts: CliHosts | null = null) => {
      const why = await Promise.all(
        items.map((item) => githubPullFailure({ tools, host, url: item.url, at: now, run, rateLimited, hosts, projectHosts: item.projectHost ? [item.projectHost] : [] }).catch(() => undefined)),
      );
      const holdMs = holdFor.get(host) ?? null;
      items.forEach((item, i) => land(item.key, null, why[i], { silent: "reason_threw", holdMs: why[i]?.problem.code === "tool.rate_limited" ? holdMs : null }));
    };
    const job = slot(async (): Promise<(() => Promise<void>) | void> => {
      // The person's Try again reads at once, through a held host too.
      if (!retry && now() < (holdUntil.get(host) ?? 0)) return () => failWhy(null, true);
      if (host !== "github.com") {
        const hosts = await cliHosts("gh");
        if (!hosts.signedIn.has(host)) return () => failWhy(null, false, hosts);
      }
      const numbers = [...new Set(items.map((i) => i.number))];
      const startedAt = now();
      const args = ["api", "graphql", "--hostname", host, "-f", `query=${githubThreadPullsQuery(numbers)}`, "-f", `owner=${owner}`, "-f", `repo=${repo}`];
      const repoKey = `${host}/${owner}/${repo}`.toLowerCase();
      const known = accountFor.get(repoKey);
      if (known) touch(accountFor, repoKey, known);
      // The active account first (or the one that last saw this repo); when GitHub refuses it, each other signed-in
      // account once, through its own token for that child only (the hover cards' rule, #2157).
      const tries: (Record<string, string> | undefined)[] = [known];
      let result = await run("gh", args, known);
      let repository: Json | null = null;
      for (let i = 0; i < tries.length; i++) {
        if (i > 0) result = await run("gh", args, tries[i]);
        repository = githubRepositoryOf(result.stdout);
        if (repository) {
          if (tries[i]) remember(accountFor, repoKey, tries[i]!, REF_REPO_ACCOUNTS_MAX);
          break;
        }
        // Only a refusal moves on: a rate limit or a timeout would be the same for the next account.
        if (refErrorOf("gh", { ...result, exitCode: result.exitCode || 1 }) !== "refused") break;
        if (i === 0) {
          accountFor.delete(repoKey);
          if (tries[0]) tries.push(undefined);
          tries.push(...(await readOtherGithubAccounts(run, host)));
        }
      }
      if (!repository) {
        const failed = { ...result, exitCode: result.exitCode || 1 };
        if (refErrorOf("gh", failed) === "rate_limited") rateLimited(host);
        // Why, outside the slot: the status check it may wait on never holds another read.
        const ms = now() - startedAt;
        return () => failWhy({ result: failed, ms });
      }
      holdFor.delete(host);
      holdUntil.delete(host);
      // A partial answer (one number not a PR) still carries the others.
      for (const item of items) land(item.key, githubThreadPullRead(repository[`n${item.number}`]), undefined, { silent: "no_entry" });
    })
      .then((why) => (why ? why() : undefined))
      .catch(failAll)
      .finally(() => pending.delete(batchKey));
    pending.set(batchKey, job);
    return job;
  };

  const readCard = async (key: string, url: string, ref: { host: string; platform: ForgePlatform }, retry: boolean, projectHost: string | null): Promise<void> => {
    const result = options.refCards ? await options.refCards.get(url, retry ? { retry } : undefined).catch(() => null) : null;
    const read = result?.ok ? cardDataThreadPullRead(result.data) : null;
    if (read || result?.ok) return land(key, read, undefined, { silent: "card_failed" });
    // Bitbucket and Forgejo are read with an API token, not a CLI: no tool state to name. A Forgejo host with no token
    // is never asked (`unsupported`): the PR keeps its last state, as on a host glab is not signed in to.
    if (ref.platform !== "gitlab") return land(key, null, undefined, { silent: "card_failed" });
    const unread = !result || (!result.ok && result.error === "unsupported");
    const hosts = unread ? await cliHosts("glab") : null;
    const projectHosts = projectHost ? [projectHost] : [];
    const why = await gitlabPullFailure({ tools, refCards: options.refCards ?? null, host: ref.host, url, at: now, result, hosts, projectHosts }).catch(() => undefined);
    land(key, null, why, { silent: "reason_threw" });
  };

  const readFixture = (fixture: ThreadPullFixture, pull: InboxThreadPull): void => {
    const ref = parseForgeRefUrl(pull.url);
    const named = fixture[pull.pull] ?? (ref ? fixture[`${ref.owner}/${ref.repo}${forgeRefLabel(ref)}`] : undefined) ?? fixture[pull.url];
    land(
      pull.pull,
      named?.state
        ? { state: named.state, title: named.title ?? null, base: named.base ?? null, head: named.head ?? null, checks: named.checks ?? null, review: named.review ?? null, ended_at: named.ended_at }
        : null,
      undefined,
      { quiet: true },
    );
  };

  /**
   * What another thread knows of this PR: a coupling made after its read, or while reads failed, starts from its own
   * last state ("unknown"). Merged there is merged here, and never read; any other state shows meanwhile, and the
   * coupling still gets its read (`unread`). Cheap: no gh, one store write per coupling that changes.
   */
  const borrow = (pulls: readonly InboxThreadPull[]): InboxThreadPull[] => {
    if (!pulls.some((pull) => pull.state !== "merged")) return [...pulls];
    const knownOf = knownElsewhere(store);
    return pulls.map((original) => {
      const known = knownOf.get(original.pull);
      if (!known || (known.state !== "merged" && original.state !== "unknown")) return original;
      const copied = copyKnown(store, original, known);
      if (!copied) return original;
      if (copied.state !== "merged") unread.add(copied.pull);
      return copied;
    });
  };

  return {
    live(key, { kept = false } = {}) {
      const hit = cache.get(key);
      if (!hit) return undefined;
      // When the checks were last seen to change is a past observation, not the checks now: it stays through a failed,
      // silent or "not a PR" read, so one failed gh read does not make moving work look quiet (Grid's Stale, a nudge's
      // refusal). The checks state itself is never taken from a kept read unless asked (`kept`).
      const at = hit.checksAt !== undefined ? { checks_at: new Date(hit.checksAt).toISOString() } : {};
      if (hit.read) return { checks: hit.read.checks, review: hit.read.review, ...at };
      if (!hit.failure) return hit.checksAt !== undefined ? { checks: null, review: null, ...at } : undefined;
      // A failed read: the last answer's checks and review only where why it failed is shown beside them.
      const last = kept ? hit.known : undefined;
      return { checks: last?.checks ?? null, review: last?.review ?? null, problem: hit.failure.problem, ...at };
    },
    borrow,
    diag(key) {
      return cache.get(key)?.failure?.diag;
    },
    async refresh(pulls, { refresh = false, retry = false, ends } = {}) {
      const githubBatches = new Map<string, { host: string; owner: string; repo: string; items: { key: string; number: number; url: string; projectHost: string | null }[] }>();
      const jobs: Promise<void>[] = [];
      const seen = new Set<string>();
      const fixture = options.fixture?.() ?? null;
      // The person's Try again (after signing in or installing): what the CLIs say about their hosts is read again now.
      if (retry) hostsOf.clear();
      for (const pull of borrow(pulls)) {
        // Merged is final: never read again. Closed can be reopened: one closed in the last week is read again, at most
        // every CLOSED_REREAD_MS, so a reopened PR comes back (Grid's Dropped, the row's mark). A closed taken from
        // another thread and not read since is read as an unknown one would be.
        const endWanted = pull.ended_at === undefined && ends?.has(pull.thread_id) === true;
        if (pull.state === "merged" && !endWanted) continue;
        if (pull.state === "closed" && !endWanted && !unread.has(pull.pull) && !closedDue(pull, cache.get(pull.pull))) continue;
        // A github.com row an older Inbox stored for the project's own path while the project is on another forge
        // (#4700): never asked of github.com, which would get the private path on every read. It keeps its place and
        // its last state ("unknown"); another project that holds the same PR still reads it.
        if (ownGithubRowOffGithub(pull, options.projectRemoteOf)) continue;
        if (seen.has(pull.pull) || fresh(cache.get(pull.pull), refresh, retry)) continue;
        seen.add(pull.pull);
        if (fixture) {
          readFixture(fixture, pull);
          continue;
        }
        const ref = parseForgeRefUrl(pull.url);
        if (retry && ref && (ref.platform === "github" || ref.platform === "gitlab")) tools.forget(ref.platform === "github" ? "gh" : "glab", ref.host);
        const projectHost = options.projectHostOf?.(pull.project_id) ?? null;
        if (!ref || ref.kind !== "pull" || forgeRefKey(ref) !== pull.pull) {
          land(pull.pull, null, undefined, { silent: "key_mismatch" });
        } else if (ref.platform === "github") {
          const repoKey = `${ref.host}/${ref.owner}/${ref.repo}`.toLowerCase();
          const batch = githubBatches.get(repoKey) ?? { host: ref.host, owner: ref.owner, repo: ref.repo, items: [] };
          batch.items.push({ key: pull.pull, number: ref.number, url: pull.url, projectHost });
          githubBatches.set(repoKey, batch);
        } else {
          jobs.push(readCard(pull.pull, pull.url, ref, retry, projectHost));
        }
      }
      for (const batch of githubBatches.values()) {
        for (let i = 0; i < batch.items.length; i += THREAD_PULLS_BATCH) jobs.push(readGithub(batch.host, batch.owner, batch.repo, batch.items.slice(i, i + THREAD_PULLS_BATCH), retry));
      }
      await Promise.all(jobs.map((job) => job.catch(() => undefined)));
    },
  };
}

/** `knownElsewhere` by the store's list, which is another array once any PR's record changes. */
const knownByList = new WeakMap<readonly InboxThreadPull[], ReadonlyMap<string, InboxThreadPull>>();

/** Each PR's best stored state over every thread that holds it: merged first, else the latest read. */
function knownElsewhere(store: InboxStore): ReadonlyMap<string, InboxThreadPull> {
  const pulls = store.allThreadPulls();
  const read = knownByList.get(pulls);
  if (read) return read;
  const best = new Map<string, InboxThreadPull>();
  for (const pull of pulls) {
    if (pull.state === "unknown") continue;
    const had = best.get(pull.pull);
    if (!had || (had.state !== "merged" && (pull.state === "merged" || (pull.read_at ?? "") > (had.read_at ?? "")))) best.set(pull.pull, pull);
  }
  knownByList.set(pulls, best);
  return best;
}

/** Another thread's state of the PR written on this coupling, with when it was read there; the record now, or null. */
function copyKnown(store: InboxStore, pull: InboxThreadPull, known: InboxThreadPull): InboxThreadPull | null {
  if (known.thread_id === pull.thread_id || known.state === pull.state) return null;
  try {
    return store.setThreadPullState(pull.thread_id, pull.pull, known);
  } catch {
    return null;
  }
}

/**
 * The most PRs one `gh api graphql` asks about. Each asks for the head commit's checks, which GitHub is slow to
 * answer for many PRs at once: one query for every PR of a repository (up to 50) could pass the runner's 8 s
 * deadline as one, fail them all together, and fail them together again on every next try.
 */
export const THREAD_PULLS_BATCH = 6;

/** The longest a rate-limit answer holds a host for the thread-pulls reader (60 s at first, doubling while they come in a row). */
export const THREAD_PULLS_RATE_LIMIT_MAX_MS = 15 * 60_000;

/** How long the person's Add waits for the new PR's first read before answering with what is known. */
export const THREAD_PULLS_ADD_WAIT_MS = 1_500;
/** A closed PR is read again at most this often (it may be reopened)... */
export const CLOSED_REREAD_MS = 10 * 60_000;
/** ...for this long after it was seen closed. */
export const CLOSED_REREAD_FOR_MS = 7 * 24 * 60 * 60_000;

/**
 * How long the person's Try again waits for the read before answering with what is known: under the window's own
 * read limit (10 s), so the button never ends on a cancelled read; a slower tool answers later, over the stream.
 */
export const THREAD_PULLS_RETRY_WAIT_MS = 6_000;

/** Wait for `work`, but no longer than `ms`; never throws (the work goes on behind). */
function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The host of a project's git remote (inbox-repos.ts), with its path when the host is the remote's own, or null. */
export type ProjectHostOf = (projectId: string) => Promise<ForgeProjectRemote | null>;

/** A short `owner/repo#123`: the one GitHub ref that is not a URL. */
function shortGithubRef(value: unknown): boolean {
  if (typeof value !== "string" || /^https:\/\//i.test(value.trim())) return false;
  const parsed = parseInboxThreadPullRef(value);
  return "key" in parsed && parsed.ref.platform === "github";
}

/** A Forgejo-shaped `/pulls/N` link: read only once its project's host is looked up (`parseProjectPullRefs`). */
export const forgejoUrl = (value: unknown): boolean => typeof value === "string" && parseForgeRefUrl(value.trim())?.platform === "forgejo";

/**
 * `parseInboxThreadPullRefs` in a project: a short `group/project!45` is on
 * the project's own GitLab host, and a short `owner/repo#123` on its GitHub
 * host, or refused on a host that is no known forge or when it names the
 * project's own path on GitLab or Bitbucket (`parseForgePullRef`,
 * #4700). The host is looked up only for a short `owner/repo#123` or a ref
 * that landed on gitlab.com, so a list of other URLs never waits on git.
 *
 * `onThread` (a removal): a short ref takes off the row written back as that
 * text. A row an older Inbox stored on gitlab.com for a self-managed project
 * shows as `group/project!45` (the project's own row shows as its URL), and
 * one stored on github.com for a project on another host as `owner/repo#123`,
 * so when it is on the thread the short ref is that row; else the project's.
 */
export async function parseProjectPullRefs(
  values: unknown,
  field: string,
  projectId: string,
  hostOf: ProjectHostOf | undefined,
  onThread?: (key: string) => boolean,
): Promise<ReturnType<typeof parseInboxThreadPullRefs>> {
  // A Forgejo link is taken only on a host the Inbox has learned: looking the project up first learns the token hosts
  // and the project's own host.
  if (hostOf && Array.isArray(values) && values.some(forgejoUrl)) await hostOf(projectId).catch(() => null);
  // A removal takes a Forgejo row on the thread off whether or not its host is still learned (its token removed, say).
  const stored = (value: unknown): InboxThreadPullRef | null => {
    const ref = onThread && typeof value === "string" ? parseForgeRefUrl(value.trim()) : null;
    if (ref?.platform !== "forgejo" || ref.kind !== "pull" || !onThread!(forgeRefKey(ref))) return null;
    return { key: forgeRefKey(ref), url: forgePullUrl(ref), ref };
  };
  const parsed = Array.isArray(values) && values.some(stored) ? eachRef(values, field, (value) => stored(value) ?? parseInboxThreadPullRef(value)) : parseInboxThreadPullRefs(values, field);
  if ("error" in parsed || !hostOf || !Array.isArray(values)) return parsed;
  if (!values.some(shortGithubRef) && !parsed.refs.some(({ ref }) => ref.platform === "gitlab" && ref.host === "gitlab.com")) return parsed;
  const host = await hostOf(projectId).catch(() => null);
  if (!host) return parsed;
  return eachRef(values, field, (value) => {
    const own = stored(value);
    if (own) return own;
    const there = parseInboxThreadPullRef(value);
    const mine = parseInboxThreadPullRef(value, host);
    return onThread && "key" in there && ("error" in mine || there.key !== mine.key) && onThread(there.key) ? there : mine;
  });
}

/** Each value read once, in order, or the first refusal with its index. */
function eachRef(values: readonly unknown[], field: string, read: (value: unknown) => InboxThreadPullRef | { error: string }): ReturnType<typeof parseInboxThreadPullRefs> {
  const refs: InboxThreadPullRef[] = [];
  for (const [index, value] of values.entries()) {
    const ref = read(value);
    if ("error" in ref) return { error: ref.error, field: `${field}[${index}]` };
    if (!refs.some((known) => known.key === ref.key)) refs.push(ref);
  }
  return { refs };
}
/** A thread's PRs as the window reads them: the live list with stack groups, and what was removed in the last 7 days. */
export function threadPullsAnswer(store: InboxStore, states: Pick<ThreadPullStates, "live">, threadId: string, now: number = Date.now()): InboxThreadPullsAnswer {
  const live = store.threadPulls(threadId);
  const removed = store.threadPullsRemoved(threadId, new Date(now - INBOX_THREAD_PULLS_REMOVED_MS).toISOString());
  return {
    // The card shows a failed read's problem under what is known: the last answer's checks and review stay there.
    pulls: live.map((pull) => inboxThreadPullWire(pull, states.live(pull.pull, { kept: true }))),
    groups: inboxThreadPullGroups(live),
    removed: removed.map((pull) => inboxThreadPullWire(pull)),
  };
}

/**
 * The window's route (packages/server/inbox.ts runs its guards first: the
 * same origin). The person's add and remove are written
 * `by: person`; an edit alone wakes no one and notifies no one: the thread's
 * owner hears of it on its next wake (inboxPullsWakeLine).
 */
export function createThreadPullsRoute(options: {
  store: InboxStore;
  states: ThreadPullStates;
  serverSession: string;
  json: (data: unknown, status?: number) => Response;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** The serverSession check of a write (`mismatch`: a window from before a restart). */
  sessionMismatch: (body: Record<string, unknown>) => Response | null;
  /** For a short `group/project!45` (`parseProjectPullRefs`). Absent: gitlab.com. */
  projectHost?: ProjectHostOf;
  /** Whether a write is a window's press (this one, a linked computer's, the phone's); absent, every write is. */
  fromWindow?: (req: Request, body: Record<string, unknown>) => boolean;
  now?: () => number;
}) {
  const { store, states, json } = options;
  const now = options.now ?? Date.now;
  return {
    async route(req: Request, path: string): Promise<Response | null> {
      const match = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/pulls$/.exec(path);
      if (!match) return null;
      if (req.method !== "GET" && req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
      const message = store.message(match[1]!);
      if (!message) return json({ error: `No thread ${match[1]}.`, code: "thread_not_found" }, 404);
      const threadId = message.thread_id;
      if (req.method === "POST") {
        const body = await options.readBody(req);
        const mismatch = options.sessionMismatch(body);
        if (mismatch) return mismatch;
        const add = body.add === undefined ? { refs: [] } : await parseProjectPullRefs(body.add, "add", message.project_id, options.projectHost);
        if ("error" in add) throw new InboxError("validation_error", add.error, { field: add.field });
        const all = Array.isArray(body.remove) && body.remove.length === 1 && body.remove[0] === "all";
        const remove = all || body.remove === undefined ? { refs: [] } : await parseProjectPullRefs(body.remove, "remove", message.project_id, options.projectHost, (key) => store.threadPulls(threadId).some((pull) => pull.pull === key));
        if ("error" in remove) throw new InboxError("validation_error", remove.error, { field: remove.field });
        // A command's change (`plannotator inbox pulls add|remove`, its `by`) is that agent's, never the person's; so is
        // one that names no one and is not a window's press.
        const command = commandByOf(body) ?? (options.fromWindow && !options.fromWindow(req, body) ? {} : null);
        const sender = command ? commandSenderOf(command) : null;
        const by: InboxThreadPullActor = sender ? { kind: "agent", session: sender.session ?? "command", host: sender.host, name: sender.name } : { kind: "person" };
        const change = store.changeThreadPulls({ thread_id: threadId, add: add.refs, remove: all ? "all" : remove.refs, by });
        // A PR just added is read at once, so the popover shows its state; a forge slower than
        // THREAD_PULLS_ADD_WAIT_MS answers later, over the stream (a `thread_pull` record, `event: thread-pulls`).
        if (change.added.length > 0) await settledWithin(states.refresh(change.added), THREAD_PULLS_ADD_WAIT_MS);
      } else if (new URL(req.url).searchParams.get("retry") === "1") {
        // The person's Try again on the card: a held failure is read again now, and the answer waits a little for it.
        await settledWithin(states.refresh(store.threadPulls(threadId), { refresh: true, retry: true }), THREAD_PULLS_RETRY_WAIT_MS);
      } else {
        // The thread was opened, a row's mark hovered, or the window got its focus back: the answer is what is known
        // now, at once, and its PRs still in play are read behind it if older than 30 s. Never waits on gh or glab:
        // what the read changes reaches the window over the stream (a `thread_pull` record, `event: thread-pulls`).
        void states.refresh(store.threadPulls(threadId), { refresh: true });
      }
      const answer = threadPullsAnswer(store, states, threadId, now());
      if (req.method === "GET" && new URL(req.url).searchParams.get("releases") === "1" && answer.pulls.some(p => p.state === "merged")) {
        const project = store.project(message.project_id);
        const remote = await options.projectHost?.(message.project_id);
        if (project && remote && typeof remote !== "string" && remote.host === "github.com" && remote.path?.toLowerCase() === "backnotprop/plannotator") {
          await goalReleases(project.root, answer.pulls);
        }
      }
      return json({ serverSession: options.serverSession, ...answer });
    },
  };
}

/**
 * What the person changed on a thread's PRs since its owner last saw the
 * thread (the session's reads, its deliveries and its own messages, and its
 * own PR changes), as the wake says it (`pulls_changed`, inboxPullsWakeLine):
 * net, so a PR the person added and took off again is not named. Null for any
 * session but the thread's owner, or with nothing to say. Never throws.
 */
export function threadPullsChangedForWake(store: InboxStore, threadId: string, session: string): { added: string[]; removed: string[] } | null {
  try {
    if (store.threadOwner(threadId)?.session !== session) return null;
    let since = sessionLastSawThread(store, session, threadId) ?? "";
    for (const event of store.threadPullEvents(threadId)) {
      if (event.by.kind === "agent" && event.by.session === session && event.at > since) since = event.at;
    }
    const { added, removed } = store.personPullChangesSince(threadId, since);
    if (added.length + removed.length === 0) return null;
    return { added: added.map((pull) => inboxThreadPullText(pull)), removed: removed.map((pull) => inboxThreadPullText(pull)) };
  } catch {
    return null;
  }
}
