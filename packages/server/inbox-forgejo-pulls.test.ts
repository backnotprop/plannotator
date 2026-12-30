/**
 * The Inbox follows pull requests on a Forgejo or Gitea (#4700). The failures these guard:
 * - a short `owner/repo#123` in a Forgejo project stored as a github.com PR and asked of github.com on every read (a
 *   private repository's name sent to a public site), or refused although the Inbox knows the project's own forge;
 * - a host guessed to be a Forgejo by its name, or a probe sent to a host the project does not point at;
 * - a Forgejo host with no token asked anyway (the trust rule), or its token sent anywhere but its own origin;
 * - an SSH nickname remote (`git@work:…`) reading a short ref any other way than before Forgejo was known.
 * Nothing here reaches a network, gh, glab or ssh: the probe, the API and the CLIs are recording fakes.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { forgejoHostsSnapshot, gitlabHostsSnapshot, learnForgejoHosts, learnGitlabHosts } from "@plannotator/core/forge-refs";
import { parseForgePullRef, parseForgeRefUrl } from "@plannotator/core/forge-ref-card";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { forgejoTokenHosts } from "@plannotator/shared/config";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { fetchFjPRCard, type PRRuntime } from "@plannotator/shared/pr-provider";
import { createForgejoHosts, FORGEJO_PROBE_RETRY_MS } from "./inbox-forgejo-hosts";
import { createGitlabHosts } from "./inbox-gitlab-hosts";
import { pullsNamedInBody } from "./inbox-mcp-hints";
import { registerInboxThreadPullsTool } from "./inbox-mcp-pulls";
import { createProjectRepoHost } from "./inbox-project-host";
import { createInboxRepoCache } from "./inbox-repos";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { createThreadPullStates, parseProjectPullRefs } from "./inbox-thread-pulls";
import { createRefCards, type ForgejoRefReader, type RefRunner } from "./ref-cards";
import type { ForgeRefCardData } from "@plannotator/core/forge-ref-card";

const roots: string[] = [];
const gitlabLearned = [...gitlabHostsSnapshot()];
const forgejoLearned = [...forgejoHostsSnapshot()];
afterEach(() => {
  learnGitlabHosts(gitlabLearned);
  learnForgejoHosts(forgejoLearned);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };

/** A fake `fetch` for the version probe: `answers` per host (a version string, or a status), every request kept. */
function probeFetch(answers: Record<string, string | number>) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push({ url, headers: { ...(init?.headers as Record<string, string>) } });
    const answer = answers[new URL(url).host];
    if (answer === undefined) throw new Error("no such host");
    if (typeof answer === "number") return new Response("not here", { status: answer });
    return Response.json({ version: answer });
  }) as unknown as typeof fetch;
  return { fetchImpl, asked };
}

/**
 * A project whose `origin` host is `remote` (null: none), a thread in it, and the agent's thread_pulls tool wired to
 * the Inbox's own host resolver with the Forgejo learning given: `tokens`, the hosts a token is configured for;
 * `probe`, what each host's `/api/v1/version` answers.
 */
async function world(options: { remote: string | null; tokens?: string[]; probe?: Record<string, string | number>; glab?: string[] }) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-forgejo-pulls-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date("2026-12-07T10:00:00.000Z") });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const repos = createInboxRepoCache({ read: async () => (options.remote == null ? null : { host: options.remote, display: "alice/private-repo" }) });
  await repos.refresh(project.root);
  const cliRuns: string[][] = [];
  const run: RefRunner = async (cli, args) => {
    cliRuns.push([cli, ...args]);
    return { stdout: "/glab/config.yml\n", stderr: "", exitCode: 0 };
  };
  const glab = options.glab ?? ["gitlab.com"];
  const gitlabHosts = createGitlabHosts({
    run,
    env: {},
    home: "/nohome",
    read: async (path) => (path === "/glab/config.yml" ? `hosts:\n${glab.map((h) => `    ${h}:\n        api_protocol: https\n`).join("")}` : Promise.reject(new Error("ENOENT"))),
    config: () => ({ gitlabHosts: [] }),
  });
  const probe = probeFetch(options.probe ?? {});
  const forgejoHosts = createForgejoHosts({ readTokenHosts: () => new Set(options.tokens ?? []), fetch: probe.fetchImpl });
  const projectHost = createProjectRepoHost({ store, repos, gitlabHosts, forgejoHosts });
  const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "Opened the PR.", subject: "Retries" }).message.id;
  let handler: ((input: Record<string, unknown>) => Promise<{ isError?: boolean }>) | null = null;
  const fake = { registerTool: (_name: string, _config: unknown, call: typeof handler) => (handler = call) } as unknown as McpServer;
  registerInboxThreadPullsTool(fake, { store, projectHost });
  const tryAdd = (ref: string) => handler!({ thread_id: thread, add: [ref], agent_session: "ses_a", agent_host: "claude-code", agent_name: "Claude Code" });
  const urls = () => store.threadPulls(thread).map((pull) => pull.url);
  const context = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => project, projectHost } as unknown as InboxMcpContext;
  const mcp = createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }> }> };
  const send = (input: Record<string, unknown>) => mcp._registeredTools.send_message!.handler({ project_path: project.root, agent_session: "ses_a", agent_host: "claude-code", ...input }, {});
  return { store, thread, project, tryAdd, urls, probe, cliRuns, forgejoHosts, send, projectHost };
}

describe("a short owner/repo#123 in a Forgejo or Gitea project is on that project's own host", () => {
  test("a host the person holds a token for: no probe is sent", async () => {
    const w = await world({ remote: "forgejo.example.com", tokens: ["forgejo.example.com"] });
    expect((await w.tryAdd("alice/private-repo#123")).isError).toBeFalsy();
    expect(w.urls()).toEqual(["https://forgejo.example.com/alice/private-repo/pulls/123"]);
    expect(w.probe.asked).toEqual([]);
  });

  test("the project's own host, confirmed once by its version answer, with no token and no repository name sent", async () => {
    const w = await world({ remote: "code.example.org", probe: { "code.example.org": "11.0.2+gitea-1.22.0" } });
    expect((await w.tryAdd("alice/private-repo#123")).isError).toBeFalsy();
    expect((await w.tryAdd("alice/private-repo#124")).isError).toBeFalsy();
    expect(w.urls()).toEqual(["https://code.example.org/alice/private-repo/pulls/123", "https://code.example.org/alice/private-repo/pulls/124"]);
    expect(w.probe.asked).toEqual([{ url: "https://code.example.org/api/v1/version", headers: { Accept: "application/json" } }]);
  });

  test("a token's port is kept: an SSH remote's host has none", async () => {
    const w = await world({ remote: "forgejo.lan", tokens: ["forgejo.lan:3000"] });
    expect((await w.tryAdd("alice/private-repo#5")).isError).toBeFalsy();
    expect(w.urls()).toEqual(["https://forgejo.lan:3000/alice/private-repo/pulls/5"]);
  });

  test("a host that is no Forgejo, or does not answer, is not learned: the short form stays refused, never github.com", async () => {
    for (const probe of [{ "code.example.org": 404 }, {}]) {
      const w = await world({ remote: "code.example.org", probe });
      expect((await w.tryAdd("alice/private-repo#123")).isError).toBe(true);
      expect(w.urls()).toEqual([]);
      expect(w.cliRuns.some(([cli]) => cli === "gh")).toBe(false);
    }
  });

  test("a host the project does not point at is never probed; GitHub and GitLab projects probe nothing", async () => {
    for (const remote of ["github.com", "gitlab.example.com", "bitbucket.org", null]) {
      const w = await world({ remote, probe: { "forgejo.example.com": "11.0.2" } });
      await w.tryAdd("alice/app#7");
      await w.tryAdd("https://forgejo.example.com/alice/app/pulls/7");
      expect(w.probe.asked).toEqual([]);
    }
  });

  test("GitLab's !45 names nothing in a Forgejo project", async () => {
    const w = await world({ remote: "forgejo.example.com", tokens: ["forgejo.example.com"] });
    expect((await w.tryAdd("group/project!45")).isError).toBe(true);
    expect(w.urls()).toEqual([]);
  });

  test("an SSH nickname remote is unchanged: owner/repo#123 is on github.com, !45 on the person's GitLab, nothing probed", async () => {
    for (const remote of ["work", "github-work", "forgejo-host"]) {
      const w = await world({ remote, tokens: ["forgejo.example.com"], glab: ["gitlab.com", "gitlab.example.com"] });
      expect((await w.tryAdd("alice/private-repo#123")).isError).toBeFalsy();
      expect((await w.tryAdd("group/project!45")).isError).toBeFalsy();
      expect(w.urls()).toEqual(["https://github.com/alice/private-repo/pull/123", "https://gitlab.example.com/group/project/-/merge_requests/45"]);
      expect(w.probe.asked).toEqual([]);
    }
  });
});

describe("a /pulls/N link is taken as a Forgejo PR only on a learned host", () => {
  test("in a GitHub project an unknown host's link is neither attached nor hinted; a token host's is attached", async () => {
    const w = await world({ remote: "github.com", tokens: ["forgejo.example.com"] });
    expect((await w.tryAdd("https://unknown.example/a/b/pulls/3")).isError).toBe(true);
    expect(pullsNamedInBody("Opened https://unknown.example/a/b/pulls/3 for this.", { host: "github.com", path: "alice/private-repo" })).toEqual([]);
    expect((await w.tryAdd("https://forgejo.example.com/alice/app/pulls/7")).isError).toBeFalsy();
    expect(w.urls()).toEqual(["https://forgejo.example.com/alice/app/pulls/7"]);
    expect(pullsNamedInBody("Opened https://forgejo.example.com/alice/app/pulls/8.", { host: "github.com", path: "alice/private-repo" }).map((pull) => pull.url)).toEqual([
      "https://forgejo.example.com/alice/app/pulls/8",
    ]);
  });
});

describe("a Forgejo link after a restart", () => {
  test("an agent's send attaches a token host's link before anything else has learned the host", async () => {
    const saved = process.env.PLANNOTATOR_DATA_DIR;
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-forgejo-send-"));
    roots.push(dataDir);
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    try {
      learnForgejoHosts([]);
      const w = await world({ remote: "github.com", tokens: ["forgejo.example.com"] });
      const sent = await w.send({ body: "Opened the PR.", subject: "Retries", pulls: ["https://forgejo.example.com/alice/app/pulls/7"] });
      expect(sent.isError).toBeFalsy();
      expect(w.store.threadPulls(String(sent.structuredContent?.thread_id)).map((pull) => pull.url)).toEqual(["https://forgejo.example.com/alice/app/pulls/7"]);
    } finally {
      if (saved === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
      else process.env.PLANNOTATOR_DATA_DIR = saved;
    }
  });

  test("a row on the thread comes off by its link though its host is no longer learned", async () => {
    learnForgejoHosts([]);
    const url = "https://forgejo.example.com/alice/app/pulls/7";
    const onThread = (key: string) => key === "forgejo.example.com/alice/app#7";
    const removed = await parseProjectPullRefs([url], "remove", "p1", async () => null, onThread);
    expect("refs" in removed && removed.refs.map((ref) => ref.key)).toEqual(["forgejo.example.com/alice/app#7"]);
    // Not on the thread, an unlearned host's link is still no PR.
    expect("error" in (await parseProjectPullRefs([url], "remove", "p1", async () => null, () => false))).toBe(true);
  });
});

describe("the version probe", () => {
  function counted(answer: () => Response) {
    const asked: { url: string; redirect: RequestRedirect | undefined }[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      asked.push({ url: String(input), redirect: init?.redirect });
      return answer();
    }) as unknown as typeof fetch;
    return { fetchImpl, asked };
  }

  test("a no is kept for 10 minutes; two looks at once send one probe", async () => {
    let at = 0;
    const probe = counted(() => new Response("no", { status: 404 }));
    const hosts = createForgejoHosts({ readTokenHosts: () => new Set(), fetch: probe.fetchImpl, now: () => at });
    expect(await Promise.all([hosts.learn("code.example.org"), hosts.learn("code.example.org")])).toEqual([false, false]);
    at = FORGEJO_PROBE_RETRY_MS - 1;
    expect(await hosts.learn("code.example.org")).toBe(false);
    expect(probe.asked).toHaveLength(1);
    at = FORGEJO_PROBE_RETRY_MS + 1;
    await hosts.learn("code.example.org");
    expect(probe.asked).toHaveLength(2);
  });

  test("a redirect is a no and is never followed", async () => {
    const probe = counted(() => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/api/v1/version" } }));
    const hosts = createForgejoHosts({ readTokenHosts: () => new Set(), fetch: probe.fetchImpl });
    expect(await hosts.learn("code.example.org")).toBe(false);
    expect(probe.asked).toEqual([{ url: "https://code.example.org/api/v1/version", redirect: "manual" }]);
    expect(forgejoHostsSnapshot().has("code.example.org")).toBe(false);
  });
});

describe("a Forgejo pull request's link reads as one without any learning", () => {
  test("`/pulls/N` on a host no rule names is a Forgejo pull request; GitHub's `/pull/N` and its own hosts are unchanged", () => {
    expect(parseForgeRefUrl("https://code.example.org/alice/app/pulls/7")).toEqual({ platform: "forgejo", host: "code.example.org", owner: "alice", repo: "app", number: 7, kind: "pull" });
    expect(parseForgeRefUrl("https://code.example.org/alice/app/pull/7")).toBeNull();
    expect(parseForgeRefUrl("https://code.example.org/alice/app/issues/7")).toBeNull();
    expect(parseForgeRefUrl("https://github.com/alice/app/pulls/7")?.platform).toBe("github");
    // A short ref in a project on a host never learned stays refused (#4704), and a bare string host never maps to a Forgejo.
    expect(parseForgePullRef("alice/app#7", { host: "code.example.org", path: "alice/app" })).toBeNull();
  });
});

const pullCard = (state: ForgeRefCardData["state"], checks: "success" | "failure" | "pending" | null = null): ForgeRefCardData => ({
  platform: "forgejo",
  kind: "pull",
  repo: "alice/private-repo",
  number: 1,
  url: "",
  title: `PR ${state}`,
  state,
  author: null,
  createdAt: "",
  updatedAt: "",
  closedAt: null,
  labels: [],
  assignees: [],
  comments: 0,
  body: "",
  bodyCut: false,
  lastComment: null,
  linked: [],
  pull: { base: "main", head: `topic-${state}`, additions: 0, deletions: 0, files: 0, review: null, checks: checks ? { state: checks, passed: 1, failed: 0, pending: 0, total: 1 } : null },
});

describe("following a Forgejo pull request's state", () => {
  test("open, draft, merged and closed are read through the token's host; checks come from its status; gh and glab never run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-forgejo-states-"));
    roots.push(dir);
    const store = InboxStore.open(dir, { now: () => new Date("2026-12-07T10:00:00.000Z") });
    const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
    const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "PRs.", subject: "Retries" }).message.id;
    const answers: Record<number, ForgeRefCardData> = { 1: pullCard("open", "success"), 2: pullCard("draft", "pending"), 3: pullCard("merged"), 4: pullCard("closed", "failure") };
    const read: { host: string; number: number }[] = [];
    const forgejo: ForgejoRefReader = {
      hosts: () => new Set(["forgejo.example.com"]),
      read: async (ref) => {
        read.push({ host: ref.host, number: ref.number });
        return answers[ref.number]!;
      },
    };
    const cli: string[] = [];
    const run: RefRunner = async (name) => {
      cli.push(name);
      return { stdout: "", stderr: "", exitCode: 1 };
    };
    const refCards = createRefCards({ run, forgejo });
    const states = createThreadPullStates({ store, refCards, run });
    const add = [1, 2, 3, 4, 5].map((n) => {
      const host = n === 5 ? "gitea.other.example" : "forgejo.example.com";
      const ref = parseForgeRefUrl(`https://${host}/alice/private-repo/pulls/${n}`)!;
      return { key: `${host}/alice/private-repo#${n}`, url: `https://${host}/alice/private-repo/pulls/${n}`, ref };
    });
    store.changeThreadPulls({ thread_id: thread, add, remove: [], by: { kind: "person" } });
    await states.refresh(store.threadPulls(thread));
    const byNumber = new Map(store.threadPulls(thread).map((pull) => [pull.url.split("/").pop(), pull]));
    expect([1, 2, 3, 4].map((n) => byNumber.get(String(n))!.state)).toEqual(["open", "draft", "merged", "closed"]);
    expect(byNumber.get("2")!.head).toBe("topic-draft");
    expect(states.live("forgejo.example.com/alice/private-repo#1")?.checks).toBe("passing");
    expect(states.live("forgejo.example.com/alice/private-repo#2")?.checks).toBe("running");
    // No token for that host: never asked, the row keeps its state as a host glab is not signed in to does, with no
    // problem words of a CLI.
    expect(byNumber.get("5")!.state).toBe("unknown");
    expect(states.live("gitea.other.example/alice/private-repo#5")?.problem).toBeUndefined();
    expect(read.map((r) => r.host)).not.toContain("gitea.other.example");
    expect(read.map((r) => r.number).sort()).toEqual([1, 2, 3, 4]);
    expect(cli).toEqual([]);
  });

  test("a github.com row an older Inbox stored for the project's own path is never asked of github.com in a Forgejo project", async () => {
    learnForgejoHosts(["forgejo.example.com"]);
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-forgejo-stored-"));
    roots.push(dir);
    const store = InboxStore.open(dir, { now: () => new Date("2026-12-07T10:00:00.000Z") });
    const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
    const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "PRs.", subject: "Retries" }).message.id;
    const url = "https://github.com/alice/private-repo/pull/123";
    store.changeThreadPulls({ thread_id: thread, add: [{ key: "github.com/alice/private-repo#123", url, ref: parseForgePullRef(url)! }], remove: [], by: { kind: "person" } });
    const cli: string[][] = [];
    const run: RefRunner = async (name, args) => {
      cli.push([name, ...args]);
      return { stdout: "", stderr: "", exitCode: 1 };
    };
    const states = createThreadPullStates({ store, refCards: createRefCards({ run }), run, projectRemoteOf: () => ({ host: "forgejo.example.com", path: "alice/private-repo" }) });
    await states.refresh(store.threadPulls(thread));
    expect(cli).toEqual([]);
    expect(store.threadPulls(thread)[0]!.state).toBe("unknown");
  });
});

describe("the Forgejo card reader", () => {
  test("reads the PR and its head's combined status, sends the token to that origin only, and maps the state", async () => {
    const asked: { url: string; auth: string | null }[] = [];
    const runtime = {
      runCommand: async () => ({ stdout: "", stderr: "", exitCode: 1 }),
      forgejoToken: (origin: string) => (origin === "https://forgejo.example.com" ? "tok-1" : null),
      fetch: (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        asked.push({ url, auth: new Headers(init?.headers).get("authorization") });
        if (url.endsWith("/pulls/7")) {
          return Response.json({ number: 7, title: "Retry", state: "open", draft: true, merged: false, head: { ref: "topic", sha: "abc123" }, base: { ref: "main" }, user: { login: "charlie" }, additions: 3, deletions: 1, changed_files: 2, comments: 4, labels: [{ name: "bug", color: "ee0701" }] });
        }
        if (url.endsWith("/commits/abc123/status")) {
          return Response.json({ state: "failure", statuses: [{ id: 1, context: "ci", status: "pending" }, { id: 2, context: "ci", status: "failure" }, { id: 3, context: "lint", status: "success" }] });
        }
        return new Response("{}", { status: 404 });
      }) as unknown as typeof fetch,
    } as unknown as PRRuntime;
    const card = await fetchFjPRCard(runtime, { platform: "forgejo", host: "forgejo.example.com", owner: "alice", repo: "private-repo", number: 7 });
    expect(card.state).toBe("draft");
    expect(card.url).toBe("https://forgejo.example.com/alice/private-repo/pulls/7");
    expect(card.pull).toMatchObject({ base: "main", head: "topic", additions: 3, deletions: 1, files: 2, checks: { state: "failure", passed: 1, failed: 1, pending: 0, total: 2 } });
    expect(asked).toEqual([
      { url: "https://forgejo.example.com/api/v1/repos/alice/private-repo/pulls/7", auth: "token tok-1" },
      { url: "https://forgejo.example.com/api/v1/repos/alice/private-repo/commits/abc123/status", auth: "token tok-1" },
    ]);
  });

  test("merged and closed; a PR with no statuses has no checks", async () => {
    for (const [pr, want] of [
      [{ state: "closed", merged: true }, "merged"],
      [{ state: "closed", merged: false }, "closed"],
    ] as const) {
      const runtime = {
        runCommand: async () => ({ stdout: "", stderr: "", exitCode: 1 }),
        fetch: (async (input: string | URL) =>
          String(input).endsWith("/status") ? Response.json({ state: "", statuses: [] }) : Response.json({ number: 1, ...pr, head: { sha: "s" }, base: {} })) as unknown as typeof fetch,
      } as unknown as PRRuntime;
      const card = await fetchFjPRCard(runtime, { platform: "forgejo", host: "forgejo.example.com", owner: "alice", repo: "app", number: 1 });
      expect(card.state).toBe(want);
      expect(card.pull?.checks).toBeNull();
    }
  });
});

describe("token hosts", () => {
  test("the https origins a token is configured for, from the environment pair and config.json; never an http one", () => {
    const env = { PLANNOTATOR_FORGEJO_TOKEN: "t", PLANNOTATOR_FORGEJO_URL: "https://Forgejo.Example.com" };
    const config = { forgejoTokens: { "https://code.example.org:3000": "t2", "http://forgejo.lan": "t3", "https://empty.example": "  " } };
    expect([...forgejoTokenHosts(config, env)].sort()).toEqual(["code.example.org:3000", "forgejo.example.com"]);
    expect([...forgejoTokenHosts({}, { PLANNOTATOR_FORGEJO_URL: "https://forgejo.example.com" })]).toEqual([]);
  });
});
