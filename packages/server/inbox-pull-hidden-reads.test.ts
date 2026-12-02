/**
 * A hidden repository is not read (inbox-pull-hidden-reads.ts; the owner's ask: "from now on out, don't track that
 * repository ever again"). A scripted gh stands in for GitHub and keeps every call. What regresses:
 *  - a list read (Reviews', the Pull requests board's) still naming a hidden repository: an Others search, a search
 *    scoped to it, a page of it, or a details read of its PRs (the person's own PRs from the searches not scoped to
 *    any repository included); its PRs still counting toward the Others ceiling or "Showing N of M";
 *  - Show again not reading it on the next list (its PRs back, the person's own PRs' details read again at once);
 *  - an Others read in flight when it was hidden bringing its PRs back;
 *  - a PR hidden on its own keeping its repository from being read;
 *  - a review thread's PR in a hidden repository read for its state, a hidden PR judged for risk, or a hidden
 *    repository kept covered for the automatic agents;
 *  - after Show again, PRs opened or pushed while it was hidden taken for new ones and starting agents.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxPullStacks, type InboxPull, type InboxPullHost, type InboxReviewThread } from "@plannotator/core/inbox-types";
import { saveConfig } from "@plannotator/shared/config";
import type { RefRunner } from "@plannotator/shared/ref-cards";
import { createInboxPullHidden } from "./inbox-pull-hidden";
import { pullProjectsOf } from "./inbox-pull-hidden-reads";
import { createPullRisk, type RiskRun } from "./inbox-pull-risk";
import { createPullRiskAuto } from "./inbox-pull-risk-auto";
import { createInboxPulls } from "./inbox-pulls";
import { createInboxPullStates } from "./inbox-reviews";

const HOST = "github.com";
/** The busy repository the person hides. */
const BUSY = "northwind/busy-fork";
/** The one the person cares about. */
const LEDGER = "northwind/ledger";
const keyOf = (repo: string, number: number) => `${HOST}/${repo}#${number}`;

let dir: string;
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pull-hidden-reads-")));
  process.env.PLANNOTATOR_DATA_DIR = dir;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

type Node = Record<string, unknown>;
const idOf = (repo: string, number: number) => `PR_${repo.replace("/", "_")}_${number}`;
/** A PR row as the list's query asks it (newer with a higher number). */
const node = (repo: string, number: number, over: Node = {}): Node => ({
  id: idOf(repo, number),
  number,
  title: `PR ${number}`,
  url: `https://github.com/${repo}/pull/${number}`,
  state: "OPEN",
  isDraft: false,
  authorAssociation: "MEMBER",
  updatedAt: new Date(Date.UTC(2026, 10, 1) + number * 60_000).toISOString(),
  mergedAt: null,
  baseRefName: "main",
  headRefName: `b${number}`,
  headRefOid: String(number).padStart(40, "a"),
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  repository: { nameWithOwner: repo },
  headRepository: { nameWithOwner: repo },
  author: { login: "tomas" },
  ...over,
});
const range = (repo: string, from: number, count: number) => Array.from({ length: count }, (_, i) => node(repo, from + i));
const newest = (nodes: Node[]) => [...nodes].sort((a, b) => (String(a.updatedAt) < String(b.updatedAt) ? 1 : -1));

/** gh signed in to github.com: it pages each search from its own rows (a `repo:` scope filters them) and answers details by id. */
function gh() {
  const g = {
    calls: [] as string[][],
    own: { requested: [] as Node[], authored: [] as Node[], assigned: [] as Node[], merged: [] as Node[] },
    others: [] as Node[],
    gate: null as ((args: string[]) => Promise<void> | undefined) | null,
    /** Calls that name the repository: a search scoped to it, or a details read of one of its PRs. */
    naming: (repo: string, from = 0) => g.calls.slice(from).filter((args) => args.some((a) => a.toLowerCase().includes(`repo:${repo}`) || a.includes(`"PR_${repo.replace("/", "_")}_`))),
    /** The PRs whose details were read. */
    detailed: (from = 0) => g.calls.slice(from).flatMap((args) => [...(args.find((a) => a.startsWith("query=query InboxPullsDetails")) ?? "").matchAll(/"(PR_[^"]+)"/g)].map((m) => m[1]!)),
    run: (async (cli, args) => {
      if (cli !== "gh") return { stdout: "", stderr: "not found", exitCode: 127 };
      if (args[0] === "auth") return { stdout: JSON.stringify({ hosts: { [HOST]: [{ login: "dana", active: true, state: "success" }] } }), stderr: "", exitCode: 0 };
      g.calls.push(args);
      const held = g.gate?.(args);
      if (held) await held;
      const query = args.find((a) => a.startsWith("query="))!.slice(6);
      const arg = (name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
      if (query.startsWith("query InboxPullsDetails")) {
        const ids = [...query.matchAll(/"(PR_[^"]+)"/g)].map((m) => m[1]!);
        const nodes = ids.map((id) => ({ id, reviewDecision: "APPROVED", mergeable: "MERGEABLE", reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] } }));
        return { stdout: JSON.stringify({ data: { rateLimit: { remaining: 4000, resetAt: "2026-12-01T01:00:00Z" }, nodes } }), stderr: "", exitCode: 0 };
      }
      const data: Record<string, unknown> = { viewer: { login: "dana" }, rateLimit: { cost: 1, remaining: 4000, resetAt: "2026-12-01T01:00:00Z" } };
      for (const [, alias] of query.matchAll(/\n {2}(\w+): search\(/g)) {
        const search = arg(alias!) ?? "";
        const kind = /review-requested/.test(search) ? "requested" : /assignee/.test(search) ? "assigned" : /is:merged/.test(search) ? "merged" : /author:@me/.test(search) ? "authored" : null;
        const scope = [...search.matchAll(/repo:(\S+)/g)].map((m) => m[1]!);
        const pool = kind ? g.own[kind] : g.others;
        const rows = newest(pool.filter((n) => scope.length === 0 || scope.includes(String((n.repository as Node).nameWithOwner).toLowerCase())));
        const from = Number((arg(`${alias}_after`) ?? "c0").slice(1));
        const more = from + 25 < rows.length;
        data[alias!] = { issueCount: rows.length, nodes: rows.slice(from, from + 25), pageInfo: { hasNextPage: more, endCursor: more ? `c${from + 25}` : null } };
      }
      return { stdout: JSON.stringify({ data }), stderr: "", exitCode: 0 };
    }) as RefRunner,
  };
  return g;
}

/** The Inbox's two projects, the store of what the person hid, and the reader, wired as inbox.ts wires them. */
function lists(g: ReturnType<typeof gh>, repos: readonly string[] = [LEDGER, BUSY]) {
  const hidden = createInboxPullHidden(dir);
  const origins = repos.map((repo, i) => ({ project_id: `prj_${i}`, host: HOST, repo }));
  const projects = () => pullProjectsOf(origins, (repo) => hidden.hasRepo(repo));
  const wanted = () => projects().wanted;
  const pulls = createInboxPulls({ run: g.run, hidden: (key) => hidden.has(key), repoHidden: (repo) => hidden.hasRepo(repo) });
  /** One list, again until nothing runs in the background: what the window shows once it is all read. */
  const settled = async (everywhere = false) => {
    for (let i = 0; i < 400; i++) {
      const listed = await pulls.list(wanted(), { everywhere, hosts: projects().hosts });
      if (!listed.hosts.some((h) => h.others_pending)) return listed;
      await Bun.sleep(2);
    }
    throw new Error("the background reads never settled");
  };
  const hideRepo = () => hidden.change({ hide: [], show: [], hide_repos: [{ key: `${HOST}/${BUSY}`, label: "busy-fork" }] }, new Date());
  const showRepo = () => hidden.change({ hide: [], show: [], show_repos: [`${HOST}/${BUSY}`] }, new Date());
  return { hidden, pulls, wanted, settled, hideRepo, showRepo };
}

describe("the repositories the lists read", () => {
  test("a hidden repository leaves the repositories read, never the projects' map; two clones are one repository", () => {
    const origins = [
      { project_id: "prj_a", host: "GitHub.com", repo: "Northwind/Busy-Fork" },
      { project_id: "prj_b", host: "github.com", repo: "northwind/busy-fork" },
      { project_id: "prj_c", host: "github.com", repo: LEDGER },
    ];
    const { projectsByRepo, wanted } = pullProjectsOf(origins, (repo) => repo === `${HOST}/${BUSY}`);
    expect(wanted).toEqual([{ host: HOST, repo: LEDGER, project_id: "prj_c" }]);
    expect(Object.fromEntries(projectsByRepo)).toEqual({ [`${HOST}/${BUSY}`]: ["prj_a", "prj_b"], [`${HOST}/${LEDGER}`]: ["prj_c"] });
    expect(pullProjectsOf(origins.slice(0, 2), () => true)).toMatchObject({ wanted: [], hosts: [HOST] });
    expect(pullProjectsOf(origins, () => false).wanted.map((r) => r.repo)).toEqual(["Northwind/Busy-Fork", LEDGER]);
  });

  test("a PR hidden on its own keeps its repository read; hiding the repository takes it out, Show again puts it back", () => {
    const { hidden, wanted, hideRepo, showRepo } = lists(gh());
    hidden.change({ hide: [{ key: keyOf(BUSY, 1000), title: "PR 1000", url: `https://github.com/${BUSY}/pull/1000` }], show: [] }, new Date());
    expect(wanted().map((r) => r.repo)).toEqual([LEDGER, BUSY]);
    hideRepo();
    expect(wanted().map((r) => r.repo)).toEqual([LEDGER]);
    showRepo();
    expect(wanted().map((r) => r.repo)).toEqual([LEDGER, BUSY]);
  });
});

describe("a hidden repository is not read", () => {
  const fixture = () => {
    const g = gh();
    g.others = [...range(BUSY, 1000, 40), ...range(LEDGER, 1, 3)];
    // The person's own PR in the busy repository: the searches not scoped to any repository find it anyway.
    g.own.authored = [node(BUSY, 7, { author: { login: "dana" } }), node(LEDGER, 2, { author: { login: "dana" } })];
    return g;
  };

  test("nothing hidden: Reviews' and the board's reads name it (the stand-in shows what a hide must stop)", async () => {
    const g = fixture();
    const l = lists(g);
    await l.settled();
    await l.settled(true);
    expect(g.naming(BUSY).length).toBeGreaterThan(0);
    expect(g.detailed()).toContain(idOf(BUSY, 7));
  });

  test("hidden: Reviews' and the board's reads make no call naming it (no search, page or details); the other repository is read in full", async () => {
    const g = fixture();
    const l = lists(g);
    l.hideRepo();
    const reviews = await l.settled();
    const board = await l.settled(true);
    expect(g.naming(BUSY)).toEqual([]);
    expect(g.detailed().filter((id) => id.includes("busy"))).toEqual([]);
    expect(g.naming(LEDGER).length).toBeGreaterThan(0);
    expect(g.detailed()).toEqual(expect.arrayContaining([idOf(LEDGER, 1), idOf(LEDGER, 2), idOf(LEDGER, 3)]));
    expect(reviews.pulls.map((p) => p.key).sort()).toEqual([1, 2, 3].map((n) => keyOf(LEDGER, n)));
    // The person's own PR there still comes back from the searches not scoped to a repository (the server leaves it
    // out of what it shows): no details are read for it.
    const own = board.pulls.find((p) => p.key === keyOf(BUSY, 7));
    expect(own?.checks).toBe("pending");
    expect(board.pulls.filter((p) => p.repo === BUSY).map((p) => p.key)).toEqual([keyOf(BUSY, 7)]);
  });

  test("its PRs take no part of the Others ceiling: the repository the person cares about is read whole, with no 'Showing N of M'", async () => {
    const make = () => {
      const g = gh();
      // More open PRs than the ceiling, all newer than the other repository's: unhidden, they crowd it out.
      g.others = [...range(BUSY, 1000, 320), ...range(LEDGER, 1, 5)];
      return g;
    };
    const crowded = await lists(make()).settled();
    expect(crowded.pulls.filter((p) => p.repo === LEDGER)).toHaveLength(0);
    expect(crowded.hosts[0]?.capped).toBeDefined();

    const g = make();
    const l = lists(g);
    l.hideRepo();
    const listed = await l.settled();
    expect(listed.pulls.map((p) => p.number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(listed.hosts[0]?.capped).toBeUndefined();
    expect(l.pulls.othersCovered(listed)).toEqual([`${HOST}/${LEDGER}`]);
  });

  test("Show again: the next read names it again and its PRs come back; the board reads the person's own PR's details again at once", async () => {
    const g = fixture();
    const l = lists(g);
    l.hideRepo();
    await l.settled();
    await l.settled(true);
    l.showRepo();
    const from = g.calls.length;
    // The board first: its own lists' answer is fresh, but it read no details of the repository then hidden.
    const board = await l.settled(true);
    expect(g.naming(BUSY, from).length).toBeGreaterThan(0);
    expect(g.detailed(from)).toContain(idOf(BUSY, 7));
    expect(board.pulls.find((p) => p.key === keyOf(BUSY, 7))?.checks).toBe("success");
    expect(board.pulls.filter((p) => p.repo === BUSY)).toHaveLength(41);
    const reviews = await l.settled();
    expect(reviews.pulls.filter((p) => p.repo === BUSY)).toHaveLength(41);
  });

  test("the only repository hidden: Reviews' read still asks its host (never 'signed out'), from the person's own lists, naming it nowhere", async () => {
    const g = fixture();
    const l = lists(g, [BUSY]);
    l.hideRepo();
    const listed = await l.settled();
    expect(listed.hosts.map((h) => ({ host: h.host, login: h.login, error: h.error }))).toEqual([{ host: HOST, login: "dana", error: undefined }]);
    expect(listed.unsigned).toEqual([]);
    expect(listed.pulls).toEqual([]);
    expect(g.naming(BUSY)).toEqual([]);
  });

  test("hidden while an Others read is in flight: that read brings none of its PRs back, and the next one leaves it out", async () => {
    const g = fixture();
    const l = lists(g);
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    g.gate = (args) => (args.some((a) => a.startsWith("query=query InboxPullsOthers")) ? held : undefined);
    await l.pulls.list(l.wanted());
    l.hideRepo();
    g.gate = null;
    const from = g.calls.length;
    release();
    const listed = await l.settled();
    expect(listed.pulls.filter((p) => p.repo === BUSY)).toEqual([]);
    expect(l.pulls.othersCovered(listed)).toEqual([`${HOST}/${LEDGER}`]);
    // The read in flight reads no details of its PRs; the Others read after it, for the new set, never names it.
    expect(g.detailed(from).filter((id) => id.includes("busy"))).toEqual([]);
    const firstPages = g.calls.slice(from).filter((args) => args.some((a) => a.startsWith("query=query InboxPullsOthers")) && !args.some((a) => /^others\d+_after=/.test(a)));
    expect(firstPages.length).toBeGreaterThan(0);
    expect(firstPages.filter((args) => args.some((a) => a.toLowerCase().includes(`repo:${BUSY}`)))).toEqual([]);
  });
});

describe("no other read for a hidden repository", () => {
  const GITHUB: InboxPullHost = { cli: "gh", host: HOST, login: "dana" };
  const thread = (id: string): InboxReviewThread => ({ thread_id: id, latest_review_id: `${id}_r1`, reviewed_at: "2026-11-01T10:00:00.000Z", source: null }) as unknown as InboxReviewThread;

  test("a review thread's PR in a hidden repository is not read for its state; one in a repository read still is", async () => {
    const reads: string[] = [];
    const hidden = createInboxPullHidden(dir);
    hidden.change({ hide: [], show: [], hide_repos: [{ key: `${HOST}/${BUSY}`, label: "busy-fork" }] }, new Date());
    const states = createInboxPullStates({
      run: async (_cli, args) => {
        reads.push(args[3]!);
        return { stdout: JSON.stringify({ state: "open", title: "T", html_url: "https://github.com/x/y/pull/1" }), stderr: "", exitCode: 0 };
      },
      onLand: () => {},
    });
    await states.look({
      threads: [thread("t1"), thread("t2")],
      pulls: [],
      hosts: [GITHUB],
      owners: new Map([
        [keyOf(BUSY, 7), { thread_id: "t1" }],
        [keyOf(LEDGER, 9), { thread_id: "t2" }],
      ]),
      landed: [],
      repoHidden: (repo) => hidden.hasRepo(repo),
    });
    expect(reads).toEqual([`repos/${LEDGER}/pulls/9`]);
  });

  const pr = (repo: string, number: number, head = String(number).padStart(40, "c")): InboxPull => ({
    key: keyOf(repo, number),
    platform: "github",
    host: HOST,
    repo,
    number,
    url: `https://${HOST}/${repo}/pull/${number}`,
    title: `PR ${number}`,
    author: "tomas",
    mine: false,
    author_member: true,
    requested: false,
    state: "open",
    base: "main",
    head: `b-${number}`,
    head_repo: repo,
    head_sha: head,
    additions: 1,
    deletions: 1,
    files: 1,
    review: null,
    approved_by: null,
    reviewers: [],
    checks: null,
    updated_at: "2026-11-19T10:00:00Z",
    merged_at: null,
  });

  test("risk: a hidden repository's PRs and a PR hidden on its own are never judged or listed; the hidden repository is never covered", async () => {
    saveConfig({ inboxPullRisk: { rules: "Anything in billing.", provider: "pi-sdk", model: "anthropic/claude-sonnet-5" } });
    const hidden = createInboxPullHidden(dir);
    const runs: RiskRun[] = [];
    const diffs: string[] = [];
    const risk = createPullRisk({
      dataDir: dir,
      isOn: () => true,
      agents: () => [{ id: "pi-sdk", label: "Pi" }],
      pulls: {
        wholeDiff: async (key) => {
          diffs.push(key);
          return { patch: "diff --git a/x b/x\n", partial: false, head_sha: String(Number(key.split("#")[1])).padStart(40, "c") };
        },
      },
      run: async (run) => (runs.push(run), { text: '{"risk":"low","why":"Small."}' }),
      hidden: (key) => hidden.has(key),
      repoHidden: (repo) => hidden.hasRepo(repo),
    });
    // The board read while nothing was hidden: both repositories listed and covered.
    hidden.change({ hide: [{ key: keyOf(LEDGER, 2), title: "PR 2", url: `https://github.com/${LEDGER}/pull/2` }], show: [] }, new Date());
    hidden.change({ hide: [], show: [], hide_repos: [{ key: `${HOST}/${BUSY}`, label: "busy-fork" }] }, new Date());
    risk.assess([pr(BUSY, 1000), pr(LEDGER, 1), pr(LEDGER, 2)], { covered: [`${HOST}/${BUSY}`, `${HOST}/${LEDGER}`] });
    for (let i = 0; i < 200 && (risk.answer().pending > 0 || runs.length === 0); i++) await Bun.sleep(2);
    expect(diffs).toEqual([keyOf(LEDGER, 1)]);
    expect(runs).toHaveLength(1);
    expect(Object.keys(risk.answer().judgments)).toEqual([keyOf(LEDGER, 1)]);
    expect(risk.listed().map((p) => p.key)).toEqual([keyOf(LEDGER, 1)]);
    expect([...risk.covered()]).toEqual([`${HOST}/${LEDGER}`]);
  });

  test("risk: a board read after the hide drops what an earlier one listed and covered of the hidden repository", () => {
    const hidden = createInboxPullHidden(dir);
    const risk = createPullRisk({ dataDir: dir, isOn: () => true, agents: () => [], pulls: { wholeDiff: async () => { throw new Error("no diff"); } }, hidden: (key) => hidden.has(key), repoHidden: (repo) => hidden.hasRepo(repo) });
    risk.assess([pr(BUSY, 1000), pr(LEDGER, 1)], { covered: [`${HOST}/${BUSY}`, `${HOST}/${LEDGER}`], board: true });
    expect(risk.listed().map((p) => p.key).sort()).toEqual([keyOf(BUSY, 1000), keyOf(LEDGER, 1)]);
    hidden.change({ hide: [], show: [], hide_repos: [{ key: `${HOST}/${BUSY}`, label: "busy-fork" }] }, new Date());
    // The board's own PRs alone come back now (no Others for the hidden repository): it names only the other one.
    risk.assess([pr(LEDGER, 1)], { covered: [`${HOST}/${LEDGER}`], board: true });
    expect(risk.listed().map((p) => p.key)).toEqual([keyOf(LEDGER, 1)]);
    expect([...risk.covered()]).toEqual([`${HOST}/${LEDGER}`]);
  });

  test("Show again: PRs opened or pushed while it was hidden wait for the person; one opened, or pushed, after it is read again starts", async () => {
    const hidden = createInboxPullHidden(dir);
    const REPO = `${HOST}/${BUSY}`;
    const risk = createPullRisk({ dataDir: dir, isOn: () => true, agents: () => [], pulls: { wholeDiff: async () => { throw new Error("no diff"); } }, hidden: (key) => hidden.has(key), repoHidden: (repo) => hidden.hasRepo(repo) });
    const started: string[] = [];
    const listed = () => risk.listed();
    const auto = createPullRiskAuto({
      dataDir: dir,
      settings: () => ({ level: "high", make: "guide" }),
      listed,
      covered: () => risk.covered(),
      pullOf: (key) => listed().find((pull) => pull.key === key) ?? null,
      stackOf: (key) => inboxPullStacks([...listed()]).find((stack) => stack.layers.some((layer) => layer.key === key)) ?? null,
      levelOf: () => "high",
      hasThread: async () => false,
      settled: () => true,
      start: async (job) => (started.push(job.key), { thread_id: `thr_${job.key}` }),
    });
    // As the server after each list (inbox.ts): assess with what the read covered, then resume.
    const read = (pulls: InboxPull[], covered: string[]) => {
      risk.assess(pulls, { covered });
      auto.resume();
    };
    // Read whole before the hide: its watermark is #480.
    read([pr(BUSY, 480)], [REPO]);
    // Hidden (the route's forgetRepos): not read meanwhile, while #490 and #500 open and #480 gets a push.
    hidden.change({ hide: [], show: [], hide_repos: [{ key: REPO, label: "busy-fork" }] }, new Date());
    auto.forgetRepos([REPO]);
    read([], []);
    hidden.change({ hide: [], show: [], show_repos: [REPO] }, new Date());
    auto.forgetRepos([REPO]);
    // The first read after Show again: the person's own lists, Others still running (nothing covered yet).
    const pushed = pr(BUSY, 480, "d".repeat(40));
    read([pushed, pr(BUSY, 490)], []);
    auto.judged(pushed, "high", "new_head");
    auto.judged(pr(BUSY, 490), "high", "none");
    // Others lands: the repository is covered again, with #500 too.
    read([pushed, pr(BUSY, 490), pr(BUSY, 500)], [REPO]);
    auto.judged(pr(BUSY, 500), "high", "none");
    await auto.idle();
    expect(started).toEqual([]);
    expect((await auto.waiting()).high.sort()).toEqual([pushed.key, pr(BUSY, 490).key, pr(BUSY, 500).key].sort());
    // After that: a PR opened, and a push to one that waited, start as on any repository.
    const opened = pr(BUSY, 501);
    const pushedAgain = pr(BUSY, 490, "e".repeat(40));
    read([pushed, pushedAgain, pr(BUSY, 500), opened], [REPO]);
    auto.judged(opened, "high", "none");
    await auto.idle();
    auto.judged(pushedAgain, "high", "new_head");
    await auto.idle();
    expect(started).toEqual([opened.key, pushedAgain.key]);
  });
});
