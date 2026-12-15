/**
 * Bitbucket Cloud's pull requests in the Inbox's lists (Reviews and the Pull requests page; issue 4540). Bitbucket has
 * no CLI: the reads go through the review app's API token (pr-bitbucket.ts), and are answered in the shape the gh and
 * glab lists answer, so the window draws them the same way.
 *
 * - One read per project repository on bitbucket.org (its open PRs with their participants, one page of 50), plus who
 *   the token is, once per token. Read again on the list's own clock (`INBOX_PULLS_FRESH_MS`, `INBOX_PULLS_REFRESH_MS`);
 *   an answer to show is served while the next read runs. A refused token or a failed token command waits 5 minutes
 *   (a Keychain read may prompt) unless the list is refreshed, a 429 its Retry-After.
 * - What one read can say honestly: whose it is, who is asked to review and who approved or asked for changes, draft or
 *   open, its branches. Checks and size cost a read per PR: they are left out (`checks` null, size unknown), never
 *   guessed. Only open PRs: merged ones are not listed.
 * - No token here: `list` answers null and the host is one the window says has no token.
 */

import { forgeRefKey } from "@plannotator/core/forge-ref-card";
import type { InboxPull, InboxPullDiffAnswer, InboxPullHost, InboxPullReview } from "@plannotator/core/inbox-types";
import { bbAccountName as accountName, BITBUCKET_TOKEN_COMMAND_TTL_MS, BitbucketApiError, BitbucketTokenCommandError, fetchBbOpenPulls, fetchBbViewer, fetchPR, forgetBitbucketCommandTokens, type BbAccount, type BbPullRequest } from "@plannotator/shared/pr-provider";
import type { PRRuntime } from "@plannotator/shared/pr-types";

export const BITBUCKET_HOST = "bitbucket.org";

/** At most this many reviewers still to answer are named, as the gh lists name them. */
const REVIEWERS_NAMED = 3;

export interface BitbucketPulls {
  /** The open PRs of these repositories (`workspace/repo`) and the host's entry; null when no token is set here. */
  list(repos: readonly string[], ask: { refresh: boolean; freshMs: number; refreshMs: number }): Promise<{ host: InboxPullHost; pulls: InboxPull[] } | null>;
  /** One PR's own diff (Bitbucket's is the PR's three-dot diff); `partial` when it holds fewer files than the PR changes. Throws. */
  diff(pull: InboxPull): Promise<Omit<InboxPullDiffAnswer, "key" | "scope"> & { partial: boolean }>;
}

interface Answer {
  at: number;
  repos: string;
  pulls: InboxPull[];
  login: string | null;
  /** More open PRs than one page holds, summed over the repositories. */
  total: number;
}

const sameUser = (a: BbAccount | undefined | null, b: BbAccount) => !!a?.uuid && a.uuid === b.uuid;

/** One listed PR as the Inbox's lists hold it. */
export function bitbucketInboxPull(pr: BbPullRequest, repo: string, viewer: BbAccount): InboxPull {
  const [workspace, name] = repo.split("/") as [string, string];
  const people = pr.participants ?? [];
  const approved = people.filter((p) => p.approved === true || p.state === "approved");
  const changes = people.some((p) => p.state === "changes_requested");
  const waiting = people.filter((p) => p.role === "REVIEWER" && !p.approved && !p.state);
  const review: InboxPullReview | null = changes ? "changes_requested" : approved.length > 0 ? "approved" : waiting.length > 0 ? "review_required" : null;
  const link = pr.links?.html?.href;
  return {
    key: forgeRefKey({ platform: "bitbucket", host: BITBUCKET_HOST, owner: workspace, repo: name, number: pr.id, kind: "pull" }),
    platform: "bitbucket",
    host: BITBUCKET_HOST,
    repo,
    number: pr.id,
    url: link && /^https:\/\//.test(link) ? link : `https://${BITBUCKET_HOST}/${repo}/pull-requests/${pr.id}`,
    title: pr.title ?? "",
    author: accountName(pr.author) || null,
    mine: sameUser(pr.author, viewer),
    // As GitHub's: asked and not yet answered.
    requested: waiting.some((p) => sameUser(p.user, viewer)),
    state: pr.draft === true ? "draft" : "open",
    base: pr.destination?.branch?.name ?? "",
    head: pr.source?.branch?.name ?? "",
    head_repo: pr.source?.repository?.full_name ?? null,
    // The list gives a 12-character hash: no head is claimed from it (a diff read learns the whole one).
    head_sha: null,
    additions: 0,
    deletions: 0,
    files: 0,
    review,
    approved_by: approved[0] ? accountName(approved[0].user) || null : null,
    reviewers: waiting.map((p) => accountName(p.user)).filter(Boolean).slice(0, REVIEWERS_NAMED),
    checks: null,
    updated_at: pr.updated_on ?? pr.created_on ?? "",
    merged_at: null,
  };
}

export function createBitbucketPulls(options: { runtime: PRRuntime; now?: () => number; log?: (line: string) => void }): BitbucketPulls {
  const now = options.now ?? Date.now;
  let answer: Answer | null = null;
  let error: InboxPullHost["error"] | undefined;
  let pending: Promise<boolean> | null = null;
  let triedAt = -Infinity;
  /** No read before this: a refused token or a failed token command (a Keychain read may prompt), or a 429's Retry-After. */
  let holdUntil = -Infinity;

  /** One read of every repository; false when no token is set. Failures keep the answer before. */
  const read = (repos: readonly string[], key: string): Promise<boolean> => {
    pending ??= (async () => {
      try {
        const me = await fetchBbViewer(options.runtime);
        const pages = me ? await Promise.all(repos.map(async (repo) => ({ repo, page: await fetchBbOpenPulls(options.runtime, repo) }))) : [];
        // The token was taken away: nothing read before is shown any more.
        if (!me || pages.some((p) => !p.page)) {
          answer = null;
          error = undefined;
          return false;
        }
        let total = 0;
        const pulls = pages.flatMap(({ repo, page }) => {
          total += Math.max(page!.size, page!.values.length);
          return page!.values.map((pr) => bitbucketInboxPull(pr, repo, me));
        });
        answer = { at: now(), repos: key, pulls, login: accountName(me) || null, total };
        error = undefined;
        return true;
      } catch (cause) {
        const known = cause instanceof BitbucketApiError ? cause : null;
        const status = known?.status ?? 0;
        const command = cause instanceof BitbucketTokenCommandError;
        // A refused token or a failed token command: nothing is shown, and it is tried again in 5 minutes, not on every list.
        if (status === 401) answer = null;
        holdUntil = now() + (status === 401 ? BITBUCKET_TOKEN_COMMAND_TTL_MS : (known?.retryAfterMs ?? 0));
        error = command ? "token_command" : status === 401 ? "refused" : status === 429 ? "rate_limited" : "unavailable";
        options.log?.(`pulls: bitbucket.org read failed (${command ? "token command" : known ? `HTTP ${known.status}` : "error"})`);
        return true;
      } finally {
        pending = null;
      }
    })();
    return pending;
  };

  return {
    async list(repos, ask) {
      const key = repos.map((r) => r.toLowerCase()).sort().join(" ");
      const current = answer?.repos === key ? answer : null;
      // A failed read is tried again on the same clock as a good one, never on every list.
      const since = error !== undefined ? triedAt : (current?.at ?? -Infinity);
      // A refresh after a refused token or a failed token command reads now (the person may have just fixed it).
      const forced = ask.refresh && (error === "refused" || error === "token_command");
      const due = forced || (now() >= holdUntil && ((!current && error === undefined) || now() - since >= (ask.refresh ? ask.refreshMs : ask.freshMs)));
      if (forced) forgetBitbucketCommandTokens();
      if (due) {
        triedAt = now();
        const job = read(repos, key);
        // An answer to show is served at once; only a list with none waits for the read.
        if (!current && !(await job)) return null;
      }
      const shown = answer?.repos === key ? answer : null;
      const host: InboxPullHost = {
        cli: "bitbucket",
        host: BITBUCKET_HOST,
        login: shown?.login ?? null,
        ...(error ? { error, ...(shown ? { last_read: new Date(shown.at).toISOString() } : {}) } : {}),
        ...(pending ? { others_pending: true as const } : {}),
        ...(shown && shown.total > shown.pulls.length ? { capped: { shown: shown.pulls.length, total: shown.total } } : {}),
      };
      return { host, pulls: shown?.pulls ?? [] };
    },
    async diff(pull) {
      const [workspace, repo] = pull.repo.split("/") as [string, string];
      const { metadata, rawPatch, patchIncomplete } = await fetchPR(options.runtime, { platform: "bitbucket", host: pull.host, workspace, repo, number: pull.number });
      return { base: metadata.baseBranch, head: metadata.headBranch, patch: rawPatch, head_sha: metadata.headSha, description: null, partial: patchIncomplete === true };
    },
  };
}
