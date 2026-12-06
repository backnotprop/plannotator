/**
 * GitHub's pull request lists for the Inbox, read in light pages (inbox-pulls.ts): the person's own searches and
 * Others (every open PR of the projects' repositories).
 *
 * One list query once asked up to 300 PRs, each with its reviews and checks, and was ended at the CLI's deadline
 * every time; the person's own query (eight searches of 50) mostly was too. Now:
 *
 * - A page asks `GH_PAGE_SIZE` PRs per search, with only what a row needs (`GH_PULL_ROW`) and the page's cursor.
 *   The first page of every search comes first (a few searches to a call, `perCall`); the rest follow a page per call,
 *   the search whose last row is newest first, up to each search's ceiling and the read's own (`more`).
 * - What costs GitHub most (requested reviewers, latest reviews, the checks' rollup, mergeability: `GH_PULL_DETAIL`)
 *   is read apart, by node id, `GH_DETAILS_BATCH` PRs to a call (`readGithubDetails`), and laid onto the rows.
 * - A later page that fails ends the paging; what came before it is kept. A search that stops at a ceiling with more
 *   to read is `cut`; one whose answer has no cursor at all (an older or scripted answer) is cut when it counted more
 *   than it answered, as before paging.
 *
 * Every query is a `query` with its own name (`InboxPulls`, `InboxPullsOthers`, `InboxPullsDetails`), and every
 * search and node id goes in as a variable or a checked string literal.
 */

import type { RefCommandResult } from "./ref-cards";

export const GH_PAGE_SIZE = 25;
/** PRs per details call. */
export const GH_DETAILS_BATCH = 25;
/** Calls of one read at once. */
export const GH_PAGES_AT_ONCE = 2;

/** What a list row needs, and the node id its details are read by. */
export const GH_PULL_ROW = `id number title url state isDraft authorAssociation updatedAt mergedAt baseRefName headRefName headRefOid additions deletions changedFiles
      repository { nameWithOwner } baseRepository { defaultBranchRef { name } } headRepository { nameWithOwner } author { login avatarUrl }`;

/** What GitHub takes longest to answer, read apart (`readGithubDetails`). */
export const GH_PULL_DETAIL = `id reviewDecision mergeable
      reviewRequests(first: 5) { nodes { requestedReviewer { __typename ... on User { login avatarUrl } ... on Team { slug } } } }
      latestReviews(first: 5) { nodes { state author { login avatarUrl } } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

/** One search to page through: its alias (also its variable), its query, and the most rows it takes. */
export interface PagedSearch {
  alias: string;
  query: string;
  ceiling: number;
}

/** What a search has read so far. */
export interface SearchPages {
  alias: string;
  query: string;
  ceiling: number;
  /** GitHub's count of everything the search finds (`issueCount`); null before its first page. */
  issueCount: number | null;
  /** The raw PR nodes, in the order read (newest first). */
  nodes: Json[];
  hasNext: boolean;
  cursor: string | null;
  /** The answer said whether there is more (a `pageInfo`). */
  paged: boolean;
  failed: boolean;
  /** GitHub answered the call and refused this search by name (a renamed, deleted or no longer visible `repo:`). */
  refused?: boolean;
}

const ALIAS = /^[a-z][A-Za-z0-9]{0,40}$/;
const CURSOR = /^[A-Za-z0-9+/=_-]{1,200}$/;
const NODE_ID = /^[A-Za-z0-9_=-]{1,100}$/;

/** The query for these searches' pages: `after` when the search goes on from a cursor (its `<alias>_after` variable). */
export function githubPagedQuery(name: string, searches: readonly { alias: string; after?: boolean }[], first: number = GH_PAGE_SIZE): string {
  for (const s of searches) if (!ALIAS.test(s.alias)) throw new Error("inbox-pulls: bad search alias");
  const vars = searches.flatMap((s) => [`$${s.alias}: String!`, ...(s.after ? [`$${s.alias}_after: String!`] : [])]).join(", ");
  const body = searches
    .map(
      (s) =>
        `\n  ${s.alias}: search(type: ISSUE, query: $${s.alias}, first: ${first}${s.after ? `, after: $${s.alias}_after` : ""}) { issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${GH_PULL_ROW} } } }`,
    )
    .join("");
  return `query ${name}(${vars}) {\n  viewer { login }\n  rateLimit { cost remaining resetAt }${body}\n}`;
}

/**
 * One call's answer: its data, and the top-level fields GraphQL named in an error (`failed`: that part has no answer;
 * `gh` exits non-zero then, and still prints the answer). Null when there is no answer at all: no JSON, no data, a
 * failed call with no error named, or an error that names no field (the whole call failed).
 */
function answerOf(result: RefCommandResult): { data: Json; failed: Set<string> } | null {
  try {
    const parsed = obj(JSON.parse(result.stdout));
    const data = parsed.data && typeof parsed.data === "object" ? obj(parsed.data) : null;
    const errors = Array.isArray(parsed.errors) ? parsed.errors.map(obj) : [];
    if (!data || (result.exitCode !== 0 && errors.length === 0)) return null;
    const failed = new Set<string>();
    for (const error of errors) {
      const field = Array.isArray(error.path) ? error.path[0] : undefined;
      if (typeof field !== "string") return null;
      failed.add(field);
    }
    return { data, failed };
  } catch {
    return null;
  }
}

/** Run `jobs` with at most `max` at once. */
async function inTurns<T>(jobs: (() => Promise<T>)[], max: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const at = next++;
      out[at] = await jobs[at]!();
    }
  };
  await Promise.all(Array.from({ length: Math.min(max, jobs.length) }, worker));
  return out;
}

export interface GithubPager {
  /**
   * Every search's first page. `failed`: the first call that failed or answered a search with an error (those searches
   * have nothing, `SearchPages.failed`), else null; `unanswered`: the first call with no answer at all (a timeout, an
   * error naming no search), which fails the read as before; `failures`: every failed call (any may be a rate limit);
   * `all`: every search failed.
   */
  first(): Promise<{ failed: RefCommandResult | null; unanswered: RefCommandResult | null; failures: RefCommandResult[]; all: boolean }>;
  /** The later pages, newest first, until each search's ceiling or `total` rows in all. `failed`: the page that ended it. */
  more(total: number): Promise<{ failed: RefCommandResult | null }>;
  searches: SearchPages[];
  viewer(): string | null;
  /** The last `rateLimit` answered. */
  rate(): Json | null;
  /** The search stopped with more to read than it took: at a ceiling, or (an answer with no cursor) counted more than it gave. */
  cut(search: SearchPages): boolean;
}

/**
 * The pages of `searches` on one GitHub host. `call` runs `gh` with these args (the reader binds the CLI and its
 * deadline). `perCall`: searches to one first-page call.
 */
export function githubPager(o: { call: (args: string[]) => Promise<RefCommandResult>; host: string; name: string; searches: readonly PagedSearch[]; perCall: number }): GithubPager {
  const searches: SearchPages[] = o.searches.map((s) => ({ ...s, issueCount: null, nodes: [], hasNext: false, cursor: null, paged: false, failed: false }));
  let viewer: string | null = null;
  let rate: Json | null = null;
  /** `more` stopped at the read's own ceiling (not at a failure). */
  let totalHit = false;
  const take =(search: SearchPages, list: unknown) => {
    const answer = obj(list);
    const nodes = Array.isArray(answer.nodes) ? (answer.nodes as unknown[]).map(obj) : [];
    if (typeof answer.issueCount === "number") search.issueCount = answer.issueCount;
    search.nodes.push(...nodes.slice(0, Math.max(0, search.ceiling - search.nodes.length)));
    const info = answer.pageInfo === undefined ? null : obj(answer.pageInfo);
    search.paged = info !== null;
    const cursor = info ? info.endCursor : null;
    search.hasNext = info?.hasNextPage === true && typeof cursor === "string" && CURSOR.test(cursor) && nodes.length > 0;
    search.cursor = search.hasNext ? (cursor as string) : null;
  };
  /** A call that failed: `answered` when GitHub answered it and refused some of its searches by name, else it had no answer. */
  type Failure = { result: RefCommandResult; answered: boolean };
  const ask = async (batch: SearchPages[], after: boolean): Promise<Failure | null> => {
    const query = githubPagedQuery(o.name, batch.map((s) => ({ alias: s.alias, after })));
    const args = ["api", "graphql", "--hostname", o.host, "-f", `query=${query}`, ...batch.flatMap((s) => ["-f", `${s.alias}=${s.query}`, ...(after ? ["-f", `${s.alias}_after=${s.cursor}`] : [])])];
    const result = await o.call(args).catch((): RefCommandResult => ({ stdout: "", stderr: "threw", exitCode: 1 }));
    const answer = answerOf(result);
    if (!answer) {
      for (const s of batch) s.failed = true;
      return { result, answered: false };
    }
    const { data } = answer;
    viewer = (typeof obj(data.viewer).login === "string" ? (obj(data.viewer).login as string) : null) || viewer;
    if (data.rateLimit) rate = obj(data.rateLimit);
    // A search GitHub answered with an error (a renamed, deleted or no longer visible `repo:`) fails alone: the call's
    // other searches keep their rows.
    let failed = false;
    for (const s of batch) {
      if (answer.failed.has(s.alias)) {
        s.failed = true;
        s.refused = true;
        failed = true;
      } else take(s, data[s.alias]);
    }
    return failed ? { result, answered: true } : null;
  };
  return {
    searches,
    viewer: () => viewer,
    rate: () => rate,
    cut: (s) => (s.paged ? s.hasNext && !s.failed && (s.nodes.length >= s.ceiling || totalHit) : (s.issueCount ?? 0) > s.nodes.length),
    async first() {
      const batches: SearchPages[][] = [];
      for (let at = 0; at < searches.length; at += o.perCall) batches.push(searches.slice(at, at + o.perCall));
      const failures = (
        await inTurns(
          batches.map((batch) => () => ask(batch, false)),
          GH_PAGES_AT_ONCE,
        )
      ).filter((f): f is Failure => f !== null);
      return {
        failed: failures[0]?.result ?? null,
        unanswered: failures.find((f) => !f.answered)?.result ?? null,
        failures: failures.map((f) => f.result),
        all: searches.every((s) => s.failed),
      };
    },
    async more(total) {
      // A live `sort:updated-desc` search can move a PR between its pages while they are read (updated or closed in
      // between): it then comes twice, one row all the same (the parser keeps one row per key), or is missed until the
      // next read. Accepted: cursors over a moving search have no better answer, and the next read sees it again.
      const count = () => searches.reduce((sum, s) => sum + s.nodes.length, 0);
      const newest = (s: SearchPages) => String(s.nodes[s.nodes.length - 1]?.updatedAt ?? "");
      for (;;) {
        const room = total - count();
        const open = searches.filter((s) => s.hasNext && !s.failed && s.nodes.length < s.ceiling).sort((a, b) => (newest(a) < newest(b) ? 1 : newest(a) > newest(b) ? -1 : 0));
        if (room <= 0 && open.length > 0) totalHit = true;
        if (room <= 0 || open.length === 0) return { failed: null };
        const round = open.slice(0, Math.min(GH_PAGES_AT_ONCE, Math.max(1, Math.ceil(room / GH_PAGE_SIZE))));
        const failures = await inTurns(
          round.map((s) => () => ask([s], true)),
          GH_PAGES_AT_ONCE,
        );
        const failed = failures.find((f) => f !== null);
        if (failed) return { failed: failed.result };
        // Past the read's own ceiling: the rows of the last round past it go, newest kept.
        const over = count() - total;
        if (over > 0) {
          const last = round[round.length - 1]!;
          last.nodes.splice(last.nodes.length - over, over);
          last.hasNext = true;
        }
      }
    },
  };
}

/** The details query for these node ids (each checked, as a string literal). */
export function githubDetailsQuery(ids: readonly string[]): string {
  const safe = ids.filter((id) => NODE_ID.test(id));
  return `query InboxPullsDetails {\n  rateLimit { cost remaining resetAt }\n  nodes(ids: [${safe.map((id) => JSON.stringify(id)).join(", ")}]) { ... on PullRequest { ${GH_PULL_DETAIL} } }\n}`;
}

/** The node id GitHub gave a row, or null. */
export function nodeIdOf(node: Json): string | null {
  return typeof node.id === "string" && NODE_ID.test(node.id) ? node.id : null;
}

/**
 * The details of these PRs (`GH_PULL_DETAIL`, by node id), `GH_DETAILS_BATCH` to a call. A batch GitHub answered in
 * part (one id it no longer finds: an error naming it, its node null) keeps the nodes it did answer. `failed`: a
 * batch with no answer, or one answered in part; `missing`: how many ids got no details.
 */
export async function readGithubDetails(call: (args: string[]) => Promise<RefCommandResult>, host: string, ids: readonly string[]): Promise<{ details: Map<string, Json>; failed: RefCommandResult | null; missing: number; rate: Json | null }> {
  const unique = [...new Set(ids.filter((id) => NODE_ID.test(id)))];
  const details = new Map<string, Json>();
  let rate: Json | null = null;
  const batches: string[][] = [];
  for (let at = 0; at < unique.length; at += GH_DETAILS_BATCH) batches.push(unique.slice(at, at + GH_DETAILS_BATCH));
  const failures = await inTurns(
    batches.map((batch) => async () => {
      const result = await call(["api", "graphql", "--hostname", host, "-f", `query=${githubDetailsQuery(batch)}`]).catch((): RefCommandResult => ({ stdout: "", stderr: "threw", exitCode: 1 }));
      const answer = answerOf(result);
      if (!answer || !Array.isArray(answer.data.nodes)) return result;
      if (answer.data.rateLimit) rate = obj(answer.data.rateLimit);
      for (const node of (answer.data.nodes as unknown[]).map(obj)) {
        const id = nodeIdOf(node);
        if (id) details.set(id, node);
      }
      return answer.failed.size > 0 ? result : null;
    }),
    GH_PAGES_AT_ONCE,
  );
  return { details, failed: failures.find((f) => f !== null) ?? null, missing: unique.filter((id) => !details.has(id)).length, rate };
}

/**
 * A raw row carries the details of its head (just read, or kept for the same head): without them its checks are not
 * known. Its reviews alone (kept while the head moved: a force-push) are not enough: a details answer always carries
 * `commits`, so a PR with no checks at all still reads as such once its details are read.
 */
export function hasGithubDetails(node: Json): boolean {
  return "commits" in node;
}

/** The detail fields that belong to a head commit: carried to a later read only while the head is the same. */
const HEAD_DETAILS = ["commits", "mergeable"] as const;
const DETAIL_KEYS = ["reviewDecision", "mergeable", "reviewRequests", "latestReviews", "commits"] as const;

/** At most this many PRs' last details are kept for the next read (a row keeps them until its own arrive). */
export const GH_DETAILS_KEPT = 1_000;

/**
 * The details last read of each PR, by node id: a new page's row takes them until its own are read, so a row never
 * loses its checks or reviewers between two reads (only those of its head commit, while the head is the same).
 */
export function createDetailsKeep(max: number = GH_DETAILS_KEPT) {
  const kept = new Map<string, { head: string; detail: Json }>();
  return {
    remember(id: string, head: string, detail: Json) {
      kept.delete(id);
      kept.set(id, { head, detail });
      while (kept.size > max) kept.delete(kept.keys().next().value!);
    },
    /** Lay details onto a raw row: `fresh` when just read, else the kept ones (the head's only while it is the same). */
    lay(node: Json, fresh: Json | undefined): boolean {
      const id = nodeIdOf(node);
      if (!id) return false;
      const head = typeof node.headRefOid === "string" ? node.headRefOid : "";
      if (fresh) {
        for (const key of DETAIL_KEYS) if (key in fresh) node[key] = fresh[key];
        this.remember(id, head, fresh);
        return true;
      }
      const old = kept.get(id);
      if (!old) return false;
      for (const key of DETAIL_KEYS) {
        if ((HEAD_DETAILS as readonly string[]).includes(key) && old.head !== head) continue;
        if (key in old.detail && !(key in node)) node[key] = old.detail[key];
      }
      return false;
    },
  };
}

/** PRs read by number in one call (`readGithubPullsByNumber`). */
export const GH_BY_NUMBER_MAX = 50;
const REPO_PART = /^[A-Za-z0-9_.-]{1,100}$/;

/**
 * Open PRs read by repository and number (`GH_PULL_ROW`), at most `GH_BY_NUMBER_MAX`: the ones the person chose that
 * no list search reads. A PR GitHub no longer finds is left out; `failed`: the call had no answer.
 */
export async function readGithubPullsByNumber(call: (args: string[]) => Promise<RefCommandResult>, host: string, refs: readonly { repo: string; number: number }[]): Promise<{ nodes: Json[]; failed: RefCommandResult | null }> {
  const asked = refs
    .filter(({ repo, number }) => Number.isSafeInteger(number) && number > 0 && repo.split("/").length === 2 && repo.split("/").every((part) => REPO_PART.test(part)))
    .slice(0, GH_BY_NUMBER_MAX);
  if (asked.length === 0) return { nodes: [], failed: null };
  const vars = asked.flatMap((_, i) => [`$o${i}: String!`, `$n${i}: String!`]).join(", ");
  const body = asked.map(({ number }, i) => `\n  k${i}: repository(owner: $o${i}, name: $n${i}) { pullRequest(number: ${number}) { ${GH_PULL_ROW} } }`).join("");
  const query = `query InboxPullsKept(${vars}) {\n  viewer { login }\n  rateLimit { cost remaining resetAt }${body}\n}`;
  const args = ["api", "graphql", "--hostname", host, "-f", `query=${query}`, ...asked.flatMap(({ repo }, i) => ["-f", `o${i}=${repo.split("/")[0]}`, "-f", `n${i}=${repo.split("/")[1]}`])];
  const result = await call(args).catch((): RefCommandResult => ({ stdout: "", stderr: "threw", exitCode: 1 }));
  const answer = answerOf(result);
  if (!answer) return { nodes: [], failed: result };
  const nodes = asked.map((_, i) => obj(obj(answer.data[`k${i}`]).pullRequest)).filter((node) => node.state === "OPEN");
  return { nodes, failed: null };
}
