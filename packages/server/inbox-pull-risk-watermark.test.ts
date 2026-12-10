import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxPullStacks, type InboxPull, type InboxPullRiskLevel } from "@plannotator/core/inbox-types";
import { createInboxPulls } from "./inbox-pulls";
import { createPullRisk } from "./inbox-pull-risk";
import { createPullRiskAuto, type PullRiskAutoJob } from "./inbox-pull-risk-auto";
import type { RefRunner } from "./ref-cards";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const busy = `northwind/${"payments-ledger-".repeat(6)}busy`;
const quiet = `northwind/${"payments-ledger-".repeat(6)}quiet`;

const node = (repo: string, number: number) => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/${repo}/pull/${number}`,
  state: "OPEN",
  isDraft: false,
  updatedAt: "2026-11-19T10:00:00Z",
  mergedAt: null,
  baseRefName: "main",
  headRefName: `branch-${number}`,
  headRefOid: String(number).padStart(40, "a"),
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  reviewDecision: "REVIEW_REQUIRED",
  repository: { nameWithOwner: repo },
  headRepository: { nameWithOwner: repo },
  author: { login: "tomas" },
  authorAssociation: "MEMBER",
  reviewRequests: { nodes: [] },
  latestReviews: { nodes: [] },
  commits: { nodes: [] },
});

const run: RefRunner = async (cli, args) => {
  if (cli === "gh" && args[0] === "auth") return { stdout: JSON.stringify({ hosts: { "github.com": [{ login: "dana", active: true, state: "success" }] } }), stderr: "", exitCode: 0 };
  if (cli !== "gh" || !args.includes("graphql")) return { stdout: "", stderr: "not signed in", exitCode: 1 };
  const searches = args.filter((a) => /^others\d+=/.test(a));
  if (searches.length === 0) return { stdout: JSON.stringify({ data: { viewer: { login: "dana" }, requested: { nodes: [] }, authored: { nodes: [] }, assigned: { nodes: [] }, merged: { nodes: [] } } }), stderr: "", exitCode: 0 };
  const data: Record<string, unknown> = { viewer: { login: "dana" } };
  for (const search of searches) {
    const [name] = search.split("=");
    data[name!] = search.includes(`repo:${busy}`) ? { issueCount: 150, nodes: [node(busy, 7)] } : { issueCount: 1, nodes: [node(quiet, 20)] };
  }
  return { stdout: JSON.stringify({ data }), stderr: "", exitCode: 0 };
};

test("one host, one Others search cut and one whole: the whole one's repository gets its watermark and a PR opened there later starts; the cut one's wait", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "pull-risk-watermark-"));
  dirs.push(dataDir);
  const pulls = createInboxPulls({ run });
  const repos = [busy, quiet].map((repo, i) => ({ host: "github.com", repo, project_id: `prj_${i}` }));
  await pulls.list(repos);
  await new Promise((done) => setTimeout(done, 0));
  const read = await pulls.list(repos);
  expect(read.pulls.map((pull) => pull.number).sort((a, b) => a - b)).toEqual([7, 20]);
  const listed = new Map(read.pulls.map((pull) => [pull.key, pull]));
  const started: PullRiskAutoJob[] = [];
  const auto = createPullRiskAuto({
    dataDir,
    settings: () => ({ level: "high", make: "guide" }),
    listed: () => [...listed.values()],
    covered: () => new Set(pulls.othersCovered(read)),
    pullOf: (key) => listed.get(key) ?? null,
    stackOf: (key) => inboxPullStacks([...listed.values()]).find((stack) => stack.layers.some((layer) => layer.key === key)) ?? null,
    levelOf: () => "high",
    hasThread: async () => false,
    settled: () => true,
    start: async (job) => (started.push(job), { thread_id: `thr_${job.key}` }),
  });
  auto.resume();
  const judged = (pull: InboxPull, level: InboxPullRiskLevel = "high") => {
    listed.set(pull.key, pull);
    auto.judged(pull, level);
  };
  for (const pull of read.pulls) judged(pull);
  const later = (from: InboxPull, number: number): InboxPull => ({ ...from, key: from.key.replace(/#\d+$/, `#${number}`), number, url: from.url.replace(/\d+$/, String(number)), head: `branch-${number}` });
  const quietOne = read.pulls.find((pull) => pull.number === 20)!;
  const busyOne = read.pulls.find((pull) => pull.number === 7)!;
  judged(later(quietOne, 21));
  judged(later(busyOne, 8));
  await auto.idle();
  expect(started.map((job) => job.key)).toEqual([later(quietOne, 21).key]);
  expect((await auto.waiting()).high.sort()).toEqual([busyOne.key, later(busyOne, 8).key, quietOne.key].sort());
});

const githubWith = (answer: (search: string) => unknown): RefRunner => async (cli, args) => {
  if (cli === "gh" && args[0] === "auth") return { stdout: JSON.stringify({ hosts: { "github.com": [{ login: "dana", active: true, state: "success" }] } }), stderr: "", exitCode: 0 };
  if (cli !== "gh" || !args.includes("graphql")) return { stdout: "", stderr: "not signed in", exitCode: 1 };
  const searches = args.filter((a) => /^others\d+=/.test(a));
  if (searches.length === 0) return { stdout: JSON.stringify({ data: { viewer: { login: "dana" }, requested: { nodes: [] }, authored: { nodes: [] }, assigned: { nodes: [] }, merged: { nodes: [] } } }), stderr: "", exitCode: 0 };
  const data: Record<string, unknown> = { viewer: { login: "dana" } };
  for (const search of searches) data[search.split("=")[0]!] = answer(search);
  return { stdout: JSON.stringify({ data }), stderr: "", exitCode: 0 };
};

const mr = (path: string, iid: number) => ({
  iid: String(iid),
  title: `MR ${iid}`,
  webUrl: `https://gitlab.com/${path}/-/merge_requests/${iid}`,
  state: "opened",
  draft: false,
  updatedAt: "2026-11-19T10:00:00Z",
  sourceBranch: `mr-${iid}`,
  targetBranch: "main",
  diffHeadSha: String(iid).padStart(40, "b"),
  project: { fullPath: path, repository: { rootRef: "main" } },
  sourceProject: { fullPath: path },
  author: { username: "priya" },
  approvedBy: { nodes: [] },
  reviewers: { nodes: [] },
});

const gitlabWith = (answer: (path: string) => unknown): RefRunner => async (cli, args) => {
  if (cli === "glab" && args[0] === "auth") return { stdout: "gitlab.com\n  \u2713 Logged in to gitlab.com as dana (keyring)\n", stderr: "", exitCode: 0 };
  if (cli === "gh" && args[0] === "auth") return { stdout: "", stderr: "not logged in", exitCode: 1 };
  if (cli !== "glab" || !args.includes("graphql")) return { stdout: "", stderr: "unexpected", exitCode: 1 };
  const query = args.find((a) => a.startsWith("query=")) ?? "";
  const fields = [...query.matchAll(/(p\d+): project\(fullPath: "([^"]+)"\)/g)];
  if (fields.length === 0) return { stdout: JSON.stringify({ data: { currentUser: { username: "dana", requested: { nodes: [] }, authored: { nodes: [] }, assigned: { nodes: [] }, merged: { nodes: [] } } } }), stderr: "", exitCode: 0 };
  const data: Record<string, unknown> = { currentUser: { username: "dana" } };
  for (const [, alias, path] of fields) data[alias!] = answer(path!);
  return { stdout: JSON.stringify({ data }), stderr: "", exitCode: 0 };
};

const coveredBy = async (run: RefRunner, host: string, repos: string[]) => {
  const pulls = createInboxPulls({ run });
  const asked = repos.map((repo, i) => ({ host, repo, project_id: `prj_${i}` }));
  await pulls.list(asked);
  await new Promise((done) => setTimeout(done, 0));
  return [...pulls.othersCovered(await pulls.list(asked))].sort();
};

test("GitLab: a project whose MRs came back cut, or that answered nothing, is not covered; a whole one beside it is", async () => {
  const whole = "northwind/whole";
  const busyOne = "northwind/busy";
  const hidden = "northwind/hidden";
  const run = gitlabWith((path) => (path === busyOne ? { mergeRequests: { count: 150, nodes: [mr(path, 3)] } } : path === hidden ? null : { mergeRequests: { count: 1, nodes: [mr(path, 9)] } }));
  expect(await coveredBy(run, "gitlab.com", [whole, busyOne, hidden])).toEqual([`gitlab.com/${whole}`]);
});

test("GitHub: two repositories sharing one search that came back cut both stay uncovered", async () => {
  const run = githubWith(() => ({ issueCount: 150, nodes: [node("northwind/a", 1), node("northwind/b", 2)] }));
  expect(await coveredBy(run, "github.com", ["northwind/a", "northwind/b"])).toEqual([]);
});

test("a board read whose Others came back cut takes the repository's coverage away: an old PR's first ranking after the pick is turned on waits", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "pull-risk-watermark-"));
  dirs.push(dataDir);
  const repo = "github.com/northwind/web-app";
  const pr = (number: number): InboxPull => ({
    key: `${repo}#${number}`,
    platform: "github",
    host: "github.com",
    repo: "northwind/web-app",
    number,
    url: `https://${repo}/pull/${number}`,
    title: `PR ${number}`,
    author: "tomas",
    mine: false,
    author_member: true,
    requested: false,
    state: "open",
    base: "main",
    head: `b-${number}`,
    head_repo: "northwind/web-app",
    head_sha: String(number).padStart(40, "c"),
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
  const risk = createPullRisk({ dataDir, isOn: () => true, agents: () => [], pulls: { wholeDiff: async () => { throw new Error("no diff"); } } });
  risk.assess([pr(480), pr(500)], { covered: [repo], board: true });
  risk.assess([pr(480)], { covered: [], board: true });
  let pick: { level: "high"; make: "guide" } | null = null;
  const started: string[] = [];
  const listed = () => risk.listed();
  const auto = createPullRiskAuto({
    dataDir,
    settings: () => pick,
    listed,
    covered: () => risk.covered(),
    pullOf: (key) => listed().find((pull) => pull.key === key) ?? null,
    stackOf: (key) => inboxPullStacks([...listed()]).find((stack) => stack.layers.some((layer) => layer.key === key)) ?? null,
    levelOf: () => "high",
    hasThread: async () => false,
    settled: () => true,
    start: async (job) => (started.push(job.key), { thread_id: `thr_${job.key}` }),
  });
  pick = { level: "high", make: "guide" };
  auto.resume();
  risk.assess([pr(480), pr(500)], { covered: [], board: true });
  auto.judged(pr(500), "high");
  await auto.idle();
  expect(started).toEqual([]);
});

test("after a restart the list kept on disk covers nothing: PRs opened while the Inbox was off wait for the person once ranked; one opened after the first read starts", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "pull-risk-watermark-"));
  dirs.push(dataDir);
  const repo = "northwind/billing-svc";
  const asked = [{ host: "github.com", repo, project_id: "prj_0" }];
  let open = [7];
  let gate: Promise<void> | null = null;
  const answer = githubWith(() => ({ issueCount: open.length, nodes: open.map((number) => node(repo, number)) }));
  const run: RefRunner = async (cli, args) => {
    if (gate && args.includes("graphql")) await gate;
    return answer(cli, args);
  };
  const lists = join(dataDir, "inbox");
  const before = createInboxPulls({ run, dir: lists });
  await before.list(asked);
  await new Promise((done) => setTimeout(done, 0));
  expect((await before.list(asked)).pulls.map((pull) => pull.number)).toEqual([7]);

  // Off, two PRs open; the pick is set before the restart. The forge hangs at first: the kept list is served.
  open = [7, 8, 9];
  let letGo = () => {};
  gate = new Promise((done) => (letGo = done));
  const pulls = createInboxPulls({ run, dir: lists });
  const risk = createPullRisk({ dataDir, isOn: () => true, agents: () => [], pulls: { wholeDiff: async () => { throw new Error("no diff"); } } });
  const started: string[] = [];
  const auto = createPullRiskAuto({
    dataDir,
    settings: () => ({ level: "high", make: "guide" }),
    listed: () => risk.listed(),
    covered: () => risk.covered(),
    pullOf: (key) => risk.listed().find((pull) => pull.key === key) ?? null,
    stackOf: (key) => inboxPullStacks([...risk.listed()]).find((stack) => stack.layers.some((layer) => layer.key === key)) ?? null,
    levelOf: () => "high",
    hasThread: async () => false,
    settled: () => true,
    start: async (job) => (started.push(job.key), { thread_id: `thr_${job.key}` }),
  });
  // As the server after each list (inbox.ts): assess with what the read covered, then resume.
  const listed = async () => {
    const read = await pulls.list(asked);
    risk.assess(read.pulls, { covered: pulls.othersCovered(read) });
    auto.resume();
    return read;
  };
  const kept = await listed();
  expect(kept.pulls.map((pull) => pull.number)).toEqual([7]);
  expect(pulls.othersCovered(kept)).toEqual([]);

  letGo();
  let read = kept;
  for (let i = 0; i < 400 && (read.pulls.length < 3 || read.hosts.some((host) => host.others_pending)); i++) {
    await Bun.sleep(5);
    read = await listed();
  }
  expect(read.pulls.map((pull) => pull.number).sort((a, b) => a - b)).toEqual([7, 8, 9]);
  expect(pulls.othersCovered(read)).toEqual([`github.com/${repo}`]);
  for (const pull of read.pulls) auto.judged(pull, "high");
  await auto.idle();
  expect(started).toEqual([]);
  expect((await auto.waiting()).high.sort()).toEqual(read.pulls.map((pull) => pull.key).sort());

  const later: InboxPull = { ...read.pulls[0]!, key: `github.com/${repo}#10`, number: 10, url: `https://github.com/${repo}/pull/10`, head: "branch-10", head_sha: "a".repeat(38) + "10" };
  risk.assess([...read.pulls, later], { covered: pulls.othersCovered(read) });
  auto.judged(later, "high");
  await auto.idle();
  expect(started).toEqual([later.key]);
});
