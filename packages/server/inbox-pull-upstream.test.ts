/**
 * "Repos you forked: only mine" (inbox-pull-upstream.ts). A scripted gh stands in for GitHub and keeps every call; the
 * Inbox is real, its projects' remotes are given. What regresses:
 *  - with the setting on, a repository the person forked still named by an Others search, so other people's PRs there
 *    fill Reviews and the board, or the person's own PRs and the ones they review there leaving with them;
 *  - a plain clone, a repository whose fork check failed, or the setting off losing any PR;
 *  - GitHub asked about a fork on every list read, a failure never asked again, a GitLab host asked at all;
 *  - the setting not kept in config.json, or a malformed value written;
 *  - a merged board keeping a linked machine's PRs, not the person's own, of a repository the person forked, or a far
 *    machine's `upstreams` lost on the way in.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxPull } from "@plannotator/core/inbox-types";
import type { RefRunner } from "@plannotator/shared/ref-cards";
import { startInboxServer, type InboxServer } from "./inbox";
import { parseFarBoard } from "./inbox-machine-pulls";
import { createForkUpstreams, forkedOthersLeftOut } from "./inbox-pull-upstream";
import { waitFor } from "../../tests/helpers/inbox-world";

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
  own: Record<"requested" | "authored" | "assigned" | "merged" | "reviewed", Node[]>;
  others: Node[];
  /** `owner/repo` → its parent's `owner/repo` ("" for none); a repository not here fails. */
  parents: Record<string, string>;
  /** Holds every parent ask until it resolves (a slow GitHub). */
  gate: Promise<void> | null;
  othersSearches(): string[];
  ownSearches(): string[];
  parentAsks(): string[][];
  keptAsks(): string[][];
  run: RefRunner;
}

function gh(): FakeGh {
  const g: FakeGh = {
    calls: [],
    own: { requested: [], authored: [], assigned: [], merged: [], reviewed: [] },
    others: [],
    parents: {},
    gate: null,
    othersSearches: () => g.calls.flatMap((args) => (args.some((a) => a.includes("InboxPullsOthers")) ? args.filter((a) => /^others\d+=/.test(a)) : [])),
    ownSearches: () => g.calls.flatMap((args) => (args.some((a) => a.startsWith("query=query InboxPulls(") || a.startsWith("query=query InboxPulls ")) ? args.filter((a) => /^\w+=is:pr/.test(a) && !/^others/.test(a)) : [])),
    parentAsks: () => g.calls.filter((args) => args[0] === "api" && args.some((a) => /^repos\/[^/]+\/[^/]+$/.test(a))),
    keptAsks: () => g.calls.filter((args) => args.some((a) => a.startsWith("query=query InboxPullsKept"))),
    run: (async (cli, args) => {
      if (cli !== "gh") return { stdout: "", stderr: "not found", exitCode: 127 };
      if (args[0] === "auth") return { stdout: JSON.stringify({ hosts: { [HOST]: [{ login: "dana", active: true, state: "success" }] } }), stderr: "", exitCode: 0 };
      g.calls.push(args);
      const repoPath = args[0] === "api" ? args.find((a) => /^repos\/[^/]+\/[^/]+$/.test(a)) : undefined;
      if (repoPath) {
        if (g.gate) await g.gate;
        const parent = g.parents[repoPath.slice(6)];
        return parent === undefined ? { stdout: "", stderr: "HTTP 502", exitCode: 1 } : { stdout: `${parent}\n`, stderr: "", exitCode: 0 };
      }
      const query = args.find((a) => a.startsWith("query="))?.slice(6);
      if (!query) return { stdout: "", stderr: "HTTP 404", exitCode: 1 };
      const arg = (name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
      const data: Record<string, unknown> = { viewer: { login: "dana" }, rateLimit: { cost: 1, remaining: 4000, resetAt: "2026-12-01T01:00:00Z" } };
      if (query.startsWith("query InboxPullsDetails")) {
        const ids = [...query.matchAll(/"(PR_[^"]+)"/g)].map((m) => m[1]!);
        const nodes = ids.map((id) => ({ id, reviewDecision: null, mergeable: "MERGEABLE", reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, commits: { nodes: [] } }));
        return { stdout: JSON.stringify({ data: { rateLimit: { remaining: 4000, resetAt: "2026-12-01T01:00:00Z" }, nodes } }), stderr: "", exitCode: 0 };
      }
      if (query.startsWith("query InboxPullsKept")) {
        const every = [...g.others, ...Object.values(g.own).flat()];
        for (const [, i, n] of query.matchAll(/\n {2}k(\d+): repository\(owner: \$o\d+, name: \$n\d+\) \{ pullRequest\(number: (\d+)\)/g)) {
          const repo = `${arg(`o${i}`)}/${arg(`n${i}`)}`.toLowerCase();
          data[`k${i}`] = { pullRequest: every.find((row) => String((row.repository as Node).nameWithOwner).toLowerCase() === repo && row.number === Number(n)) ?? null };
        }
        return { stdout: JSON.stringify({ data }), stderr: "", exitCode: 0 };
      }
      for (const [, alias] of query.matchAll(/\n {2}(\w+): search\(/g)) {
        const search = arg(alias!) ?? "";
        const kind = /review-requested/.test(search) ? "requested" : /reviewed-by:@me/.test(search) ? "reviewed" : /assignee/.test(search) ? "assigned" : /is:merged/.test(search) ? "merged" : /author:@me/.test(search) ? "authored" : null;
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
 * (`plainLedger`: its origin is that repository too; `originHost`: the origin's host as its URL names it), and `web`, a
 * plain clone. Others: tomas's PRs in each, one the person reviewed; the person's own: their PR in the forked
 * repository and one asking for their review there.
 */
async function world(options: { onlyMine?: boolean; plainLedger?: boolean; origin?: string; originHost?: string; parent?: string; gate?: Promise<void> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pull-upstream-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  if (options.onlyMine) writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxUpstreamOnlyMine: true }));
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
  const setOnlyMine = (on: unknown) => fetch(`${base}/api/inbox/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ upstream_only_mine: on }) });
  return { base, dataDir, g, list, shows, setOnlyMine };
}

const key = (repo: string, n: number) => `${HOST}/${repo}#${n}`;
const EVERY = [key(UP, 1), key(UP, 2), key(UP, 3), key(UP, 5), key(WEB, 9)];
const MINE = [key(UP, 1), key(UP, 2), key(UP, 3), key(WEB, 9)];

beforeEach(() => {
  delete process.env.PLANNOTATOR_DATA_DIR;
});

describe("Repos you forked: only mine", () => {
  test("off: every open PR of the repository the person forked is listed, Others names it, and nothing more is asked", async () => {
    const w = await world();
    await w.shows(EVERY);
    await w.shows(EVERY, "?everywhere=1");
    expect(w.g.othersSearches().some((s) => s.includes(`repo:${UP}`))).toBe(true);
    expect(w.g.parentAsks()).toEqual([]);
    expect(w.g.ownSearches().some((s) => s.includes("reviewed-by:@me"))).toBe(false);
    expect(w.g.keptAsks()).toEqual([]);
  });

  test("on: the forked repository leaves Others and the board; the person's own PRs there stay, the ones they reviewed too; GitHub is asked once", async () => {
    const w = await world({ onlyMine: true });
    const shown = await w.shows(MINE);
    expect(shown.pulls.find((p) => p.key === key(UP, 3))?.reviewed).toBe(true);
    await w.shows(MINE, "?everywhere=1");
    // The last Others search names the plain clone's repository, not the forked one; reviews are searched there only.
    expect(w.g.othersSearches().at(-1)).toContain(`repo:${WEB}`);
    expect(w.g.othersSearches().at(-1)).not.toContain(`repo:${UP}`);
    expect(w.g.ownSearches().filter((s) => s.includes("reviewed-by:@me")).every((s) => s.includes(`repo:${UP}`) && !s.includes(`repo:${WEB}`))).toBe(true);
    await w.shows(MINE, "?refresh=1");
    expect(w.g.parentAsks().map((args) => args.find((a) => a.startsWith("repos/")))).toEqual([`repos/${FORK}`]);
  });

  test("a read never waits for the fork check: until it lands every PR shows, then the lists read again", async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => (release = done));
    const w = await world({ onlyMine: true, gate });
    await w.shows(EVERY);
    expect(w.g.parentAsks()).toHaveLength(1);
    release();
    await w.shows(MINE);
  });

  test("turned on, off and on again: config.json keeps it, and a forked repository's other PRs leave at once once known", async () => {
    const w = await world();
    await w.shows(EVERY);
    const on = await w.setOnlyMine({ on: true });
    expect(on.status).toBe(200);
    expect(((await on.json()) as { upstream_only_mine: unknown }).upstream_only_mine).toEqual({ on: true });
    expect(JSON.parse(readFileSync(join(w.dataDir, "config.json"), "utf8")).inboxUpstreamOnlyMine).toBe(true);
    expect(((await (await fetch(`${w.base}/api/inbox/settings`)).json()) as { upstream_only_mine: unknown }).upstream_only_mine).toEqual({ on: true });
    await w.shows(MINE);
    expect((await w.setOnlyMine({ on: false })).status).toBe(200);
    await w.shows(EVERY);
    // Known now: the Others answer read while off still holds tomas's PR there, and the very next list leaves it out.
    expect((await w.setOnlyMine({ on: true })).status).toBe(200);
    expect((await w.list()).keys).toEqual(MINE);
    // A value that is not `{ on: boolean }` is refused and writes nothing.
    expect((await w.setOnlyMine(true)).status).toBe(422);
    expect(JSON.parse(readFileSync(join(w.dataDir, "config.json"), "utf8")).inboxUpstreamOnlyMine).toBe(true);
  });

  test("on, a PR the person docketed in the forked repository stays, read by number", async () => {
    const w = await world({ onlyMine: true });
    await w.shows(MINE);
    const docketed = await fetch(`${w.base}/api/inbox/pulls/docket`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys: [key(UP, 5)], on: true }) });
    expect(docketed.status).toBe(200);
    await w.shows(EVERY);
    await w.shows(EVERY, "?everywhere=1");
    expect(w.g.keptAsks().length).toBeGreaterThan(0);
  });

  test("on, an origin named by an SSH alias of the same host is a fork all the same", async () => {
    const w = await world({ onlyMine: true, originHost: "github.com-work" });
    await w.shows(MINE);
    expect(w.g.parentAsks()[0]).toEqual(expect.arrayContaining(["--hostname", HOST, `repos/${FORK}`]));
  });

  test("on, a clone whose origin is the repository itself changes nothing and asks nothing", async () => {
    const w = await world({ onlyMine: true, plainLedger: true });
    await w.shows(EVERY);
    expect(w.g.parentAsks()).toEqual([]);
  });

  test("on, a fork check that fails, or a fork of another repository, changes nothing", async () => {
    const failed = await world({ onlyMine: true, origin: "dana/elsewhere" });
    await failed.shows(EVERY);
    expect(failed.g.parentAsks()).toHaveLength(1);
    await failed.shows(EVERY);
    const other = await world({ onlyMine: true, parent: "acme/ledger" });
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
      onFound: () => found++,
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
    clock = 10_000_000;
    expect([...forks.known([ledger])]).toEqual([`${HOST}/${UP}`]);
    expect(asked).toEqual([FORK, FORK]);
    expect([...forks.known([{ host: "gitlab.com", repo: UP, origin: { host: "gitlab.com", display: FORK } }])]).toEqual([]);
    await forks.settled();
    expect(asked).toHaveLength(2);
  });
});

describe("the merged board", () => {
  const pull = (repo: string, number: number): InboxPull =>
    ({ key: `${HOST}/${repo}#${number}`, host: HOST, repo, number, mine: false, requested: false, state: "open", url: `https://github.com/${repo}/pull/${number}`, title: "t" }) as unknown as InboxPull;

  test("in a forked repository, known here or on a linked machine, only the person's own and chosen PRs stay, this machine's rows too", () => {
    const pulls = [
      pull(UP, 5),
      { ...pull(UP, 6), machine: "ibx_far" },
      { ...pull(UP, 7), machine: "ibx_far", mine: true },
      { ...pull(UP, 8), machine: "ibx_far", requested: true },
      { ...pull(UP, 9), machine: "ibx_far", assigned: true },
      { ...pull(UP, 10), reviewed: true as const },
      pull(UP, 11),
      { ...pull(WEB, 3), machine: "ibx_far" },
    ];
    const kept = forkedOthersLeftOut({ pulls }, new Set([`${HOST}/${UP}`]), new Set([key(UP, 11)])).pulls.map((p) => p.number);
    expect(kept).toEqual([7, 8, 9, 10, 11, 3]);
  });

  test("a far board's `upstreams` is read in, and absent from an older Inbox", () => {
    const list = { pulls: [], upstreams: [`${HOST}/${UP}`, 7, ""] };
    expect(parseFarBoard(list, null, "2026-12-04T00:00:00Z")?.upstreams).toEqual([`${HOST}/${UP}`]);
    expect(parseFarBoard({ pulls: [] }, null, "2026-12-04T00:00:00Z")?.upstreams).toBeUndefined();
  });
});

describe("two linked Inboxes", () => {
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  beforeEach(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  });
  afterEach(() => {
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
  });

  /** An Inbox with one fork clone of `upstream` (origin `dana/<name>`): tomas's PR and the person's own there. */
  async function machine(upstream: string, onlyMine: boolean) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pull-upstream-linked-")));
    roots.push(root);
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
    // Its own sandboxed data dir: nothing it reads by the environment reaches the real ~/.plannotator.
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    const clone = join(root, "clone");
    mkdirSync(clone, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: clone, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    const fork = `dana/${upstream.split("/")[1]}`;
    const g = gh();
    g.parents[fork] = upstream;
    g.others = [node(upstream, 5)];
    g.own.authored = [node(upstream, 1, "dana")];
    const tailscale = (args: string[]) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, codeReview: true, upstreamOnlyMine: onlyMine, refRunner: g.run, readProjectRepo: async (dir) => (dir === clone ? { display: upstream, host: HOST, origin: { display: fork, host: HOST } } : null) });
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;
    const client = new Client({ name: "pull-upstream-linked", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    clients.push(client);
    await client.callTool({ name: "send_message", arguments: { project_path: clone, body: "hello", thread: "clone", agent_session: "ses_clone", agent_name: "Claude Code", agent_host: "claude-code" } });
    return { base, dataDir };
  }

  test("each window's merged board follows its own setting, for a linked machine's fork clone too", async () => {
    const API = "acme/api";
    // A: the setting on, a fork clone of acme/api. B: the setting off, a fork clone of northwind/ledger.
    const a = await machine(API, true);
    const b = await machine(UP, false);
    const offered = (await (await fetch(`${b.base}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as { link: string };
    const linked = await fetch(`${a.base}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: b.base, back: a.base }) });
    expect(linked.status).toBe(201);
    /** The merged board once a far read after `since` is in (a read runs on every ask, so `pending` stays on). */
    const board = async (base: string, since = "") => {
      const answer = (await (await fetch(`${base}/api/inbox/pulls?everywhere=1&machines=1`)).json()) as { pulls: InboxPull[]; hosts: { others_pending?: true }[]; machines?: Record<string, { read_at: string | null; pending: boolean }> };
      const far = Object.values(answer.machines ?? {});
      const done = !answer.hosts.some((h) => h.others_pending) && far.length > 0 && far.every((m) => m.read_at && m.read_at > since);
      return done ? answer.pulls.map((p) => `${p.key}${p.machine ? " far" : ""}`).sort() : null;
    };
    // On B, the setting off: its forked repository lists everything. A reads no other people's PRs of the repository it
    // forked, so they are on no board: each machine's board is what it reads.
    const exactly = (base: string, want: string[], since = "") =>
      waitFor(`the merged board at ${base}`, async () => {
        const rows = await board(base, since);
        return rows && JSON.stringify(rows) === JSON.stringify(want) ? rows : null;
      });
    await exactly(b.base, [`${key(API, 1)} far`, key(UP, 1), key(UP, 5)]);
    // On A, read after B's board lists tomas's PR: both forked repositories lose it; the person's own PRs stay.
    await exactly(a.base, [key(API, 1), `${key(UP, 1)} far`], new Date().toISOString());
  }, 60_000);
});
