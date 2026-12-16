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
 *  - after Show again, PRs opened or pushed while it was hidden taken for new ones and starting agents;
 *  - any automatic agent starting that would not have started before hiding stopped the reads: a PR hidden on its own
 *    no longer judged (its repository's watermark moved), a watermark lowered by a hide, a Hide landing while a start
 *    is on its way, a judgment that ran across a hide recorded or acted on, a hide that changed nothing forgetting;
 *  - "On this computer" listing a hidden repository, or a branch of one not read since Show again;
 *  - a PR of a hidden repository the person opens by hand (a thread's referenced file, its diff) not read.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxPullStacks, type InboxPull, type InboxPullHost, type InboxPullRiskLevel, type InboxReviewThread } from "@plannotator/core/inbox-types";
import { saveConfig } from "@plannotator/shared/config";
import type { RefRunner } from "@plannotator/shared/ref-cards";
import { createInboxPullHidden } from "./inbox-pull-hidden";
import { localProjectsShown, localRepoUnread, pullProjectsOf, reposChangedOf } from "./inbox-pull-hidden-reads";
import { createPullRisk, type RiskRun } from "./inbox-pull-risk";
import { createPullRiskAuto } from "./inbox-pull-risk-auto";
import { createInboxPulls, INBOX_PULLS_REFRESH_MS } from "./inbox-pulls";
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

  test("risk: a hidden repository's PRs are never judged or listed and it is never covered; a PR hidden on its own is judged as before", async () => {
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
      repoHidden: (repo) => hidden.hasRepo(repo),
    });
    hidden.change({ hide: [{ key: keyOf(LEDGER, 2), title: "PR 2", url: `https://github.com/${LEDGER}/pull/2` }], show: [] }, new Date());
    hidden.change({ hide: [], show: [], hide_repos: [{ key: `${HOST}/${BUSY}`, label: "busy-fork" }] }, new Date());
    risk.assess([pr(BUSY, 1000), pr(LEDGER, 1), pr(LEDGER, 2)], { covered: [`${HOST}/${BUSY}`, `${HOST}/${LEDGER}`] });
    for (let i = 0; i < 200 && (risk.answer().pending > 0 || runs.length < 2); i++) await Bun.sleep(2);
    expect(diffs.sort()).toEqual([keyOf(LEDGER, 1), keyOf(LEDGER, 2)]);
    expect(runs).toHaveLength(2);
    expect(Object.keys(risk.answer().judgments).sort()).toEqual([keyOf(LEDGER, 1), keyOf(LEDGER, 2)]);
    expect(risk.listed().map((p) => p.key)).toEqual([keyOf(LEDGER, 1), keyOf(LEDGER, 2)]);
    expect([...risk.covered()]).toEqual([`${HOST}/${LEDGER}`]);
  });

  test("risk: a board read after the hide drops what an earlier one listed and covered of the hidden repository", () => {
    const hidden = createInboxPullHidden(dir);
    const risk = createPullRisk({ dataDir: dir, isOn: () => true, agents: () => [], pulls: { wholeDiff: async () => { throw new Error("no diff"); } }, repoHidden: (repo) => hidden.hasRepo(repo) });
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
    const risk = createPullRisk({ dataDir: dir, isOn: () => true, agents: () => [], pulls: { wholeDiff: async () => { throw new Error("no diff"); } }, repoHidden: (repo) => hidden.hasRepo(repo) });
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

describe("no automatic agent starts that would not have started before (risk judged for real, as inbox.ts wires it)", () => {
  const REPO = `${HOST}/${LEDGER}`;
  const OTHER = `${HOST}/${BUSY}`;
  const head = (number: number, mark = "c") => String(number).padStart(40, mark);
  const pr = (number: number, sha = head(number), repo = LEDGER): InboxPull => ({
    key: keyOf(repo, number), platform: "github", host: HOST, repo, number, url: `https://${HOST}/${repo}/pull/${number}`, title: `PR ${number}`,
    author: "tomas", mine: false, author_member: true, requested: false, state: "open", base: "main", head: `b-${number}`, head_repo: repo,
    head_sha: sha, additions: 1, deletions: 1, files: 1, review: null, approved_by: null, reviewers: [], checks: null, updated_at: "2026-11-19T10:00:00Z", merged_at: null,
  });

  /** The risk ranker, the automatic agents and the hide route's forgetting, wired as inbox.ts wires them. */
  function world(options: { hasThread?: (pull: InboxPull) => Promise<boolean> } = {}) {
    saveConfig({ inboxPullRisk: { rules: "Anything in billing.", provider: "pi-sdk", model: "anthropic/claude-sonnet-5" } });
    const hidden = createInboxPullHidden(dir);
    const heads = new Map<string, string>();
    const w = {
      hidden,
      started: [] as string[],
      diffs: [] as string[],
      /** The level the agent answers, by PR number. */
      level: (_number: number): InboxPullRiskLevel => "high",
      /** Holds every run until opened. */
      gate: null as Promise<void> | null,
    };
    const risk = createPullRisk({
      dataDir: dir,
      isOn: () => true,
      agents: () => [{ id: "pi-sdk", label: "Pi" }],
      pulls: {
        wholeDiff: async (key) => {
          w.diffs.push(key);
          return { patch: "diff --git a/x b/x\n", partial: false, head_sha: heads.get(key)! };
        },
      },
      run: async (run) => {
        const number = Number(/PR (\d+)/.exec(run.prompt)![1]);
        if (w.gate) await w.gate;
        return { text: JSON.stringify({ risk: w.level(number), why: "It changes the retry schedule." }) };
      },
      onJudged: (pull, level, earlier) => auto.judged(pull, level, earlier),
      repoHidden: (repo) => hidden.hasRepo(repo),
    });
    const listed = () => risk.listed();
    const auto = createPullRiskAuto({
      dataDir: dir,
      settings: () => ({ level: "high", make: "guide" }),
      listed,
      covered: () => risk.covered(),
      pullOf: (key) => listed().find((pull) => pull.key === key) ?? null,
      stackOf: (key) => inboxPullStacks([...listed()]).find((stack) => stack.layers.some((layer) => layer.key === key)) ?? null,
      levelOf: (pull) => risk.levelOf(pull),
      hasThread: options.hasThread ?? (async () => false),
      settled: () => true,
      start: async (job) => (w.started.push(job.key), { thread_id: `thr_${job.key}` }),
      repoHidden: (repo) => hidden.hasRepo(repo),
    });
    /** A list read: assess with what it covered, then resume (inbox.ts after each list). */
    const read = (pulls: InboxPull[], covered: string[] = [REPO]) => {
      for (const pull of pulls) heads.set(pull.key, pull.head_sha!);
      risk.assess(pulls, { covered });
      auto.resume();
    };
    const settle = async () => {
      for (let i = 0; i < 1000 && risk.answer().pending > 0; i++) await Bun.sleep(2);
      await auto.idle();
    };
    /** The hide route: the write, then forgetting only what it really changed. */
    const route = (change: { hide?: InboxPull[]; show?: string[]; hide_repos?: string[]; show_repos?: string[] }) => {
      const before = hidden.repos().map((repo) => repo.key);
      hidden.change({ hide: (change.hide ?? []).map((pull) => ({ key: pull.key, title: pull.title, url: pull.url })), show: change.show ?? [], hide_repos: (change.hide_repos ?? []).map((key) => ({ key, label: key })), show_repos: change.show_repos ?? [] }, new Date());
      const changed = reposChangedOf(before, hidden.repos().map((repo) => repo.key));
      if (changed.length > 0) {
        risk.forgetRepos(changed);
        auto.forgetRepos(changed);
      }
      return changed;
    };
    return { w, risk, auto, read, settle, route };
  }

  test("the newest PR hidden on its own, then shown again: judged while hidden, the watermark as before, no agent", async () => {
    const { w, read, settle, route } = world();
    route({ hide: [pr(50)] });
    read([pr(40), pr(50)]);
    await settle();
    expect(w.diffs.sort()).toEqual([pr(40).key, pr(50).key]);
    route({ show: [pr(50).key] });
    read([pr(40), pr(50)]);
    await settle();
    expect(w.started).toEqual([]);
    // The watermark is #50, as before: the next PR opened starts.
    read([pr(40), pr(50), pr(51)]);
    await settle();
    expect(w.started).toEqual([pr(51).key]);
  });

  test("a PR hidden on its own and pushed while hidden: judged at the push, as before; Show again starts nothing more", async () => {
    const { w, read, settle, route } = world();
    w.level = () => "low";
    read([pr(40)]);
    await settle();
    route({ hide: [pr(40)] });
    w.level = () => "high";
    const pushed = pr(40, head(40, "d"));
    read([pushed]);
    await settle();
    expect(w.started).toEqual([pr(40).key]);
    route({ show: [pr(40).key] });
    read([pushed]);
    await settle();
    expect(w.started).toEqual([pr(40).key]);
  });

  test("a repository hidden, then shown with its highest PR merged meanwhile: an older PR reopened starts nothing; the watermark is kept", async () => {
    const { w, auto, read, settle, route } = world();
    read([pr(80), pr(100)]);
    await settle();
    expect(route({ hide_repos: [REPO] })).toEqual([REPO]);
    expect(route({ show_repos: [REPO] })).toEqual([REPO]);
    read([pr(80)]);
    await settle();
    read([pr(80), pr(95)]);
    await settle();
    expect(w.started).toEqual([]);
    expect((await auto.waiting()).high).toContain(pr(95).key);
    read([pr(80), pr(95), pr(101)]);
    await settle();
    expect(w.started).toEqual([pr(101).key]);
  });

  for (const [held, at] of [[1, "its thread check"], [2, "the start's own thread check"]] as const) {
    test(`a Hide landing while a start is on its way (${at}): no agent starts`, async () => {
      let calls = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let reached!: () => void;
      const waiting = new Promise<void>((resolve) => (reached = resolve));
      const { w, read, settle, route } = world({
        hasThread: async () => {
          if (++calls === held) {
            reached();
            await gate;
          }
          return false;
        },
      });
      read([pr(40)]);
      await settle();
      read([pr(40), pr(41)]);
      await waiting;
      route({ hide_repos: [REPO] });
      release();
      await settle();
      expect(calls).toBe(held);
      expect(w.started).toEqual([]);
    });
  }

  test("a judgment running when the repository is hidden: dropped if waiting, kept nowhere and acting on nothing if running, even after Show again", async () => {
    const { w, risk, read, settle, route } = world();
    w.level = () => "low";
    read([pr(40), pr(41), pr(42), pr(43)]);
    await settle();
    // Each PR pushed: three run (held), one waits.
    let release!: () => void;
    w.gate = new Promise<void>((resolve) => (release = resolve));
    w.level = () => "high";
    const h1 = [40, 41, 42, 43].map((n) => pr(n, head(n, "1")));
    read(h1);
    for (let i = 0; i < 200 && w.diffs.length < 7; i++) await Bun.sleep(2);
    expect(risk.answer().pending).toBe(4);
    route({ hide_repos: [REPO] });
    expect(risk.answer().pending).toBe(3);
    route({ show_repos: [REPO] });
    release();
    w.gate = null;
    await settle();
    expect(w.diffs).toHaveLength(7);
    expect(h1.map((pull) => risk.levelOf(pull))).toEqual([null, null, null, null]);
    expect(w.started).toEqual([]);
    // Pushed again while it was hidden: read whole again, those heads wait for the person.
    const h2 = [40, 41, 42, 43].map((n) => pr(n, head(n, "2")));
    read(h2);
    await settle();
    expect(w.started).toEqual([]);
    // A push after that starts, as on any repository.
    read([pr(40, head(40, "3")), ...h2.slice(1)]);
    await settle();
    expect(w.started).toEqual([pr(40).key]);
  });

  test("a hide or Show again that changes nothing forgets nothing: another repository's new PR still starts", async () => {
    const { w, read, settle, route } = world();
    route({ hide_repos: [OTHER] });
    read([pr(80)]);
    await settle();
    expect(route({ hide_repos: [OTHER] })).toEqual([]);
    expect(route({ show_repos: [REPO] })).toEqual([]);
    read([pr(80), pr(81)]);
    await settle();
    expect(w.started).toEqual([pr(81).key]);
    expect(reposChangedOf([OTHER], [REPO])).toEqual([REPO, OTHER]);
  });
});

describe("On this computer: a hidden repository lists nothing", () => {
  const origin = new Map([
    ["/work/busy", `${HOST}/${BUSY}`],
    ["/work/busy-2", `${HOST}/${BUSY}`],
    ["/work/ledger", `${HOST}/${LEDGER}`],
  ]);
  const projects = [{ id: "prj_busy", root: "/work/busy" }, { id: "prj_ledger", root: "/work/ledger" }, { id: "prj_busy2", root: "/work/busy-2" }, { id: "prj_plain", root: "/work/notes" }];

  test("its projects leave the list; every other project stays, in its order", () => {
    const hidden = createInboxPullHidden(dir);
    const shown = () => localProjectsShown(projects, (root) => origin.get(root) ?? null, (repo) => hidden.hasRepo(repo)).map((p) => p.id);
    expect(shown()).toEqual(["prj_busy", "prj_ledger", "prj_busy2", "prj_plain"]);
    hidden.change({ hide: [], show: [], hide_repos: [{ key: `${HOST}/${BUSY}`, label: "busy-fork" }] }, new Date());
    expect(shown()).toEqual(["prj_ledger", "prj_plain"]);
  });

  test("a read that left it out (hidden then): none of its branches until a read lists its PRs; other projects as the read says", () => {
    const origins = [{ project_id: "prj_busy", host: HOST, repo: BUSY }, { project_id: "prj_ledger", host: HOST, repo: LEDGER }];
    const whileHidden = pullProjectsOf(origins, (repo) => repo === `${HOST}/${BUSY}`);
    expect(localRepoUnread(whileHidden, `${HOST}/${BUSY}`)).toBe(true);
    expect(localRepoUnread(whileHidden, `${HOST}/${LEDGER}`)).toBe(false);
    expect(localRepoUnread(whileHidden, `${HOST}/northwind/notes`)).toBe(false);
    expect(localRepoUnread(whileHidden, null)).toBe(false);
    expect(localRepoUnread(pullProjectsOf(origins, () => false), `${HOST}/${BUSY}`)).toBe(false);
    expect(localRepoUnread(null, `${HOST}/${BUSY}`)).toBe(false);
  });

  test("a project combined across a hidden repository and a shown one: only the hidden one's clone loses its branches", () => {
    // Two folders combined into one project: both origins carry the combined project's id, as inbox.ts reads them.
    const origins = [{ project_id: "prj_work", host: HOST, repo: BUSY }, { project_id: "prj_work", host: HOST, repo: LEDGER }];
    const whileHidden = pullProjectsOf(origins, (repo) => repo === `${HOST}/${BUSY}`);
    expect(localRepoUnread(whileHidden, `${HOST}/${LEDGER}`)).toBe(false);
    expect(localRepoUnread(whileHidden, `${HOST}/${BUSY}`)).toBe(true);
  });
});

describe("a PR of a hidden repository the person opens is read", () => {
  test("a thread's referenced file in it is read on demand (the PR, then the file); the lists still never name the repository", async () => {
    const g = gh();
    g.others = [...range(LEDGER, 1, 2)];
    const contents = Buffer.from("export const retries = 3;\n").toString("base64");
    const run = g.run;
    g.run = (async (cli, args) => {
      const endpoint = args.find((a) => a.startsWith("repos/"));
      if (cli === "gh" && endpoint) {
        g.calls.push(args);
        if (endpoint === `repos/${BUSY}/pulls/1000`) {
          return { stdout: JSON.stringify({ number: 1000, html_url: `https://github.com/${BUSY}/pull/1000`, title: "PR 1000", user: { login: "tomas" }, state: "open", merged: false, merged_at: null, draft: false, base: { ref: "main" }, head: { ref: "b1000", sha: "f".repeat(40), repo: { full_name: BUSY } }, additions: 1, deletions: 1, changed_files: 1, updated_at: "2026-11-19T10:00:00Z", requested_reviewers: [], body: "" }), stderr: "", exitCode: 0 };
        }
        if (endpoint.startsWith(`repos/${BUSY}/contents/src%2Fretry.ts?ref=`)) return { stdout: `${contents}\n`, stderr: "", exitCode: 0 };
        return { stdout: "", stderr: "gh: Not Found (HTTP 404)", exitCode: 1 };
      }
      return run(cli, args);
    }) as RefRunner;
    const l = lists(g);
    l.hideRepo();
    await l.settled();
    const before = g.calls.length;
    const file = await l.pulls.file(keyOf(BUSY, 1000), "src/retry.ts", l.wanted());
    expect(file?.contents).toBe("export const retries = 3;\n");
    expect(g.calls.slice(before).map((args) => args.find((a) => a.startsWith("repos/")))).toEqual([`repos/${BUSY}/pulls/1000`, `repos/${BUSY}/contents/src%2Fretry.ts?ref=${"f".repeat(40)}`]);
    // A list read after it still names the hidden repository nowhere.
    const after = g.calls.length;
    await l.settled();
    expect(g.naming(BUSY, after)).toEqual([]);
    // Shown again, the lists read it, and a read by hand is no longer needed.
    l.showRepo();
    expect(await l.pulls.file(keyOf(BUSY, 999), "src/retry.ts")).toBeNull();
  });

  test("opened again after the hold, it is read again: its new head is what the file is read at; within the hold, not", async () => {
    let clock = Date.UTC(2026, 11, 1);
    let head = "a".repeat(40);
    const prReads: string[] = [];
    const fileReads: string[] = [];
    const run = (async (cli, args) => {
      const endpoint = args.find((a) => a.startsWith("repos/")) ?? "";
      if (cli !== "gh" || !endpoint) return { stdout: "", stderr: "not found", exitCode: 127 };
      if (endpoint === `repos/${BUSY}/pulls/7`) {
        prReads.push(head);
        return { stdout: JSON.stringify({ number: 7, html_url: `https://github.com/${BUSY}/pull/7`, title: "PR 7", user: { login: "tomas" }, state: "open", merged: false, merged_at: null, draft: false, base: { ref: "main" }, head: { ref: "b7", sha: head, repo: { full_name: BUSY } }, updated_at: "2026-11-19T10:00:00Z", requested_reviewers: [] }), stderr: "", exitCode: 0 };
      }
      const ref = /\?ref=(\w+)$/.exec(endpoint)?.[1];
      if (ref) {
        fileReads.push(ref);
        return { stdout: `${Buffer.from(`at ${ref.slice(0, 1)}\n`).toString("base64")}\n`, stderr: "", exitCode: 0 };
      }
      return { stdout: "", stderr: "gh: Not Found (HTTP 404)", exitCode: 1 };
    }) as RefRunner;
    const pulls = createInboxPulls({ run, now: () => clock, repoHidden: (repo) => repo === `${HOST}/${BUSY}` });
    expect((await pulls.file(keyOf(BUSY, 7), "src/a.ts"))?.contents).toBe("at a\n");
    head = "b".repeat(40);
    clock += INBOX_PULLS_REFRESH_MS - 1_000;
    expect((await pulls.file(keyOf(BUSY, 7), "src/a.ts"))?.contents).toBe("at a\n");
    expect(prReads).toHaveLength(1);
    clock += 2_000;
    expect((await pulls.file(keyOf(BUSY, 7), "src/a.ts"))?.contents).toBe("at b\n");
    expect(prReads).toHaveLength(2);
    expect(fileReads).toEqual(["a".repeat(40), "b".repeat(40)]);
  });

  test("a GitLab merge request in a hidden repository (a subgroup's) is read when opened", async () => {
    const SHA = "c".repeat(40);
    const reads: string[] = [];
    const run = (async (cli, args) => {
      const endpoint = args.find((a) => a.startsWith("projects/")) ?? "";
      if (cli !== "glab" || !endpoint) return { stdout: "", stderr: "not found", exitCode: 127 };
      reads.push(endpoint);
      if (endpoint === "projects/acme%2Fplatform%2Fapi/merge_requests/61") {
        return { stdout: JSON.stringify({ iid: 61, web_url: "https://gitlab.com/acme/platform/api/-/merge_requests/61", title: "Retry uploads", author: { username: "tomas" }, state: "opened", source_branch: "retry", target_branch: "main", sha: SHA, updated_at: "2026-11-19T10:00:00Z", reviewers: [] }), stderr: "", exitCode: 0 };
      }
      if (endpoint.startsWith("projects/acme%2Fplatform%2Fapi/repository/files/src%2Fa.go/raw") && endpoint.endsWith(`?ref=${SHA}`)) return { stdout: "package api\n", stderr: "", exitCode: 0 };
      return { stdout: '{"message":"404 Not Found"}', stderr: "", exitCode: 1 };
    }) as RefRunner;
    const pulls = createInboxPulls({ run, repoHidden: (repo) => repo === "gitlab.com/acme/platform/api" });
    const file = await pulls.file("gitlab.com/acme/platform/api#61:pull", "src/a.go");
    expect(file?.contents).toBe("package api\n");
    expect(file?.platform).toBe("gitlab");
    expect(reads[0]).toBe("projects/acme%2Fplatform%2Fapi/merge_requests/61");
  });
});
