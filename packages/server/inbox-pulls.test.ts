/**
 * Pull requests in the Inbox (approval "inbox-code-review-direction", items 4
 * and 5), through a running Inbox's real doors with a scripted gh / glab
 * (`refRunner`): no real CLI or forge.
 *
 * What regresses:
 *  - anything run (gh, glab, git) while Code review is off, or the routes
 *    answering then;
 *  - a host asked that no CLI here is signed in to, or a query without
 *    `--hostname`;
 *  - PRs of repositories that are not Inbox projects in the list;
 *  - a second forge read inside the fresh window, or none after a refresh;
 *    a rate limit not holding the host, or the last answer lost on a failure;
 *  - an Others search run unscoped, past GitHub's length limit or past its
 *    few searches (the most active repositories first); Others failing or
 *    timing out taking the person's own lists with it, or read more often
 *    than every 5 min while its view is closed; a GraphQL error read as a
 *    whole answer; Others' PRs marked as the person's or asked of them; an
 *    assigned PR losing its mark; the GraphQL budget's hold blocking diffs;
 *  - a PR not tied to the thread the person handed it to, or to its agent's
 *    own thread through its URL; one tied by anything else (a branch, a
 *    Board card, another project's thread); a Board card shown while the
 *    Board is off;
 *  - a layer review opening another diff than the layer's own, or the whole
 *    stack not running from the stack's base to that layer's head; a diff
 *    asked for a PR the list never named reaching the CLI.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_REPO_TTL_MS, inboxId, PULL_DETAILS_START, PULL_THREAD_STEP, type InboxPullHidden, type InboxPullRiskAnswer, type InboxPullRiskModels, type InboxPullsAnswer, type InboxReviewsAnswer } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import { INBOX_PULLS_GOOD_RECENT_MS } from "./inbox-pulls-health";
import { startInboxServer, type InboxServer } from "./inbox";
import {
  compareBranch,
  createInboxPulls as createReader,
  type InboxPulls,
  GITHUB_SEARCH_MAX_CHARS,
  githubPullSearches,
  GITHUB_PULLS_QUERY,
  INBOX_PULL_DESCRIPTION_MAX_CHARS,
  byActivity,
  githubOthersSearches,
  GITLAB_PROJECTS_PER_QUERY,
  gitlabOthersQueries,
  INBOX_PULL_DIFF_MAX_BYTES,
  INBOX_PULL_DIFF_FRESH_MS,
  INBOX_PULLS_FRESH_MS,
  INBOX_PULLS_OTHERS_CALLS_MAX,
  INBOX_PULLS_OTHERS_DEADLINE_MS,
  INBOX_PULLS_OTHERS_GROUPS_MAX,
  INBOX_PULLS_OTHERS_FRESH_MS,
  INBOX_PULLS_RATE_FLOOR,
  linkInboxPulls,
  threadAgent,
  parseGithubPulls,
  parseGitlabPulls,
  previewOf,
  safeBranch,
} from "./inbox-pulls";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import type { RefRunner } from "./ref-cards";
import type { PRRuntime } from "@plannotator/shared/pr-provider";
import type { PullAvatarOptions } from "./inbox-pull-avatars";
import type { PullRiskOptions, RiskRun } from "./inbox-pull-risk";

/**
 * The reader, its lists waiting for a due read: these tests are of what the forge answers now (a list with an answer
 * to show otherwise serves it at once and its read lands later: inbox-pulls-reads.test.ts). The Inbox's own routes
 * below use the real one.
 */
function createInboxPulls(...args: Parameters<typeof createReader>) {
  const pulls = createReader(...args);
  const list = pulls.list.bind(pulls);
  pulls.list = (repos, options) => list(repos, { ...options, wait: true });
  return pulls;
}

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

const ghPull = (number: number, fields: Record<string, unknown> = {}) => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/northwind/billing-svc/pull/${number}`,
  state: "OPEN",
  isDraft: false,
  updatedAt: "2026-11-03T10:00:00Z",
  mergedAt: null,
  baseRefName: "main",
  headRefName: `branch-${number}`,
  headRefOid: String(number).padStart(40, "a"),
  additions: 10,
  deletions: 2,
  changedFiles: 3,
  reviewDecision: "REVIEW_REQUIRED",
  repository: { nameWithOwner: "northwind/billing-svc" },
  headRepository: { nameWithOwner: "northwind/billing-svc" },
  author: { login: "dana" },
  reviewRequests: { nodes: [] },
  latestReviews: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
  ...fields,
});

const GH_ANSWER = {
  data: {
    viewer: { login: "dana" },
    requested: { nodes: [ghPull(880, { author: { login: "tomas" }, headRefName: "rtl" })] },
    authored: {
      nodes: [
        ghPull(412, { headRefName: "retry/schedule" }),
        ghPull(413, { headRefName: "retry/backoff", baseRefName: "retry/schedule" }),
        // Another repository the person has no Inbox project for: never listed.
        ghPull(9, { repository: { nameWithOwner: "elsewhere/thing" }, url: "https://github.com/elsewhere/thing/pull/9" }),
      ],
    },
    merged: { nodes: [] },
  },
};

/**
 * `gh api --jq` as a person's shell may have it: the program picks what it names, and under CLICOLOR_FORCE an object
 * answer comes out coloured (real gh 2.99, whatever NO_COLOR says) while a string comes out raw.
 */
function ghJq(args: string[], pull: { sha: string; body: string | null }): { stdout: string; stderr: string; exitCode: number } {
  const program = args[args.indexOf("--jq") + 1] ?? "";
  // The head alone (readHeadNow: the whole diff a risk judgment reads): a string answer, printed raw.
  if (program === ".head.sha") return { stdout: `${pull.sha}\n`, stderr: "", exitCode: 0 };
  const picked = { ...(/\bsha: \.head\.sha\b/.test(program) ? { sha: pull.sha } : {}), ...(/\bbody: \.body\b/.test(program) ? { body: pull.body } : {}) };
  const json = JSON.stringify(picked);
  return { stdout: `${/\| *tojson *$/.test(program) ? json : `\u001b[1;38m${json}\u001b[m`}\n`, stderr: "", exitCode: 0 };
}

/** A call of the Others read (its own query), apart from the person's own lists. */
const othersCall = (args: readonly string[]) => args.some((a) => a.startsWith("query=query InboxPullsOthers"));

/** The background reads finish (the fakes answer at once): what the next list sees. */
const settle = () => new Promise((done) => setTimeout(done, 0));
/** One list, its background Others read let finish, then the next list: what the window gets on its next read. */
async function listSettled(pulls: InboxPulls, repos: Parameters<InboxPulls["list"]>[0], options?: Parameters<InboxPulls["list"]>[1]) {
  await pulls.list(repos, options);
  await settle();
  return pulls.list(repos, options);
}

interface Forge {
  run: RefRunner;
  calls: { cli: string; args: string[] }[];
  /** The person's own list reads. */
  graphql: () => { cli: string; args: string[] }[];
  /** The Others reads. */
  others: () => { cli: string; args: string[] }[];
  fail: string | null;
  /** What an Others read answers (default: nothing open); `othersFail` fails it (stderr). */
  othersAnswer: unknown;
  othersFail: string | null;
  /** How long a GitHub Others read takes, in ms (default: at once). */
  othersDelayMs?: number;
  /** The head commit `gh api … pulls/N --jq …` answers (default: the list's `headRefOid`); a list: one per read. */
  heads: string[] | null;
  /** The description that read answers, by PR number. */
  bodies: Record<string, string | null>;
  /** The commits GitHub says the PR has; null, that read fails. */
  prCommits?: string[] | null;
  /** A REST call's own answer (close and reopen read the PR, then write it); null: the default answers. */
  rest?: (cli: string, args: string[]) => { stdout: string; stderr: string; exitCode: number } | null;
  /** The commits and the version heads GitLab says the MR has. */
  mrCommits?: string[];
  mrVersions?: string[];
}

/** gh signed in to github.com only; glab signed in nowhere. */
function forge(answer: unknown = GH_ANSWER): Forge {
  const f: Forge = {
    calls: [],
    fail: null,
    othersAnswer: { data: { viewer: { login: "dana" }, others0: { issueCount: 0, nodes: [] } } },
    othersFail: null,
    heads: null,
    bodies: {},
    graphql: () => f.calls.filter((c) => c.args.includes("graphql") && !othersCall(c.args)),
    others: () => f.calls.filter((c) => othersCall(c.args)),
    run: async (cli, args) => {
      f.calls.push({ cli, args });
      const rest = f.rest?.(cli, args);
      if (rest) return rest;
      if (cli === "gh" && args.some((a) => a.includes("/commits?"))) return f.prCommits ? { stdout: `${f.prCommits.join("\n")}\n`, stderr: "", exitCode: 0 } : { stdout: "", stderr: "HTTP 502", exitCode: 1 };
      if (cli === "gh" && args.includes("--jq")) {
        const number = String(args[3]!.split("/").at(-1));
        return ghJq(args, { sha: f.heads ? f.heads.shift() ?? "" : number.padStart(40, "a"), body: f.bodies[number] ?? null });
      }
      if (cli === "gh" && args[0] === "auth") return { stdout: JSON.stringify({ hosts: { "github.com": [{ login: "dana", active: true, state: "success" }] } }), stderr: "", exitCode: 0 };
      if (cli === "glab" && args[0] === "auth") return { stdout: "", stderr: "No hosts logged in", exitCode: 1 };
      if (cli === "gh" && othersCall(args)) {
        if (f.othersDelayMs) await Bun.sleep(f.othersDelayMs);
        if (f.othersFail) return { stdout: "", stderr: f.othersFail, exitCode: 1 };
        return { stdout: JSON.stringify(f.othersAnswer), stderr: "", exitCode: 0 };
      }
      if (cli === "gh" && args.includes("graphql")) {
        if (f.fail) return { stdout: "", stderr: f.fail, exitCode: 1 };
        return { stdout: JSON.stringify(answer), stderr: "", exitCode: 0 };
      }
      if (cli === "gh" && args[0] === "api") return { stdout: `diff of ${args[3]}\n`, stderr: "", exitCode: 0 };
      return { stdout: "", stderr: "unexpected", exitCode: 1 };
    },
  };
  return f;
}

/** The `gh` / `glab` a posted review runs through: each call kept (its stdin parsed), answered by `answer`. */
interface PostForge {
  runtime: PRRuntime;
  calls: { cmd: string; args: string[]; input?: unknown }[];
  answer: (cmd: string, args: string[], input?: unknown) => { stdout: string; stderr: string; exitCode: number };
}

function postForge(): PostForge {
  const f: PostForge = {
    calls: [],
    answer: () => ({ stdout: "{}", stderr: "", exitCode: 0 }),
    runtime: {
      runCommand: async (cmd, args) => {
        f.calls.push({ cmd, args });
        return f.answer(cmd, args);
      },
      runCommandWithInput: async (cmd, args, input) => {
        const parsed = JSON.parse(input) as unknown;
        f.calls.push({ cmd, args, input: parsed });
        return f.answer(cmd, args, parsed);
      },
    },
  };
  return f;
}

async function world(options: { codeReview?: boolean; answer?: unknown; tailscale?: TailscaleRunner; board?: boolean; gitlab?: boolean; avatars?: Partial<PullAvatarOptions>; pullRisk?: Pick<PullRiskOptions, "run" | "agents" | "listModels">; repoDelayMs?: number; config?: Record<string, unknown> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-pulls-")));
  roots.push(root);
  const project = join(root, "billing-svc");
  mkdirSync(project, { recursive: true });
  Bun.spawnSync(["git", "init", "-q"], { cwd: project, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  if (options.config) writeFileSync(join(dataDir, "config.json"), JSON.stringify(options.config));
  const f = options.gitlab ? gitlabForge() : forge(options.answer);
  const post = postForge();
  // The project's origin as git reads it; `setRepo` changes it (read again at the project's next message).
  let repo: { display: string; host: string } | null = options.gitlab ? { display: "northwind/data/ledger", host: "gitlab.com" } : { display: "northwind/billing-svc", host: "github.com" };
  const setRepo = (next: typeof repo) => {
    repo = next;
  };
  const server = await startInboxServer({
    dataDir,
    phones: false,
    prRuntime: post.runtime,
    ...(options.codeReview === undefined ? {} : { codeReview: options.codeReview }),
    ...(options.tailscale ? { tailscale: options.tailscale } : {}),
    ...(options.board === undefined ? {} : { board: options.board }),
    ...(options.avatars ? { pullAvatars: options.avatars } : {}),
    ...(options.pullRisk ? { pullRisk: options.pullRisk } : {}),
    refRunner: f.run,
    readProjectRepo: async () => {
      if (options.repoDelayMs) await Bun.sleep(options.repoDelayMs);
      return repo;
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const client = new Client({ name: "inbox-pulls-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  clients.push(client);
  const send = async (body: string, thread: string, extra: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name: "send_message", arguments: { project_path: project, body, thread, agent_session: `ses_${thread}`, agent_name: "Claude Code", agent_host: "claude-code", ...extra } })) as { structuredContent: { thread_id: string } };
    return result.structuredContent.thread_id;
  };
  const pulls = async (query = "") => fetch(`${base}/api/inbox/pulls${query}`);
  const setCodeReview = (on: boolean) =>
    fetch(`${base}/api/inbox/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code_review: { on } }) });
  const own = (keys: string[], threadId: string, extra: Record<string, unknown> = {}) =>
    fetch(`${base}/api/inbox/pulls/owner`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys, thread_id: threadId, ...extra }) });
  const check = (keys: string[], projectId: string) =>
    fetch(`${base}/api/inbox/pulls/owner`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys, project_id: projectId, validate_only: true }) });
  const review = (fields: Record<string, unknown>) =>
    fetch(`${base}/api/inbox/pulls/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields) });
  return { root, project, dataDir, base, server, forge: f, post, send, pulls, own, check, review, setCodeReview, setRepo };
}

const GL_MR = (iid: number, fields: Record<string, unknown> = {}) => ({
  iid: String(iid),
  title: `MR ${iid}`,
  webUrl: `https://gitlab.com/northwind/data/ledger/-/merge_requests/${iid}`,
  state: "opened",
  draft: false,
  updatedAt: "2026-11-03T10:00:00Z",
  mergedAt: null,
  sourceBranch: `b${iid}`,
  targetBranch: "main",
  diffHeadSha: String(iid).padStart(40, "b"),
  approved: false,
  detailedMergeStatus: "NOT_APPROVED",
  diffStatsSummary: { additions: 3, deletions: 1, fileCount: 2 },
  headPipeline: { status: "SUCCESS" },
  project: { fullPath: "northwind/data/ledger" },
  sourceProject: { fullPath: "northwind/data/ledger" },
  author: { username: "jun" },
  approvedBy: { nodes: [] },
  reviewers: { nodes: [{ username: "dana" }] },
  ...fields,
});

/** glab signed in to gitlab.com only; gh signed in nowhere. One MR, !61, by jun, asking dana for a review. */
function gitlabForge(mr = GL_MR(61)): Forge {
  const f: Forge = {
    calls: [],
    fail: null,
    othersAnswer: { data: { currentUser: { username: "dana" }, p0: { mergeRequests: { count: 1, nodes: [mr] } } } },
    othersFail: null,
    heads: null,
    bodies: {},
    graphql: () => f.calls.filter((c) => c.args.includes("graphql") && !othersCall(c.args)),
    others: () => f.calls.filter((c) => othersCall(c.args)),
    run: async (cli, args) => {
      f.calls.push({ cli, args });
      const rest = f.rest?.(cli, args);
      if (rest) return rest;
      if (cli === "glab" && args[0] === "auth") return { stdout: "gitlab.com\n  ✓ Logged in to gitlab.com as dana (keyring)\n", stderr: "", exitCode: 0 };
      if (cli === "gh" && args[0] === "auth") return { stdout: "", stderr: "not logged in", exitCode: 1 };
      if (cli === "glab" && othersCall(args)) {
        if (f.othersFail) return { stdout: "", stderr: f.othersFail, exitCode: 1 };
        return { stdout: JSON.stringify(f.othersAnswer), stderr: "", exitCode: 0 };
      }
      if (cli === "glab" && args.includes("graphql")) {
        return { stdout: JSON.stringify({ data: { currentUser: { username: "dana", requested: { nodes: [mr] }, authored: { nodes: [] }, merged: { nodes: [] } } } }), stderr: "", exitCode: 0 };
      }
      if (cli === "glab" && args[3]?.endsWith("/commits?per_page=100")) return { stdout: JSON.stringify((f.mrCommits ?? []).map((id) => ({ id }))), stderr: "", exitCode: 0 };
      if (cli === "glab" && args[3]?.endsWith("/versions?per_page=100")) return { stdout: JSON.stringify((f.mrVersions ?? []).map((head_commit_sha, id) => ({ id, head_commit_sha }))), stderr: "", exitCode: 0 };
      return { stdout: "", stderr: "unexpected", exitCode: 1 };
    },
  };
  return f;
}

describe("a second list read while the first waits on git", () => {
  test("gets the same PRs, not an empty list", async () => {
    const w = await world({ codeReview: true, repoDelayMs: 300 });
    await w.send("Opened https://github.com/northwind/billing-svc/pull/412", "retries");
    const answers = await Promise.all([w.pulls(), Bun.sleep(50).then(() => w.pulls())]);
    for (const answer of answers) {
      const body = (await answer.json()) as InboxPullsAnswer;
      expect(body.pulls.length).toBeGreaterThan(0);
    }
  });
});

describe("risk ranking", () => {
  const riskWorld = async (run: PullRiskOptions["run"]) =>
    world({ codeReview: true, pullRisk: { run, agents: () => [{ id: "pi-sdk", label: "Pi" }], listModels: async () => [{ id: "a/claude-sonnet-5", label: "Sonnet 5" }, { id: "a/opus", label: "Opus" }] } });
  const save = (base: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/pulls/risk`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const settings = { rules: "Anything in billing.", provider: "pi-sdk", model: "a/claude-sonnet-5" };

  test("the Reviews page's read starts judgments too", async () => {
    const runs: RiskRun[] = [];
    const w = await riskWorld(async (run) => {
      runs.push(run);
      return { text: '{"risk":"high","why":"It changes the retry schedule."}' };
    });
    await w.send("Opened https://github.com/northwind/billing-svc/pull/412", "retries");
    expect((await save(w.base, settings)).status).toBe(200);
    expect((await fetch(`${w.base}/api/inbox/reviews?refresh=1`)).status).toBe(200);
    await Bun.sleep(100);
    expect(runs.length).toBeGreaterThan(0);
  });

  test("the list read starts judgments only once rules exist, and the window reads them back for the current heads", async () => {
    const runs: RiskRun[] = [];
    const w = await riskWorld(async (run) => {
      runs.push(run);
      return { text: '{"risk":"high","why":"It changes the retry schedule."}' };
    });
    await w.send("Opened https://github.com/northwind/billing-svc/pull/412", "retries");
    await w.pulls();
    const before = (await (await fetch(`${w.base}/api/inbox/pulls/risk`)).json()) as InboxPullRiskAnswer;
    expect(before).toMatchObject({ rules: "", provider: null, judgments: {}, pending: 0 });
    expect(runs).toEqual([]);

    expect((await save(w.base, settings)).status).toBe(200);
    // Saving alone starts nothing: the window reads the list next.
    expect(runs).toEqual([]);
    await w.pulls();
    const started = Date.now();
    let answer: InboxPullRiskAnswer;
    do {
      answer = (await (await fetch(`${w.base}/api/inbox/pulls/risk`)).json()) as InboxPullRiskAnswer;
    } while (answer.pending > 0 && Date.now() - started < 5_000);
    expect(answer.rules).toBe("Anything in billing.");
    expect(answer.judgments["github.com/northwind/billing-svc#412"]).toEqual({ level: "high", why: "It changes the retry schedule.", head: "412".padStart(40, "a") });
    expect(runs.length).toBe(3);
  });

  const member = { author: { login: "tomas" }, authorAssociation: "MEMBER" };
  const key = (n: number) => `github.com/northwind/billing-svc#${n}`;
  const memberWorld = async (others: number[], othersDelayMs = 0, issueCount = others.length) => {
    const w = await world({
      codeReview: true,
      answer: { data: { ...GH_ANSWER.data, requested: { nodes: [ghPull(601, member), ghPull(602, member)] }, authored: { nodes: [] } } },
      config: { inboxPullRisk: { ...settings, auto: { level: "high", make: "guide" } } },
      pullRisk: { run: async () => (await Bun.sleep(200), { text: '{"risk":"high","why":"It changes the retry schedule."}' }), agents: () => [{ id: "pi-sdk", label: "Pi" }], listModels: async () => [] },
    });
    w.forge.othersAnswer = { data: { viewer: { login: "dana" }, others0: { issueCount, nodes: others.map((n) => ghPull(n, member)) } } };
    w.forge.othersDelayMs = othersDelayMs;
    await w.send("Looking at the retries.", "retries");
    return w;
  };
  const settledRisk = async (base: string) => {
    const started = Date.now();
    let answer: InboxPullRiskAnswer;
    do {
      answer = (await (await fetch(`${base}/api/inbox/pulls/risk`)).json()) as InboxPullRiskAnswer;
    } while (answer.pending > 0 && Date.now() - started < 5_000);
    expect(answer.pending).toBe(0);
    return answer;
  };

  test("the Pull requests page's read while ranking runs: the answer in which nothing is left ranking still has every judgment and what waits", async () => {
    const w = await memberWorld([601, 602]);
    expect((await fetch(`${w.base}/api/inbox/reviews`)).status).toBe(200);
    expect((await w.pulls("?everywhere=1&machines=1")).status).toBe(200);
    const answer = await settledRisk(w.base);
    expect(Object.keys(answer.judgments).sort()).toEqual([key(601), key(602)]);
    expect([...(answer.auto_waiting ?? [])].sort()).toEqual([key(601), key(602)]);
    expect((await save(w.base, { make_now: true })).status).toBe(200);
    expect((await settledRisk(w.base)).auto_runs).toEqual({});
  });

  test("a PR the Pull requests page's read no longer finds open (closed elsewhere) leaves the judgments and what waits", async () => {
    const w = await memberWorld([601], 300);
    expect((await fetch(`${w.base}/api/inbox/reviews`)).status).toBe(200);
    expect([...((await settledRisk(w.base)).auto_waiting ?? [])].sort()).toEqual([key(601), key(602)]);
    await Bun.sleep(400);
    expect((await w.pulls("?everywhere=1&machines=1")).status).toBe(200);
    const answer = await settledRisk(w.base);
    expect(Object.keys(answer.judgments)).toEqual([key(601)]);
    expect(answer.auto_waiting).toEqual([key(601)]);
  });

  test("a repository whose Others came back cut: a PR the Pull requests page's read no longer has stops waiting there too", async () => {
    const w = await memberWorld([601], 300, 150);
    expect((await fetch(`${w.base}/api/inbox/reviews`)).status).toBe(200);
    expect([...((await settledRisk(w.base)).auto_waiting ?? [])].sort()).toEqual([key(601), key(602)]);
    await Bun.sleep(400);
    expect((await w.pulls("?everywhere=1&machines=1")).status).toBe(200);
    expect((await settledRisk(w.base)).auto_waiting).toEqual([key(601)]);
  });

  test("Make them now while starting agents is off: refused with launch_off, and no PR is marked", async () => {
    const w = await riskWorld(async () => ({ text: '{"risk":"high","why":"It changes the retry schedule."}' }));
    expect((await fetch(`${w.base}/api/inbox/launch/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) })).status).toBe(200);
    expect((await save(w.base, { ...settings, auto: { level: "high", make: "guide" } })).status).toBe(200);
    const refused = await save(w.base, { make_now: true });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("launch_off");
    expect(((await (await fetch(`${w.base}/api/inbox/pulls/risk`)).json()) as InboxPullRiskAnswer).auto_runs).toEqual({});
  });

  test("Code review off: refused before anything runs", async () => {
    const runs: RiskRun[] = [];
    const w = await world({ pullRisk: { run: async (run) => (runs.push(run), null), agents: () => [{ id: "pi-sdk", label: "Pi" }] } });
    expect((await fetch(`${w.base}/api/inbox/pulls/risk`)).status).toBe(409);
    expect((await save(w.base, settings)).status).toBe(409);
    expect((await fetch(`${w.base}/api/inbox/pulls/risk/models?provider=pi-sdk`)).status).toBe(409);
    expect(runs).toEqual([]);
  });

  test("another site can't change the rules or read them", async () => {
    const w = await riskWorld(async () => null);
    expect((await save(w.base, settings, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await fetch(`${w.base}/api/inbox/pulls/risk`, { headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect(((await (await fetch(`${w.base}/api/inbox/pulls/risk`)).json()) as InboxPullRiskAnswer).rules).toBe("");
  });

  test("the models of an installed agent; any other agent is refused", async () => {
    const w = await riskWorld(async () => null);
    const list = (await (await fetch(`${w.base}/api/inbox/pulls/risk/models?provider=pi-sdk`)).json()) as InboxPullRiskModels;
    // Pi starts on the person's own default, as the guided review does.
    expect(list.default_model).toBeNull();
    expect(list.models.map((m) => m.id)).toEqual(["a/claude-sonnet-5", "a/opus"]);
    expect((await fetch(`${w.base}/api/inbox/pulls/risk/models?provider=codex-sdk`)).status).toBe(422);
    expect((await fetch(`${w.base}/api/inbox/pulls/risk`, { method: "DELETE" })).status).toBe(405);
  });
});

describe("off", () => {
  test("Code review off (unset): the routes refuse and nothing runs: no gh, no glab", async () => {
    const w = await world();
    // A message carrying a PR link, so linking would have work to do.
    await w.send("Opened https://github.com/northwind/billing-svc/pull/412", "retries");
    const before = w.forge.calls.length;
    const list = await w.pulls();
    expect(list.status).toBe(409);
    expect(((await list.json()) as { code: string }).code).toBe("code_review_off");
    const diff = await fetch(`${w.base}/api/inbox/pulls/diff?key=${encodeURIComponent("github.com/northwind/billing-svc#412")}&scope=layer`);
    expect(diff.status).toBe(409);
    const thread = await w.send("Working.", "other");
    expect((await w.own(["github.com/northwind/billing-svc#412"], thread)).status).toBe(409);
    expect(w.forge.calls.length).toBe(before);
    expect(w.forge.calls.filter((c) => c.args.includes("graphql") || c.args[0] === "api")).toEqual([]);
  });

  test("turned off in Settings after a read: the next ask is refused and runs nothing", async () => {
    const w = await world();
    await w.send("Opened https://github.com/northwind/billing-svc/pull/412", "retries");
    expect((await w.setCodeReview(true)).status).toBe(200);
    expect((await w.pulls()).status).toBe(200);
    expect(w.forge.graphql()).toHaveLength(1);
    const asked = w.forge.calls.length;
    expect((await w.setCodeReview(false)).status).toBe(200);
    expect((await w.pulls("?refresh=1")).status).toBe(409);
    expect(w.forge.calls.length).toBe(asked);
  });
});

describe("merge (the Pull requests page)", () => {
  const KEY = "github.com/northwind/billing-svc#412";
  const SHA = "412".padStart(40, "a");
  const merge = (base: string, fields: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/pulls/merge`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(fields) });
  const puts = (w: { forge: Forge }) => w.forge.calls.filter((c) => c.args.includes("PUT"));

  test("Code review off: refused before anything runs", async () => {
    const w = await world();
    const before = w.forge.calls.length;
    const res = await merge(w.base, { key: KEY, head_sha: SHA, confirmed: true });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("code_review_off");
    expect(w.forge.calls.length).toBe(before);
  });

  test("never merges without the second click, from another site, or for a PR the list does not name", async () => {
    const w = await world({ codeReview: true });
    await w.send("Working.", "retries");
    expect((await w.pulls()).status).toBe(200);
    const unconfirmed = await merge(w.base, { key: KEY, head_sha: SHA });
    expect(unconfirmed.status).toBe(409);
    expect(((await unconfirmed.json()) as { code: string }).code).toBe("merge_unconfirmed");
    expect((await merge(w.base, { key: KEY, head_sha: SHA, confirmed: true }, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await merge(w.base, { key: KEY, head_sha: "nope", confirmed: true })).status).toBe(422);
    expect((await merge(w.base, { key: "github.com/northwind/billing-svc#999", head_sha: SHA, confirmed: true })).status).toBe(404);
    expect(puts(w)).toEqual([]);
  });

  test("the forge is asked again first: an answer that doesn't say it can merge merges nothing", async () => {
    const w = await world({ codeReview: true });
    await w.send("Working.", "retries");
    expect((await w.pulls()).status).toBe(200);
    // This fake answers the merge check with a patch, not GitHub's PR: no verdict, so no merge.
    const res = await merge(w.base, { key: KEY, head_sha: SHA, confirmed: true });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("pull_merge_unknown");
    expect(w.forge.calls.some((c) => c.args.includes("repos/northwind/billing-svc/pulls/412"))).toBe(true);
    expect(puts(w)).toEqual([]);
  });
});

describe("hide (Reviews' and the board's Hide; inbox-pull-hidden.ts)", () => {
  const KEY = "github.com/northwind/billing-svc#412";
  const call = (base: string, fields: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/pulls/hidden`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(fields) });
  const reviews = async (base: string) => (await (await fetch(`${base}/api/inbox/reviews`)).json()) as InboxReviewsAnswer;
  const listed = async (w: { pulls: (query?: string) => Promise<Response> }, query = "") => (await (await w.pulls(query)).json()) as InboxPullsAnswer;
  /**
   * GitHub's answer with the board's half too (`every…`, asked in the same call as the scoped searches): the board lists
   * what the scoped read lists. Mutable, so a test can change what the forge says next.
   */
  const everywhere = () => {
    const answer = structuredClone(GH_ANSWER) as { data: Record<string, unknown> };
    answer.data.everyRequested = structuredClone(answer.data.requested);
    answer.data.everyAuthored = structuredClone(answer.data.authored);
    answer.data.everyAssigned = { issueCount: 0, nodes: [] };
    answer.data.everyMerged = { nodes: [] };
    return answer;
  };
  const SEARCHES = ["requested", "authored", "assigned", "merged", "everyRequested", "everyAuthored", "everyAssigned", "everyMerged"];
  const threadRows = async (base: string) => ((await (await fetch(`${base}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string; hide_pulls?: string[] }[] }[] }).sections.flatMap((section) => section.threads);

  test("Code review off: refused before anything runs", async () => {
    const w = await world();
    const before = w.forge.calls.length;
    const res = await call(w.base, { show: [KEY] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("code_review_off");
    expect(w.forge.calls.length).toBe(before);
  });

  test("a hidden PR leaves the list, the board and Reviews' rows, runs nothing on the forge, and Show again brings it back", async () => {
    const w = await world({ codeReview: true, answer: everywhere() });
    await w.send("Working.", "retries");
    const pr = (await listed(w)).pulls.find((p) => p.key === KEY)!;
    expect(pr).toBeDefined();
    // The board lists it before the hide, so its leaving the board below proves the hide.
    expect((await listed(w, "?everywhere=1")).pulls.some((p) => p.key === KEY)).toBe(true);
    expect((await reviews(w.base)).rows.some((row) => row.pull_keys.includes(KEY))).toBe(true);
    const before = w.forge.calls.length;
    const hid = await call(w.base, { hide: [{ key: KEY, title: pr.title, url: pr.url }] });
    expect(hid.status).toBe(200);
    expect(((await hid.json()) as { hidden: InboxPullHidden[] }).hidden.map((h) => [h.key, h.title, h.url])).toEqual([[KEY, pr.title, pr.url]]);
    // Nothing goes to the forge about it: no close, no comment, no read of the PR (a background Others read may run).
    expect(w.forge.calls.slice(before).filter((c) => c.args.some((arg) => /PATCH|POST|pulls\/412|issues\/412/.test(arg)))).toEqual([]);
    const after = await listed(w);
    expect(after.pulls.some((p) => p.key === KEY)).toBe(false);
    expect(after.hidden?.map((h) => h.key)).toEqual([KEY]);
    expect((await listed(w, "?everywhere=1")).pulls.some((p) => p.key === KEY)).toBe(false);
    const rows = await reviews(w.base);
    expect(rows.rows.some((row) => row.pull_keys.includes(KEY) || row.stacks.some((s) => s.layers.some((l) => l.key === KEY)))).toBe(false);
    expect(rows.hidden?.map((h) => h.key)).toEqual([KEY]);
    expect((await call(w.base, { show: [KEY] })).status).toBe(200);
    expect((await listed(w)).pulls.some((p) => p.key === KEY)).toBe(true);
    expect((await reviews(w.base)).rows.some((row) => row.pull_keys.includes(KEY))).toBe(true);
  });

  test("a read that no longer lists a hidden PR forgets nothing; a read that sees it merged does", async () => {
    const answer = everywhere();
    const w = await world({ codeReview: true, answer });
    await w.send("Working.", "retries");
    const board = await listed(w, "?everywhere=1");
    const pr = board.pulls.find((p) => p.key === KEY)!;
    expect(pr).toBeDefined();
    expect((await call(w.base, { hide: [{ key: KEY, title: pr.title, url: pr.url }] })).status).toBe(200);
    // Each re-read below is past the list's fresh window, so the forge is really asked again.
    let now = Date.now();
    const later = () => {
      now += INBOX_PULLS_FRESH_MS + 1_000;
      setSystemTime(new Date(now));
    };
    try {
      // Every search now lists nothing (cut short, another account, a repository no longer a project): still hidden.
      for (const name of SEARCHES) answer.data[name] = { issueCount: 0, nodes: [] };
      later();
      const asked = w.forge.graphql().length;
      const empty = await listed(w, "?everywhere=1&refresh=1");
      expect(w.forge.graphql().length).toBeGreaterThan(asked);
      expect(empty.pulls.some((p) => p.key === KEY)).toBe(false);
      expect(empty.hidden?.map((h) => h.key)).toEqual([KEY]);
      expect((await listed(w, "?everywhere=1&machines=1")).hidden?.map((h) => h.key)).toEqual([KEY]);
      expect((await reviews(w.base)).hidden?.map((h) => h.key)).toEqual([KEY]);
      // Seen merged: its record goes.
      answer.data.merged = { nodes: [ghPull(412, { state: "MERGED", headRefName: "retry/schedule", mergedAt: "2026-11-04T10:00:00Z" })] };
      answer.data.everyMerged = structuredClone(answer.data.merged);
      later();
      const before = w.forge.graphql().length;
      await listed(w, "?refresh=1");
      expect(w.forge.graphql().length).toBeGreaterThan(before);
      // The last answer is served while the read runs; once it lands, the next list sees the PR merged.
      let merged = await listed(w);
      for (let i = 0; i < 100 && merged.hosts.some((h) => h.others_pending); i++) {
        await new Promise((done) => setTimeout(done, 10));
        merged = await listed(w);
      }
      expect(merged.hidden ?? []).toEqual([]);
    } finally {
      setSystemTime();
    }
  });

  test("the Inbox list: a thread whose PRs are all hidden leaves it (and its counts); Show again brings it back", async () => {
    const w = await world({ codeReview: true, answer: everywhere() });
    const handed = await w.send("Ready for review.", "handed");
    await w.pulls();
    expect((await w.own([KEY], handed)).status).toBe(200);
    const before = (await threadRows(w.base)).find((row) => row.thread_id === handed)!;
    expect(before.hide_pulls).toContain(KEY);
    const res = await call(w.base, { threads: [handed] });
    expect(res.status).toBe(200);
    const hid = ((await res.json()) as { hid: string[]; hidden: InboxPullHidden[] });
    expect(hid.hid).toContain(KEY);
    // The hidden record keeps its thread: Reviews' Hidden opens it.
    expect(hid.hidden.find((h) => h.key === KEY)?.thread_id).toBe(handed);
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(false);
    // Nothing was written to the thread: it is still there to open.
    expect((await fetch(`${w.base}/api/inbox/threads/${handed}`)).status).toBe(200);
    expect((await call(w.base, { show: hid.hid })).status).toBe(200);
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(true);
  });

  /** A thread handed #412, then hidden from the Inbox list by its row's Hide. */
  type Agent = { session: string; state: string; waiting: number };
  const agentsNow = async (base: string) => ((await (await fetch(`${base}/api/inbox/threads`)).json()) as { agents: { agents: Agent[] }[] }).agents.flatMap((group) => group.agents);
  /** `switchable`: Code review on through Settings (config.json), not fixed by the server's options, so it can be turned off. */
  const handedAndHidden = async (switchable = false) => {
    const w = await world(switchable ? { answer: everywhere() } : { codeReview: true, answer: everywhere() });
    const handed = await w.send("Ready for review.", "handed");
    if (switchable) expect((await w.setCodeReview(true)).status).toBe(200);
    await w.pulls();
    expect((await w.own([KEY], handed)).status).toBe(200);
    const res = (await (await call(w.base, { threads: [handed] })).json()) as { hid: string[]; threads_left: string[] };
    // The toast's "with its thread": this write took it out of the list.
    expect(res.threads_left).toEqual([handed]);
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(false);
    return { w, handed };
  };

  test("the Inbox list: a hidden thread is no wait; its agent waits on nothing and shows only its own state", async () => {
    const asks = ["Ready for review.", "", ":::question", "Merge it now or after the release?", "", "- [ ] Now", "- [ ] After the release", ":::"].join("\n");
    const waitsOn = async (base: string) => (await agentsNow(base)).find((agent) => agent.session === "ses_handed");
    const w = await world({ codeReview: true, answer: everywhere() });
    const handed = await w.send(asks, "handed");
    await w.pulls();
    expect((await w.own([KEY], handed)).status).toBe(200);
    // Before the Hide, its agent waits on the person for it.
    expect(await waitsOn(w.base)).toMatchObject({ state: "waiting", waiting: 1 });
    expect((await call(w.base, { threads: [handed] })).status).toBe(200);
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(false);
    // After: no count, no "Waiting on you"; an ended agent with nothing waiting is not listed at all.
    const after = await waitsOn(w.base);
    expect(after?.waiting ?? 0).toBe(0);
    expect(after?.state).not.toBe("waiting");
  });

  test("the Inbox list: a new agent message brings the thread back; the PR stays hidden", async () => {
    const { w, handed } = await handedAndHidden();
    // Nothing new: it stays out, read after read.
    await w.pulls();
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(false);
    await Bun.sleep(5);
    await w.send("I pushed a fix; have another look?", "handed");
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(true);
    expect((await reviews(w.base)).hidden?.map((h) => h.key)).toContain(KEY);
    // It stays back once that message is old news.
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(true);
  });

  test("the Inbox list: a thread that came back offers Hide again; that hides the thread, not its PRs again, and Undo brings it back", async () => {
    const { w, handed } = await handedAndHidden();
    await Bun.sleep(5);
    await w.send("I pushed a fix; have another look?", "handed");
    const back = (await threadRows(w.base)).find((row) => row.thread_id === handed)!;
    expect(back.hide_pulls).toEqual([KEY]);
    await Bun.sleep(5);
    const res = (await (await call(w.base, { threads: [handed] })).json()) as { hid: string[]; rehid: string[]; threads_left: string[] };
    expect(res).toMatchObject({ hid: [], rehid: [handed], threads_left: [handed] });
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(false);
    // Undo: the thread is back (the window puts it back in place: `threads_back`); its PR stays hidden.
    const undone = await call(w.base, { show_threads: [handed] });
    expect(undone.status).toBe(200);
    expect(((await undone.json()) as { threads_back: string[] }).threads_back).toEqual([handed]);
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(true);
    expect((await reviews(w.base)).hidden?.map((h) => h.key)).toContain(KEY);
  });

  test("the Inbox list: a thread begun after its PR was hidden offers Hide, and it hides", async () => {
    const w = await world({ codeReview: true, answer: everywhere() });
    // A first thread makes the project, so the list reads its repository.
    await w.send("Starting on the billing service.", "first");
    const pr = (await listed(w)).pulls.find((p) => p.key === KEY)!;
    expect((await call(w.base, { hide: [{ key: KEY, title: pr.title, url: pr.url }] })).status).toBe(200);
    await Bun.sleep(5);
    const later = await w.send("Picking up #412.", "later");
    expect((await w.own([KEY], later)).status).toBe(200);
    await w.pulls();
    expect((await threadRows(w.base)).find((row) => row.thread_id === later)?.hide_pulls).toEqual([KEY]);
    await Bun.sleep(5);
    expect(((await (await call(w.base, { threads: [later] })).json()) as { rehid: string[] }).rehid).toEqual([later]);
    expect((await threadRows(w.base)).some((row) => row.thread_id === later)).toBe(false);
  });

  test("the Inbox list: Code review off leaves nothing out and offers no Hide", async () => {
    const { w, handed } = await handedAndHidden(true);
    expect((await w.setCodeReview(false)).status).toBe(200);
    const row = (await threadRows(w.base)).find((r) => r.thread_id === handed);
    expect(row).toBeDefined();
    expect(row!.hide_pulls).toBeUndefined();
    expect((await threadRows(w.base)).every((r) => r.hide_pulls === undefined)).toBe(true);
    expect((await w.setCodeReview(true)).status).toBe(200);
    expect((await threadRows(w.base)).some((r) => r.thread_id === handed)).toBe(false);
  });

  test("a hidden repository: every PR in it leaves the board and Reviews, never a thread from the Inbox list; Show again brings them back; nothing goes to the forge", async () => {
    const w = await world({ codeReview: true, answer: everywhere() });
    const handed = await w.send("Ready for review.", "handed");
    const board = await listed(w, "?everywhere=1");
    const REPO = "github.com/northwind/billing-svc";
    const inRepo = board.pulls.filter((p) => p.key.startsWith(`${REPO}#`));
    expect(inRepo.length).toBeGreaterThan(0);
    expect((await w.own([KEY], handed)).status).toBe(200);
    const before = w.forge.calls.length;
    const res = await call(w.base, { hide_repos: [{ key: REPO, label: "billing-svc" }] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { hidden_repos: { key: string }[]; threads_left: string[] };
    expect(body.hidden_repos.map((r) => r.key)).toEqual([REPO]);
    expect(body.threads_left).toEqual([]);
    expect(w.forge.calls.slice(before).filter((c) => c.args.some((arg) => /PATCH|POST|pulls\/\d|issues\/\d/.test(arg)))).toEqual([]);
    const after = await listed(w, "?everywhere=1");
    expect(after.pulls.some((p) => p.key.startsWith(`${REPO}#`))).toBe(false);
    expect(after.hidden_repos?.map((r) => r.key)).toEqual([REPO]);
    const rows = await reviews(w.base);
    expect(rows.rows.some((row) => row.pull_keys.some((k) => k.startsWith(`${REPO}#`)))).toBe(false);
    // The thread handed #412 stays in the Inbox list, and still offers Hide for that PR on its own.
    expect((await threadRows(w.base)).find((row) => row.thread_id === handed)?.hide_pulls).toEqual([KEY]);
    expect((await call(w.base, { show_repos: [REPO] })).status).toBe(200);
    expect((await listed(w, "?everywhere=1")).pulls.filter((p) => p.key.startsWith(`${REPO}#`)).length).toBe(inRepo.length);
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(true);
  });

  /** The forge calls from `from` on that name the repository: a search scoped to it, or a read of one of its PRs. */
  const naming = (w: { forge: Forge }, from = 0) => w.forge.calls.slice(from).filter((c) => c.args.some((a) => a.includes("repo:northwind/billing-svc") || a.includes("repos/northwind/billing-svc/")));
  const untilRead = async (w: { pulls: (query?: string) => Promise<Response> }, query: string) => {
    let answer = await listed(w, query);
    for (let i = 0; i < 100 && answer.hosts.some((h) => h.others_pending); i++) {
      await Bun.sleep(10);
      answer = await listed(w, query);
    }
    return answer;
  };

  /** Its PRs' node ids (a details read goes by them, never by repository). */
  const detailsOf = (w: { forge: Forge }, from = 0) => w.forge.calls.slice(from).flatMap((c) => [...(c.args.find((a) => a.startsWith("query=query InboxPullsDetails")) ?? "").matchAll(/"(PR_billing_\d+)"/g)].map((m) => m[1]!));
  const withIds = () => {
    const answer = everywhere();
    for (const search of Object.values(answer.data)) {
      for (const node of (search as { nodes?: Record<string, unknown>[] }).nodes ?? []) {
        if ((node.repository as { nameWithOwner: string }).nameWithOwner === "northwind/billing-svc") node.id = `PR_billing_${node.number}`;
      }
    }
    return answer;
  };

  test("a hidden repository is not read: the board's, the list's and Reviews' reads name it nowhere, read none of its PRs' details and judge none of them; Show again reads it again", async () => {
    const runs: RiskRun[] = [];
    const w = await world({
      codeReview: true,
      answer: withIds(),
      config: { inboxPullRisk: { rules: "Anything in billing.", provider: "pi-sdk", model: "a/claude-sonnet-5" } },
      pullRisk: { run: async (run) => (runs.push(run), { text: '{"risk":"high","why":"It changes the retry schedule."}' }), agents: () => [{ id: "pi-sdk", label: "Pi" }], listModels: async () => [] },
    });
    await w.send("Starting on the billing service.", "first");
    const REPO = "github.com/northwind/billing-svc";
    expect((await call(w.base, { hide_repos: [{ key: REPO, label: "billing-svc" }] })).status).toBe(200);
    const board = await untilRead(w, "?everywhere=1");
    await untilRead(w, "");
    const rows = await reviews(w.base);
    await Bun.sleep(100);
    expect(naming(w)).toEqual([]);
    expect(detailsOf(w)).toEqual([]);
    expect(runs).toEqual([]);
    expect(board.pulls.some((p) => p.key.startsWith(`${REPO}#`))).toBe(false);
    expect(rows.rows.some((row) => row.pull_keys.some((k) => k.startsWith(`${REPO}#`)))).toBe(false);
    expect(rows.hidden_repos?.map((r) => r.key)).toEqual([REPO]);

    expect((await call(w.base, { show_repos: [REPO] })).status).toBe(200);
    const back = w.forge.calls.length;
    const again = await untilRead(w, "?everywhere=1");
    expect(naming(w, back).length).toBeGreaterThan(0);
    expect(again.pulls.some((p) => p.key === KEY)).toBe(true);
    // The same reads, shown again: its PRs' details are read and its PRs judged (what the empty answers above rule out).
    expect(detailsOf(w, back)).toContain("PR_billing_412");
    for (let i = 0; i < 100 && runs.length === 0; i++) await Bun.sleep(20);
    expect(runs.length).toBeGreaterThan(0);
  });

  /** A world whose risk judgments of the billing repository run until `release`. */
  const heldRisk = async () => {
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    const runs: RiskRun[] = [];
    const w = await world({
      codeReview: true,
      answer: everywhere(),
      config: { inboxPullRisk: { rules: "Anything in billing.", provider: "pi-sdk", model: "a/claude-sonnet-5" } },
      pullRisk: { run: async (run) => (runs.push(run), await held, { text: '{"risk":"high","why":"It changes the retry schedule."}' }), agents: () => [{ id: "pi-sdk", label: "Pi" }], listModels: async () => [] },
    });
    await w.send("Starting on the billing service.", "first");
    await w.pulls();
    for (let i = 0; i < 100 && runs.length === 0; i++) await Bun.sleep(20);
    expect(runs.length).toBeGreaterThan(0);
    const risk = async () => (await (await fetch(`${w.base}/api/inbox/pulls/risk`)).json()) as InboxPullRiskAnswer;
    const settled = async () => {
      release();
      let answer = await risk();
      for (let i = 0; i < 100 && answer.pending > 0; i++) answer = (await Bun.sleep(20), await risk());
      return answer;
    };
    return { w, settled };
  };

  test("a hide write that changes no repository's state forgets nothing: a judgment running across it is kept", async () => {
    const { w, settled } = await heldRisk();
    // Show again of a repository not hidden (a second window's stale list, an Undo of nothing).
    expect((await call(w.base, { show_repos: ["github.com/northwind/billing-svc"] })).status).toBe(200);
    expect((await settled()).judgments[KEY]?.level).toBe("high");
  });

  test("a repository really hidden and shown again: a judgment running across it is kept nowhere (the head it read may be stale)", async () => {
    const { w, settled } = await heldRisk();
    const REPO = "github.com/northwind/billing-svc";
    expect((await call(w.base, { hide_repos: [{ key: REPO, label: "billing-svc" }] })).status).toBe(200);
    expect((await call(w.base, { show_repos: [REPO] })).status).toBe(200);
    expect((await settled()).judgments[KEY]).toBeUndefined();
  });

  test("a PR hidden on its own: its repository is still read", async () => {
    const w = await world({ codeReview: true, answer: everywhere() });
    await w.send("Starting on the billing service.", "first");
    expect((await call(w.base, { hide: [{ key: KEY, title: "PR 412", url: "https://github.com/northwind/billing-svc/pull/412" }] })).status).toBe(200);
    const rows = await reviews(w.base);
    expect(naming(w).length).toBeGreaterThan(0);
    expect(rows.rows.some((row) => row.pull_keys.some((k) => k.startsWith("github.com/northwind/billing-svc#") && k !== KEY))).toBe(true);
    expect(rows.rows.some((row) => row.pull_keys.includes(KEY))).toBe(false);
  });

  test("the Inbox list: a pinned thread is never left out", async () => {
    const { w, handed } = await handedAndHidden();
    const pin = await fetch(`${w.base}/api/inbox/threads/${handed}/pin`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned: true }) });
    expect(pin.status).toBe(200);
    expect((await threadRows(w.base)).some((row) => row.thread_id === handed)).toBe(true);
    const pins = ((await (await fetch(`${w.base}/api/inbox/threads`)).json()) as { pins: { thread_id: string }[] }).pins;
    expect(pins.map((p) => p.thread_id)).toContain(handed);
  });

  test("refuses another site, a link that is not https and an empty write", async () => {
    const w = await world({ codeReview: true });
    expect((await call(w.base, { show: [KEY] }, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await call(w.base, { hide: [{ key: KEY, title: "x", url: "javascript:alert(1)" }] })).status).toBe(422);
    expect((await call(w.base, {})).status).toBe(422);
  });
});

describe("close and reopen (the board's Close and its Undo)", () => {
  const KEY = "github.com/northwind/billing-svc#412";
  const PULL = "repos/northwind/billing-svc/pulls/412";
  const call = (base: string, route: "close" | "reopen", fields: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/inbox/pulls/${route}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(fields) });
  const writes = (w: { forge: Forge }) => w.forge.calls.filter((c) => c.args.includes("PATCH"));
  const ok = (body: unknown) => ({ stdout: JSON.stringify(body), stderr: "", exitCode: 0 });
  /** GitHub as the PR is now: the read answers `state`, a PATCH changes it. */
  const hostSays = (w: { forge: Forge }, start: "open" | "closed") => {
    let state: string = start;
    w.forge.rest = (_cli, args) => {
      if (!args.includes(PULL)) return null;
      if (args.includes("PATCH")) {
        state = args.at(-1) === "state=closed" ? "closed" : "open";
        return ok({ state });
      }
      return ok({ state, merged: false, merged_at: null });
    };
  };
  const stateOf = async (w: { pulls: () => Promise<Response> }) => ((await (await w.pulls()).json()) as InboxPullsAnswer).pulls.find((p) => p.key === KEY)?.state;

  test("Code review off: refused before anything runs", async () => {
    const w = await world();
    const before = w.forge.calls.length;
    for (const route of ["close", "reopen"] as const) {
      const res = await call(w.base, route, { key: KEY });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("code_review_off");
    }
    expect(w.forge.calls.length).toBe(before);
  });

  test("closes after asking the host, shows it closed, and Undo reopens it; a second reopen is refused", async () => {
    const w = await world({ codeReview: true });
    await w.send("Working.", "retries");
    expect(await stateOf(w)).toBe("open");
    hostSays(w, "open");
    const closed = await call(w.base, "close", { key: KEY });
    expect(closed.status).toBe(200);
    expect(writes(w).map((c) => c.args.slice(-3))).toEqual([[PULL, "-f", "state=closed"]]);
    // Read before the write, never after it alone.
    const read = w.forge.calls.findIndex((c) => c.args.includes(PULL) && !c.args.includes("PATCH"));
    expect(read).toBeLessThan(w.forge.calls.findIndex((c) => c.args.includes("PATCH")));
    expect(await stateOf(w)).toBe("closed");
    // Closing it again: the host says it's closed, nothing is written.
    expect(((await (await call(w.base, "close", { key: KEY })).json()) as { code: string }).code).toBe("pull_closed");
    expect(writes(w)).toHaveLength(1);

    const reopened = await call(w.base, "reopen", { key: KEY });
    expect(reopened.status).toBe(200);
    expect(writes(w).map((c) => c.args.at(-1))).toEqual(["state=closed", "state=open"]);
    expect(await stateOf(w)).toBe("open");
    // The reopen spent the close: Undo can't run twice.
    const again = await call(w.base, "reopen", { key: KEY });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { code: string }).code).toBe("reopen_not_closed_here");
    expect(writes(w)).toHaveLength(2);
  });

  test("Undo still reopens after a fresh list no longer holds the closed PR (the forge lists open ones only)", async () => {
    const answer = structuredClone(GH_ANSWER);
    const w = await world({ codeReview: true, answer });
    await w.send("Working.", "retries");
    await w.pulls();
    await w.pulls("?everywhere=1");
    hostSays(w, "open");
    expect((await call(w.base, "close", { key: KEY })).status).toBe(200);
    answer.data.authored.nodes = answer.data.authored.nodes.filter((n) => n.number !== 412);
    setSystemTime(new Date(Date.now() + INBOX_PULLS_FRESH_MS + 1_000));
    try {
      await w.pulls();
      await w.pulls("?everywhere=1");
      // The last answer is served while the read runs: list until it has landed (no read pending).
      for (let i = 0; i < 100; i++) {
        const shown = (await (await w.pulls()).json()) as InboxPullsAnswer;
        if (!shown.hosts.some((h) => h.others_pending)) break;
        await new Promise((done) => setTimeout(done, 10));
      }
      expect(await stateOf(w)).toBeUndefined();
      const reopened = await call(w.base, "reopen", { key: KEY });
      expect(reopened.status).toBe(200);
      expect(writes(w).map((c) => c.args.at(-1))).toEqual(["state=closed", "state=open"]);
    } finally {
      setSystemTime();
    }
  });

  test("a reopen of a PR this Inbox did not close is refused before the host is asked; another site and an unknown PR too", async () => {
    const w = await world({ codeReview: true });
    await w.send("Working.", "retries");
    await w.pulls();
    hostSays(w, "closed");
    const asked = w.forge.calls.length;
    const res = await call(w.base, "reopen", { key: KEY });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("reopen_not_closed_here");
    expect(w.forge.calls.length).toBe(asked);
    expect((await call(w.base, "close", { key: KEY }, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await call(w.base, "close", { key: "github.com/northwind/billing-svc#999" })).status).toBe(404);
    expect((await call(w.base, "close", {})).status).toBe(422);
    expect(writes(w)).toEqual([]);
  });

  test("a refusal comes back in the host's words and the PR stays open", async () => {
    const w = await world({ codeReview: true });
    await w.send("Working.", "retries");
    await w.pulls();
    w.forge.rest = (_cli, args) => {
      if (!args.includes(PULL)) return null;
      if (args.includes("PATCH")) return { stdout: JSON.stringify({ message: "Must have admin rights to Repository." }), stderr: "gh: Must have admin rights to Repository. (HTTP 403)", exitCode: 1 };
      return ok({ state: "open", merged: false, merged_at: null });
    };
    const res = await call(w.base, "close", { key: KEY });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "Must have admin rights to Repository.", code: "pull_close_failed" });
    expect(await stateOf(w)).toBe("open");
    // Not closed here, so no Undo either.
    expect(((await (await call(w.base, "reopen", { key: KEY })).json()) as { code: string }).code).toBe("reopen_not_closed_here");
  });

  test("GitLab: a listed MR closes and reopens through glab on its own host; a host no CLI here is signed in to is never asked", async () => {
    const w = await world({ codeReview: true, gitlab: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const MR_KEY = "gitlab.com/northwind/data/ledger#61:pull";
    const MR = "projects/northwind%2Fdata%2Fledger/merge_requests/61";
    let state = "opened";
    w.forge.rest = (cli, args) => {
      if (cli !== "glab" || !args.includes(MR)) return null;
      if (args.includes("PUT")) state = args.at(-1) === "state_event=close" ? "closed" : "opened";
      return ok({ state });
    };
    const mrState = async () => ((await (await w.pulls()).json()) as InboxPullsAnswer).pulls.find((p) => p.key === MR_KEY)?.state;
    const puts = () => w.forge.calls.filter((c) => c.args.includes("PUT"));

    expect((await call(w.base, "close", { key: MR_KEY })).status).toBe(200);
    expect(puts().map((c) => [c.cli, ...c.args])).toEqual([["glab", "api", "--hostname", "gitlab.com", "-X", "PUT", MR, "-f", "state_event=close"]]);
    expect(await mrState()).toBe("closed");
    expect((await call(w.base, "reopen", { key: MR_KEY })).status).toBe(200);
    expect(puts().map((c) => c.args.at(-1))).toEqual(["state_event=close", "state_event=reopen"]);
    expect(await mrState()).toBe("open");

    const res = await call(w.base, "close", { key: "gitlab.evil.example/northwind/data/ledger#61:pull" });
    expect(res.status).toBe(404);
    expect(w.forge.calls.some((c) => c.args.some((a) => a.includes("gitlab.evil.example")))).toBe(false);
    expect(puts()).toHaveLength(2);
  });
});

describe("on", () => {
  test("one query to the signed-in host, with --hostname; only the projects' repositories; links by URL", async () => {
    const w = await world({ codeReview: true });
    const thread = await w.send("Ready for review: https://github.com/northwind/billing-svc/pull/413", "retries");
    const answer = (await (await w.pulls()).json()) as InboxPullsAnswer;
    const queries = w.forge.graphql();
    expect(queries).toHaveLength(1);
    expect(queries[0]!.cli).toBe("gh");
    expect(queries[0]!.args.slice(0, 4)).toEqual(["api", "graphql", "--hostname", "github.com"]);
    // No project is on GitLab, so glab is not even asked whether it is signed in.
    expect(w.forge.calls.filter((c) => c.cli === "glab")).toEqual([]);
    expect(answer.pulls.map((p) => p.number).sort()).toEqual([412, 413, 880]);
    // Others is read in the background, never waited for: the answer says it is on its way.
    expect(answer.hosts).toEqual([{ cli: "gh", host: "github.com", login: "dana", others_pending: true }]);
    expect(answer.links["github.com/northwind/billing-svc#413"]?.thread_id).toBe(thread);
    expect(answer.links["github.com/northwind/billing-svc#413"]?.via).toBe("url");
    expect(answer.links["github.com/northwind/billing-svc#413"]?.agent?.host).toBe("claude-code");
    // Nothing else ties a PR: no thread for the others.
    expect(answer.links["github.com/northwind/billing-svc#412"]).toBeUndefined();
    expect(answer.links["github.com/northwind/billing-svc#880"]).toBeUndefined();

    // Asked again at once: the cache answers, no second query.
    await w.pulls();
    expect(w.forge.graphql()).toHaveLength(1);
  });

  test("Hand to an agent: the person's choice ties the PRs to that thread, over an agent's URL, and outlives a restart", async () => {
    const w = await world({ codeReview: true });
    const opened = await w.send("Opened https://github.com/northwind/billing-svc/pull/413", "retries");
    const handed = await w.send("Ready for work.", "handed");
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).links["github.com/northwind/billing-svc#412"]).toBeUndefined();
    const keys = ["github.com/northwind/billing-svc#412", "github.com/northwind/billing-svc#413"];
    expect((await w.own(keys, handed)).status).toBe(200);
    const answer = (await (await w.pulls()).json()) as InboxPullsAnswer;
    for (const key of keys) expect(answer.links[key]).toMatchObject({ via: "owner", thread_id: handed });
    expect(opened).not.toBe(handed);
    // Kept on disk, so a new Inbox on the same folder still knows it.
    const saved = JSON.parse(await Bun.file(join(w.dataDir, "inbox", "pull-links.json")).text()) as { links: Record<string, { thread_id: string }> };
    expect(saved.links[keys[0]!]?.thread_id).toBe(handed);
  });

  test("the hand-off's ask is kept with the owner and served on its link", async () => {
    const w = await world({ codeReview: true });
    const handed = await w.send("Ready.", "handed");
    await w.pulls();
    expect((await w.own(["github.com/northwind/billing-svc#412"], handed, { ask: "custom" })).status).toBe(200);
    expect((await w.own(["github.com/northwind/billing-svc#413"], handed, { ask: "anything" })).status).toBe(422);
    const answer = (await (await w.pulls()).json()) as InboxPullsAnswer;
    expect(answer.links["github.com/northwind/billing-svc#412"]).toMatchObject({ via: "owner", ask: "custom" });
  });

  test("a thread handed only a teammate's PR reads as such (its reviews take no verdict); one of the person's own PRs ends that", async () => {
    const w = await world({ codeReview: true });
    const theirs = await w.send("Ready.", "theirs");
    const own = await w.send("Ready.", "own");
    await w.pulls();
    const thread = async (id: string) => ((await (await fetch(`${w.base}/api/inbox/threads/${id}`)).json()) as { thread: { pull_theirs?: true } }).thread;
    expect((await w.own(["github.com/northwind/billing-svc#880"], theirs)).status).toBe(200);
    expect((await w.own(["github.com/northwind/billing-svc#412"], own)).status).toBe(200);
    expect((await thread(theirs)).pull_theirs).toBe(true);
    expect((await thread(own)).pull_theirs).toBeUndefined();
    // The person hands one of their own PRs to the same thread: it is theirs to give a verdict in again.
    expect((await w.own(["github.com/northwind/billing-svc#413"], theirs)).status).toBe(200);
    expect((await thread(theirs)).pull_theirs).toBeUndefined();
  });

  test("a PR page's Start a thread: the `thread` ask is kept and served with the page mark; a guided review asked in that thread keeps the mark; another thread drops it; any other ask is refused", async () => {
    const w = await world({ codeReview: true });
    const talk = await w.send("Ready.", "talk");
    const other = await w.send("Ready.", "other");
    await w.pulls();
    const key = "github.com/northwind/billing-svc#412";
    const linkOf = async () => ((await (await w.pulls()).json()) as InboxPullsAnswer).links[key];
    for (const bad of ["Thread", "page", "anything", 7]) expect((await w.own([key], talk, { ask: bad })).status).toBe(422);
    expect((await w.own([key], talk, { ask: "thread" })).status).toBe(200);
    expect(await linkOf()).toMatchObject({ via: "owner", thread_id: talk, ask: "thread", page: true });
    expect((await w.own([key], talk, { ask: "guide" })).status).toBe(200);
    expect(await linkOf()).toMatchObject({ via: "owner", thread_id: talk, ask: "guide", page: true });
    expect((await w.own([key], other, { ask: "guide" })).status).toBe(200);
    const moved = await linkOf();
    expect(moved).toMatchObject({ thread_id: other, ask: "guide" });
    expect(moved?.page).toBeUndefined();
  });

  test("a Picture it asked of a PR's thread keeps its guided review on the way beside it, and its page is served once the agent sends one", async () => {
    const w = await world({ codeReview: true });
    const talk = await w.send("Ready.", "talk");
    await w.pulls();
    const key = "github.com/northwind/billing-svc#412";
    const linkOf = async () => ((await (await w.pulls()).json()) as InboxPullsAnswer).links[key];
    expect((await w.own([key], talk, { ask: "guide" })).status).toBe(200);
    expect((await w.own([key], talk, { ask: "picture_it" })).status).toBe(200);
    const asked = await linkOf();
    expect(asked).toMatchObject({ via: "owner", thread_id: talk, ask: "guide" });
    expect(typeof asked?.picture_it_asked_at).toBe("string");
    expect(asked?.picture_it_page).toBeUndefined();
    const page = join(w.root, "picture-it.html");
    writeFileSync(page, '<html><head><meta name="plannotator-page" content="picture-it"><title>Retries</title></head><body></body></html>');
    await w.send("Here it is.", "talk", { attachments: [page] });
    expect((await linkOf())?.picture_it_page).toMatchObject({ title: "Retries" });
    expect((await w.own([key], talk, { ask: "picture-it" })).status).toBe(422);
  });

  test("a Picture page is marked seen once the person has looked at its thread", async () => {
    const w = await world({ codeReview: true });
    const talk = await w.send("Ready.", "talk");
    await w.pulls();
    const key = "github.com/northwind/billing-svc#412";
    const linkOf = async () => ((await (await w.pulls()).json()) as InboxPullsAnswer).links[key];
    expect((await w.own([key], talk, { ask: "picture_it" })).status).toBe(200);
    const page = join(w.root, "picture-it.html");
    writeFileSync(page, '<html><head><meta name="plannotator-page" content="picture-it"><title>Retries</title></head><body></body></html>');
    await w.send("Here it is.", "talk", { attachments: [page] });
    expect((await linkOf())?.picture_it_page?.seen).toBeUndefined();
    w.server.store.markSeen(talk);
    expect((await linkOf())?.picture_it_page).toMatchObject({ title: "Retries", seen: true });
  });

  test("validate_only says which thread a PR is already given to (another window's Start a thread), and none for a free one", async () => {
    const w = await world({ codeReview: true });
    const talk = await w.send("Ready.", "talk");
    await w.pulls();
    const projectId = w.server.store.allProjects()[0]!.id;
    expect(await (await w.check(["github.com/northwind/billing-svc#412"], projectId)).json()).toMatchObject({ ok: true, owner: null });
    expect((await w.own(["github.com/northwind/billing-svc#412"], talk, { ask: "thread" })).status).toBe(200);
    expect(await (await w.check(["github.com/northwind/billing-svc#412"], projectId)).json()).toMatchObject({ ok: true, owner: talk });
  });

  // A thread the person starts from a PR's page with the window's own details, never tied by the window.
  const startPageThread = async (w: Awaited<ReturnType<typeof world>>, n: number, session: string) => {
    // The session polls, so the person's new thread can go to it (a live session).
    const polled = await fetch(`${w.base}${INBOX_BRIDGE_POLL_PATH}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.server.token}` }, body: JSON.stringify({ session, host: "claude-code", waitMs: 0, project_path: w.project, started_at: Date.now(), busy: false }) });
    expect(polled.status).toBe(200);
    const body = `Tell me about it.\n\n${PULL_DETAILS_START}pull request.\n\nPull request\n- Title: PR ${n}\n- Number: #${n}\n- Repository: northwind/billing-svc\n- Link: https://github.com/northwind/billing-svc/pull/${n}\n\nWhat to do\n${PULL_THREAD_STEP} Talk.`;
    const started = await fetch(`${w.base}/api/inbox/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: { session }, body, idempotency_key: `started-${n}` }) });
    expect(started.status).toBe(200);
    return ((await started.json()) as { message: { thread_id: string } }).message.thread_id;
  };
  const threadRead = async (w: Awaited<ReturnType<typeof world>>, id: string) => ((await (await fetch(`${w.base}/api/inbox/threads/${id}`)).json()) as { thread: { pull_keys?: string[]; pull_theirs?: true } }).thread;

  test("a thread started from a PR's page and never tied (a failed tie, then a reload): the list links it as the PR's own and couples it as a tie would; validate_only names it", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "talk");
    await w.pulls();
    const own = "github.com/northwind/billing-svc#412";
    const theirs = "github.com/northwind/billing-svc#880";
    const ownThread = await startPageThread(w, 412, "ses_talk");
    const theirThread = await startPageThread(w, 880, "ses_talk");
    const links = ((await (await w.pulls()).json()) as InboxPullsAnswer).links;
    expect(links[own]).toMatchObject({ via: "owner", ask: "thread", page: true, thread_id: ownThread });
    expect(links[theirs]).toMatchObject({ via: "owner", ask: "thread", page: true, thread_id: theirThread });
    // The same coupling as a tie: its PR list, and a teammate's PR's thread takes no verdict.
    expect(await threadRead(w, ownThread)).toMatchObject({ pull_keys: [own] });
    expect((await threadRead(w, ownThread)).pull_theirs).toBeUndefined();
    expect(await threadRead(w, theirThread)).toMatchObject({ pull_keys: [theirs], pull_theirs: true });
    const projectId = w.server.store.allProjects()[0]!.id;
    expect(await (await w.check([own], projectId)).json()).toMatchObject({ ok: true, owner: ownThread });
  });

  test("archiving a started thread that has no review frees its PR; so does taking its message back", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "talk");
    await w.pulls();
    const archivedThread = await startPageThread(w, 412, "ses_talk");
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).links["github.com/northwind/billing-svc#412"]?.thread_id).toBe(archivedThread);
    w.server.store.resolveThread(archivedThread, true, "person");
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).links["github.com/northwind/billing-svc#412"]).toBeUndefined();
    const projectId = w.server.store.allProjects()[0]!.id;
    expect(await (await w.check(["github.com/northwind/billing-svc#412"], projectId)).json()).toMatchObject({ owner: null });
    const backThread = await startPageThread(w, 413, "ses_talk");
    const back = await fetch(`${w.base}/api/inbox/messages/${backThread}/take-back`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(back.status).toBe(200);
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).links["github.com/northwind/billing-svc#413"]?.thread_id).not.toBe(backThread);
  });

  test("a started thread tied at once, then its message taken back: the PR has no owner again (its link, validate_only), so its page offers Start a thread", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "talk");
    await w.pulls();
    const key = "github.com/northwind/billing-svc#412";
    const thread = await startPageThread(w, 412, "ses_talk");
    expect((await w.own([key], thread, { ask: "thread" })).status).toBe(200);
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).links[key]).toMatchObject({ via: "owner", thread_id: thread, ask: "thread", page: true });
    const back = await fetch(`${w.base}/api/inbox/messages/${thread}/take-back`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(back.status).toBe(200);
    // No link at all: the window's launchpad then offers Start a thread (`canStartPullThread` needs no link).
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).links[key]).toBeUndefined();
    const projectId = w.server.store.allProjects()[0]!.id;
    expect(await (await w.check([key], projectId)).json()).toMatchObject({ ok: true, owner: null });
  });

  test("checked before the send: validate_only writes nothing, refuses another project, and needs no thread", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "handed");
    await w.pulls();
    const projectId = w.server.store.allProjects()[0]!.id;
    expect((await w.check(["github.com/northwind/billing-svc#412"], projectId)).status).toBe(200);
    expect((await w.check(["github.com/northwind/billing-svc#412"], "prj_01M4H6G73M9H3Z32T859E72NOP")).status).toBe(422);
    expect(await Bun.file(join(w.dataDir, "inbox", "pull-links.json")).exists()).toBe(false);
  });

  test("after a restart, before the window read the list again: the owner route reads it and keeps the owner", async () => {
    const w = await world({ codeReview: true });
    const handed = await w.send("Ready.", "handed");
    // A new Inbox has not read the forge yet: the key is unknown to it until the route reads the list once.
    expect(w.forge.graphql()).toHaveLength(0);
    expect((await w.own(["github.com/northwind/billing-svc#412"], handed)).status).toBe(200);
    expect(w.forge.graphql()).toHaveLength(1);
  });

  test("after a restart, an Others PR: the owner route waits for the Others read in flight, then finds it", async () => {
    const w = await world({ codeReview: true });
    const handed = await w.send("Look at Mei's.", "handed");
    w.forge.othersAnswer = { data: { viewer: { login: "dana" }, others0: { issueCount: 1, nodes: [ghPull(900, { author: { login: "mei" } })] } } };
    w.forge.othersDelayMs = 150;
    // The list answers before Others lands (it never waits); the route waits for that read instead of a 404.
    expect((await w.own(["github.com/northwind/billing-svc#900"], handed)).status).toBe(200);
    expect(w.forge.others()).toHaveLength(1);
    // A key no read names is still unknown, with no new Others read.
    const unknown = await w.own(["github.com/northwind/billing-svc#999"], handed);
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { code: string }).code).toBe("pull_unknown");
    expect(w.forge.others()).toHaveLength(1);
  });

  test("after a restart, the review route waits for the Others read in flight before saying an Others PR is unknown", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "handed");
    w.forge.othersAnswer = { data: { viewer: { login: "dana" }, others0: { issueCount: 1, nodes: [ghPull(900, { author: { login: "mei" } })] } } };
    w.forge.othersDelayMs = 150;
    const res = await w.review({ key: "github.com/northwind/billing-svc#900", action: "comment", body: "Looks fine.", head_sha: "nope" });
    // Found (and open), so the answer is about the commit, never pull_unknown.
    expect(((await res.json()) as { code: string }).code).toBe("pull_moved");
  });

  test("a draft started from Launch an agent keeps its pull requests", async () => {
    const w = await world({ codeReview: true });
    const pulls = { keys: ["github.com/northwind/billing-svc#412"], projects: ["prj_1"], ask_line: "1. Send me a guided review of its diff against main, using /review-curate (its instructions are at the end of this message)." };
    const saved = await fetch(`${w.base}/api/inbox/drafts/${inboxId("drf")}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: "Own it", to: null, project: null, files: [], base: null, pulls }) });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { draft: { pulls?: unknown } }).draft.pulls).toEqual(pulls);
    const bad = await fetch(`${w.base}/api/inbox/drafts/${inboxId("drf")}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: "x", to: null, project: null, files: [], base: null, pulls: { keys: [] } }) });
    expect(bad.status).toBe(422);
  });

  test("Hand to an agent refuses a PR the list never named, a thread that is not there, and no PR at all", async () => {
    const w = await world({ codeReview: true });
    const thread = await w.send("Ready.", "handed");
    await w.pulls();
    expect((await w.own(["github.com/elsewhere/thing#9"], thread)).status).toBe(404);
    expect((await w.own(["github.com/northwind/billing-svc#412"], "msg_01M4H6G73M9H3Z32T859E72NOP")).status).toBe(422);
    expect((await w.own([], thread)).status).toBe(422);
    expect(await Bun.file(join(w.dataDir, "inbox", "pull-links.json")).exists()).toBe(false);
  });

  test("the Board is optional: a card that links a PR shows only while the Board is on, and never ties a thread", async () => {
    for (const board of [false, true]) {
      const w = await world({ codeReview: true, board });
      await w.send("Working.", "retries");
      const project = w.server.store.allProjects()[0]!;
      w.server.store.createCard({ project_id: project.id, by: { kind: "person" }, title: "Retries", prs: ["northwind/billing-svc#412"] });
      const answer = (await (await w.pulls()).json()) as InboxPullsAnswer;
      expect(answer.links["github.com/northwind/billing-svc#412"]).toBeUndefined();
      if (board) expect(answer.cards["github.com/northwind/billing-svc#412"]).toMatchObject({ title: "Retries" });
      else expect(answer.cards).toEqual({});
    }
  });

  test("a layer's diff is its own; the whole stack runs from the stack's base to that layer's head; an unlisted PR runs nothing", async () => {
    const w = await world({ codeReview: true });
    await w.send("Stack is up.", "retries");
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).pulls).toHaveLength(3);
    const before = w.forge.calls.length;
    const layer = await fetch(`${w.base}/api/inbox/pulls/diff?key=${encodeURIComponent("github.com/northwind/billing-svc#413")}&scope=layer`);
    expect(layer.status).toBe(200);
    const layerAnswer = (await layer.json()) as { patch: string; base: string; head: string; head_sha: string | null };
    expect(layerAnswer.patch).toBe("diff of repos/northwind/billing-svc/pulls/413\n");
    // The layer's head, read before and after its patch.
    expect(layerAnswer.head_sha).toBe("413".padStart(40, "a"));
    const stack = await fetch(`${w.base}/api/inbox/pulls/diff?key=${encodeURIComponent("github.com/northwind/billing-svc#413")}&scope=stack`);
    const stackAnswer = (await stack.json()) as { patch: string; base: string; head: string };
    expect(stackAnswer.patch).toBe("diff of repos/northwind/billing-svc/compare/main...retry/backoff\n");
    expect(stackAnswer).toMatchObject({ base: "main", head: "retry/backoff", head_sha: "413".padStart(40, "a") });
    const diffCalls = w.forge.calls.slice(before);
    expect(diffCalls.every((c) => c.args.includes("--hostname") && c.args[c.args.indexOf("--hostname") + 1] === "github.com")).toBe(true);

    const unknown = await fetch(`${w.base}/api/inbox/pulls/diff?key=${encodeURIComponent("github.com/elsewhere/thing#9")}&scope=layer`);
    expect(unknown.status).toBe(404);
    // Each: its head, its patch, its head again.
    expect(w.forge.calls.length).toBe(before + 6);
  });
});

describe("the reader", () => {
  const repos = [{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }];

  test("fresh, then read again on a refresh; a failure keeps the last answer; a rate limit holds the host", async () => {
    let now = 1_000_000;
    const f = forge();
    const pulls = createInboxPulls({ run: f.run, now: () => now });
    expect((await pulls.list(repos)).pulls).toHaveLength(3);
    now += INBOX_PULLS_FRESH_MS - 1;
    await pulls.list(repos);
    expect(f.graphql()).toHaveLength(1);
    now += 30_000;
    await pulls.list(repos, { refresh: true });
    expect(f.graphql()).toHaveLength(2);

    f.fail = "API rate limit exceeded for user";
    now += INBOX_PULLS_FRESH_MS;
    const limited = await pulls.list(repos);
    expect(limited.pulls).toHaveLength(3);
    // One failure with a recent answer: the answer stands and nothing is told (inbox-pulls-health.ts).
    expect(limited.hosts[0]!.error).toBeUndefined();
    expect(f.graphql()).toHaveLength(3);
    // Held: asked again only after the hold, even on a refresh.
    now += 31_000;
    f.fail = null;
    await pulls.list(repos, { refresh: true });
    expect(f.graphql()).toHaveLength(3);
    now += 31_000;
    await pulls.list(repos, { refresh: true });
    expect(f.graphql()).toHaveLength(4);
  });

  test("a host no CLI here is signed in to is never queried", async () => {
    const f = forge();
    const pulls = createInboxPulls({ run: f.run });
    const answer = await pulls.list([{ host: "gitlab.com", repo: "northwind/ledger", project_id: "prj_2" }]);
    expect(answer.pulls).toEqual([]);
    expect(f.graphql()).toEqual([]);
    expect(f.calls.every((c) => c.args[0] === "auth")).toBe(true);
  });

  test("no repository, no call at all", async () => {
    const f = forge();
    const pulls = createInboxPulls({ run: f.run });
    expect(await pulls.list([])).toEqual({ fetched_at: null, hosts: [], pulls: [], clis: {}, unsigned: [] });
    expect(f.calls).toEqual([]);
  });
});

describe("parsing", () => {
  test("GitHub: requested from the person, theirs, approver, checks, draft and merged", () => {
    const answer = parseGithubPulls(
      JSON.stringify({
        data: {
          viewer: { login: "dana" },
          requested: { nodes: [ghPull(880, { author: { login: "tomas" } }), ghPull(881, { author: { login: "ines" }, authorAssociation: "COLLABORATOR" }), ghPull(882, { author: { login: "zed" }, authorAssociation: "CONTRIBUTOR" })] },
          authored: {
            nodes: [
              ghPull(872, { reviewDecision: "APPROVED", latestReviews: { nodes: [{ state: "APPROVED", author: { login: "priya" } }] } }),
              ghPull(414, { isDraft: true, commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] } }),
            ],
          },
          merged: { nodes: [ghPull(411, { state: "MERGED", mergedAt: "2026-11-02T10:00:00Z" })] },
        },
      }),
      "github.com",
    )!;
    const by = Object.fromEntries(answer.pulls.map((p) => [p.number, p]));
    expect(answer.login).toBe("dana");
    expect(by[880]).toMatchObject({ requested: true, mine: false, author: "tomas" });
    expect([by[880]!.author_member, by[881]!.author_member, by[882]!.author_member]).toEqual([undefined, true, undefined]);
    expect(by[872]).toMatchObject({ mine: true, review: "approved", approved_by: "priya", checks: "success" });
    expect(by[414]).toMatchObject({ state: "draft", checks: "pending" });
    expect(by[411]).toMatchObject({ state: "merged", merged_at: "2026-11-02T10:00:00Z" });
    expect(by[880]!.key).toBe("github.com/northwind/billing-svc#880");
  });

  test("GitLab: a nested group's project, the pipeline, approvals", () => {
    const mr = (iid: number, fields: Record<string, unknown> = {}) => ({
      iid: String(iid),
      title: `MR ${iid}`,
      webUrl: `https://gitlab.com/northwind/data/ledger/-/merge_requests/${iid}`,
      state: "opened",
      draft: false,
      updatedAt: "2026-11-03T10:00:00Z",
      mergedAt: null,
      sourceBranch: `b${iid}`,
      targetBranch: "main",
      approved: false,
      detailedMergeStatus: "NOT_APPROVED",
      diffStatsSummary: { additions: 3, deletions: 1, fileCount: 2 },
      headPipeline: { status: "RUNNING" },
      project: { fullPath: "northwind/data/ledger" },
      sourceProject: { fullPath: "northwind/data/ledger" },
      author: { username: "dana" },
      approvedBy: { nodes: [] },
      reviewers: { nodes: [{ username: "jun" }] },
      ...fields,
    });
    const answer = parseGitlabPulls(
      JSON.stringify({ data: { currentUser: { username: "dana", requested: { nodes: [] }, authored: { nodes: [mr(61), mr(57, { approved: true, headPipeline: { status: "SUCCESS" }, approvedBy: { nodes: [{ username: "jun" }] } })] }, merged: { nodes: [] } } } }),
      "gitlab.com",
    )!;
    const by = Object.fromEntries(answer.pulls.map((p) => [p.number, p]));
    expect(by[61]).toMatchObject({ repo: "northwind/data/ledger", checks: "pending", review: "review_required", reviewers: ["jun"], key: "gitlab.com/northwind/data/ledger#61:pull" });
    expect(by[57]).toMatchObject({ review: "approved", approved_by: "jun", checks: "success", reviewers: [] });
  });
});

// --- the review's findings (#2590): links stay in their project and repository, forks, stacks, guests ---

/** Several projects: `billing-svc` and its second clone `billing-svc-2` (one origin), and `web-app` (another). */
async function projects(answer: unknown) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-pulls-many-")));
  roots.push(root);
  const dirs: Record<string, string> = {};
  for (const name of ["billing-svc", "billing-svc-2", "web-app"]) {
    dirs[name] = join(root, name);
    mkdirSync(dirs[name]!, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: dirs[name]!, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  }
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const f = forge(answer);
  const server = await startInboxServer({
    dataDir,
    phones: false,
    codeReview: true,
    refRunner: f.run,
    readProjectRepo: async (dir) => ({ display: dir.endsWith("web-app") ? "northwind/web-app" : "northwind/billing-svc", host: "github.com" }),
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const client = new Client({ name: "inbox-pulls-many", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  clients.push(client);
  const send = async (project: string, body: string, thread: string) => {
    const result = (await client.callTool({ name: "send_message", arguments: { project_path: dirs[project], body, thread, agent_session: `ses_${thread}`, agent_name: "Claude Code", agent_host: "claude-code" } })) as { structuredContent: { thread_id: string } };
    return result.structuredContent.thread_id;
  };
  const list = async () => (await (await fetch(`${base}/api/inbox/pulls`)).json()) as InboxPullsAnswer;
  const own = (keys: string[], threadId: string) =>
    fetch(`${base}/api/inbox/pulls/owner`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys, thread_id: threadId }) });
  return { dirs, f, send, list, own, base };
}

const answerOf = (authored: unknown[], requested: unknown[] = [], merged: unknown[] = []) => ({ data: { viewer: { login: "dana" }, requested: { nodes: requested }, authored: { nodes: authored }, merged: { nodes: merged } } });

describe("links (findings D, E and two clones)", () => {
  test("a PR URL quoted in another project's thread does not link it; one in its own project's does", async () => {
    const w = await projects(answerOf([ghPull(7, { headRefName: "feat-7" })]));
    await w.send("web-app", "Depends on https://github.com/northwind/billing-svc/pull/7 landing first.", "web-thread");
    expect((await w.list()).links["github.com/northwind/billing-svc#7"]).toBeUndefined();
    const own = await w.send("billing-svc", "Opened https://github.com/northwind/billing-svc/pull/7", "own-thread");
    await new Promise((done) => setTimeout(done, 5));
    const fresh = await fetch(`${w.base}/api/inbox/pulls?refresh=1`);
    expect(((await fresh.json()) as InboxPullsAnswer).links["github.com/northwind/billing-svc#7"]).toMatchObject({ via: "url", thread_id: own });
  });

  test("a fork's PR, or one from main, is never tied to whatever thread is open: only its URL or the person's choice ties it", async () => {
    const w = await projects(
      answerOf([
        ghPull(8, { headRefName: "main", headRepository: { nameWithOwner: "dana/billing-svc" } }),
        ghPull(9, { headRefName: "feat-9", headRepository: { nameWithOwner: "dana/billing-svc" } }),
        ghPull(10, { headRefName: "main" }),
      ]),
    );
    const docs = await w.send("billing-svc", "Working on the docs on main, and feat-9.", "docs");
    const links = (await w.list()).links;
    expect(Object.keys(links)).toEqual([]);
    // Handed over by the person, the fork's PR is that thread's.
    expect((await w.own(["github.com/northwind/billing-svc#9"], docs)).status).toBe(200);
    expect((await w.list()).links["github.com/northwind/billing-svc#9"]).toMatchObject({ via: "owner", thread_id: docs });
  });

  test("Hand to an agent takes only a thread in a project of the PR's repository: a second clone's yes, another repository's no", async () => {
    const w = await projects(answerOf([ghPull(14, { headRefName: "feat-14" })]));
    const web = await w.send("web-app", "Ready.", "web");
    const clone = await w.send("billing-svc-2", "Ready.", "clone");
    await w.list();
    expect((await w.own(["github.com/northwind/billing-svc#14"], web)).status).toBe(422);
    expect((await w.own(["github.com/northwind/billing-svc#14"], clone)).status).toBe(200);
    expect((await w.list()).links["github.com/northwind/billing-svc#14"]).toMatchObject({ via: "owner", thread_id: clone });
  });

  test("two clones of one origin: a thread in the second clone links by URL", async () => {
    const w = await projects(answerOf([ghPull(12, { headRefName: "feat-12" })]));
    const byUrl = await w.send("billing-svc-2", "Up for review: https://github.com/northwind/billing-svc/pull/12", "clone-url");
    await w.send("billing-svc", "Unrelated.", "first-clone");
    const answer = await w.list();
    expect(answer.links["github.com/northwind/billing-svc#12"]).toMatchObject({ via: "url", thread_id: byUrl });
    expect(answer.projects["github.com/northwind/billing-svc"]).toHaveLength(2);
  });
});

describe("the whole stack's diff (finding C and merged layers)", () => {
  const stackAnswer = answerOf(
    [
      ghPull(21, { headRefName: "feat", baseRefName: "charge-client" }),
      ghPull(22, { headRefName: "feat-2", baseRefName: "feat", headRepository: { nameWithOwner: "dana/billing-svc" } }),
    ],
    [],
    [ghPull(20, { state: "MERGED", headRefName: "charge-client", mergedAt: "2026-11-02T10:00:00Z" })],
  );

  test("a fork layer's head is owner:branch, never the same-named upstream branch; it runs from the lowest open layer's base", async () => {
    const w = await world({ codeReview: true, answer: stackAnswer });
    await w.send("Stack is up.", "stack");
    await w.pulls();
    const before = w.forge.calls.length;
    const answer = (await (await fetch(`${w.base}/api/inbox/pulls/diff?key=${encodeURIComponent("github.com/northwind/billing-svc#22")}&scope=stack`)).json()) as { head: string; base: string };
    const call = w.forge.calls.slice(before).find((c) => !c.args.includes("--jq"))!;
    expect(call.args[3]).toBe("repos/northwind/billing-svc/compare/charge-client...dana:feat-2");
    expect(answer).toMatchObject({ base: "charge-client", head: "dana:feat-2" });
  });

  test("names the head its compare ended at, read around it: the list can be behind, a push during the read leaves it unknown", async () => {
    const f = forge(stackAnswer);
    const pulls = createInboxPulls({ run: f.run });
    await pulls.list([{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }]);
    const pushed = "b".repeat(40);
    f.heads = [pushed, pushed];
    expect((await pulls.diff("github.com/northwind/billing-svc#22", "stack")).head_sha).toBe(pushed);
    f.heads = [pushed, "c".repeat(40)];
    expect((await pulls.diff("github.com/northwind/billing-svc#21", "stack")).head_sha).toBeNull();
    // The commit the person read, so a whole stack's review can be pinned to it.
    expect(pulls.readHead("github.com/northwind/billing-svc#22")).toBe(pushed);
  });

  test("a head the forge did not pin down is asked again, not kept; an answer older than the last head read is not served", async () => {
    const f = forge(stackAnswer);
    const pulls = createInboxPulls({ run: f.run });
    await pulls.list([{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }]);
    const key = "github.com/northwind/billing-svc#22";
    const newer = "b".repeat(40);
    f.heads = ["", ""];
    expect((await pulls.diff(key, "layer")).head_sha).toBeNull();
    f.heads = [newer, newer];
    expect((await pulls.diff(key, "layer")).head_sha).toBe(newer);
    const old = "c".repeat(40);
    f.heads = [old, old];
    expect((await pulls.diff(key, "stack")).head_sha).toBe(old);
    // This scope's cached answer named another head than the last one read: asked again.
    f.heads = [newer, newer];
    expect((await pulls.diff(key, "layer")).head_sha).toBe(newer);
    expect(f.heads).toEqual([]);
  });

  test("a file read naming the head it was drawn from reuses that diff at any age, and reads at once share one", async () => {
    const f = forge(stackAnswer);
    let clock = 1_000_000;
    const pulls = createInboxPulls({ run: f.run, now: () => clock });
    await pulls.list([{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }]);
    const key = "github.com/northwind/billing-svc#22";
    const head = "b".repeat(40);
    f.heads = [head, head];
    const start = f.calls.length;
    expect((await pulls.diff(key, "layer")).head_sha).toBe(head);
    const one = f.calls.length - start;
    clock += INBOX_PULL_DIFF_FRESH_MS * 3;
    const pinnedAt = f.calls.length;
    expect((await pulls.diff(key, "layer", undefined, head)).head_sha).toBe(head);
    expect(f.calls.length).toBe(pinnedAt);
    f.heads = [head, head];
    const together = f.calls.length;
    const answers = await Promise.all([pulls.diff(key, "layer"), pulls.diff(key, "layer"), pulls.diff(key, "layer")]);
    expect(answers.map((answer) => answer.head_sha)).toEqual([head, head, head]);
    expect(f.calls.length - together).toBe(one);
  });

  test("a label moving updated_at reads nothing again; a new head does", async () => {
    const at = (updatedAt: string, headRefOid: string) => answerOf([ghPull(21, { headRefName: "feat", baseRefName: "charge-client", updatedAt, headRefOid })], [], [ghPull(20, { state: "MERGED", headRefName: "charge-client", mergedAt: "2026-11-02T10:00:00Z" })]);
    let answer = at("2026-11-03T10:00:00Z", "a".repeat(40));
    const f = forge();
    const run: typeof f.run = async (cli, args, env) => {
      if (cli === "gh" && args.includes("graphql")) {
        f.calls.push({ cli, args });
        return { stdout: JSON.stringify(answer), stderr: "", exitCode: 0 };
      }
      return f.run(cli, args, env);
    };
    let clock = 1_000_000;
    const pulls = createInboxPulls({ run, now: () => clock });
    const repos = [{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }];
    const reread = async (next: unknown) => {
      answer = next as typeof answer;
      clock += INBOX_PULLS_FRESH_MS;
      await pulls.list(repos);
    };
    await pulls.list(repos);
    await pulls.diff("github.com/northwind/billing-svc#21", "stack");
    await reread(at("2026-11-03T11:00:00Z", "a".repeat(40)));
    const asked = f.calls.length;
    await pulls.diff("github.com/northwind/billing-svc#21", "stack");
    expect(f.calls.length).toBe(asked);
    await reread(at("2026-11-03T12:00:00Z", "b".repeat(40)));
    const before = f.calls.length;
    await pulls.diff("github.com/northwind/billing-svc#21", "stack");
    expect(f.calls.length).toBe(before + 3);
  });

  test("the lowest open layer's base gone (a merged branch deleted): the stack's own base", async () => {
    const f = forge(stackAnswer);
    const run: typeof f.run = async (cli, args, env) => {
      if (args[3]?.includes("compare/charge-client...")) {
        f.calls.push({ cli, args });
        return { stdout: "", stderr: "gh: Not Found (HTTP 404)", exitCode: 1 };
      }
      return f.run(cli, args, env);
    };
    const pulls = createInboxPulls({ run });
    await pulls.list([{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }]);
    const answer = await pulls.diff("github.com/northwind/billing-svc#21", "stack");
    expect(answer.base).toBe("main");
    expect(f.calls.filter((c) => c.args[0] === "api" && c.args[1] === "--hostname" && !c.args.includes("--jq")).map((c) => c.args[3])).toEqual([
      "repos/northwind/billing-svc/compare/charge-client...feat",
      "repos/northwind/billing-svc/compare/main...feat",
    ]);
  });

  test("GitLab: a fork layer's whole stack compares in the fork's project, from the target project's base", async () => {
    const mr = {
      iid: "5", title: "MR 5", webUrl: "https://gitlab.com/northwind/ledger/-/merge_requests/5", state: "opened", draft: false, updatedAt: "2026-11-03T10:00:00Z", mergedAt: null,
      sourceBranch: "feat", targetBranch: "main", approved: false, detailedMergeStatus: "NOT_APPROVED", diffStatsSummary: { additions: 1, deletions: 0, fileCount: 1 },
      headPipeline: null, project: { fullPath: "northwind/ledger" }, sourceProject: { fullPath: "dana/ledger" }, author: { username: "dana" }, approvedBy: { nodes: [] }, reviewers: { nodes: [] },
    };
    const compare = { diffs: [{ old_path: "a.ts", new_path: "a.ts", diff: "@@ -1 +1 @@\n-old\n+new\n", new_file: false, renamed_file: false, deleted_file: false }] };
    const calls: string[][] = [];
    const run = async (cli: string, args: string[]) => {
      calls.push([cli, ...args]);
      if (cli === "glab" && args[0] === "auth") return { stdout: "  ✓ Logged in to gitlab.com as dana", stderr: "", exitCode: 0 };
      if (cli === "glab" && args.includes("graphql")) return { stdout: JSON.stringify({ data: { currentUser: { username: "dana", requested: { nodes: [] }, authored: { nodes: [mr] }, merged: { nodes: [] } } } }), stderr: "", exitCode: 0 };
      if (args[3] === "projects/northwind%2Fledger/merge_requests/5") return { stdout: JSON.stringify({ sha: "f".repeat(40), source_project_id: 77, target_project_id: 12 }), stderr: "", exitCode: 0 };
      if (args[3]?.startsWith("projects/77/repository/compare?")) return { stdout: JSON.stringify(compare), stderr: "", exitCode: 0 };
      return { stdout: "", stderr: "404 Not Found", exitCode: 1 };
    };
    const pulls = createInboxPulls({ run: run as never });
    expect((await pulls.list([{ host: "gitlab.com", repo: "northwind/ledger", project_id: "prj_1" }])).pulls).toHaveLength(1);
    const answer = await pulls.diff("gitlab.com/northwind/ledger#5:pull", "stack");
    expect(calls.filter((c) => c[4]?.includes("/compare")).map((c) => c[4])).toEqual(["projects/77/repository/compare?from=main&to=feat&from_project_id=12&straight=false"]);
    expect(answer).toMatchObject({ head: "dana:feat", head_sha: "f".repeat(40) });
    expect(answer.patch).toContain("+new");
  });

  describe("the PR's description", () => {
    const repos = [{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }];
    const KEY = "github.com/northwind/billing-svc#412";
    const reads = (f: Forge) => f.calls.filter((c) => c.args.includes("--jq"));

    test("comes with the head read a layer already makes: no extra call", async () => {
      const f = forge();
      f.bodies["412"] = "  ## Why\n\nThe schedule table.\n";
      const pulls = createInboxPulls({ run: f.run });
      await pulls.list(repos);
      const before = f.calls.length;
      const answer = await pulls.diff(KEY, "layer");
      expect(answer.description).toBe("## Why\n\nThe schedule table.");
      expect(answer.head_sha).toBe("412".padStart(40, "a"));
      // Its head, its patch, its head again.
      expect(f.calls.length).toBe(before + 3);
    });

    test("none, or only whitespace, comments or a rule, is null", async () => {
      for (const body of [null, "", "  \n\t ", "<!-- one -->\n\n<!-- two -->", "<!-- Describe your change.\n\nFixes #: -->", "---", "<!-- x -->\n\n***\n"]) {
        const f = forge();
        f.bodies["412"] = body;
        const pulls = createInboxPulls({ run: f.run });
        await pulls.list(repos);
        expect((await pulls.diff(KEY, "layer")).description).toBeNull();
      }
    });

    test("an HTML comment is gone wherever it starts, a blank line in it or not; in code it is the code", async () => {
      const cases: [string, string][] = [
        ["<!-- Describe your change here.\n\nFixes #: -->\n\nThe schedule.", "The schedule."],
        ["Before <!-- one line --> after.", "Before  after."],
        ["Before <!-- spans\nlines --> after.", "Before \n after."],
        ["The schedule.\n\n<!-- never closed\n\nnor seen", "The schedule."],
        ["Use `<!-- this -->` here.", "Use `<!-- this -->` here."],
        ["```html\n<!-- kept -->\n```\n\n<!-- gone -->\nThe end.", "```html\n<!-- kept -->\n```\n\n\nThe end."],
        ["~~~\n```\n<!-- kept -->\n~~~", "~~~\n```\n<!-- kept -->\n~~~"],
        ["Text.\n\n    <!-- indented code -->", "Text.\n\n    <!-- indented code -->"],
        ["A stray <!-- mid-line, never closed.", "A stray <!-- mid-line, never closed."],
        ["<!-->\n\nThe schedule.", "The schedule."],
        ["<!--->\n\nThe schedule.", "The schedule."],
      ];
      for (const [body, shown] of cases) {
        const f = forge();
        f.bodies["412"] = body;
        const pulls = createInboxPulls({ run: f.run });
        await pulls.list(repos);
        expect((await pulls.diff(KEY, "layer")).description).toBe(shown);
      }
    });

    test("a whole stack's diff carries this layer's, from the head reads around its compare, and each layer has its own", async () => {
      const f = forge();
      f.bodies["412"] = "The schedule.";
      f.bodies["413"] = "The backoff.";
      const pulls = createInboxPulls({ run: f.run });
      await pulls.list(repos);
      const before = reads(f).length;
      expect((await pulls.diff(KEY, "stack")).description).toBe("The schedule.");
      expect(reads(f).length).toBe(before + 2);
      expect((await pulls.diff("github.com/northwind/billing-svc#413", "stack")).description).toBe("The backoff.");
      expect((await pulls.diff("github.com/northwind/billing-svc#413", "layer")).description).toBe("The backoff.");
    });

    test("a read that fails costs the description, never the diff", async () => {
      const f = forge();
      f.bodies["412"] = "The schedule.";
      for (const failed of [{ stdout: "", stderr: "HTTP 502", exitCode: 1 }, { stdout: "not json", stderr: "", exitCode: 0 }]) {
        const run: typeof f.run = async (cli, args, env) => (args.includes("--jq") ? failed : f.run(cli, args, env));
        for (const scope of ["layer", "stack"] as const) {
          const pulls = createInboxPulls({ run });
          await pulls.list(repos);
          const answer = await pulls.diff(KEY, scope);
          expect(answer.patch).toContain("diff of");
          expect(answer.description).toBeNull();
        }
      }
    });

    test("a reused answer reads nothing again", async () => {
      const f = forge();
      f.bodies["412"] = "The schedule.";
      const pulls = createInboxPulls({ run: f.run });
      await pulls.list(repos);
      await pulls.diff(KEY, "layer");
      const before = f.calls.length;
      expect((await pulls.diff(KEY, "layer")).description).toBe("The schedule.");
      expect(f.calls.length).toBe(before);
    });

    test("past the cap it is cut, and says so", async () => {
      const f = forge();
      f.bodies["412"] = "x".repeat(INBOX_PULL_DESCRIPTION_MAX_CHARS + 10);
      const pulls = createInboxPulls({ run: f.run });
      await pulls.list(repos);
      const { description } = await pulls.diff(KEY, "layer");
      expect(description!.length).toBe(INBOX_PULL_DESCRIPTION_MAX_CHARS + 3);
      expect(description!.endsWith("\n\n…")).toBe(true);
    });

    test("the list asks for no description and reads no PR, row by row", async () => {
      const f = forge();
      const pulls = createInboxPulls({ run: f.run });
      await pulls.list(repos);
      expect(GITHUB_PULLS_QUERY).not.toMatch(/\bbody\b/);
      expect(f.calls.filter((c) => c.args.includes("--hostname") && !c.args.includes("graphql"))).toEqual([]);
    });

    test("GitLab: the same read, its `description`", async () => {
      const f = gitlabForge();
      const endpoint = "projects/northwind%2Fdata%2Fledger/merge_requests/61";
      const run: typeof f.run = async (cli, args, env) =>
        args[3] === endpoint
          ? { stdout: JSON.stringify({ sha: "c".repeat(40), description: "Adds the CSV export.\n" }), stderr: "", exitCode: 0 }
          : args[3] === `${endpoint}/raw_diffs`
            ? { stdout: "a patch\n", stderr: "", exitCode: 0 }
            : f.run(cli, args, env);
      const pulls = createInboxPulls({ run });
      await pulls.list([{ host: "gitlab.com", repo: "northwind/data/ledger", project_id: "prj_1" }]);
      const answer = await pulls.diff("gitlab.com/northwind/data/ledger#61:pull", "layer");
      expect(answer.description).toBe("Adds the CSV export.");
      expect(answer.head_sha).toBe("c".repeat(40));
    });
  });

  describe("a GitLab layer whose raw diff endpoint is missing", () => {
    const endpoint = "projects/northwind%2Fdata%2Fledger/merge_requests/61";
    const pagedEndpoint = `${endpoint}/diffs?per_page=100`;
    const key = "gitlab.com/northwind/data/ledger#61:pull";
    const head = "c".repeat(40);
    const entry = (path: string) => ({
      old_path: path, new_path: path, new_file: false, deleted_file: false, renamed_file: false,
      diff: "@@ -1 +1 @@\n-before\n+after\n",
    });
    const pages = JSON.stringify([entry("ledger.py")]) + "\n" + JSON.stringify([entry("format.py")]);

    async function layer(
      { rawError = "glab: 404 Not Found (HTTP 404)", paged = pages, pagedError, listedHead = head, firstHead = head, lastHead = head, changesCount }:
      { rawError?: string; paged?: string; pagedError?: string; listedHead?: string; firstHead?: string | null; lastHead?: string; changesCount?: string } = {},
    ) {
      const f = gitlabForge(GL_MR(61, { diffHeadSha: listedHead }));
      let headReads = 0;
      f.rest = (cli, args) => {
        if (cli !== "glab" || args[2] !== "gitlab.com") return null;
        if (args[3] === endpoint) {
          const sha = headReads++ === 0 ? firstHead : lastHead;
          const counted = changesCount === undefined ? {} : { changes_count: changesCount };
          return sha
            ? { stdout: JSON.stringify({ sha, state: "opened", description: "Adds the ledger.", ...counted }), stderr: "", exitCode: 0 }
            : { stdout: "", stderr: "glab: 404 Not Found (HTTP 404)", exitCode: 1 };
        }
        if (args[3] === `${endpoint}/raw_diffs`) return { stdout: "", stderr: rawError, exitCode: 1 };
        if (args[3] === pagedEndpoint) return { stdout: paged, stderr: pagedError ?? "", exitCode: pagedError ? 1 : 0 };
        return null;
      };
      const pulls = createInboxPulls({ run: f.run });
      await pulls.list([{ host: "gitlab.com", repo: "northwind/data/ledger", project_id: "prj_1" }]);
      return {
        diff: () => pulls.diff(key, "layer"),
        pagedCalls: () => f.calls.filter(({ args }) => args[3] === pagedEndpoint),
      };
    }

    test("reads both pages through the same glab host and preserves the reviewed head", async () => {
      const { diff, pagedCalls } = await layer();
      const answer = await diff();
      expect(answer).toMatchObject({ head_sha: head, description: "Adds the ledger.", state: "open" });
      for (const path of ["ledger.py", "format.py"]) {
        expect(answer.patch).toContain(`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`);
      }
      expect(pagedCalls()).toEqual([{ cli: "glab", args: ["api", "--hostname", "gitlab.com", pagedEndpoint, "--paginate"] }]);
    });

    test.each(["HTTP 401 Unauthorized", "HTTP 403 Forbidden", "HTTP 429 Too Many Requests"])(
      "does not fall back on %s", async (rawError) => {
        const { diff, pagedCalls } = await layer({ rawError });
        await expect(diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
        expect(pagedCalls()).toEqual([]);
      },
    );

    test.each(["ERROR: 404 Not Found", "glab: 404 Project Not Found (HTTP 404)", "error: HTTP 404: 404 Not Found (https://gitlab.com/api/v4/projects/northwind%2Fdata%2Fledger/merge_requests/61/raw_diffs)"])(
      "falls back on %s", async (rawError) => {
        const { diff, pagedCalls } = await layer({ rawError });
        expect((await diff()).patch).toContain("diff --git a/format.py b/format.py\n");
        expect(pagedCalls()).toHaveLength(1);
      },
    );

    test("a repeated entry does not stand in for a missing file", async () => {
      const { diff } = await layer({ paged: JSON.stringify([entry("ledger.py"), entry("ledger.py")]), changesCount: "2" });
      await expect(diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
    });

    test("does not read a second diff endpoint when the merge request itself is missing", async () => {
      const { diff, pagedCalls } = await layer({ firstHead: null });
      await expect(diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
      expect(pagedCalls()).toEqual([]);
    });

    test("the existing byte cap also applies to the paginated response", async () => {
      const { diff } = await layer({ paged: "x".repeat(INBOX_PULL_DIFF_MAX_BYTES + 1) });
      await expect(diff()).rejects.toMatchObject({ code: "pull_diff_too_large" });
    });

    test("rejects malformed or incomplete fallback results", async () => {
      const heldBack = { ...entry("format.py"), diff: "", collapsed: true };
      for (const paged of ["not JSON", JSON.stringify([entry("ledger.py")]), JSON.stringify([entry("ledger.py"), heldBack])]) {
        const { diff } = await layer({ paged });
        await expect(diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
      }
    });

    test("refuses an empty added file that an older GitLab may have held back", async () => {
      const emptyAdded = { ...entry("seed.sql"), new_file: true, diff: "" };
      const { diff } = await layer({ paged: JSON.stringify([entry("ledger.py"), emptyAdded]) });
      await expect(diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
      const added = { ...entry("seed.sql"), new_file: true, diff: "@@ -0,0 +1 @@\n+insert into ledger\n" };
      const complete = await layer({ paged: JSON.stringify([entry("ledger.py"), added]) });
      expect((await complete.diff()).patch).toContain("+insert into ledger\n");
    });

    test("checks the count only against the head it describes", async () => {
      const paged = JSON.stringify([entry("ledger.py")]);
      const { diff } = await layer({ paged, listedHead: "b".repeat(40), changesCount: "1", rawError: "glab: Not Found (HTTP 404)" });
      const answer = await diff();
      expect(answer.head_sha).toBe(head);
      expect(answer.patch).toContain("+after\n");
    });

    test("refuses when a push since the list leaves GitLab's own count short", async () => {
      // The list (an older head) counted 2, which no longer applies; GitLab counts 3 for the head read now, 2 came.
      const stale = await layer({ listedHead: "b".repeat(40), changesCount: "3" });
      await expect(stale.diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
      // With no count for the head read now, nothing says every file came.
      const uncounted = await layer({ listedHead: "b".repeat(40) });
      await expect(uncounted.diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
      // GitLab's count is checked with the list's current one too.
      const short = await layer({ changesCount: "3" });
      await expect(short.diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
    });

    test("refuses a merge request GitLab stopped storing files for", async () => {
      const { diff } = await layer({ changesCount: "2+" });
      await expect(diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
    });

    test("refuses an empty renamed or deleted file that an older GitLab may have held back", async () => {
      const renamed = { ...entry("ledger_v2.py"), old_path: "ledger.py", renamed_file: true, diff: "" };
      const deleted = { ...entry("seed.sql"), deleted_file: true, diff: "" };
      for (const held of [renamed, deleted]) {
        const { diff } = await layer({ paged: JSON.stringify([entry("format.py"), held]) });
        await expect(diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
      }
      const withLines = { ...renamed, diff: "@@ -1 +1 @@\n-before\n+after\n" };
      const complete = await layer({ paged: JSON.stringify([entry("format.py"), withLines]) });
      expect((await complete.diff()).patch).toContain("rename from ledger.py\nrename to ledger_v2.py\n");
    });

    test("refuses when a page fails partway", async () => {
      const { diff } = await layer({ paged: JSON.stringify([entry("ledger.py")]), pagedError: "glab: 500 Internal Server Error (HTTP 500)" });
      await expect(diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
    });

    test("refuses when the head moves during the paged read", async () => {
      const { diff } = await layer({ lastHead: "d".repeat(40) });
      await expect(diff()).rejects.toMatchObject({ code: "pull_diff_failed" });
    });
  });

  test("a diff past the cap is refused as too large", async () => {
    const f = forge();
    const run: typeof f.run = async (cli, args, env) =>
      args[0] === "api" && args[1] === "--hostname" ? { stdout: "x".repeat(INBOX_PULL_DIFF_MAX_BYTES + 1), stderr: "", exitCode: 0 } : f.run(cli, args, env);
    const pulls = createInboxPulls({ run });
    await pulls.list([{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }]);
    await expect(pulls.diff("github.com/northwind/billing-svc#412", "layer")).rejects.toMatchObject({ code: "pull_diff_too_large" });
  });

  test("branch names a compare would misread are refused", () => {
    for (const bad of ["-x", "/x", "a..b", "a:b", "a~1", "a^", "a b", "a@{1}", ""]) expect(safeBranch(bad)).toBe(false);
    for (const good of ["retry/schedule", "feat-2", "release_1.2"]) expect(safeBranch(good)).toBe(true);
  });
});

// --- the worst-case stress test (break-ui on #2590): what the list must say when it can't read everything ---

describe("the worst case (break-ui on #2590)", () => {
  const repos = [{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }];

  test("a host that times out on the first read: marked unavailable with no last read (its PRs aren't shown); after one answer, failures keep it, told with that answer's time once sustained", async () => {
    let now = 1_000_000;
    const f = forge();
    // gh stopped at the list's time limit: nothing it said names a cause.
    f.fail = "context deadline exceeded";
    const pulls = createInboxPulls({ run: f.run, now: () => now });
    const first = await pulls.list(repos);
    expect(first.pulls).toEqual([]);
    expect(first.hosts).toEqual([{ cli: "gh", host: "github.com", login: null, error: "unavailable", others_pending: true }]);
    now += 31_000;
    f.fail = null;
    expect((await pulls.list(repos)).pulls).toHaveLength(3);
    const readAt = new Date(now).toISOString();
    now += INBOX_PULLS_FRESH_MS;
    f.fail = "GraphQL: API rate limit already exceeded for user ID 48213.";
    const limited = await pulls.list(repos);
    expect(limited.pulls).toHaveLength(3);
    // Told only once sustained: three in a row (the host held meanwhile counts) and no answer in the last 10 minutes.
    expect(limited.hosts[0]!.error).toBeUndefined();
    expect(limited.hosts[0]!.last_read).toBeUndefined();
    for (const wait of [60_000, 120_000, INBOX_PULLS_GOOD_RECENT_MS]) {
      now += wait;
      await pulls.list(repos);
    }
    const told = await pulls.list(repos);
    expect(told.pulls).toHaveLength(3);
    expect(told.hosts[0]).toMatchObject({ error: "rate_limited", last_read: readAt });
  });

  test("gh not installed is told apart from gh signed out; the host it would have asked is listed as unsigned", async () => {
    const missing: RefRunner = async (cli) => ({ stdout: "", stderr: `${cli}: not found`, exitCode: 127 });
    const none = await createInboxPulls({ run: missing }).list(repos);
    expect(none.clis).toEqual({ gh: "missing", glab: "missing" });
    expect(none.unsigned).toEqual(["github.com"]);
    const signedOut: RefRunner = async (cli) => ({ stdout: "", stderr: cli === "gh" ? "You are not logged into any GitHub hosts. To log in, run: gh auth login" : "No GitLab instance is authenticated", exitCode: 1 });
    const out = await createInboxPulls({ run: signedOut }).list(repos);
    expect(out.clis).toEqual({ gh: "signed_out", glab: "signed_out" });
    expect(out.unsigned).toEqual(["github.com"]);
    expect(out.hosts).toEqual([]);
  });

  test("more open PRs than the searches answer: the host says how many the list shows, of how many (searches limited to the projects)", async () => {
    const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => ghPull(from + i, { headRefName: `b${from + i}` }));
    const answer = { data: { viewer: { login: "dana" }, requested: { issueCount: 61, nodes: many(2000, 50) }, authored: { issueCount: 72, nodes: many(1000, 50) }, merged: { nodes: [] } } };
    const f = forge(answer);
    const listed = await createInboxPulls({ run: f.run }).list(repos);
    // The searches were limited to the project's repository (`repo:`): every PR they found is the project's.
    expect(f.graphql()[0]!.args.some((a) => a.startsWith("authored=") && a.includes(" repo:northwind/billing-svc"))).toBe(true);
    // Its link: the cut search, on the project's own pull requests page.
    expect(listed.hosts[0]!.capped).toEqual({ shown: 100, total: 133, url: expect.stringMatching(/^https:\/\/github\.com\/northwind\/billing-svc\/pulls\?q=.*review-requested/) });
    // Nothing left out: no count said.
    expect(parseGithubPulls(JSON.stringify(GH_ANSWER), "github.com")!.capped).toBeUndefined();
    expect((await createInboxPulls({ run: forge().run }).list(repos)).hosts[0]!.capped).toBeUndefined();
  });

  test("the count says what the list shows: searches not limited to the projects (GitLab) give no total", async () => {
    // jun's MRs: two found in the project, the rest of the 60 anywhere on gitlab.com.
    const answer = {
      data: {
        currentUser: {
          username: "dana",
          requested: { count: 40, nodes: [GL_MR(1), GL_MR(2, { project: { fullPath: "elsewhere/thing" }, webUrl: "https://gitlab.com/elsewhere/thing/-/merge_requests/2" })] },
          authored: { count: 20, nodes: [GL_MR(3, { author: { username: "dana" } })] },
          merged: { nodes: [] },
        },
      },
    };
    const parsed = parseGitlabPulls(JSON.stringify(answer), "gitlab.com")!;
    expect(parsed.capped).toEqual({ shown: 3, total: 60 });
    const run: RefRunner = async (cli, args) => {
      if (cli === "glab" && args[0] === "auth") return { stdout: "gitlab.com\n  ✓ Logged in to gitlab.com as dana (keyring)\n", stderr: "", exitCode: 0 };
      // Others has no answer (it failed): only the person's own searches' count is known.
      if (cli === "glab" && othersCall(args)) return { stdout: "", stderr: "boom", exitCode: 1 };
      if (cli === "glab" && args.includes("graphql")) return { stdout: JSON.stringify(answer), stderr: "", exitCode: 0 };
      return { stdout: "", stderr: "not logged in", exitCode: 1 };
    };
    const listed = await createInboxPulls({ run }).list([{ host: "gitlab.com", repo: "northwind/data/ledger", project_id: "prj_1" }]);
    expect(listed.pulls.map((p) => p.number).sort()).toEqual([1, 3]);
    // Two shown, not "3 of 60": how many of the other 57 are the project's is not known.
    expect(listed.hosts[0]!.capped).toEqual({ shown: 2, total: null });
  });

  test("two lists at once each keep their own CLI states: a second list never wipes what the first found", async () => {
    // gh is not installed. glab is signed in to gitlab.com, and its graphql answers only when let go. The first list
    // covers github.com (gh missing) and gitlab.com; while glab's graphql is held, a second list for gitlab.com starts.
    // Were the CLI states shared, the second would reset them and the first would say nothing of gh (which the window
    // reads as "gh isn't signed in").
    let letGo: () => void = () => {};
    const held = new Promise<void>((done) => (letGo = done));
    let graphqlAsked = false;
    const answer = { data: { currentUser: { username: "dana", requested: { nodes: [] }, authored: { nodes: [GL_MR(1, { author: { username: "dana" } })] }, merged: { nodes: [] } } } };
    const run: RefRunner = async (cli, args) => {
      if (cli === "gh") return { stdout: "", stderr: "gh: not found", exitCode: 127 };
      if (args[0] === "auth") return { stdout: "gitlab.com\n  ✓ Logged in to gitlab.com as dana (keyring)\n", stderr: "", exitCode: 0 };
      if (args.includes("graphql")) {
        graphqlAsked = true;
        await held;
        return { stdout: JSON.stringify(answer), stderr: "", exitCode: 0 };
      }
      return { stdout: "", stderr: "unexpected", exitCode: 1 };
    };
    const ledger = { host: "gitlab.com", repo: "northwind/data/ledger", project_id: "prj_2" };
    const pulls = createInboxPulls({ run });
    const firstList = pulls.list([...repos, ledger]);
    while (!graphqlAsked) await new Promise((done) => setTimeout(done, 1));
    const secondList = pulls.list([ledger]);
    await new Promise((done) => setTimeout(done, 5));
    letGo();
    const [first, second] = await Promise.all([firstList, secondList]);
    expect(first.clis.gh).toBe("missing");
    expect(first.clis.glab).toBe("signed_in");
    expect(first.unsigned).toEqual(["github.com"]);
    expect(second.clis).toEqual({ glab: "signed_in" });
    expect(second.unsigned).toEqual([]);
  });

  test("the repository's default branch is read (GitHub `defaultBranchRef`, GitLab `rootRef`); absent when the forge does not say", () => {
    const gh = parseGithubPulls(JSON.stringify(answerOf([ghPull(1, { baseRepository: { defaultBranchRef: { name: "next" } } }), ghPull(2)])), "github.com")!;
    expect(gh.pulls.find((p) => p.number === 1)!.default_branch).toBe("next");
    expect("default_branch" in gh.pulls.find((p) => p.number === 2)!).toBe(false);
    const gl = parseGitlabPulls(
      JSON.stringify({ data: { currentUser: { username: "dana", requested: { nodes: [] }, authored: { nodes: [GL_MR(4, { project: { fullPath: "northwind/data/ledger", repository: { rootRef: "trunk" } } })] }, merged: { nodes: [] } } } }),
      "gitlab.com",
    )!;
    expect(gl.pulls[0]!.default_branch).toBe("trunk");
  });

  test("authors' pictures stay on the server: only the authors of PRs the list shows, GitLab's relative paths made absolute", async () => {
    const gl = parseGitlabPulls(
      JSON.stringify({ data: { currentUser: { username: "dana", requested: { nodes: [GL_MR(5, { author: { username: "jun", avatarUrl: "/uploads/-/system/user/avatar/7/a.png" } })] }, authored: { nodes: [] }, merged: { nodes: [] } } } }),
      "gitlab.example.org",
    )!;
    expect(gl.avatars).toEqual({ jun: "https://gitlab.example.org/uploads/-/system/user/avatar/7/a.png" });
    const answer = answerOf(
      [ghPull(1, { author: { login: "dana", avatarUrl: "https://avatars.githubusercontent.com/u/1" } }), ghPull(9, { author: { login: "outsider", avatarUrl: "https://avatars.githubusercontent.com/u/9" }, repository: { nameWithOwner: "elsewhere/thing" } })],
      [ghPull(2, { author: { login: "tomas", avatarUrl: "https://avatars.githubusercontent.com/u/2" } })],
    );
    const pulls = createInboxPulls({ run: forge(answer).run });
    const listed = await pulls.list(repos);
    // The answer itself carries no URL: the window asks the Inbox.
    expect(JSON.stringify(listed)).not.toContain("avatars.githubusercontent.com");
    expect(pulls.avatarUrls("github.com")).toEqual({ dana: "https://avatars.githubusercontent.com/u/1", tomas: "https://avatars.githubusercontent.com/u/2" });
    expect(pulls.avatarUrls("gitlab.com")).toEqual({});
  });

  test("reviewers' and approvers' pictures come in the same read; only the people a listed PR names may be asked for", async () => {
    // GitLab: who approved and who was asked, each with a picture; a reviewer the forge gave no picture is left out.
    const gl = parseGitlabPulls(
      JSON.stringify({
        data: {
          currentUser: {
            username: "dana",
            requested: { nodes: [GL_MR(6, { approvedBy: { nodes: [{ username: "lena-v", avatarUrl: "/uploads/-/system/user/avatar/3/l.png" }] }, reviewers: { nodes: [{ username: "nina-k", avatarUrl: "https://gitlab.example.org/n.png" }, { username: "kai" }] } })] },
            authored: { nodes: [] },
            merged: { nodes: [] },
          },
        },
      }),
      "gitlab.example.org",
    )!;
    expect(gl.avatars).toEqual({ "lena-v": "https://gitlab.example.org/uploads/-/system/user/avatar/3/l.png", "nina-k": "https://gitlab.example.org/n.png" });
    // GitHub: a requested user and an approver have pictures; a team has none to ask for.
    const reviewed = ghPull(3, {
      author: { login: "tomas", avatarUrl: "https://avatars.githubusercontent.com/u/2" },
      reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "nina-k", avatarUrl: "https://avatars.githubusercontent.com/u/5" } }, { requestedReviewer: { __typename: "Team", slug: "platform" } }] },
      latestReviews: { nodes: [{ state: "APPROVED", author: { login: "lena-v", avatarUrl: "https://avatars.githubusercontent.com/u/6" } }] },
    });
    const outside = ghPull(9, { reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "outsider", avatarUrl: "https://avatars.githubusercontent.com/u/9" } }] }, repository: { nameWithOwner: "elsewhere/thing" } });
    const pulls = createInboxPulls({ run: forge(answerOf([reviewed, outside])).run });
    const listed = await pulls.list(repos);
    expect(JSON.stringify(listed)).not.toContain("avatars.githubusercontent.com");
    const urls = pulls.avatarUrls("github.com");
    expect(urls).toMatchObject({ tomas: "https://avatars.githubusercontent.com/u/2", "nina-k": "https://avatars.githubusercontent.com/u/5", "lena-v": "https://avatars.githubusercontent.com/u/6" });
    expect(urls.outsider).toBeUndefined();
    expect(urls.platform).toBeUndefined();
  });

  test("a conflicting PR says so (GitHub `mergeable`, GitLab `conflicts`); an unknown one says nothing", () => {
    const gh = parseGithubPulls(JSON.stringify(answerOf([ghPull(1, { mergeable: "CONFLICTING" }), ghPull(2, { mergeable: "UNKNOWN" }), ghPull(3, { mergeable: "MERGEABLE" })])), "github.com")!;
    const by = Object.fromEntries(gh.pulls.map((p) => [p.number, p]));
    expect(by[1]!.conflicts).toBe(true);
    expect(by[2]!.conflicts).toBeUndefined();
    expect(by[3]!.conflicts).toBe(false);
    const gl = parseGitlabPulls(JSON.stringify({ data: { currentUser: { username: "dana", requested: { nodes: [] }, authored: { nodes: [GL_MR(4, { conflicts: true })] }, merged: { nodes: [] } } } }), "gitlab.com")!;
    expect(gl.pulls[0]!.conflicts).toBe(true);
  });

  test("a non-ASCII branch (a valid git branch) is compared, percent-encoded; one git refuses is still refused and runs nothing", async () => {
    const answer = answerOf([
      ghPull(330, { headRefName: "übersetzung/fehlermeldungen" }),
      ghPull(331, { headRefName: "fehlermeldungen-im-dashboard", baseRefName: "übersetzung/fehlermeldungen" }),
      ghPull(340, { headRefName: "bad..name" }),
      ghPull(341, { headRefName: "on-bad", baseRefName: "bad..name" }),
    ]);
    const f = forge(answer);
    const pulls = createInboxPulls({ run: f.run });
    await pulls.list(repos);
    const diff = await pulls.diff("github.com/northwind/billing-svc#331", "stack");
    expect(diff.patch).toBe("diff of repos/northwind/billing-svc/compare/main...fehlermeldungen-im-dashboard\n");
    await pulls.diff("github.com/northwind/billing-svc#330", "stack");
    expect(f.calls.filter((c) => !c.args.includes("--jq")).at(-1)!.args[3]).toBe("repos/northwind/billing-svc/compare/main...%C3%BCbersetzung/fehlermeldungen");
    const before = f.calls.length;
    await expect(pulls.diff("github.com/northwind/billing-svc#340", "stack")).rejects.toMatchObject({ code: "pull_diff_failed" });
    expect(f.calls.length).toBe(before);
    for (const bad of ["-x", "a..b", "a:b", "a~1", "a b", "a@{1}", "x.lock", "a//b", "‮evil", ""]) expect(compareBranch(bad)).toBe(false);
    for (const good of ["übersetzung/fehlermeldungen", "日本語/ブランチ", "feat#12", "release/2026.10"]) expect(compareBranch(good)).toBe(true);
  });

  test("the last words keep code as written: no underscore or backtick turned into a space", () => {
    expect(previewOf("Layer 3 fails `settle_batch()` on EUR→JPY. Rebased from `main`.")).toBe("Layer 3 fails settle_batch() on EUR→JPY. Rebased from main.");
    expect(previewOf("## Status\n\n> **Done:** the _retry_ layer, see [the PR](https://x.test/1)\n- one\n- two")).toBe("Status Done: the retry layer, see the PR one two");
    expect(previewOf("snake_case_name and 2*3*4")).toBe("snake_case_name and 2*3*4");
  });

  test("a hand-off not yet answered: a session gone is ended, one the Inbox launched is still starting", () => {
    const messages = new Map<string, unknown>([
      ["t_gone", { id: "t_gone", thread_id: "t_gone", author: { kind: "person" }, to: { host: "pi", session: "ses_gone" } }],
      ["t_launched", { id: "t_launched", thread_id: "t_launched", author: { kind: "person" }, to: { host: "claude-code", session: "ses_new" }, launch: { id: "l" } }],
    ]);
    const store = {
      threadsOf: () => [],
      threadMessageIds: (thread: string) => [thread],
      message: (id: string) => (messages.get(id) as never) ?? null,
      threadSubject: () => "Subject",
      threadProject: () => "prj_1",
      sessionLive: () => false,
    };
    expect(threadAgent(store, "t_gone")?.ended).toBe(true);
    expect(threadAgent(store, "t_launched")?.ended).toBeUndefined();
  });

  test("an agent that sent with a wake and polls no more is marked ended; a live one and an MCP-only one are not", () => {
    const pull = parseGithubPulls(JSON.stringify(answerOf([ghPull(1), ghPull(2), ghPull(3)])), "github.com")!.pulls;
    const message = (id: string, thread: string, n: number, session: string, wakes: boolean) => ({
      id,
      thread_id: thread,
      project_id: "prj_1",
      created_at: "2026-11-03T10:00:00.000Z",
      author: { kind: "agent", host: "opencode", session, name: "OpenCode" },
      body: `Up: https://github.com/northwind/billing-svc/pull/${n}`,
      ...(wakes ? { wakes: true } : {}),
    });
    const messages = new Map([
      ["m1", message("m1", "t1", 1, "ses_gone", true)],
      ["m2", message("m2", "t2", 2, "ses_live", true)],
      ["m3", message("m3", "t3", 3, "ses_mcp", false)],
    ]);
    const store = {
      threadsOf: () => [...messages.values()].map((m) => ({ thread_id: m.thread_id, last_at: m.created_at })),
      threadMessageIds: (thread: string) => [...messages.values()].filter((m) => m.thread_id === thread).map((m) => m.id),
      message: (id: string) => (messages.get(id) as never) ?? null,
      threadSubject: () => "Subject",
      threadProject: () => "prj_1",
      sessionLive: (session: string) => session === "ses_live",
    };
    const links = linkInboxPulls(pull, store, new Map([["github.com/northwind/billing-svc", ["prj_1"]]]));
    expect(links["github.com/northwind/billing-svc#1"]!.agent).toMatchObject({ session: "ses_gone", ended: true });
    expect(links["github.com/northwind/billing-svc#2"]!.agent!.ended).toBeUndefined();
    expect(links["github.com/northwind/billing-svc#3"]!.agent!.ended).toBeUndefined();
  });

  test("the thread's latest review names the session that sent it, so a PR verdict to another agent asks it for the whole change", () => {
    const pull = parseGithubPulls(JSON.stringify(answerOf([ghPull(1)])), "github.com")!.pulls;
    const guide = { sha256: "a", input_sha256: "b", bytes: 1, title: "Retries", sections: 2, files: 1, additions: 1, deletions: 0, review: true };
    const messages = new Map([
      ["m1", { id: "m1", thread_id: "t1", project_id: "prj_1", created_at: "2026-11-03T10:00:00.000Z", author: { kind: "agent", host: "claude-code", session: "ses_review", name: null }, body: "Up: https://github.com/northwind/billing-svc/pull/1", guide }],
      ["m2", { id: "m2", thread_id: "t1", project_id: "prj_1", created_at: "2026-11-03T11:00:00.000Z", author: { kind: "agent", host: "codex", session: "ses_next", name: null }, body: "I took this over." }],
    ]);
    const store = {
      threadsOf: () => [{ thread_id: "t1", last_at: "2026-11-03T11:00:00.000Z" }],
      threadMessageIds: () => ["m1", "m2"],
      message: (id: string) => (messages.get(id) as never) ?? null,
      threadSubject: () => "Subject",
      threadProject: () => "prj_1",
    };
    const link = linkInboxPulls(pull, store, new Map([["github.com/northwind/billing-svc", ["prj_1"]]]))["github.com/northwind/billing-svc#1"]!;
    expect(link.guide).toMatchObject({ message_id: "m1", review: true, session: "ses_review" });
    expect(link.agent?.session).toBe("ses_next");
  });
});

describe("the searches (scoped to the projects' repositories)", () => {
  test("repo: qualifiers, newest first; past GitHub's limit, split into groups, never unscoped", () => {
    const own = githubPullSearches(Date.parse("2026-11-03T00:00:00Z"), ["northwind/billing-svc", "Northwind/Web-App"]);
    expect(own).toHaveLength(1);
    for (const q of Object.values(own[0]!)) {
      expect(q).toContain("sort:updated-desc");
      expect(q).toContain("repo:northwind/billing-svc repo:northwind/web-app");
      expect(q.length).toBeLessThanOrEqual(GITHUB_SEARCH_MAX_CHARS);
    }
    expect(own[0]!.assigned).toContain("assignee:@me");
    const many = Array.from({ length: 12 }, (_, i) => `northwind/service-number-${i}`);
    const groups = githubPullSearches(0, many);
    expect(groups.length).toBeGreaterThan(1);
    for (const set of groups) for (const q of Object.values(set)) expect(q).toContain("repo:");
  });

  test("Others: never unscoped, at most a dozen searches under GitHub's limit, the repositories in the order given (each once); none without repositories", () => {
    const many = Array.from({ length: 500 }, (_, i) => `northwind/service-number-${i}`);
    const { searches, covered } = githubOthersSearches(many);
    expect(searches).toHaveLength(INBOX_PULLS_OTHERS_GROUPS_MAX);
    const named: string[] = [];
    for (const q of searches) {
      expect(q.length).toBeLessThanOrEqual(GITHUB_SEARCH_MAX_CHARS);
      expect(q).toMatch(/^is:pr is:open archived:false sort:updated-desc repo:/);
      expect(q).not.toContain("@me");
      named.push(...q.split(" ").filter((t) => t.startsWith("repo:")));
    }
    // The first repositories (the most active, as the reader orders them), each once; the rest not read.
    expect(named.sort()).toEqual(covered.map((r) => `repo:${r}`).sort());
    expect(covered).toEqual(many.slice(0, covered.length));
    expect(covered.length).toBeLessThan(many.length);
    const few = githubOthersSearches(["northwind/a", "northwind/b"]);
    expect(few).toEqual({ searches: ["is:pr is:open archived:false sort:updated-desc repo:northwind/a repo:northwind/b"], covered: ["northwind/a", "northwind/b"] });
    expect(githubOthersSearches([])).toEqual({ searches: [], covered: [] });
  });

  test("GitLab Others: a few projects to a query, at most a few queries, numbered across them; a path is only ever a string", () => {
    const projects = Array.from({ length: 100 }, (_, i) => `northwind/p-${i}`);
    const { queries, covered } = gitlabOthersQueries(projects);
    expect(queries).toHaveLength(INBOX_PULLS_OTHERS_CALLS_MAX);
    expect(covered).toEqual(projects.slice(0, GITLAB_PROJECTS_PER_QUERY * INBOX_PULLS_OTHERS_CALLS_MAX));
    for (const q of queries) expect(q).toContain("currentUser { username }");
    expect(queries[1]).toContain(`p${GITLAB_PROJECTS_PER_QUERY}: project(fullPath: "northwind/p-${GITLAB_PROJECTS_PER_QUERY}")`);
    expect(gitlabOthersQueries(['a/b") { x } q: project(fullPath: "c']).queries[0]).toContain('p0: project(fullPath: "a/bxqprojectfullpathc")');
    expect(gitlabOthersQueries([]).queries).toEqual([]);
  });

  test("the most recently active repositories first, then the ones nothing is known of, by name", () => {
    const pulls = [
      { repo: "northwind/old", updated_at: "2026-10-01T00:00:00Z" },
      { repo: "Northwind/Hot", updated_at: "2026-11-03T00:00:00Z" },
      { repo: "northwind/old", updated_at: "2026-10-20T00:00:00Z" },
    ];
    expect(byActivity(["northwind/zeta", "northwind/old", "northwind/alpha", "northwind/hot"], pulls)).toEqual(["northwind/hot", "northwind/old", "northwind/alpha", "northwind/zeta"]);
  });

  test("the person's own query carries the projects' repositories and nothing of Others; Others is its own call", async () => {
    const w = await world({ codeReview: true });
    await w.send("Hello.", "hello");
    await w.pulls();
    const args = w.forge.graphql()[0]!.args;
    expect(args.find((a) => a.startsWith("authored="))).toContain("repo:northwind/billing-svc");
    expect(args.find((a) => a.startsWith("assigned="))).toContain("assignee:@me");
    expect(args.some((a) => a.startsWith("others"))).toBe(false);
    expect(args.find((a) => a.startsWith("query="))).not.toContain("others0");
    const others = w.forge.others();
    expect(others).toHaveLength(1);
    expect(others[0]!.args.find((a) => a.startsWith("others0="))).toContain("repo:northwind/billing-svc");
    expect(others[0]!.args.some((a) => a.startsWith("others1="))).toBe(false);
  });

  test("the route honours ?others=1: with the Others view open, Others is read as the list is; without it, not before 5 min", async () => {
    const w = await world({ codeReview: true });
    await w.send("Hello.", "hello");
    await w.pulls();
    await settle();
    expect(w.forge.others()).toHaveLength(1);
    setSystemTime(new Date(Date.now() + INBOX_PULLS_FRESH_MS + 1_000));
    try {
      await w.pulls();
      expect(w.forge.graphql()).toHaveLength(2);
      expect(w.forge.others()).toHaveLength(1);
      await w.pulls("?others=1");
      expect(w.forge.others()).toHaveLength(2);
    } finally {
      setSystemTime();
    }
  });
});

describe("Mine, To review and Others (the list's filters)", () => {
  const repos = [{ host: "github.com", repo: "northwind/billing-svc", project_id: "prj_1" }];
  const othersOf = (issueCount: number, nodes: unknown[]) => ({ data: { viewer: { login: "dana" }, others0: { issueCount, nodes } } });

  test("GitHub: Others' PRs are neither the person's nor asked of them; the person's own lists say what one is to them", async () => {
    const own = {
      data: {
        viewer: { login: "dana" },
        requested: { nodes: [ghPull(880, { author: { login: "tomas" } })] },
        assigned: { nodes: [ghPull(891, { author: { login: "jun" } })] },
        authored: { nodes: [ghPull(412)] },
        merged: { nodes: [] },
      },
    };
    const others = othersOf(4, [ghPull(900, { author: { login: "mei" } }), ghPull(880, { author: { login: "tomas" } }), ghPull(891, { author: { login: "jun" } }), ghPull(412)]);
    const parsed = parseGithubPulls(JSON.stringify(others), "github.com", "others")!;
    expect(parsed.open_total).toBe(4);
    expect(parsed.pulls.every((p) => !p.requested && !p.assigned)).toBe(true);
    // The person's own answer read as Others: nothing of theirs is taken from it.
    expect(parseGithubPulls(JSON.stringify(own), "github.com", "others")!.pulls).toEqual([]);
    const f = forge(own);
    f.othersAnswer = others;
    const listed = await listSettled(createInboxPulls({ run: f.run }), repos);
    const by = Object.fromEntries(listed.pulls.map((p) => [p.number, p]));
    expect(listed.pulls).toHaveLength(4);
    expect(by[900]).toMatchObject({ mine: false, requested: false });
    expect(by[900]!.assigned).toBeUndefined();
    expect(by[880]).toMatchObject({ mine: false, requested: true });
    expect(by[891]).toMatchObject({ mine: false, requested: false, assigned: true });
    expect(by[412]).toMatchObject({ mine: true, requested: false });
  });

  test("GitLab: the projects' MRs merge across the Others queries; the person's own lists keep assigned", () => {
    const user = { data: { currentUser: { username: "dana", requested: { nodes: [] }, authored: { nodes: [] }, assigned: { nodes: [GL_MR(64)] }, merged: { nodes: [] } } } };
    const first = { data: { currentUser: { username: "dana" }, p0: { mergeRequests: { count: 2, nodes: [GL_MR(64), GL_MR(58)] } } } };
    const more = { data: { currentUser: { username: "dana" }, p1: { mergeRequests: { count: 3, nodes: [GL_MR(7, { project: { fullPath: "northwind/web" }, webUrl: "https://gitlab.com/northwind/web/-/merge_requests/7" })] } } } };
    const parsed = parseGitlabPulls([JSON.stringify(first), JSON.stringify(more)], "gitlab.com", "others")!;
    expect(parsed.pulls.map((p) => p.number).sort((a, b) => a - b)).toEqual([7, 58, 64]);
    expect(parsed.open_total).toBe(5);
    // One query's answer not one: the whole Others read is not.
    expect(parseGitlabPulls([JSON.stringify(first), "not json"], "gitlab.com", "others")).toBeNull();
    expect(parseGitlabPulls(JSON.stringify(user), "gitlab.com")!.pulls[0]).toMatchObject({ assigned: true, mine: false });
  });

  test("a GraphQL error is a failed read, even with data: the last answer stays, never a list missing a part", async () => {
    const withError = { ...GH_ANSWER, errors: [{ type: "RESOURCE_LIMITS_EXCEEDED", path: ["authored"], message: "Resource limits exceeded" }] };
    expect(parseGithubPulls(JSON.stringify(withError), "github.com")).toBeNull();
    expect(parseGitlabPulls(JSON.stringify({ data: { currentUser: { username: "dana" } }, errors: [{ message: "Query has complexity of 300" }] }), "gitlab.com")).toBeNull();
    let now = 1_000_000;
    let answer: unknown = GH_ANSWER;
    const f = forge();
    const run: RefRunner = async (cli, args, env) =>
      cli === "gh" && args.includes("graphql") && !othersCall(args) ? (f.calls.push({ cli, args }), { stdout: JSON.stringify(answer), stderr: "", exitCode: 0 }) : f.run(cli, args, env);
    const pulls = createInboxPulls({ run, now: () => now });
    expect((await pulls.list(repos)).pulls).toHaveLength(3);
    answer = withError;
    now += INBOX_PULLS_FRESH_MS;
    const failed = await pulls.list(repos);
    // A failed read: the last answer stays (told only once sustained).
    expect(failed.hosts[0]!.error).toBeUndefined();
    expect(f.graphql()).toHaveLength(2);
    expect(failed.pulls).toHaveLength(3);
  });

  test("Others failing (an error, a GraphQL error) never fails the person's own lists; its last answer stays", async () => {
    let now = 1_000_000;
    const f = forge();
    f.othersAnswer = othersOf(1, [ghPull(900, { author: { login: "mei" } })]);
    const pulls = createInboxPulls({ run: f.run, now: () => now });
    const first = await listSettled(pulls, repos);
    expect(first.pulls.map((p) => p.number).sort()).toEqual([412, 413, 880, 900]);

    // Others answers a GraphQL error: the own lists are read and shown; Others' last answer is kept (a recent one: no
    // word of the failure until it is sustained).
    f.othersAnswer = { ...othersOf(1, []), errors: [{ type: "RESOURCE_LIMITS_EXCEEDED", message: "Resource limits exceeded" }] };
    now += INBOX_PULLS_OTHERS_FRESH_MS;
    const second = await listSettled(pulls, repos);
    expect(f.graphql()).toHaveLength(2);
    expect(f.others()).toHaveLength(2);
    expect(second.hosts[0]!.error).toBeUndefined();
    expect(second.hosts[0]!.others_error).toBeUndefined();
    expect(second.pulls.map((p) => p.number).sort()).toEqual([412, 413, 880, 900]);

    // Others never answered at all: the own lists stand alone, and the host says Others is missing (no last read).
    const fresh = forge();
    fresh.othersFail = "HTTP 502: Bad Gateway";
    const alone = await listSettled(createInboxPulls({ run: fresh.run }), repos);
    expect(alone.pulls).toHaveLength(3);
    expect(alone.hosts[0]!.error).toBeUndefined();
    expect(alone.hosts[0]!.others_error).toBe("unavailable");
    expect(alone.hosts[0]!.others_last_read).toBeUndefined();
  });

  test("a hung Others read never holds the list: the own lists answer at once (the real deadline), Others' last answer with them", async () => {
    let now = 1_000_000;
    const f = forge();
    f.othersAnswer = othersOf(1, [ghPull(900, { author: { login: "mei" } })]);
    let hang = false;
    let letGo: () => void = () => {};
    const hung = new Promise<void>((done) => (letGo = done));
    const run: RefRunner = async (cli, args, env) => {
      if (othersCall(args) && hang) await hung;
      return f.run(cli, args, env);
    };
    const pulls = createInboxPulls({ run, now: () => now });
    try {
      await listSettled(pulls, repos);
      hang = true;
      now += INBOX_PULLS_OTHERS_FRESH_MS;
      const started = performance.now();
      const listed = await pulls.list(repos, { refresh: true, others: true });
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(f.graphql()).toHaveLength(2);
      // The own lists, and Others' last answer (#900), while the new Others read hangs.
      expect(listed.pulls.map((p) => p.number).sort()).toEqual([412, 413, 880, 900]);
      expect(listed.hosts[0]).toMatchObject({ others_pending: true });
      expect(listed.hosts[0]!.error).toBeUndefined();
    } finally {
      letGo();
    }
  });

  test("an Others call has its own deadline: past it, Others (never read) is said as failed and is not asked again within its backoff", async () => {
    const f = forge();
    let asked = 0;
    let letGo: () => void = () => {};
    const hung = new Promise<void>((done) => (letGo = done));
    const run: RefRunner = async (cli, args, env) => {
      if (othersCall(args)) {
        asked += 1;
        // Hangs past the deadline.
        await hung;
      }
      return f.run(cli, args, env);
    };
    const realSetTimeout = globalThis.setTimeout;
    // The deadline's timer fires at once; every other timer as asked.
    globalThis.setTimeout = ((fn: () => void, ms?: number) => realSetTimeout(fn, ms === INBOX_PULLS_OTHERS_DEADLINE_MS ? 1 : ms)) as unknown as typeof setTimeout;
    try {
      const pulls = createInboxPulls({ run });
      const first = await pulls.list(repos);
      expect(first.pulls).toHaveLength(3);
      expect(first.hosts[0]).toMatchObject({ others_pending: true });
      await new Promise((done) => realSetTimeout(done, 20));
      const listed = await pulls.list(repos);
      expect(asked).toBe(1);
      expect(listed.pulls).toHaveLength(3);
      expect(listed.hosts[0]!.error).toBeUndefined();
      expect(listed.hosts[0]!.others_error).toBe("unavailable");
      expect(listed.hosts[0]!.others_pending).toBeUndefined();
    } finally {
      globalThis.setTimeout = realSetTimeout;
      letGo();
    }
  });

  test("Others is read every 5 min at most, or as often as the list while the Others view is open; a new repository set reads it again", async () => {
    let now = 1_000_000;
    const f = forge();
    const pulls = createInboxPulls({ run: f.run, now: () => now });
    await pulls.list(repos);
    expect(f.others()).toHaveLength(1);
    now += INBOX_PULLS_FRESH_MS;
    await pulls.list(repos, { refresh: true });
    expect(f.graphql()).toHaveLength(2);
    expect(f.others()).toHaveLength(1);
    // The Others view is open: Others is read as the list is.
    now += INBOX_PULLS_FRESH_MS;
    await pulls.list(repos, { others: true });
    expect(f.others()).toHaveLength(2);
    await pulls.list(repos, { others: true });
    expect(f.others()).toHaveLength(2);
    // The view closed: the 5 minutes again.
    now += INBOX_PULLS_FRESH_MS;
    await pulls.list(repos);
    expect(f.others()).toHaveLength(2);
    now += INBOX_PULLS_OTHERS_FRESH_MS;
    await pulls.list(repos);
    expect(f.others()).toHaveLength(3);
    await pulls.list([...repos, { host: "github.com", repo: "northwind/web-app", project_id: "prj_2" }]);
    expect(f.others()).toHaveLength(4);
  });

  test("a big Others read is bounded: 500 repositories, at most a dozen searches two to a call, the most active repositories first", async () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ host: "github.com", repo: `northwind/service-number-${i}`, project_id: "prj_1" }));
    // The person's own PR is in the last repository by name: the most active, so it is searched first.
    const hot = many.at(-1)!.repo;
    const f = forge({ data: { viewer: { login: "dana" }, requested: { nodes: [] }, authored: { nodes: [ghPull(412, { repository: { nameWithOwner: hot }, url: `https://github.com/${hot}/pull/412` })] }, assigned: { nodes: [] }, merged: { nodes: [] } } });
    const listed = await listSettled(createInboxPulls({ run: f.run }), many);
    const others = f.others();
    expect(others.length).toBeLessThanOrEqual(Math.ceil(INBOX_PULLS_OTHERS_GROUPS_MAX / 2));
    for (const call of others) expect(call.args.filter((a) => /^others\d+=/.test(a)).length).toBeLessThanOrEqual(2);
    const searches = others.flatMap((call) => call.args.filter((a) => /^others\d+=/.test(a)));
    expect(searches.length).toBeLessThanOrEqual(INBOX_PULLS_OTHERS_GROUPS_MAX);
    expect(searches[0]).toContain(`repo:${hot} `);
    // Not every repository was read: how many open PRs there are is not known.
    // Only Others left PRs out: the person's own lists are whole (`of: "others"`).
    expect(listed.hosts[0]!.capped).toEqual({ shown: 1, total: null, of: "others" });
  });

  test("the Others count is the whole when every repository was searched: more open PRs than came back says how many the list shows, of how many", async () => {
    const many = Array.from({ length: 100 }, (_, i) => ghPull(3000 + i, { author: { login: "mei" }, headRefName: `o${i}` }));
    const own = { data: { viewer: { login: "dana" }, requested: { nodes: [] }, authored: { nodes: [ghPull(412)] }, assigned: { nodes: [] }, merged: { nodes: [] } } };
    const f = forge(own);
    f.othersAnswer = othersOf(140, many);
    expect((await listSettled(createInboxPulls({ run: f.run }), repos)).hosts[0]!.capped).toEqual({ shown: 101, total: 140, of: "others", url: expect.stringMatching(/^https:\/\/github\.com\/northwind\/billing-svc\/pulls\?q=/) });
    const all = forge(own);
    all.othersAnswer = othersOf(2, [ghPull(900, { author: { login: "mei" } }), ghPull(412)]);
    expect((await listSettled(createInboxPulls({ run: all.run }), repos)).hosts[0]!.capped).toBeUndefined();
  });

  test("a new set of repositories whose Others read fails shows no count from the old set", async () => {
    const many = Array.from({ length: 100 }, (_, i) => ghPull(3000 + i, { author: { login: "mei" }, headRefName: `o${i}` }));
    const own = { data: { viewer: { login: "dana" }, requested: { nodes: [] }, authored: { nodes: [ghPull(412)] }, assigned: { nodes: [] }, merged: { nodes: [] } } };
    const f = forge(own);
    f.othersAnswer = othersOf(140, many);
    const pulls = createInboxPulls({ run: f.run });
    expect((await listSettled(pulls, repos)).hosts[0]!.capped).toEqual({ shown: 101, total: 140, of: "others", url: expect.stringMatching(/^https:\/\/github\.com\/northwind\/billing-svc\/pulls\?q=/) });
    f.othersFail = "HTTP 502: Bad Gateway";
    const more = [...repos, { host: "github.com", repo: "northwind/web-app", project_id: "prj_2" }];
    const after = await listSettled(pulls, more);
    // The old set's answer holds nothing of the new project: its first failure is told, with no count from the old set.
    expect(after.hosts[0]!.others_error).toBe("unavailable");
    expect(f.others()).toHaveLength(2);
    expect(after.hosts[0]!.capped).toBeUndefined();
  });

  test("GitHub's budget nearly spent: list reads wait until it fills, the answer still shown; a layer's diff is not held", async () => {
    let now = Date.parse("2026-11-03T10:00:00Z");
    const reset = new Date(now + 20 * 60_000).toISOString();
    const f = forge({ ...GH_ANSWER, data: { ...GH_ANSWER.data, rateLimit: { cost: 9, remaining: INBOX_PULLS_RATE_FLOOR - 1, resetAt: reset } } });
    const pulls = createInboxPulls({ run: f.run, now: () => now });
    await pulls.list(repos);
    const othersBefore = f.others().length;
    now += INBOX_PULLS_FRESH_MS;
    const held = await pulls.list(repos, { refresh: true, others: true });
    expect(f.graphql()).toHaveLength(1);
    expect(f.others()).toHaveLength(othersBefore);
    // Held with a recent answer: the answer stands, told only once sustained.
    expect(held.hosts[0]!.error).toBeUndefined();
    expect(held.pulls).toHaveLength(3);
    // Diffs are REST, not the GraphQL budget: still read.
    const diff = await pulls.diff("github.com/northwind/billing-svc#412", "layer");
    expect(diff.patch).toContain("diff of");
    now = Date.parse(reset) + 1;
    await pulls.list(repos, { refresh: true });
    expect(f.graphql()).toHaveLength(2);
  });
});

describe("Post to GitHub/GitLab (the owner's answer C: the person chooses at the end)", () => {
  const PR412 = "github.com/northwind/billing-svc#412";
  const SHA412 = "412".padStart(40, "a");
  /** What the forge says of the PR now (an approval asks it first, as Merge does): open, at `sha`. */
  const forgeHead = (w: { forge: Forge }, sha: string, endpoint = "repos/northwind/billing-svc/pulls/412") => {
    w.forge.rest = (cli, args) =>
      args.length === 4 && args[0] === "api" && args[3] === endpoint
        ? { stdout: JSON.stringify(cli === "glab" ? { state: "opened", sha } : { state: "open", head: { sha } }), stderr: "", exitCode: 0 }
        : null;
  };

  test("GitHub: one review on the PR, pinned to the commit read, as the review app's provider posts it", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const comment = { path: "src/retry.ts", line: 12, side: "RIGHT", body: "Cap the backoff.", start_line: 10, start_side: "RIGHT" };
    const res = await w.review({ key: PR412, head_sha: SHA412, action: "request_changes", body: "Two things.", fileComments: [comment] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, prUrl: "https://github.com/northwind/billing-svc/pull/412", submission: { status: "complete" } });
    expect(w.post.calls).toEqual([
      {
        cmd: "gh",
        args: ["api", "repos/northwind/billing-svc/pulls/412/reviews", "--method", "POST", "--input", "-"],
        input: { commit_id: SHA412, body: "Two things.", event: "REQUEST_CHANGES", comments: [comment] },
      },
    ]);
  });

  test("an identical second post is refused (409 already_posted) and runs nothing; another body still posts", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const review = { key: PR412, head_sha: SHA412, action: "approve", body: "Ship it." };
    forgeHead(w, SHA412);
    expect((await w.review(review)).status).toBe(200);
    const again = await w.review(review);
    expect(again.status).toBe(409);
    expect(((await again.json()) as { code: string }).code).toBe("already_posted");
    expect(w.post.calls).toHaveLength(1);
    expect((await w.review({ ...review, body: "Ship it, and watch the retries." })).status).toBe(200);
    expect(w.post.calls).toHaveLength(2);
  });

  test("approve marks it reviewed at the approved head (inbox-pull-reviewed.ts); a comment does not; the lists carry the mark", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    expect((await w.review({ key: PR412, head_sha: SHA412, action: "comment", body: "One question." })).status).toBe(200);
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).marked_reviewed).toEqual({});
    forgeHead(w, SHA412);
    expect((await w.review({ key: PR412, head_sha: SHA412, action: "approve", body: "" })).status).toBe(200);
    const marks = ((await (await w.pulls()).json()) as InboxPullsAnswer).marked_reviewed!;
    expect(Object.keys(marks)).toEqual([PR412]);
    expect(marks[PR412]!.sha).toBe(SHA412);
    expect(((await (await fetch(`${w.base}/api/inbox/reviews`)).json()) as InboxReviewsAnswer).marked_reviewed).toEqual(marks);
  });

  test("approve asks the forge first, as Merge does: a push since (even at the list's head), an older commit still on the PR, or a forge that can't say approves nothing and marks nothing", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const pushed = "b".repeat(40);
    forgeHead(w, pushed);
    const moved = await w.review({ key: PR412, head_sha: SHA412, action: "approve", body: "" });
    expect(moved.status).toBe(409);
    expect(await moved.json()).toMatchObject({ code: "pull_moved", error: "This pull request has new commits since you read it." });
    expect(w.forge.calls.some((c) => c.args.length === 4 && c.args[3] === "repos/northwind/billing-svc/pulls/412")).toBe(true);
    // An older commit GitHub would still take a review at: a comment posts there, an approval does not.
    w.forge.prCommits = [SHA412, pushed];
    expect((await w.review({ key: PR412, head_sha: SHA412, action: "comment", body: "On what I read." })).status).toBe(200);
    expect(w.post.calls).toHaveLength(1);
    w.forge.rest = undefined;
    const unread = await w.review({ key: PR412, head_sha: SHA412, action: "approve", body: "" });
    expect(((await unread.json()) as { code: string }).code).toBe("pull_head_unknown");
    expect(w.post.calls).toHaveLength(1);
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).marked_reviewed).toEqual({});
  });

  test("Mark reviewed and Mark not reviewed (POST /pulls/reviewed): stamped with the commit the window showed over a newer list head, the list's head when it sent none, kept in the file, gone when taken off", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const mark = (body: Record<string, unknown>) => fetch(`${w.base}/api/inbox/pulls/reviewed`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    // The window still shows an older commit than the list now has: that one is marked, so the row reads New commits.
    const seen = "f".repeat(40);
    const on = await mark({ keys: [PR412], on: true, heads: { [PR412]: seen } });
    expect(on.status).toBe(200);
    expect(((await on.json()) as { marked_reviewed: Record<string, { sha: string }> }).marked_reviewed[PR412]!.sha).toBe(seen);
    expect(Object.keys(((await (await w.pulls()).json()) as InboxPullsAnswer).marked_reviewed!)).toEqual([PR412]);
    expect(JSON.parse(readFileSync(join(w.dataDir, "inbox", "pull-reviewed.json"), "utf8")).reviewed[PR412].sha).toBe(seen);
    const bare = await mark({ keys: [PR412], on: true });
    expect(((await bare.json()) as { marked_reviewed: Record<string, { sha: string }> }).marked_reviewed[PR412]!.sha).toBe(SHA412);
    expect((await mark({ keys: [PR412], on: false })).status).toBe(200);
    expect(((await (await fetch(`${w.base}/api/inbox/reviews`)).json()) as InboxReviewsAnswer).marked_reviewed).toEqual({});
    expect((await mark({ keys: [], on: true })).status).toBe(422);
  });

  test("the docket (POST /pulls/docket): put in, carried by both lists, kept in the file, taken out", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    expect(((await (await w.pulls()).json()) as InboxPullsAnswer).docket).toEqual({});
    const change = (body: Record<string, unknown>) => fetch(`${w.base}/api/inbox/pulls/docket`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const added = await change({ keys: [PR412], on: true });
    expect(added.status).toBe(200);
    expect(Object.keys(((await added.json()) as { docket: Record<string, { at: string }> }).docket)).toEqual([PR412]);
    expect(Object.keys(((await (await w.pulls()).json()) as InboxPullsAnswer).docket!)).toEqual([PR412]);
    expect(Object.keys(((await (await fetch(`${w.base}/api/inbox/reviews`)).json()) as InboxReviewsAnswer).docket!)).toEqual([PR412]);
    expect(Object.keys(JSON.parse(readFileSync(join(w.dataDir, "inbox", "pull-docket.json"), "utf8")).docket)).toEqual([PR412]);
    expect((await change({ keys: [PR412], on: false })).status).toBe(200);
    expect(((await (await fetch(`${w.base}/api/inbox/reviews`)).json()) as InboxReviewsAnswer).docket).toEqual({});
    expect((await change({ keys: [PR412] })).status).toBe(422);
  });

  test("a second review at the same head with the same main comment but another line comment posts (200)", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const one = { path: "src/retry.ts", line: 12, side: "RIGHT", body: "Cap the backoff." };
    const two = { path: "src/retry.ts", line: 20, side: "RIGHT", body: "Log the attempt." };
    const review = { key: PR412, head_sha: SHA412, action: "comment", body: "See inline comments." };
    expect((await w.review({ ...review, fileComments: [one] })).status).toBe(200);
    expect((await w.review({ ...review, fileComments: [two] })).status).toBe(200);
    expect(w.post.calls).toHaveLength(2);
  });

  test("posted at the head of the patch the person read, which the forge moved past the list; a commit not on the PR is refused for the page to fall back", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const pushed = "b".repeat(40);
    w.forge.heads = [pushed, pushed];
    const diff = (await (await fetch(`${w.base}/api/inbox/pulls/diff?key=${encodeURIComponent(PR412)}&scope=layer`)).json()) as { head_sha: string | null };
    expect(diff.head_sha).toBe(pushed);
    const res = await w.review({ key: PR412, head_sha: pushed, action: "comment", body: "On the pushed commit.", fileComments: [{ path: "src/retry.ts", line: 3, side: "RIGHT", body: "Here." }] });
    expect(res.status).toBe(200);
    expect((w.post.calls[0]!.input as { commit_id: string }).commit_id).toBe(pushed);
    w.forge.prCommits = [SHA412, pushed];
    const never = await w.review({ key: PR412, head_sha: "c".repeat(40), action: "approve", body: "" });
    expect(((await never.json()) as { code: string }).code).toBe("pull_commit_gone");
    expect(w.post.calls).toHaveLength(1);
  });

  test("a push between the head reads leaves the patch's head unknown", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    w.forge.heads = ["b".repeat(40), "c".repeat(40)];
    const diff = (await (await fetch(`${w.base}/api/inbox/pulls/diff?key=${encodeURIComponent(PR412)}&scope=layer`)).json()) as { head_sha: string | null };
    expect(diff.head_sha).toBeNull();
    // Neither read is kept as a head the person read: the page sends neither (it posts nothing at a null head), and
    // one the PR does not have is refused with nothing run.
    w.forge.prCommits = [SHA412];
    for (const sha of ["b".repeat(40), "c".repeat(40)]) {
      const res = await w.review({ key: PR412, head_sha: sha, action: "approve", body: "" });
      expect(((await res.json()) as { code: string }).code).toBe("pull_commit_gone");
    }
    expect(w.post.calls).toEqual([]);
  });

  test("a merged PR is refused (409 pull_closed) and runs nothing", async () => {
    const merged = { data: { ...GH_ANSWER.data, merged: { nodes: [ghPull(411, { state: "MERGED", mergedAt: "2026-11-02T10:00:00Z" })] } } };
    const w = await world({ codeReview: true, answer: merged });
    await w.send("Ready.", "posting");
    await w.pulls();
    const res = await w.review({ key: "github.com/northwind/billing-svc#411", head_sha: "411".padStart(40, "a"), action: "approve", body: "" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("pull_closed");
    expect(w.post.calls).toEqual([]);
  });

  test("GitLab: a note, a discussion per line comment, then the approval", async () => {
    const w = await world({ codeReview: true, gitlab: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const key = "gitlab.com/northwind/data/ledger#61:pull";
    const sha = "61".padStart(40, "b");
    w.post.answer = (cmd, args) =>
      cmd === "glab" && args[1] === "projects/northwind%2Fdata%2Fledger/merge_requests/61" && args.length === 2
        ? { stdout: JSON.stringify({ diff_refs: { base_sha: "c".repeat(40), start_sha: "d".repeat(40), head_sha: sha } }), stderr: "", exitCode: 0 }
        : { stdout: "{}", stderr: "", exitCode: 0 };
    forgeHead(w, sha, "projects/northwind%2Fdata%2Fledger/merge_requests/61");
    const res = await w.review({ key, head_sha: sha, action: "approve", body: "Looks right.", fileComments: [{ path: "ledger.py", line: 4, side: "RIGHT", body: "Nit." }] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { submission: { status: string } }).submission.status).toBe("complete");
    expect(w.post.calls.some((c) => String(c.args[1]).includes("/versions"))).toBe(false);
    const posts = w.post.calls.filter((c) => c.args.includes("POST"));
    expect(posts.map((c) => c.args[1])).toEqual([
      "projects/northwind%2Fdata%2Fledger/merge_requests/61/notes",
      "projects/northwind%2Fdata%2Fledger/merge_requests/61/discussions",
      "projects/northwind%2Fdata%2Fledger/merge_requests/61/approve",
    ]);
    expect(posts[0]!.input).toEqual({ body: "Looks right." });
    expect(posts[1]!.input).toEqual({
      body: "Nit.",
      position: { position_type: "text", base_sha: "c".repeat(40), head_sha: sha, start_sha: "d".repeat(40), new_path: "ledger.py", old_path: "ledger.py", new_line: 4 },
    });
  });

  test("a partial failure comes back as the provider says it, with the narrowed retry", async () => {
    const w = await world({ codeReview: true, gitlab: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const key = "gitlab.com/northwind/data/ledger#61:pull";
    const sha = "61".padStart(40, "b");
    w.post.answer = (cmd, args, input) => {
      if (args.length === 2) return { stdout: JSON.stringify({ diff_refs: { base_sha: "c".repeat(40), start_sha: "d".repeat(40), head_sha: sha } }), stderr: "", exitCode: 0 };
      if (String(args[1]).endsWith("/discussions") && (input as { body?: string }).body === "Broken.") return { stdout: "", stderr: "400 line_code can't be blank", exitCode: 1 };
      return { stdout: "{}", stderr: "", exitCode: 0 };
    };
    const res = await w.review({
      key,
      head_sha: sha,
      action: "comment",
      body: "Notes.",
      fileComments: [
        { path: "a.py", line: 1, side: "RIGHT", body: "Fine." },
        { path: "b.py", line: 2, side: "RIGHT", body: "Broken." },
      ],
    });
    expect(res.status).toBe(200);
    const { submission } = (await res.json()) as { submission: { status: string; postedFileCommentCount: number; failedFileComments: { comment: { body: string } }[]; retry: { action: string; fileComments: { body: string }[] } } };
    expect(submission.status).toBe("partial");
    expect(submission.postedFileCommentCount).toBe(1);
    expect(submission.failedFileComments.map((f) => f.comment.body)).toEqual(["Broken."]);
    expect(submission.retry).toMatchObject({ action: "comment", fileComments: [{ body: "Broken." }] });
  });

  test("refused before anything runs: a moved head, an unknown PR, a bad action, and Code review off", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    w.forge.prCommits = [SHA412];
    const moved = await w.review({ key: PR412, head_sha: "f".repeat(40), action: "approve", body: "" });
    expect(moved.status).toBe(409);
    expect(((await moved.json()) as { code: string }).code).toBe("pull_commit_gone");
    const notACommit = await w.review({ key: PR412, head_sha: "not a sha", action: "approve", body: "" });
    expect(((await notACommit.json()) as { code: string }).code).toBe("pull_moved");
    expect((await w.review({ key: "github.com/northwind/billing-svc#999", head_sha: SHA412, action: "approve" })).status).toBe(404);
    expect((await w.review({ key: PR412, head_sha: SHA412, action: "merge" })).status).toBe(422);
    expect((await w.review({ key: PR412, head_sha: SHA412, action: "comment", fileComments: [{ path: "a", line: 0, side: "RIGHT", body: "x" }] })).status).toBe(422);
    expect(w.post.calls).toEqual([]);
    const off = await world();
    const refused = await off.review({ key: PR412, head_sha: SHA412, action: "approve" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("code_review_off");
    expect(off.post.calls).toEqual([]);
  });

  test("GitHub: an older commit of the PR takes the review at that commit, in that commit's lines", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const older = "e".repeat(40);
    w.forge.prCommits = [older, SHA412];
    const res = await w.review({ key: PR412, head_sha: older, action: "comment", body: "", fileComments: [{ path: "src/retry.ts", line: 3, side: "RIGHT", body: "On what I read." }] });
    expect(res.status).toBe(200);
    expect(w.post.calls[0]!.input).toMatchObject({ commit_id: older, comments: [{ line: 3, side: "RIGHT", body: "On what I read." }] });
  });

  test("GitHub: when it cannot say what the PR has, GitHub decides; its 422 at an older commit is the fallback, not an error", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    w.forge.prCommits = null;
    w.post.answer = () => ({ stdout: "", stderr: "HTTP 422: Unprocessable Entity (commit_id is not part of the pull request)", exitCode: 1 });
    const res = await w.review({ key: PR412, head_sha: "e".repeat(40), action: "comment", body: "", fileComments: [{ path: "src/retry.ts", line: 3, side: "RIGHT", body: "x" }] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("pull_commit_gone");
    expect(w.post.calls).toHaveLength(1);
  });

  for (const reason of ["HTTP 422: No commit found for SHA", "gh: Validation Failed (HTTP 422): commit_id is invalid", "HTTP 422: pull_request_review_thread.line must be part of the diff", "gh: Validation Failed (HTTP 422): Path could not be resolved", "HTTP 422: start_line must be part of the same hunk as the line."]) {
    test(`GitHub at an older commit, a refusal of the commit or its lines is the fallback: ${reason}`, async () => {
      const w = await world({ codeReview: true });
      await w.send("Ready.", "posting");
      await w.pulls();
      const older = "e".repeat(40);
      w.forge.prCommits = [older, SHA412];
      w.post.answer = () => ({ stdout: "", stderr: reason, exitCode: 1 });
      const res = await w.review({ key: PR412, head_sha: older, action: "comment", body: "x" });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("pull_commit_gone");
    });
  }

  for (const reason of ["gh: Unprocessable Entity (HTTP 422): Can not approve your own pull request", "HTTP 422: User can only have one pending review per pull request", "HTTP 422: Unprocessable Entity (was submitted too quickly)", "HTTP 422: Reference could not be resolved"]) {
    test(`GitHub at an older commit, a refusal that is not about the commit stays an error: ${reason}`, async () => {
      const w = await world({ codeReview: true });
      await w.send("Ready.", "posting");
      await w.pulls();
      const older = "e".repeat(40);
      w.forge.prCommits = [older, SHA412];
      w.post.answer = () => ({ stdout: "", stderr: reason, exitCode: 1 });
      const res = await w.review({ key: PR412, head_sha: older, action: "comment", body: "x" });
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ code: "pull_review_failed" });
    });
  }

  test("GitHub's 422 giving no reason, at a head the list still names: gone only if a force-push took that commit", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    w.post.answer = () => ({ stdout: "", stderr: "gh: Validation Failed (HTTP 422)", exitCode: 1 });
    w.forge.prCommits = [SHA412];
    expect((await w.review({ key: PR412, head_sha: SHA412, action: "comment", body: "x" })).status).toBe(502);
    w.forge.prCommits = ["f".repeat(40)];
    const gone = await w.review({ key: PR412, head_sha: SHA412, action: "comment", body: "y" });
    expect(gone.status).toBe(409);
    expect(((await gone.json()) as { code: string }).code).toBe("pull_commit_gone");
  });

  test("GitLab: an older commit of the MR takes the review at that commit's version, in that version's lines", async () => {
    const w = await world({ codeReview: true, gitlab: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const head = "61".padStart(40, "b");
    const older = "e".repeat(40);
    w.forge.mrCommits = [head, older];
    w.forge.mrVersions = [head, older];
    const mr = "projects/northwind%2Fdata%2Fledger/merge_requests/61";
    const versionDiff = "@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n";
    w.post.answer = (_cmd, args) => {
      if (args[1] === mr) return { stdout: JSON.stringify({ diff_refs: { base_sha: "c".repeat(40), start_sha: "d".repeat(40), head_sha: head } }), stderr: "", exitCode: 0 };
      if (args[1] === `${mr}/versions?per_page=100`) return { stdout: JSON.stringify([{ id: 9, head_commit_sha: head, base_commit_sha: "c".repeat(40), start_commit_sha: "d".repeat(40) }, { id: 8, head_commit_sha: older, base_commit_sha: "1".repeat(40), start_commit_sha: "2".repeat(40) }]), stderr: "", exitCode: 0 };
      if (args[1] === `${mr}/versions/8`) return { stdout: JSON.stringify({ diffs: [{ diff: versionDiff, old_path: "ledger.py", new_path: "ledger.py", new_file: false, deleted_file: false, renamed_file: false }] }), stderr: "", exitCode: 0 };
      return { stdout: "{}", stderr: "", exitCode: 0 };
    };
    const res = await w.review({ key: "gitlab.com/northwind/data/ledger#61:pull", head_sha: older, action: "comment", body: "", fileComments: [{ path: "ledger.py", line: 3, side: "RIGHT", body: "On what I read." }] });
    expect(res.status).toBe(200);
    expect(w.post.calls.some((c) => String(c.args[1]).endsWith("/raw_diffs"))).toBe(false);
    const discussion = w.post.calls.find((c) => c.args[1] === `${mr}/discussions`)!;
    expect(discussion.input).toEqual({
      body: "On what I read.",
      position: { position_type: "text", base_sha: "1".repeat(40), head_sha: older, start_sha: "2".repeat(40), new_path: "ledger.py", old_path: "ledger.py", old_line: 3, new_line: 3 },
    });
  });

  test("GitLab: a commit no longer on the MR, or one with line comments and no version of its own, is refused for the page to fall back; nothing posts", async () => {
    const w = await world({ codeReview: true, gitlab: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const key = "gitlab.com/northwind/data/ledger#61:pull";
    const head = "61".padStart(40, "b");
    const between = "e".repeat(40);
    w.forge.mrCommits = [head];
    w.forge.mrVersions = [head];
    const gone = await w.review({ key, head_sha: between, action: "comment", body: "x" });
    expect(((await gone.json()) as { code: string }).code).toBe("pull_commit_gone");
    w.forge.mrCommits = [head, between];
    const unplaced = await w.review({ key, head_sha: between, action: "comment", body: "x", fileComments: [{ path: "ledger.py", line: 3, side: "RIGHT", body: "Here." }] });
    expect(((await unplaced.json()) as { code: string }).code).toBe("pull_commit_gone");
    expect(w.post.calls).toEqual([]);
  });

  test("file-level comments over the limit, or one malformed: all refused and nothing posted, never cut for the page to forget", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    const one = { path: "src/retry.ts", body: "On the file." };
    const review = (fileLevelComments: unknown[]) => w.review({ key: PR412, head_sha: SHA412, action: "comment", body: "Words.", fileLevelComments });
    const over = await review(Array.from({ length: 501 }, () => one));
    expect(over.status).toBe(422);
    expect(((await over.json()) as { error: string }).error).toContain("at most 500");
    expect((await review([one, { path: "src/retry.ts", body: "  " }])).status).toBe(422);
    expect(w.post.calls).toEqual([]);
  });

  test("GitHub lists 250 commits at most: a full list not naming the commit says nothing, and GitHub decides", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    w.forge.prCommits = Array.from({ length: 250 }, (_, i) => i.toString(16).padStart(40, "0"));
    const res = await w.review({ key: PR412, head_sha: "e".repeat(40), action: "comment", body: "x" });
    expect(res.status).toBe(200);
    expect(w.post.calls[0]!.input).toMatchObject({ commit_id: "e".repeat(40) });
  });

  test("a forge that refuses the review: an error the window shows, nothing claimed posted", async () => {
    const w = await world({ codeReview: true });
    await w.send("Ready.", "posting");
    await w.pulls();
    w.post.answer = () => ({ stdout: "", stderr: "HTTP 422: Unprocessable Entity (Review cannot request changes on your own pull request)", exitCode: 1 });
    const res = await w.review({ key: PR412, head_sha: SHA412, action: "request_changes", body: "x" });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: "pull_review_failed", error: expect.stringContaining("your own pull request") });
  });
});

describe("who may read it", () => {
  test("the owner over the tailnet reads", async () => {
    const MAGIC = "macbook-pro.tail0000.ts.net";
    const OWNER = "ramos@example.com";
    const savedTailscale = process.env.PLANNOTATOR_INBOX_TAILSCALE;
    delete process.env.PLANNOTATOR_INBOX_TAILSCALE;
    try {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-pulls-owner-")));
      roots.push(root);
      const dataDir = join(root, "data");
      mkdirSync(dataDir, { recursive: true });
      process.env.PLANNOTATOR_DATA_DIR = dataDir;
      writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxTailscale: true, inboxCodeReview: true }));
      const f = forge();
      const serve = new Map<number, string>();
      const tailscale: TailscaleRunner = (args) => {
        const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
        if (args[0] === "status") return ok(JSON.stringify({ Self: { DNSName: `${MAGIC}.`, UserID: 42 }, User: { "42": { ID: 42, LoginName: OWNER } } }));
        if (args[1] === "status") {
          if (serve.size === 0) return ok("{}");
          return ok(JSON.stringify({ TCP: Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }])), Web: Object.fromEntries([...serve].map(([p, proxy]) => [`${MAGIC}:${p}`, { Handlers: { "/": { Proxy: proxy } } }])) }));
        }
        const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
        if (args.includes("off")) serve.delete(httpsPort);
        else serve.set(httpsPort, args.at(-1)!);
        return ok(`https://${MAGIC}:${httpsPort}/\n`);
      };
      const post = postForge();
      const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, refRunner: f.run, prRuntime: post.runtime, readProjectRepo: async () => null });
      servers.push(server);
      const listener = server.tailscale.listenerPort();
      expect(listener).not.toBeNull();
      const through = (login: string) =>
        fetch(`http://127.0.0.1:${listener}/api/inbox/pulls`, { headers: { Host: `${MAGIC}:${server.port}`, "Tailscale-User-Login": login } });
      expect((await through(OWNER)).status).toBe(200);
      // The owner over the tailnet may hand a PR over: past the guards, the route answers on the request itself.
      const handOwner = await fetch(`http://127.0.0.1:${listener}/api/inbox/pulls/owner`, {
        method: "POST",
        headers: { Host: `${MAGIC}:${server.port}`, "Tailscale-User-Login": OWNER, "Content-Type": "application/json" },
        body: JSON.stringify({ keys: ["github.com/northwind/billing-svc#412"], thread_id: "msg_01M4H6G73M9H3Z32T859E72NOP" }),
      });
      expect(handOwner.status).toBe(422);
      expect(((await handOwner.json()) as { field?: string; code?: string }).code).not.toBe("local_only");
      // The owner over the tailnet is never blocked: past the guards (this Inbox has no project for the PR, so 404).
      const postOwner = await fetch(`http://127.0.0.1:${listener}/api/inbox/pulls/review`, {
        method: "POST",
        headers: { Host: `${MAGIC}:${server.port}`, "Tailscale-User-Login": OWNER, "Content-Type": "application/json" },
        body: JSON.stringify({ key: "github.com/northwind/billing-svc#412", head_sha: "412".padStart(40, "a"), action: "approve", body: "" }),
      });
      expect(postOwner.status).toBe(404);
      expect(((await postOwner.json()) as { code: string }).code).toBe("pull_unknown");
    } finally {
      if (savedTailscale === undefined) delete process.env.PLANNOTATOR_INBOX_TAILSCALE;
      else process.env.PLANNOTATOR_INBOX_TAILSCALE = savedTailscale;
    }
  });
});

// --- the authors' pictures (the owner on #2608: the row's top-left spot is the author's picture) ---

describe("GET /api/inbox/pulls/avatar", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const pictured = answerOf(
    [ghPull(412, { headRefName: "retry/schedule", author: { login: "dana", avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4" } })],
    [ghPull(880, { headRefName: "rtl", author: { login: "tomas", avatarUrl: "https://avatars.githubusercontent.com/u/2?v=4" } })],
  );
  const scripted = () => {
    const fetched: string[] = [];
    const options: Partial<PullAvatarOptions> = {
      fetch: async (url) => {
        fetched.push(url);
        return new Response(PNG, { headers: { "content-type": "image/png" } });
      },
      lookup: async () => ["185.199.108.133"],
    };
    return { fetched, options };
  };

  test("a listed author's picture comes from the Inbox's own origin, fetched once from the URL the forge gave", async () => {
    const s = scripted();
    const w = await world({ codeReview: true, answer: pictured, avatars: s.options });
    await w.send("Working in billing-svc.", "avatars");
    expect((await w.pulls()).status).toBe(200);
    const res = await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=tomas`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    // The person's own picture too; the second ask of a picture is the cache's.
    expect((await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=dana`)).status).toBe(200);
    expect((await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=tomas`)).status).toBe(200);
    // Asked at s=96 (inbox-pull-avatars.ts sizeForAFace).
    expect(s.fetched).toEqual(["https://avatars.githubusercontent.com/u/2?v=4&s=96", "https://avatars.githubusercontent.com/u/1?v=4&s=96"]);
  });

  test("a login the list did not show is 404 and nothing is fetched; another site's page is refused", async () => {
    const s = scripted();
    const w = await world({ codeReview: true, answer: pictured, avatars: s.options });
    await w.send("Working in billing-svc.", "avatars");
    // Before any list: no one is known.
    expect(((await (await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=tomas`)).json()) as { code: string }).code).toBe("avatar_unknown");
    await w.pulls();
    const unknown = await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=mallory`);
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { code: string }).code).toBe("avatar_unknown");
    const crossSite = await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=tomas`, { headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" } });
    expect(crossSite.status).toBe(403);
    expect(s.fetched).toEqual([]);
  });

  test("a host the next list does not name keeps no author: its pictures are refused and nothing is fetched", async () => {
    const s = scripted();
    const w = await world({ codeReview: true, answer: pictured, avatars: s.options });
    await w.send("Working in billing-svc.", "avatars");
    await w.pulls();
    expect((await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=tomas`)).status).toBe(200);
    // The project's origin goes (removed, or no longer on github.com): once the Inbox reads the origin again (its
    // cache past its age), the next list names no host at all.
    w.setRepo(null);
    setSystemTime(new Date(Date.now() + INBOX_REPO_TTL_MS + 60_000));
    try {
      let hosts = 1;
      for (let i = 0; i < 100 && hosts > 0; i++) {
        hosts = ((await (await w.pulls()).json()) as { hosts: unknown[] }).hosts.length;
        if (hosts > 0) await new Promise((done) => setTimeout(done, 10));
      }
      expect(hosts).toBe(0);
      const fetched = s.fetched.length;
      const gone = await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=dana`);
      expect(gone.status).toBe(404);
      expect(((await gone.json()) as { code: string }).code).toBe("avatar_unknown");
      expect(s.fetched.length).toBe(fetched);
    } finally {
      setSystemTime();
    }
  });

  test("a picture the forge does not give is a miss (the window shows initials), and nothing runs while Code review is off", async () => {
    const s = scripted();
    s.options.fetch = async (url) => {
      s.fetched.push(url);
      return new Response("gone", { status: 404 });
    };
    const w = await world({ answer: pictured, avatars: s.options });
    await w.send("Working in billing-svc.", "avatars");
    expect((await w.setCodeReview(true)).status).toBe(200);
    await w.pulls();
    const miss = await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=tomas`);
    expect(miss.status).toBe(404);
    expect((await miss.json()) as unknown).toMatchObject({ code: "avatar_miss", miss: "status" });
    await w.setCodeReview(false);
    const before = s.fetched.length;
    expect((await fetch(`${w.base}/api/inbox/pulls/avatar?host=github.com&login=dana`)).status).toBe(409);
    expect(s.fetched.length).toBe(before);
  });
});
