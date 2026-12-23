/**
 * A repository the person forked lists only their own PRs (inbox-pull-upstream.ts). A scripted gh stands in for
 * GitHub and keeps every call; the Inbox is real, its projects' remotes are given. What regresses:
 *  - a repository the person forked still named by an Others search, so other people's PRs there fill Reviews and the
 *    board, or the person's own PRs, the ones they review and the ones they docketed there leaving with them;
 *  - someone who can push to, triage or maintain that repository losing anyone's PRs there;
 *  - a plain clone, or a repository whose fork check failed, losing any PR;
 *  - GitHub asked about a fork on every list read, a failure never asked again, a GitLab host asked at all;
 *  - a permission GitHub does not name hiding anyone's PRs; access granted meanwhile never bringing them back;
 *  - the PRs the person took part in there, or their newest chosen ones, leaving; a failed read by number dropping them;
 *  - the automatic agents never considering any PR there.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxPull } from "@plannotator/core/inbox-types";
import type { RefRunner } from "@plannotator/shared/ref-cards";
import { startInboxServer, type InboxServer } from "./inbox";
import { chosenPullKeys, createForkUpstreams, forkParentReader, FORK_RECHECK_MS } from "./inbox-pull-upstream";
import { createInboxPulls } from "./inbox-pulls";
import { GH_BY_NUMBER_MAX, readGithubPullsByNumber } from "./inbox-pulls-github-pages";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const HOST = "github.com";
/** The upstream the fork clone's gh default points at. */
const UP = "northwind/ledger";
/** The person's fork of it, the clone's origin. */
const FORK = "dana/ledger";
/** A plain clone's repository. */
const WEB = "northwind/web";

type Node = Record<string, unknown>;
const node = (repo: string, number: number, author = "tomas"): Node => ({
  id: `PR_${repo.replace("/", "_")}_${number}`,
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
  author: { login: author },
});

/** gh signed in to github.com: the person's own lists and Others from their pools (a `repo:` scope filters them), and each repository's parent. */
interface FakeGh {
  calls: string[][];
  own: Record<"requested" | "authored" | "assigned" | "merged" | "reviewed" | "involved", Node[]>;
  others: Node[];
  /** `owner/repo` → its parent's `owner/repo` ("" for none); a repository not here fails. */
  parents: Record<string, string>;
  /** The person's permission on every parent (GitHub's `viewerPermission`; undefined: GitHub leaves the field out). */
  permission: string | null | undefined;
  /** The read by number fails (a timeout). */
  keptFails: boolean;
  /** Holds every parent ask until it resolves (a slow GitHub). */
  gate: Promise<void> | null;
  othersSearches(): string[];
  ownSearches(): string[];
  /** Each fork check: the host asked and the `owner/repo` asked about. */
  parentAsks(): { host: string | undefined; repo: string }[];
  keptAsks(): string[][];
  run: RefRunner;
}

const argOf = (args: string[], name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const isParentAsk = (args: string[]) => args.some((a) => a.startsWith("query=query InboxForkParent"));

function gh(): FakeGh {
  const g: FakeGh = {
    calls: [],
    own: { requested: [], authored: [], assigned: [], merged: [], reviewed: [], involved: [] },
    others: [],
    parents: {},
    permission: "READ",
    keptFails: false,
    gate: null,
    othersSearches: () => g.calls.flatMap((args) => (args.some((a) => a.includes("InboxPullsOthers")) ? args.filter((a) => /^others\d+=/.test(a)) : [])),
    ownSearches: () => g.calls.flatMap((args) => (args.some((a) => a.startsWith("query=query InboxPulls(") || a.startsWith("query=query InboxPulls ")) ? args.filter((a) => /^\w+=is:pr/.test(a) && !/^others/.test(a)) : [])),
    parentAsks: () => g.calls.filter(isParentAsk).map((args) => ({ host: args[args.indexOf("--hostname") + 1], repo: `${argOf(args, "o")}/${argOf(args, "n")}` })),
    keptAsks: () => g.calls.filter((args) => args.some((a) => a.startsWith("query=query InboxPullsKept"))),
    run: (async (cli, args) => {
      if (cli !== "gh") return { stdout: "", stderr: "not found", exitCode: 127 };
      if (args[0] === "auth") return { stdout: JSON.stringify({ hosts: { [HOST]: [{ login: "dana", active: true, state: "success" }] } }), stderr: "", exitCode: 0 };
      g.calls.push(args);
      const arg = (name: string) => argOf(args, name);
      if (isParentAsk(args)) {
        if (g.gate) await g.gate;
        const parent = g.parents[`${arg("o")}/${arg("n")}`];
        if (parent === undefined) return { stdout: "", stderr: "HTTP 502", exitCode: 1 };
        const permission = g.permission === undefined ? {} : { viewerPermission: g.permission };
        return { stdout: JSON.stringify({ data: { repository: { parent: parent ? { nameWithOwner: parent, ...permission } : null } } }), stderr: "", exitCode: 0 };
      }
      const query = arg("query");
      if (!query) return { stdout: "", stderr: "HTTP 404", exitCode: 1 };
      const data: Record<string, unknown> = { viewer: { login: "dana" }, rateLimit: { cost: 1, remaining: 4000, resetAt: "2026-12-01T01:00:00Z" } };
      if (query.startsWith("query InboxPullsDetails")) {
        const ids = [...query.matchAll(/"(PR_[^"]+)"/g)].map((m) => m[1]!);
        const nodes = ids.map((id) => ({ id, reviewDecision: null, mergeable: "MERGEABLE", reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, commits: { nodes: [] } }));
        return { stdout: JSON.stringify({ data: { rateLimit: { remaining: 4000, resetAt: "2026-12-01T01:00:00Z" }, nodes } }), stderr: "", exitCode: 0 };
      }
      if (query.startsWith("query InboxPullsKept")) {
        if (g.keptFails) return { stdout: "", stderr: "timed out", exitCode: 1 };
        const every = [...g.others, ...Object.values(g.own).flat()];
        for (const [, i, n] of query.matchAll(/\n {2}k(\d+): repository\(owner: \$o\d+, name: \$n\d+\) \{ pullRequest\(number: (\d+)\)/g)) {
          const repo = `${arg(`o${i}`)}/${arg(`n${i}`)}`.toLowerCase();
          data[`k${i}`] = { pullRequest: every.find((row) => String((row.repository as Node).nameWithOwner).toLowerCase() === repo && row.number === Number(n)) ?? null };
        }
        return { stdout: JSON.stringify({ data }), stderr: "", exitCode: 0 };
      }
      for (const [, alias] of query.matchAll(/\n {2}(\w+): search\(/g)) {
        const search = arg(alias!) ?? "";
        const kind = /review-requested/.test(search) ? "requested" : /reviewed-by:@me/.test(search) ? "reviewed" : /involves:@me/.test(search) ? "involved" : /assignee/.test(search) ? "assigned" : /is:merged/.test(search) ? "merged" : /author:@me/.test(search) ? "authored" : null;
        const scope = [...search.matchAll(/repo:(\S+)/g)].map((m) => m[1]!);
        const pool = kind ? g.own[kind] : g.others;
        const rows = pool.filter((n) => scope.length === 0 || scope.includes(String((n.repository as Node).nameWithOwner).toLowerCase()));
        data[alias!] = { issueCount: rows.length, nodes: rows, pageInfo: { hasNextPage: false, endCursor: null } };
      }
      return { stdout: JSON.stringify({ data }), stderr: "", exitCode: 0 };
    }) as RefRunner,
  };
  return g;
}

const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) await server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

/**
 * An Inbox with two projects: `ledger`, a clone of the person's fork whose gh default is the repository they forked
 * (`plainLedger`: its origin is that repository too; `originHost`: the origin's host as its URL names it;
 * `permission`: the person's on that repository), and `web`, a plain clone. Others: tomas's PRs in each, one the person
 * reviewed; the person's own: their PR in the forked repository and one asking for their review there.
 */
async function world(options: { plainLedger?: boolean; origin?: string; originHost?: string; parent?: string; permission?: string; gate?: Promise<void> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pull-upstream-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const folder = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    return dir;
  };
  const ledger = folder("ledger");
  const web = folder("web");
  const g = gh();
  g.parents[FORK] = options.parent ?? UP;
  g.permission = options.permission ?? "READ";
  g.gate = options.gate ?? null;
  g.others = [node(UP, 3), node(UP, 5), node(WEB, 9)];
  g.own.authored = [node(UP, 1, "dana")];
  g.own.requested = [node(UP, 2)];
  // Reviewed by the person: GitHub dropped the request once the review was in.
  g.own.reviewed = [node(UP, 3)];
  const server = await startInboxServer({
    dataDir,
    binaryPath: null,
    phones: false,
    codeReview: true,
    refRunner: g.run,
    readProjectRepo: async (dir) =>
      dir === ledger
        ? { display: UP, host: HOST, origin: { display: options.plainLedger ? UP : (options.origin ?? FORK), host: options.originHost ?? HOST } }
        : { display: WEB, host: HOST },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const client = new Client({ name: "pull-upstream-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  clients.push(client);
  for (const [dir, thread] of [[ledger, "ledger"], [web, "web"]] as const) {
    await client.callTool({ name: "send_message", arguments: { project_path: dir, body: "hello", thread, agent_session: `ses_${thread}`, agent_name: "Claude Code", agent_host: "claude-code" } });
  }
  /** A list as it is now: its PRs, and whether a read runs. */
  const list = async (query = "") => {
    const answer = (await (await fetch(`${base}/api/inbox/pulls${query}`)).json()) as { hosts: { others_pending?: true }[]; pulls: InboxPull[] };
    return { keys: answer.pulls.map((p) => p.key).sort(), pulls: answer.pulls, pending: answer.hosts.length === 0 || answer.hosts.some((h) => h.others_pending) };
  };
  /** The list once no read runs and it shows `keys` (the fork check lands in the background). */
  const shows = (keys: string[], query = "") =>
    waitFor(`the list${query} to show ${keys.join(", ")}`, async () => {
      const now = await list(query);
      return !now.pending && JSON.stringify(now.keys) === JSON.stringify(keys) ? now : null;
    });
  return { base, dataDir, g, list, shows };
}

const key = (repo: string, n: number) => `${HOST}/${repo}#${n}`;
const EVERY = [key(UP, 1), key(UP, 2), key(UP, 3), key(UP, 5), key(WEB, 9)];
const MINE = [key(UP, 1), key(UP, 2), key(UP, 3), key(WEB, 9)];

beforeEach(() => {
  delete process.env.PLANNOTATOR_DATA_DIR;
});

describe("a repository the person forked", () => {
  test("leaves Others and the board; the person's own PRs there stay, the ones they reviewed too; GitHub is asked once", async () => {
    const w = await world();
    await w.shows(MINE);
    await w.shows(MINE, "?everywhere=1");
    // The last Others search names the plain clone's repository, not the forked one; reviews are searched there only.
    expect(w.g.othersSearches().at(-1)).toContain(`repo:${WEB}`);
    expect(w.g.othersSearches().at(-1)).not.toContain(`repo:${UP}`);
    expect(w.g.ownSearches().filter((s) => s.includes("reviewed-by:@me")).every((s) => s.includes(`repo:${UP}`) && !s.includes(`repo:${WEB}`))).toBe(true);
    await w.shows(MINE, "?refresh=1");
    expect(w.g.parentAsks().map((ask) => ask.repo)).toEqual([FORK]);
  });

  for (const permission of ["WRITE", "TRIAGE", "MAINTAIN", "ADMIN"]) {
    test(`with ${permission} there (a maintainer), every PR there is listed, Others names it, and nothing more is read`, async () => {
      const w = await world({ permission });
      await w.shows(EVERY);
      await w.shows(EVERY, "?everywhere=1");
      expect(w.g.parentAsks()).toHaveLength(1);
      expect(w.g.othersSearches().at(-1)).toContain(`repo:${UP}`);
      expect(w.g.ownSearches().some((s) => s.includes("reviewed-by:@me"))).toBe(false);
      expect(w.g.keptAsks()).toEqual([]);
    });
  }

  test("a read never waits for the fork check: until it lands every PR shows, then the lists read again", async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => (release = done));
    const w = await world({ gate });
    await w.shows(EVERY);
    expect(w.g.parentAsks()).toHaveLength(1);
    release();
    await w.shows(MINE);
  });

  test("a PR the person docketed there stays, read by number", async () => {
    const w = await world();
    await w.shows(MINE);
    const docketed = await fetch(`${w.base}/api/inbox/pulls/docket`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys: [key(UP, 5)], on: true }) });
    expect(docketed.status).toBe(200);
    await w.shows(EVERY);
    await w.shows(EVERY, "?everywhere=1");
    expect(w.g.keptAsks().length).toBeGreaterThan(0);
  });

  test("a PR the person took part in there (commented on, mentioned in) stays", async () => {
    const w = await world();
    // Not in Others' pool: only the person's own lists can bring it, once the fork check has landed.
    w.g.own.involved = [node(UP, 7)];
    await w.shows([key(UP, 1), key(UP, 2), key(UP, 3), key(UP, 7), key(WEB, 9)]);
    expect(w.g.ownSearches().filter((s) => s.includes("involves:@me")).every((s) => s.includes(`repo:${UP}`) && s.includes("is:open") && !s.includes(`repo:${WEB}`))).toBe(true);
  });

  test("an origin named by an SSH alias of the same host is a fork all the same", async () => {
    const w = await world({ originHost: "github.com-work" });
    await w.shows(MINE);
    expect(w.g.parentAsks()[0]).toEqual({ host: HOST, repo: FORK });
  });

  test("a clone whose origin is the repository itself changes nothing and asks nothing", async () => {
    const w = await world({ plainLedger: true });
    await w.shows(EVERY);
    expect(w.g.parentAsks()).toEqual([]);
  });

  test("a fork check that fails, or a fork of another repository, changes nothing", async () => {
    const failed = await world({ origin: "dana/elsewhere" });
    await failed.shows(EVERY);
    expect(failed.g.parentAsks()).toHaveLength(1);
    await failed.shows(EVERY);
    const other = await world({ parent: "acme/ledger" });
    await other.shows(EVERY);
    expect(other.g.parentAsks()).toHaveLength(1);
    await other.shows(EVERY);
  }, 20_000);
});

describe("fork detection", () => {
  const ledger = { host: HOST, repo: UP, origin: { host: HOST, display: FORK } };

  test("never waits; a parent answer is kept; a failure is asked again only after the retry time; GitLab is never asked", async () => {
    let clock = 0;
    const asked: string[] = [];
    let fail = true;
    let found = 0;
    const forks = createForkUpstreams({
      now: () => clock,
      retryMs: 1_000,
      onChange: () => found++,
      parent: async (_host, repo) => {
        asked.push(repo);
        if (fail) throw new Error("offline");
        return "Northwind/Ledger";
      },
    });
    expect([...forks.known([ledger])]).toEqual([]);
    await forks.settled();
    expect([...forks.known([ledger])]).toEqual([]);
    await forks.settled();
    expect(asked).toEqual([FORK]);
    fail = false;
    clock = 1_000;
    expect([...forks.known([ledger])]).toEqual([]);
    await forks.settled();
    expect(found).toBe(1);
    expect([...forks.known([ledger])]).toEqual([`${HOST}/${UP}`]);
    clock = 1_000 + FORK_RECHECK_MS - 1;
    expect([...forks.known([ledger])]).toEqual([`${HOST}/${UP}`]);
    expect(asked).toEqual([FORK, FORK]);
    expect([...forks.known([{ host: "gitlab.com", repo: UP, origin: { host: "gitlab.com", display: FORK } }])]).toEqual([]);
    await forks.settled();
    expect(asked).toHaveLength(2);
  });

  test("a fork answer is asked again after an hour: access granted meanwhile brings every PR back; a failure then keeps the fork", async () => {
    let clock = 0;
    let answer: string | Error = UP;
    let changes = 0;
    const forks = createForkUpstreams({
      now: () => clock,
      retryMs: 1_000,
      onChange: () => changes++,
      parent: async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    forks.known([ledger]);
    await forks.settled();
    expect([...forks.known([ledger])]).toEqual([`${HOST}/${UP}`]);
    expect(changes).toBe(1);
    // A blip at the hour's check: the fork stands (no jump to everyone's PRs) and is asked again after the retry time.
    answer = new Error("offline");
    clock = FORK_RECHECK_MS;
    expect([...forks.known([ledger])]).toEqual([`${HOST}/${UP}`]);
    await forks.settled();
    expect([...forks.known([ledger])]).toEqual([`${HOST}/${UP}`]);
    expect(changes).toBe(1);
    // Granted triage meanwhile: GitHub now says "no fork to hide"; the answer stands while asked, then every PR is back.
    answer = "";
    clock = FORK_RECHECK_MS + 1_000;
    expect([...forks.known([ledger])]).toEqual([`${HOST}/${UP}`]);
    await forks.settled();
    expect([...forks.known([ledger])]).toEqual([]);
    expect(changes).toBe(2);
  });

  test("the parent counts only while the person merely reads it; no parent, a maintainer, or a name gh cannot take is no fork", async () => {
    const g = gh();
    g.parents[FORK] = UP;
    g.parents["dana/scratch"] = "";
    const read = forkParentReader(g.run);
    expect(await read(HOST, FORK)).toBe(UP);
    for (const permission of ["WRITE", "TRIAGE", "MAINTAIN", "ADMIN"]) {
      g.permission = permission;
      expect(await read(HOST, FORK)).toBe("");
    }
    // A permission GitHub does not name (gh signed in as an app, some enterprise hosts): every PR stays, as before.
    for (const permission of [null, undefined, "SOMETHING_NEW", "read"]) {
      g.permission = permission;
      expect(await read(HOST, FORK)).toBe("");
    }
    g.permission = "READ";
    expect(await read(HOST, FORK)).toBe(UP);
    expect(await read(HOST, "dana/scratch")).toBe("");
    await expect(read(HOST, "dana/gone")).rejects.toThrow();
    const asks = g.parentAsks().length;
    expect(await read(HOST, "group/sub/project")).toBe("");
    expect(g.parentAsks()).toHaveLength(asks);
  });
});

describe("the PRs the person chose there, read by number", () => {
  test("newest first, landed ones and ones whose thread is gone left out, so more than the read takes never loses the newest", async () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();
    // 60 hand-offs, oldest first, as the hand-offs file keeps them; the oldest five merged, two threads deleted.
    const owners = new Map(Array.from({ length: 60 }, (_, i) => [key(UP, i + 1), { thread_id: `t${i + 1}`, at: at(i + 1) }] as const));
    const landed = [1, 2, 3, 4, 5].map((n) => ({ key: key(UP, n).toUpperCase() }));
    // Docketed half a minute after PR 30 was handed off; PR 60 docketed long before its hand-off (the later counts).
    const docket = { [key(UP, 100)]: { at: new Date(Date.parse(at(30)) + 30_000).toISOString() }, [key(UP, 60)]: { at: at(0) } };
    const keys = chosenPullKeys(docket, owners, landed, (thread) => thread !== "t59" && thread !== "t58");
    expect(keys.slice(0, 3)).toEqual([key(UP, 60), key(UP, 57), key(UP, 56)]);
    expect(keys).not.toContain(key(UP, 1));
    expect(keys).not.toContain(key(UP, 58));
    expect(keys).toContain(key(UP, 100));
    expect(keys.indexOf(key(UP, 100))).toBe(keys.indexOf(key(UP, 30)) - 1);
    expect(keys).toHaveLength(54);
    // The read by number takes the first `GH_BY_NUMBER_MAX`: the newest.
    const g = gh();
    g.others = Array.from({ length: 100 }, (_, i) => node(UP, i + 1));
    const read = await readGithubPullsByNumber((args) => g.run("gh", args), HOST, keys.map((k) => ({ repo: UP, number: Number(k.split("#")[1]) })));
    expect(read.nodes).toHaveLength(GH_BY_NUMBER_MAX);
    expect(read.nodes.map((n) => n.number)).toContain(60);
    expect(read.nodes.map((n) => n.number)).not.toContain(6);
  });
});

describe("automatic agents", () => {
  test("a repository read through the person's own lists only counts as read whole, so the agents consider the PRs listed there", async () => {
    const g = gh();
    g.own.authored = [node(UP, 1, "dana")];
    g.own.requested = [node(UP, 2)];
    const pulls = createInboxPulls({ run: g.run, log: () => {} });
    const listed = await pulls.list([{ host: HOST, repo: UP, project_id: "p1", mine_only: true }], { wait: true });
    expect(listed.pulls.map((p) => p.key).sort()).toEqual([key(UP, 1), key(UP, 2)]);
    expect(pulls.othersCovered(listed)).toContain(`${HOST}/${UP}`);
  });

  test("a read by number that fails keeps the chosen PR listed (as a failed search keeps its rows) and the repository not read whole", async () => {
    const g = gh();
    g.own.authored = [node(UP, 1, "dana")];
    g.others = [node(UP, 5)];
    let clock = Date.UTC(2026, 11, 1);
    const pulls = createInboxPulls({ run: g.run, log: () => {}, now: () => clock, kept: () => [key(UP, 5)] });
    const repos = [{ host: HOST, repo: UP, project_id: "p1", mine_only: true as const }];
    const first = await pulls.list(repos, { wait: true });
    expect(first.pulls.map((p) => p.key).sort()).toEqual([key(UP, 1), key(UP, 5)]);
    expect(pulls.othersCovered(first)).toContain(`${HOST}/${UP}`);
    g.keptFails = true;
    clock += 60_000;
    const asked = g.keptAsks().length;
    const listed = await pulls.list(repos, { wait: true, refresh: true });
    expect(g.keptAsks().length).toBeGreaterThan(asked);
    expect(listed.pulls.map((p) => p.key).sort()).toEqual([key(UP, 1), key(UP, 5)]);
    expect(pulls.othersCovered(listed)).toEqual([]);
  });
});
