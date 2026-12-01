/**
 * The Reviews page's pull request reads (inbox-pulls.ts, inbox-pulls-github-pages.ts, inbox-pulls-health.ts,
 * inbox-pulls-saved.ts): light pages that answer, the person's searches split by repository group, the last good
 * answer kept past a failure and a restart, a growing backoff, and a failure told only when sustained. A scripted gh
 * stands in for GitHub: it pages by cursor and answers each search from its own rows.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RefCommandResult, RefRunner } from "@plannotator/shared/ref-cards";
import { REF_TIMEOUT_MS } from "@plannotator/shared/ref-cards";
import {
  createInboxPulls,
  GITHUB_SEARCH_MAX_CHARS,
  githubPullSearches,
  INBOX_PULLS_LIST_TIMEOUT_MS,
  INBOX_PULLS_OTHERS_CEILING,
  INBOX_PULLS_OTHERS_DEADLINE_MS,
} from "./inbox-pulls";
import { backoffMs, INBOX_PULLS_BACKOFF_MS, INBOX_PULLS_GOOD_RECENT_MS } from "./inbox-pulls-health";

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
    delayMs: 0,
    paged: true,
    queries: (name) => g.calls.filter((args) => args.some((a) => a.startsWith(`query=query ${name}`))),
    run: async (cli, args) => {
      if (cli !== "gh") return { stdout: "", stderr: "not found", exitCode: 127 };
      if (args[0] === "auth") return { stdout: JSON.stringify({ hosts: { [HOST]: [{ login: "dana", active: true, state: "success" }] } }), stderr: "", exitCode: 0 };
      g.calls.push(args);
      if (g.delayMs) await Bun.sleep(g.delayMs);
      const failed = g.fail?.(args);
      if (failed) return failed;
      const query = args.find((a) => a.startsWith("query="))!.slice(6);
      const arg = (name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
      if (query.startsWith("query InboxPullsDetails")) {
        const ids = [...query.matchAll(/"(PR_[^"]+)"/g)].map((m) => m[1]!);
        const nodes = ids.map((id) => ({ id, reviewDecision: "APPROVED", mergeable: "MERGEABLE", reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: g.details ? "SUCCESS" : "FAILURE" } } }] } }));
        return { stdout: JSON.stringify({ data: { rateLimit: { remaining: 4000, resetAt: "2026-12-01T01:00:00Z" }, nodes } }), stderr: "", exitCode: 0 };
      }
      const data: Record<string, unknown> = { viewer: { login: "dana" }, rateLimit: { cost: 1, remaining: 4000, resetAt: "2026-12-01T01:00:00Z" } };
      for (const [, alias] of query.matchAll(/\n {2}(\w+): search\(/g)) {
        const search = arg(alias!) ?? "";
        const kind = /review-requested/.test(search) ? "requested" : /assignee/.test(search) ? "assigned" : /is:merged/.test(search) ? "merged" : /author:@me/.test(search) ? "authored" : null;
        const inScope = [...search.matchAll(/repo:(\S+)/g)].map((m) => m[1]!);
        const pool = kind ? g.own[kind] : g.others;
        const rows = newest(pool.filter((n) => inScope.length === 0 || inScope.includes(String((n.repository as Node).nameWithOwner).toLowerCase())));
        const from = Number((arg(`${alias}_after`) ?? "c0").slice(1));
        const page = rows.slice(from, from + 25);
        const more = from + 25 < rows.length;
        data[alias!] = { issueCount: rows.length, nodes: page, ...(g.paged ? { pageInfo: { hasNextPage: more, endCursor: more ? `c${from + 25}` : null } } : {}) };
      }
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
    await pulls.list(repos);
    const reads = () => g.calls.filter(isOwn).length;
    expect(reads()).toBe(1);
    g.fail = (args) => (isOwn(args) ? timedOut : null);
    now += 61_000;
    await pulls.list(repos); // failure 1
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
      await pulls.list(repos);
      expect(reads()).toBe(expected);
    }
    g.fail = null;
    now += 300_000;
    await pulls.list(repos); // answers: the backoff starts over
    expect(reads()).toBe(8);
    g.fail = (args) => (isOwn(args) ? timedOut : null);
    now += 61_000;
    await pulls.list(repos);
    now += 30_000;
    await pulls.list(repos);
    expect(reads()).toBe(10);
  });

  test("a forced refresh reads during a backoff at most once a minute", async () => {
    const g = gh();
    let now = Date.parse("2026-12-01T00:00:00Z");
    const pulls = createInboxPulls({ run: g.run, now: () => now });
    await pulls.list(repos);
    g.fail = (args) => (isOwn(args) ? timedOut : null);
    for (let i = 0; i < 3; i++) {
      now += 300_000;
      await pulls.list(repos);
    }
    const reads = () => g.calls.filter(isOwn).length;
    const before = reads();
    now += 1_000;
    await pulls.list(repos, { refresh: true });
    expect(reads()).toBe(before + 1);
    now += 1_000;
    await pulls.list(repos, { refresh: true });
    await pulls.list(repos, { refresh: true });
    expect(reads()).toBe(before + 1);
    now += 60_000;
    await pulls.list(repos, { refresh: true });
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
});
