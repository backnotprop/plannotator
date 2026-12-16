/**
 * The Reviews page's pull request reads (inbox-pulls.ts, inbox-pulls-github-pages.ts, inbox-pulls-health.ts,
 * inbox-pulls-saved.ts): light pages that answer, the person's searches split by repository group, the last good
 * answer kept past a failure and a restart, a growing backoff, and a failure told only when sustained. A scripted gh
 * stands in for GitHub: it pages by cursor and answers each search from its own rows.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxReviewMove, type InboxReviewThread } from "@plannotator/core/inbox-types";
import type { RefCommandResult, RefRunner } from "@plannotator/shared/ref-cards";
import { REF_AUTH_HOSTS_MS, REF_TIMEOUT_MS } from "@plannotator/shared/ref-cards";
import {
  createInboxPulls,
  GITHUB_SEARCH_MAX_CHARS,
  githubPullSearches,
  INBOX_PULLS_FRESH_MS,
  INBOX_PULLS_LIST_TIMEOUT_MS,
  INBOX_PULLS_OTHERS_CEILING,
  INBOX_PULLS_OTHERS_DEADLINE_MS,
  INBOX_PULLS_RATE_FLOOR,
} from "./inbox-pulls";
import { backoffMs, INBOX_PULLS_BACKOFF_MS, INBOX_PULLS_GOOD_RECENT_MS } from "./inbox-pulls-health";
import { SAVED_MAX_AGE_MS } from "./inbox-pulls-saved";

const HOST = "github.com";
const REPO = "northwind/ledger";
const repos = [{ host: HOST, repo: REPO, project_id: "prj_1" }];

type Node = Record<string, unknown>;
const node = (number: number, over: Node = {}): Node => ({
  id: `PR_n${number}`,
  number,
  title: `Secret title ${number}`,
  url: `https://github.com/${(over.repo as string) ?? REPO}/pull/${number}`,
  state: "OPEN",
  isDraft: false,
  updatedAt: new Date(Date.UTC(2026, 10, 1) + number * 60_000).toISOString(),
  mergedAt: null,
  baseRefName: "main",
  headRefName: `b${number}`,
  headRefOid: String(number).padStart(40, "a"),
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  repository: { nameWithOwner: (over.repo as string) ?? REPO },
  headRepository: { nameWithOwner: (over.repo as string) ?? REPO },
  author: { login: "mei" },
  ...over,
});

/** Newest first, as `sort:updated-desc` answers. */
const newest = (nodes: Node[]) => [...nodes].sort((a, b) => (String(a.updatedAt) < String(b.updatedAt) ? 1 : -1));

interface Gh {
  run: RefRunner;
  calls: string[][];
  /** Rows of the person's searches, by kind; Others' rows. */
  own: Record<"requested" | "authored" | "assigned" | "merged", Node[]>;
  others: Node[];
  /** Details by node id (the checks a details read answers). */
  details: boolean;
  /** Fail a call when this says so (its args); null answers. */
  fail: ((args: string[]) => RefCommandResult | null) | null;
  /** Hold a call until the promise this gives settles (its args); undefined answers at once. */
  gate: ((args: string[]) => Promise<void> | undefined) | null;
  /** A search GitHub refuses (a repository renamed or deleted): its alias answers null with an error naming it. */
  refuse: ((search: string) => boolean) | null;
  /** The GraphQL points left that each answer reports. */
  remaining: number;
  delayMs: number;
  /** Paged answers: false answers with no cursor at all, as older scripted answers do. */
  paged: boolean;
  queries: (name: string) => string[][];
}

function gh(): Gh {
  const g: Gh = {
    calls: [],
    own: { requested: [], authored: [], assigned: [], merged: [] },
    others: [],
    details: true,
    fail: null,
    gate: null,
    refuse: null,
    remaining: 4000,
    delayMs: 0,
    paged: true,
    queries: (name) => g.calls.filter((args) => args.some((a) => a.startsWith(`query=query ${name}`))),
    run: async (cli, args) => {
      if (cli !== "gh") return { stdout: "", stderr: "not found", exitCode: 127 };
      if (args[0] === "auth") return { stdout: JSON.stringify({ hosts: { [HOST]: [{ login: "dana", active: true, state: "success" }] } }), stderr: "", exitCode: 0 };
      g.calls.push(args);
      if (g.delayMs) await Bun.sleep(g.delayMs);
      const held = g.gate?.(args);
      if (held) await held;
      const failed = g.fail?.(args);
      if (failed) return failed;
      const query = args.find((a) => a.startsWith("query="))!.slice(6);
      const arg = (name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
      if (query.startsWith("query InboxPullsDetails")) {
        const ids = [...query.matchAll(/"(PR_[^"]+)"/g)].map((m) => m[1]!);
        const nodes = ids.map((id) => ({ id, reviewDecision: "APPROVED", mergeable: "MERGEABLE", reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: g.details ? "SUCCESS" : "FAILURE" } } }] } }));
        return { stdout: JSON.stringify({ data: { rateLimit: { remaining: g.remaining, resetAt: "2026-12-01T01:00:00Z" }, nodes } }), stderr: "", exitCode: 0 };
      }
      const data: Record<string, unknown> = { viewer: { login: "dana" }, rateLimit: { cost: 1, remaining: g.remaining, resetAt: "2026-12-01T01:00:00Z" } };
      const errors: unknown[] = [];
      for (const [, alias] of query.matchAll(/\n {2}(\w+): search\(/g)) {
        const search = arg(alias!) ?? "";
        if (g.refuse?.(search)) {
          data[alias!] = null;
          errors.push({ type: "INVALID", path: [alias], message: "The listed users and repositories cannot be searched." });
          continue;
        }
        const kind = /review-requested/.test(search) ? "requested" : /assignee/.test(search) ? "assigned" : /is:merged/.test(search) ? "merged" : /author:@me/.test(search) ? "authored" : null;
        const inScope = [...search.matchAll(/repo:(\S+)/g)].map((m) => m[1]!);
        const pool = kind ? g.own[kind] : g.others;
        const rows = newest(pool.filter((n) => inScope.length === 0 || inScope.includes(String((n.repository as Node).nameWithOwner).toLowerCase())));
        const from = Number((arg(`${alias}_after`) ?? "c0").slice(1));
        const page = rows.slice(from, from + 25);
        const more = from + 25 < rows.length;
        data[alias!] = { issueCount: rows.length, nodes: page, ...(g.paged ? { pageInfo: { hasNextPage: more, endCursor: more ? `c${from + 25}` : null } } : {}) };
      }
      // As gh does: an answer with errors still prints, and gh exits 1.
      if (errors.length > 0) return { stdout: JSON.stringify({ data, errors }), stderr: "gh: The listed users and repositories cannot be searched.", exitCode: 1 };
      return { stdout: JSON.stringify({ data }), stderr: "", exitCode: 0 };
    },
  };
  return g;
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 0));
};
/** List until no read runs in the background (`others_pending` gone): what the window shows once it is all read. */
async function settled(pulls: ReturnType<typeof createInboxPulls>, list = repos) {
  for (let i = 0; i < 400; i++) {
    const listed = await pulls.list(list);
    if (!listed.hosts.some((h) => h.others_pending)) return listed;
    await Bun.sleep(5);
  }
  throw new Error("the background reads never settled");
}
const timedOut: RefCommandResult = { stdout: "", stderr: "gh: timed out", exitCode: 1, timedOut: true };
const isOthers = (args: string[]) => args.some((a) => a.startsWith("query=query InboxPullsOthers"));
const isOwn = (args: string[]) => args.some((a) => a.startsWith("query=query InboxPulls("));

/** A folder of its own under the temp dir (never the real data dir); the OS clears it. */
const tempDir = () => mkdtempSync(join(tmpdir(), "pulls-reads-"));

describe("light pages that answer", () => {
  test("list calls run under their own deadline, longer than a hover card's, never the card's runner", async () => {
    expect(INBOX_PULLS_LIST_TIMEOUT_MS).toBeGreaterThan(REF_TIMEOUT_MS);
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    const cardCalls: string[][] = [];
    const card: RefRunner = async (cli, args, env) => {
      if (args[0] !== "auth") cardCalls.push(args);
      return g.run(cli, args, env);
    };
    const pulls = createInboxPulls({ run: card, listRun: g.run });
    await pulls.list(repos);
    await settle();
    expect(g.queries("InboxPulls(").length).toBe(1);
    expect(cardCalls.filter((a) => a.includes("graphql"))).toEqual([]);
  });

  test("a page asks 25 rows and none of the costly fields; the details come apart, by id, and land on the rows", async () => {
    const g = gh();
    g.others = [node(7)];
    const pulls = createInboxPulls({ run: g.run });
    await pulls.list(repos);
    await settle();
    const page = g.queries("InboxPullsOthers")[0]!.find((a) => a.startsWith("query="))!;
    expect(page).toContain("first: 25");
    expect(page).not.toMatch(/statusCheckRollup|reviewRequests|latestReviews|mergeable/);
    expect(g.queries("InboxPullsDetails")).toHaveLength(1);
    const listed = await pulls.list(repos);
    expect(listed.pulls.find((p) => p.number === 7)).toMatchObject({ checks: "success", review: "approved", conflicts: false });
  });

  test("Others pages through, newest first, past one page; a call takes longer than the old whole-read deadline would allow, each under its own", async () => {
    const g = gh();
    g.others = Array.from({ length: 60 }, (_, i) => node(100 + i));
    g.delayMs = 25;
    const realSetTimeout = globalThis.setTimeout;
    // The per-call guard fires after 80 ms: the pages and their details take over 100 ms in all, each well inside it.
    globalThis.setTimeout = ((fn: () => void, ms?: number) => realSetTimeout(fn, ms === INBOX_PULLS_OTHERS_DEADLINE_MS ? 80 : ms)) as unknown as typeof setTimeout;
    try {
      const pulls = createInboxPulls({ run: g.run });
      const listed = await settled(pulls);
      expect(listed.pulls.length).toBe(60);
      expect(listed.hosts[0]!.others_error).toBeUndefined();
      const pages = g.queries("InboxPullsOthers");
      expect(pages).toHaveLength(3);
      expect(pages[1]!.find((a) => a.startsWith("others0_after="))).toBe("others0_after=c25");
      // Everything read: no count, no notice.
      expect(listed.hosts[0]!.capped).toBeUndefined();
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test("a later page failing keeps the rows read before it, and the earlier answer's rows it did not reach", async () => {
    const g = gh();
    g.others = Array.from({ length: 60 }, (_, i) => node(100 + i));
    let now = Date.parse("2026-12-01T00:00:00Z");
    const lines: string[] = [];
    const pulls = createInboxPulls({ run: g.run, now: () => now, log: (l) => lines.push(l) });
    expect((await settled(pulls)).pulls).toHaveLength(60);
    // Next read: the second page fails.
    g.fail = (args) => (isOthers(args) && args.some((a) => a.startsWith("others0_after=")) ? timedOut : null);
    now += 6 * 60_000;
    await pulls.list(repos);
    const listed = await settled(pulls);
    expect(listed.pulls).toHaveLength(60);
    expect(listed.hosts[0]!.others_error).toBeUndefined();
    expect(lines.some((l) => /read in part: a later page failed \(timeout after \d+ ms\)/.test(l))).toBe(true);
  });

  test("the ceiling: the notice only when it is truly hit, linking the search on the forge", async () => {
    const g = gh();
    g.others = Array.from({ length: INBOX_PULLS_OTHERS_CEILING + 20 }, (_, i) => node(1000 + i));
    const pulls = createInboxPulls({ run: g.run });
    const listed = await settled(pulls);
    expect(listed.pulls).toHaveLength(INBOX_PULLS_OTHERS_CEILING);
    expect(listed.hosts[0]!.capped).toMatchObject({ shown: INBOX_PULLS_OTHERS_CEILING, total: INBOX_PULLS_OTHERS_CEILING + 20, of: "others" });
    // One repository: its own pull requests page on the host, never github.com/pulls.
    expect(listed.hosts[0]!.capped!.url).toStartWith(`https://${HOST}/${REPO}/pulls?q=`);
  });
});

describe("the person's own searches", () => {
  const many = Array.from({ length: 20 }, (_, i) => `northwind/service-number-${i}`);

  test("repositories past GitHub's length limit split into groups, every one scoped, never all of GitHub", () => {
    const groups = githubPullSearches(Date.parse("2026-12-01T00:00:00Z"), many);
    expect(groups.length).toBeGreaterThan(1);
    const named = new Set<string>();
    for (const set of groups) {
      for (const q of Object.values(set)) {
        expect(q.length).toBeLessThanOrEqual(GITHUB_SEARCH_MAX_CHARS);
        expect(q).toContain("repo:");
      }
      for (const m of set.authored.matchAll(/repo:(\S+)/g)) named.add(m[1]!);
    }
    expect([...named].sort()).toEqual([...many].sort());
    expect(Object.values(githubPullSearches(0, [])[0]!).every((q) => !q.includes("repo:"))).toBe(true);
  });

  test("the groups' searches are read and their rows merged: a PR two searches find is one row", async () => {
    const g = gh();
    const last = many.at(-1)!;
    const mine = node(5, { repo: last, author: { login: "dana" } });
    g.own.authored = [mine];
    g.own.assigned = [mine];
    const pulls = createInboxPulls({ run: g.run });
    const listed = await pulls.list(many.map((repo) => ({ host: HOST, repo, project_id: "prj_1" })));
    const own = g.calls.filter(isOwn);
    expect(own.length).toBeGreaterThan(1);
    expect(own.flat().filter((a) => /^(requested|authored|assigned|merged)\d*=/.test(a)).every((a) => a.includes(" repo:"))).toBe(true);
    const rows = listed.pulls.filter((p) => p.number === 5);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ mine: true, assigned: true });
  });

  test("the person's own lists page too: the second page after the first answer, with nothing said of a cut", async () => {
    const g = gh();
    g.own.authored = Array.from({ length: 40 }, (_, i) => node(200 + i, { author: { login: "dana" } }));
    const pulls = createInboxPulls({ run: g.run });
    const first = await pulls.list(repos);
    expect(first.pulls.length).toBeGreaterThanOrEqual(25);
    expect(first.hosts[0]!.capped).toBeUndefined();
    const listed = await settled(pulls);
    expect(listed.pulls.filter((p) => p.mine)).toHaveLength(40);
    expect(listed.hosts[0]!.capped).toBeUndefined();
  });
});

describe("calm failures", () => {
  test("the backoff grows 30 s, 1 min, 2 min, 5 min and stays there; an answer starts it over", async () => {
    expect(INBOX_PULLS_BACKOFF_MS).toEqual([30_000, 60_000, 120_000, 300_000]);
    expect([1, 2, 3, 4, 9].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 300_000, 300_000]);
    const g = gh();
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    // With an answer on screen a read is not waited for: each list here lets its read land before the clock moves.
    const list = async (options?: { refresh?: boolean }) => {
      await pulls.list(repos, options);
      await settle();
    };
    await list();
    const reads = () => g.calls.filter(isOwn).length;
    expect(reads()).toBe(1);
    g.fail = (args) => (isOwn(args) ? timedOut : null);
    now += 61_000;
    await list(); // failure 1
    expect(reads()).toBe(2);
    for (const [wait, expected] of [
      [29_000, 2],
      [1_000, 3], // failure 2, 30 s after the first
      [59_000, 3],
      [1_000, 4], // failure 3, 1 min after
      [119_000, 4],
      [1_000, 5], // failure 4, 2 min after
      [299_000, 5],
      [1_000, 6], // 5 min after
      [300_000, 7], // and every 5 min from then
    ] as const) {
      now += wait;
      await list();
      expect(reads()).toBe(expected);
    }
    g.fail = null;
    now += 300_000;
    await list(); // answers: the backoff starts over
    expect(reads()).toBe(8);
    g.fail = (args) => (isOwn(args) ? timedOut : null);
    now += 61_000;
    await list();
    now += 30_000;
    await list();
    expect(reads()).toBe(10);
  });

  test("a forced refresh reads during a backoff at most once a minute", async () => {
    const g = gh();
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    const list = async (options?: { refresh?: boolean }) => {
      await pulls.list(repos, options);
      await settle();
    };
    await list();
    g.fail = (args) => (isOwn(args) ? timedOut : null);
    for (let i = 0; i < 3; i++) {
      now += 300_000;
      await list();
    }
    const reads = () => g.calls.filter(isOwn).length;
    const before = reads();
    now += 1_000;
    await list({ refresh: true });
    expect(reads()).toBe(before + 1);
    now += 1_000;
    await list({ refresh: true });
    await list({ refresh: true });
    expect(reads()).toBe(before + 1);
    now += 60_000;
    await list({ refresh: true });
    expect(reads()).toBe(before + 2);
  });

  test("reads asked at once share one call", async () => {
    const g = gh();
    g.others = [node(7)];
    g.delayMs = 5;
    const pulls = createInboxPulls({ run: g.run });
    await Promise.all([pulls.list(repos), pulls.list(repos), pulls.list(repos, { others: true })]);
    await pulls.othersSettled();
    expect(g.calls.filter(isOwn)).toHaveLength(1);
    expect(g.calls.filter(isOthers)).toHaveLength(1);
  });

  test("the failure is told only when sustained: not after one timeout, yes after three with no answer in 10 min; at once when nothing was ever read", async () => {
    const g = gh();
    g.others = [node(7)];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    await pulls.list(repos);
    await settle();
    g.fail = (args) => (isOthers(args) ? timedOut : null);
    now += 5 * 60_000;
    await pulls.list(repos); // Others failure 1 (5 min after its answer)
    await settle();
    let listed = await pulls.list(repos);
    expect(listed.hosts[0]!.others_error).toBeUndefined();
    expect(listed.pulls.map((p) => p.number)).toEqual([7]);
    now += 30_000;
    await pulls.list(repos); // failure 2
    await settle();
    now += 60_000;
    await pulls.list(repos); // failure 3, the answer 6.5 min old: still recent
    await settle();
    listed = await pulls.list(repos);
    expect(listed.hosts[0]!.others_error).toBeUndefined();
    now += INBOX_PULLS_GOOD_RECENT_MS;
    await pulls.list(repos); // failure 4, the answer past 10 min
    await settle();
    listed = await pulls.list(repos);
    expect(listed.hosts[0]).toMatchObject({ others_error: "unavailable", others_last_read: "2026-12-01T00:00:00.000Z" });
    expect(listed.pulls.map((p) => p.number)).toEqual([7]);

    // Never read at all: the list would say "Nothing open"; the first failure is told.
    const fresh = gh();
    fresh.fail = (args) => (isOthers(args) ? timedOut : null);
    const alone = createInboxPulls({ run: fresh.run });
    await alone.list(repos);
    await settle();
    expect((await alone.list(repos)).hosts[0]!.others_error).toBe("unavailable");
  });

  test("the last good answer is served after a restart, then through failures, marked with its time once sustained", async () => {
    const dir = tempDir();
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    g.others = [node(7)];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const before = createInboxPulls({ run: g.run, now: () => now, dir });
    await before.list(repos);
    await before.othersSettled();
    await settle();

    // A restart, and GitHub answers nothing.
    const down = gh();
    down.fail = (args) => (args[0] === "api" ? timedOut : null);
    now += 60_000;
    const after = createInboxPulls({ run: down.run, now: () => now, dir });
    let listed = await after.list(repos);
    await settle();
    listed = await after.list(repos);
    expect(listed.pulls.map((p) => p.number).sort()).toEqual([1, 7]);
    expect(listed.hosts[0]!.error).toBeUndefined();
    expect(listed.hosts[0]!.others_error).toBeUndefined();
    for (const wait of [30_000, 60_000, 120_000, INBOX_PULLS_GOOD_RECENT_MS]) {
      now += wait;
      await after.list(repos);
      await settle();
    }
    listed = await after.list(repos);
    expect(listed.pulls.map((p) => p.number).sort()).toEqual([1, 7]);
    expect(listed.hosts[0]).toMatchObject({ error: "unavailable", last_read: "2026-12-01T00:00:00.000Z" });
  });

  test("each failure writes one log line with the list, host, kind and time, never a title", async () => {
    const g = gh();
    g.others = [node(7)];
    const lines: string[] = [];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now, log: (l) => lines.push(l) });
    await pulls.list(repos);
    await settle();
    g.fail = (args) => (isOthers(args) ? { stdout: "", stderr: "HTTP 502: Bad Gateway", exitCode: 1 } : null);
    now += 5 * 60_000;
    await pulls.list(repos);
    await settle();
    await pulls.list(repos); // within the backoff: no read, no line
    await settle();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Inbox: pull requests \(others\) on github\.com not read: http_502 after \d+ ms; failure 1 in a row, next try in 30 s$/);
    expect(lines.join("\n")).not.toContain("Secret title");
  });

  test("a held read (GitHub's budget nearly spent) asks nothing and counts as a failure: told once sustained", async () => {
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    g.remaining = INBOX_PULLS_RATE_FLOOR - 1;
    let now = Date.parse("2026-12-01T00:00:00Z");
    const lines: string[] = [];
    const pulls = createInboxPulls({ run: g.run, now: () => now, log: (l) => lines.push(l) });
    await settled(pulls);
    const reads = () => g.calls.filter(isOwn).length;
    expect(reads()).toBe(1);
    // GitHub fills the budget again at 01:00: until then every read is held.
    for (const wait of [INBOX_PULLS_FRESH_MS + 1, 60_000, 120_000]) {
      now += wait;
      await pulls.list(repos);
      await settle();
    }
    expect(reads()).toBe(1);
    expect(lines.filter((l) => /\(own\) on github\.com not read: held after/.test(l))).toHaveLength(3);
    // Three in a row, the answer still recent: nothing told yet.
    expect((await pulls.list(repos)).hosts[0]!.error).toBeUndefined();
    now += INBOX_PULLS_GOOD_RECENT_MS;
    await pulls.list(repos);
    await settle();
    const told = await pulls.list(repos);
    expect(told.hosts[0]).toMatchObject({ error: "rate_limited", last_read: "2026-12-01T00:00:00.000Z" });
    expect(told.pulls.map((p) => p.number)).toEqual([1]);
    expect(reads()).toBe(1);
  });
});

const isDetails = (args: string[]) => args.some((a) => a.startsWith("query=query InboxPullsDetails"));
const isLaterPage = (args: string[]) => args.some((a) => /^\w+_after=/.test(a));
/** A gate a test opens. */
function latch() {
  let open: () => void = () => {};
  const p = new Promise<void>((done) => (open = done));
  return { p, open };
}
/** What `promise` settles to within `ms`, or "still waiting". */
const within = <T>(promise: Promise<T>, ms = 300): Promise<T | "still waiting"> => Promise.race([promise, Bun.sleep(ms).then(() => "still waiting" as const)]);
const DETAILS_OK = (id: string) => ({ id, reviewDecision: "APPROVED", mergeable: "MERGEABLE", reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] } });

describe("served at once, read behind", () => {
  test("after a restart the kept answer is served at once while GitHub hangs, marked pending; the read's rows land after", async () => {
    const dir = tempDir();
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    g.others = [node(7)];
    let now = Date.parse("2026-12-01T00:00:00Z");
    await settled(createInboxPulls({ run: g.run, now: () => now, dir }));

    // A restart; every call to GitHub hangs until let go.
    const slow = gh();
    slow.own.authored = [node(1, { author: { login: "dana" } }), node(2, { author: { login: "dana" } })];
    slow.others = [node(7)];
    const gate = latch();
    slow.gate = () => gate.p;
    now += 60_000;
    const after = createInboxPulls({ run: slow.run, now: () => now, dir });
    const served = await within(after.list(repos));
    expect(served).not.toBe("still waiting");
    if (served === "still waiting") return;
    expect(served.pulls.map((p) => p.number).sort()).toEqual([1, 7]);
    expect(served.hosts[0]!.others_pending).toBe(true);
    expect(served.hosts[0]!.error).toBeUndefined();
    // The read did start.
    expect(slow.calls.filter(isOwn)).toHaveLength(1);
    gate.open();
    expect((await settled(after)).pulls.map((p) => p.number).sort()).toEqual([1, 2, 7]);
  });

  test("after a restart Others covers no repository until its own read is whole: not the kept answer, nor the first pages while details are read", async () => {
    const dir = tempDir();
    const g = gh();
    g.others = [node(7)];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const first = createInboxPulls({ run: g.run, now: () => now, dir });
    expect(first.othersCovered(await settled(first))).toEqual([`${HOST}/${REPO}`]);

    // A restart; a PR opened meanwhile. Its details hang until let go.
    const later = gh();
    later.others = [node(7), node(8)];
    const gate = latch();
    later.gate = (args) => (args.some((a) => a.startsWith("query=query InboxPullsDetails")) ? gate.p : undefined);
    now += 60_000;
    const after = createInboxPulls({ run: later.run, now: () => now, dir });
    const kept = await after.list(repos);
    expect(kept.pulls.map((p) => p.number)).toEqual([7]);
    expect(after.othersCovered(kept)).toEqual([]);
    let paging = kept;
    for (let i = 0; i < 400 && !paging.pulls.some((p) => p.number === 8); i++) {
      await Bun.sleep(5);
      paging = await after.list(repos);
    }
    expect(paging.pulls.map((p) => p.number).sort()).toEqual([7, 8]);
    expect(paging.hosts[0]!.others_pending).toBe(true);
    expect(after.othersCovered(paging)).toEqual([]);
    gate.open();
    expect(after.othersCovered(await settled(after))).toEqual([`${HOST}/${REPO}`]);
  });

  test("a host with no project repositories: Others has nothing to read, so the first answer says no read runs and asks gh nothing for it", async () => {
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    const pulls = createInboxPulls({ run: g.run });
    const first = await pulls.list([], { everywhere: true });
    expect(first.hosts.map((h) => h.host)).toEqual([HOST]);
    expect(first.hosts[0]!.others_pending).toBeUndefined();
    expect(g.calls.filter(isOthers)).toEqual([]);
  });

  test("with nothing to show, the first list waits for its read", async () => {
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    g.delayMs = 20;
    const listed = await createInboxPulls({ run: g.run }).list(repos);
    expect(listed.pulls.map((p) => p.number)).toEqual([1]);
  });

  test("one read of the person's own lists at a time: a refresh while the later pages run starts a read after them, and the window is told to ask again", async () => {
    const g = gh();
    g.own.authored = Array.from({ length: 40 }, (_, i) => node(200 + i, { author: { login: "dana" } }));
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    const gate = latch();
    g.gate = (args) => (isOwn(args) && isLaterPage(args) ? gate.p : undefined);
    await pulls.list(repos);
    await settle();
    const firstPages = () => g.calls.filter((a) => isOwn(a) && !isLaterPage(a)).length;
    expect(firstPages()).toBe(1);
    // The newest PR merges while the first read's later page is still out; the list is due, and refreshed.
    g.own.authored = g.own.authored.map((n) => (n.number === 239 ? { ...n, state: "MERGED", mergedAt: "2026-12-01T00:01:00Z" } : n));
    now += INBOX_PULLS_FRESH_MS + 1;
    const refreshed = await pulls.list(repos, { refresh: true });
    await settle();
    // No second read over the first one's later pages (an older answer would land on a newer one)...
    expect(firstPages()).toBe(1);
    // ...but the window is told to ask again, and a second refresh meanwhile queues nothing more.
    expect(refreshed.hosts[0]!.others_pending).toBe(true);
    now += 5_000;
    expect((await pulls.list(repos, { refresh: true })).hosts[0]!.others_pending).toBe(true);
    gate.open();
    // The later pages are in; the read asked meanwhile starts then, on what GitHub says now, and it stands.
    const listed = await settled(pulls);
    expect(firstPages()).toBe(2);
    expect(listed.pulls.find((p) => p.number === 239)?.state).toBe("merged");
    expect(listed.pulls.filter((p) => p.mine)).toHaveLength(40);
  });

  test("the window polls for the own lists' later pages only while no earlier rows stand in for them", async () => {
    const g = gh();
    g.own.authored = Array.from({ length: 40 }, (_, i) => node(200 + i, { author: { login: "dana" } }));
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    const first = latch();
    g.gate = (args) => (isOwn(args) && isLaterPage(args) ? first.p : undefined);
    await pulls.list(repos);
    await settle();
    // The first read ever: the rows past the first page are not on screen yet.
    expect((await pulls.list(repos)).hosts[0]!.others_pending).toBe(true);
    first.open();
    await settled(pulls);
    // A later read: the last answer's rows stand in while its later pages run, so nothing asks the window to poll.
    const second = latch();
    g.gate = (args) => (isOwn(args) && isLaterPage(args) ? second.p : undefined);
    now += INBOX_PULLS_FRESH_MS + 1;
    await pulls.list(repos);
    await settle();
    const listed = await pulls.list(repos);
    expect(listed.pulls.filter((p) => p.mine)).toHaveLength(40);
    expect(listed.hosts[0]!.others_pending).toBeUndefined();
    second.open();
    await settle();
  });
});

describe("rows whose details are not read", () => {
  test("a details batch that fails: after a restart a row keeps its last details (same head), one whose head moved or that is new reads its checks as running, and one line is logged", async () => {
    const dir = tempDir();
    const g = gh();
    g.others = [node(7), node(8)];
    let now = Date.parse("2026-12-01T00:00:00Z");
    await settled(createInboxPulls({ run: g.run, now: () => now, dir }));

    const down = gh();
    down.others = [node(7), node(8, { headRefOid: "b".repeat(40) }), node(9)];
    down.fail = (args) => (isDetails(args) ? timedOut : null);
    const lines: string[] = [];
    now += 60_000;
    const listed = await settled(createInboxPulls({ run: down.run, now: () => now, dir, log: (l) => lines.push(l) }));
    const row = (n: number) => listed.pulls.find((p) => p.number === n)!;
    expect(row(7)).toMatchObject({ checks: "success", review: "approved", conflicts: false });
    // Its reviews are the PR's; its checks and conflicts were of the old head.
    expect(row(8)).toMatchObject({ checks: "pending", review: "approved" });
    expect(row(8).conflicts).toBeUndefined();
    expect(row(9)).toMatchObject({ checks: "pending", review: null });
    expect(lines.filter((l) => /\(others\) on github\.com: the details of 3 of 3 not read \(timeout after \d+ ms\)/.test(l))).toHaveLength(1);
    expect(lines.join("\n")).not.toContain("Secret title");
  });

  test("an approved PR of the person's whose details are not known is never ready to land", async () => {
    const g = gh();
    g.own.authored = [node(5, { author: { login: "dana" } })];
    g.fail = (args) => (isDetails(args) ? timedOut : null);
    const listed = await settled(createInboxPulls({ run: g.run }));
    const pull = listed.pulls.find((p) => p.number === 5)!;
    expect(pull.checks).toBe("pending");
    const approved = { answered: { message_id: "m1", at: "2026-12-01T00:00:00Z" }, verdict: { verdict: "approved" }, reviewed_at: "2026-12-01T00:00:00Z" } as unknown as InboxReviewThread;
    expect(inboxReviewMove(approved, [pull]).move).not.toBe("ready");
  });

  test("a force-push whose details are not read: the approved PR of the person's reads its checks as running, never ready to land", async () => {
    const g = gh();
    g.own.authored = [node(5, { author: { login: "dana" } })];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    expect((await settled(pulls)).pulls.find((p) => p.number === 5)!.checks).toBe("success");
    // A new head is pushed (its checks start); the next read's details call times out.
    g.own.authored = [node(5, { author: { login: "dana" }, headRefOid: "b".repeat(40) })];
    g.fail = (args) => (isDetails(args) ? timedOut : null);
    now += INBOX_PULLS_FRESH_MS + 1;
    await pulls.list(repos);
    const pull = (await settled(pulls)).pulls.find((p) => p.number === 5)!;
    expect(pull.head_sha).toBe("b".repeat(40));
    expect(pull).toMatchObject({ checks: "pending", review: "approved" });
    const approved = { answered: { message_id: "m1", at: "2026-12-01T00:00:00Z" }, verdict: { verdict: "approved" }, reviewed_at: "2026-12-01T00:00:00Z" } as unknown as InboxReviewThread;
    expect(inboxReviewMove(approved, [pull]).move).not.toBe("ready");
  });

  test("one id GitHub no longer finds fails only itself: the batch's other rows get their details", async () => {
    const g = gh();
    g.others = [node(7), node(8)];
    g.fail = (args) =>
      isDetails(args)
        ? {
            stdout: JSON.stringify({ data: { nodes: [DETAILS_OK("PR_n7"), null] }, errors: [{ type: "NOT_FOUND", path: ["nodes", 1], message: "Could not resolve to a node." }] }),
            stderr: "gh: Could not resolve to a node.",
            exitCode: 1,
          }
        : null;
    const lines: string[] = [];
    const listed = await settled(createInboxPulls({ run: g.run, log: (l) => lines.push(l) }));
    expect(listed.pulls.find((p) => p.number === 7)).toMatchObject({ checks: "success", review: "approved" });
    expect(listed.pulls.find((p) => p.number === 8)!.checks).toBe("pending");
    expect(lines.some((l) => /the details of 1 of 2 not read/.test(l))).toBe(true);
  });
});

describe("one repository GitHub refuses", () => {
  const many = Array.from({ length: 20 }, (_, i) => `northwind/service-number-${i}`);
  const projects = many.map((repo) => ({ host: HOST, repo, project_id: "prj_1" }));
  const gone = many[0]!;
  const live = many.at(-1)!;
  const names = (gone: string) => (search: string) => new RegExp(`(^|\\s)repo:${gone}(\\s|$)`).test(search);

  test("fails only its search group: the other groups' rows are read, its repositories keep their last rows, nothing is told", async () => {
    const g = gh();
    g.own.authored = [node(1, { repo: gone, author: { login: "dana" } }), node(2, { repo: live, author: { login: "dana" } })];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const lines: string[] = [];
    const pulls = createInboxPulls({ run: g.run, now: () => now, log: (l) => lines.push(l) });
    expect((await settled(pulls, projects)).pulls.map((p) => p.number).sort()).toEqual([1, 2]);
    // The repository is renamed: GitHub refuses every search naming it, and finds its PR nowhere else.
    g.refuse = names(gone);
    g.own.authored = [node(2, { repo: live, author: { login: "dana" } }), node(3, { repo: live, author: { login: "dana" } })];
    now += INBOX_PULLS_FRESH_MS + 1;
    await pulls.list(projects);
    const listed = await settled(pulls, projects);
    expect(listed.pulls.map((p) => p.number).sort()).toEqual([1, 2, 3]);
    expect(listed.hosts[0]!.error).toBeUndefined();
    expect(lines.some((l) => /\(own\) on github\.com read in part: 4 searches failed/.test(l))).toBe(true);
  });

  test("its kept rows are told (not every PR was read, linking the refused search) and go once a kept answer would have expired", async () => {
    const g = gh();
    g.own.authored = [node(1, { repo: gone, author: { login: "dana" } }), node(2, { repo: live, author: { login: "dana" } })];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    expect((await settled(pulls, projects)).hosts[0]!.capped).toBeUndefined();
    g.refuse = names(gone);
    g.own.authored = [node(2, { repo: live, author: { login: "dana" } })];
    const read = async (wait: number) => {
      now += wait;
      await pulls.list(projects);
      return settled(pulls, projects);
    };
    let listed = await read(INBOX_PULLS_FRESH_MS + 1);
    expect(listed.pulls.map((p) => p.number).sort()).toEqual([1, 2]);
    expect(listed.hosts[0]!.capped).toMatchObject({ total: null, partly: true });
    expect(listed.hosts[0]!.capped!.url).toContain(`https://github.com/pulls?q=`);
    expect(decodeURIComponent(listed.hosts[0]!.capped!.url!)).toContain(`repo:${gone}`);
    // Read again and again while GitHub keeps refusing it: each read renews the answer, never the kept row's age.
    listed = await read(3 * 24 * 60 * 60_000);
    expect(listed.pulls.map((p) => p.number).sort()).toEqual([1, 2]);
    listed = await read(SAVED_MAX_AGE_MS - 3 * 24 * 60 * 60_000);
    expect(listed.pulls.map((p) => p.number)).toEqual([2]);
    expect(listed.hosts[0]!.capped).toMatchObject({ partly: true });
    // GitHub answers for it again: the notice goes once both reads (Others is read every 5 min) have answered.
    g.refuse = null;
    listed = await read(6 * 60_000);
    expect(listed.hosts[0]!.capped).toBeUndefined();
  });

  test("Others' refused search is told only once its paging has ended, as its counts", async () => {
    const g = gh();
    g.others = [node(7, { repo: gone }), ...Array.from({ length: 30 }, (_, i) => node(100 + i, { repo: live }))];
    // Only Others' search naming it is refused (the person's own searches all name `@me`).
    g.refuse = (search) => names(gone)(search) && !search.includes("@me");
    const pulls = createInboxPulls({ run: g.run });
    const gate = latch();
    g.gate = (args) => (isOthers(args) && isLaterPage(args) ? gate.p : undefined);
    await pulls.list(projects);
    await settle();
    const paging = await pulls.list(projects);
    expect(paging.hosts[0]!.others_pending).toBe(true);
    expect(paging.hosts[0]!.capped).toBeUndefined();
    gate.open();
    const listed = await settled(pulls, projects);
    expect(listed.hosts[0]!.capped).toMatchObject({ total: null, of: "others" });
    expect(decodeURIComponent(listed.hosts[0]!.capped!.url!)).toContain(`repo:${gone}`);
  });

  test("a first-page call that never answers (a timeout) is not a refusal: it fails the read, told once sustained", async () => {
    const g = gh();
    g.own.authored = [node(2, { repo: live, author: { login: "dana" } })];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    await settled(pulls, projects);
    // The call holding the second group's searches times out on every read; the first call answers.
    g.fail = (args) => (isOwn(args) && !isLaterPage(args) && args.some((a) => a.startsWith("requested1=")) ? timedOut : null);
    const read = async (wait: number) => {
      now += wait;
      await pulls.list(projects);
      await settle();
    };
    await read(INBOX_PULLS_FRESH_MS + 1); // failure 1
    await read(30_000); // failure 2
    await read(60_000); // failure 3
    await read(INBOX_PULLS_GOOD_RECENT_MS); // failure 4, the last whole answer past 10 min
    const listed = await pulls.list(projects);
    expect(listed.hosts[0]).toMatchObject({ error: "unavailable", last_read: "2026-12-01T00:00:00.000Z" });
    expect(listed.pulls.map((p) => p.number)).toEqual([2]);
  });

  test("Others too: the refused group's repositories are not covered, the others' rows are read", async () => {
    const g = gh();
    // Others' groups follow activity: six repositories newer than the refused one fill the first group, so it is in
    // the second.
    const busy = [live, ...many.slice(14, 19)].map((repo, i) => node(8 + i, { repo }));
    g.others = [node(7, { repo: gone }), ...busy];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    await settled(pulls, projects);
    g.refuse = names(gone);
    g.others = [...busy, node(20, { repo: live })];
    now += 6 * 60_000;
    await pulls.list(projects);
    const listed = await settled(pulls, projects);
    expect(listed.pulls.map((p) => p.number).sort((a, b) => a - b)).toEqual([7, 8, 9, 10, 11, 12, 13, 20]);
    expect(listed.hosts[0]!.others_error).toBeUndefined();
    const covered = pulls.othersCovered(listed);
    expect(covered).toContain(`${HOST}/${live}`);
    expect(covered).not.toContain(`${HOST}/${gone}`);
  });
});

describe("failures told at once when the answer shown does not stand for the list", () => {
  test("a new project: Others' answer of the old set does not hold its PRs, so Others' first failure is told", async () => {
    const g = gh();
    g.others = [node(7)];
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    await settled(pulls);
    g.fail = (args) => (isOthers(args) ? timedOut : null);
    const more = [...repos, { host: HOST, repo: "northwind/fern-api", project_id: "prj_2" }];
    now += 1_000;
    await pulls.list(more);
    expect((await settled(pulls, more)).hosts[0]!.others_error).toBe("unavailable");
  });

  test("an answer kept from before a restart and older than 10 minutes: the first failure is told, with its time", async () => {
    const dir = tempDir();
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    let now = Date.parse("2026-12-01T00:00:00Z");
    await settled(createInboxPulls({ run: g.run, now: () => now, dir }));
    const down = gh();
    down.fail = (args) => (args[0] === "api" ? timedOut : null);
    now += INBOX_PULLS_GOOD_RECENT_MS + 60_000;
    const after = createInboxPulls({ run: down.run, now: () => now, dir });
    await after.list(repos);
    await settle();
    const listed = await after.list(repos);
    expect(listed.pulls.map((p) => p.number)).toEqual([1]);
    expect(listed.hosts[0]).toMatchObject({ error: "unavailable", last_read: "2026-12-01T00:00:00.000Z" });
  });
});

describe("the lists kept on disk", () => {
  test("Others still paging when the own lists are kept: the file keeps Others' last answer", async () => {
    const dir = tempDir();
    const g = gh();
    g.others = Array.from({ length: 60 }, (_, i) => node(100 + i));
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now, dir });
    await settled(pulls);
    const kept = () => JSON.parse(readFileSync(join(dir, "pull-lists.json"), "utf8")).hosts[HOST];
    expect(kept().others.pulls).toHaveLength(60);
    // The next read: Others' later pages held, the own lists read (and kept) meanwhile, with a change so they are written.
    const gate = latch();
    g.gate = (args) => (isOthers(args) && isLaterPage(args) ? gate.p : undefined);
    g.own.authored = [node(1, { author: { login: "dana" } })];
    now += 6 * 60_000;
    await pulls.list(repos);
    await settle();
    expect(kept().own.pulls.map((p: { number: number }) => p.number)).toEqual([1]);
    expect(kept().others.pulls).toHaveLength(60);
    gate.open();
    await settled(pulls);
  });

  test("restarted offline: gh cannot check the token, the host reads signed out, the file keeps its lists, and they show at once when the network is back", async () => {
    const dir = tempDir();
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    let now = Date.parse("2026-12-01T00:00:00Z");
    await settled(createInboxPulls({ run: g.run, now: () => now, dir }));
    const file = join(dir, "pull-lists.json");
    // A restart before the network is up: gh has the login but cannot check it.
    let online = false;
    const gate = latch();
    const run: RefRunner = async (cli, args, env) => {
      if (cli === "gh" && args[0] === "auth" && !online) return { stdout: JSON.stringify({ hosts: { [HOST]: [{ login: "dana", active: true, state: "error", error: "network" }] } }), stderr: "", exitCode: 1 };
      if (cli === "gh" && args[0] === "api") await gate.p;
      return g.run(cli, args, env);
    };
    now += 60_000;
    const after = createInboxPulls({ run, now: () => now, dir });
    const offline = await after.list(repos);
    expect(offline.unsigned).toEqual([HOST]);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hosts)).toEqual([HOST]);
    // The network is back (the next sign-in check): the kept rows are served while GitHub is still being read.
    online = true;
    now += REF_AUTH_HOSTS_MS + 1;
    const served = await within(after.list(repos));
    expect(served).not.toBe("still waiting");
    if (served === "still waiting") return;
    expect(served.unsigned).toEqual([]);
    expect(served.pulls.map((p) => p.number)).toEqual([1]);
    expect(served.hosts[0]!.others_pending).toBe(true);
    gate.open();
    await settled(after);
  });

  test("Code review turned off while a read still pages: the cleared file is not written back when the read ends", async () => {
    const dir = tempDir();
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    g.others = Array.from({ length: 60 }, (_, i) => node(100 + i));
    let on = true;
    const pulls = createInboxPulls({ run: g.run, dir, keepOn: () => on });
    const gate = latch();
    g.gate = (args) => (isOthers(args) && isLaterPage(args) ? gate.p : undefined);
    await pulls.list(repos);
    await settle();
    const file = join(dir, "pull-lists.json");
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hosts)).toEqual([HOST]);
    // Turned off (the Inbox's switch clears the file), then Others' later pages land.
    on = false;
    pulls.forgetSaved();
    gate.open();
    await pulls.othersSettled();
    await settle();
    expect(JSON.parse(readFileSync(file, "utf8")).hosts).toEqual({});
  });

  test("gh signed out for certain takes its host's lists off the file even when glab's own check is unclear", async () => {
    const dir = tempDir();
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    await settled(createInboxPulls({ run: g.run, dir }));
    const file = join(dir, "pull-lists.json");
    const loggedOut: RefRunner = async (cli, args, env) => {
      if (cli === "glab") return { stdout: "", stderr: "glab: timed out", exitCode: 1, timedOut: true };
      return args[0] === "auth" ? { stdout: JSON.stringify({ hosts: {} }), stderr: "", exitCode: 0 } : g.run(cli, args, env);
    };
    expect((await createInboxPulls({ run: loggedOut, dir }).list(repos)).unsigned).toEqual([HOST]);
    expect(JSON.parse(readFileSync(file, "utf8")).hosts).toEqual({});
  });

  test("a host signed out takes its lists off the file", async () => {
    const dir = tempDir();
    const g = gh();
    g.own.authored = [node(1, { author: { login: "dana" } })];
    await settled(createInboxPulls({ run: g.run, dir }));
    const file = join(dir, "pull-lists.json");
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hosts)).toEqual([HOST]);
    const signedOut: RefRunner = async (cli, args, env) => (args[0] === "auth" ? { stdout: JSON.stringify({ hosts: {} }), stderr: "", exitCode: 0 } : g.run(cli, args, env));
    const listed = await createInboxPulls({ run: signedOut, dir }).list(repos);
    expect(listed.unsigned).toEqual([HOST]);
    expect(listed.pulls).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8")).hosts).toEqual({});
  });
});
