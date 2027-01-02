/**
 * Where a short `group/project!45` lands in a project with no usable remote host (#4270). The failure these guard: an
 * agent in a folder with no git `origin` adds `group/project!45`, and the Inbox puts it on gitlab.com although the
 * person's only GitLab is self-managed: a wrong link, a glab sign-in prompt for gitlab.com, and the project's private
 * path asked of the public site. glab never runs: its config file and `glab config path` are stand-ins, read through
 * the Inbox's own code (inbox-gitlab-hosts.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { gitlabHostsSnapshot, learnGitlabHosts } from "@plannotator/core/forge-refs";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createGitlabHosts } from "./inbox-gitlab-hosts";
import { registerInboxThreadPullsTool } from "./inbox-mcp-pulls";
import { createProjectRepoHost, shortRefHostWithoutRemote } from "./inbox-project-host";
import { createInboxRepoCache } from "./inbox-repos";
import type { RefRunner } from "./ref-cards";

const roots: string[] = [];
const learned = [...gitlabHostsSnapshot()];
afterEach(() => {
  learnGitlabHosts(learned);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };

/** glab's config file as glab writes it: gitlab.com is listed by default, signed in or not. */
const glabConfig = (...hosts: string[]) => `git_protocol: ssh\nhosts:\n${hosts.map((host) => `    ${host}:\n        api_protocol: https\n`).join("")}`;

/**
 * A store with projects whose `origin` hosts are given (null: a folder with no remote), a thread in the first, and the
 * thread_pulls tool wired to the Inbox's own host resolver. `glab`: what glab's config file lists; `gitlabHosts`: the
 * config.json list.
 */
async function world(options: { remotes: (string | null)[]; glab?: string[]; gitlabHosts?: string[] }) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-project-host-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date("2026-11-30T10:00:00.000Z") });
  const names = ["harbor", "fern-api", "quill-docs", "ledger", "harbor-two", "fern-two"];
  const hostByRoot = new Map<string, string | null>();
  const projects = options.remotes.map((host, i) => {
    const root = `/work/${names[i]}`;
    hostByRoot.set(root, host);
    return store.ensureProject({ name: names[i]!, root });
  });
  const repos = createInboxRepoCache({ read: async (root) => (hostByRoot.get(root) == null ? null : { host: hostByRoot.get(root)!, display: "acme/app" }) });
  // The Inbox reads every project's origin once it listens; the resolver peeks at the others.
  await Promise.all(projects.map((project) => repos.refresh(project.root)));
  const glabRuns: string[][] = [];
  const run: RefRunner = async (cli, args) => {
    glabRuns.push([cli, ...args]);
    return { stdout: "/glab/config.yml\n", stderr: "", exitCode: 0 };
  };
  const gitlabHosts = createGitlabHosts({
    run,
    env: {},
    home: "/nohome",
    read: async (path) => (path === "/glab/config.yml" && options.glab ? glabConfig(...options.glab) : Promise.reject(new Error("ENOENT"))),
    config: () => ({ gitlabHosts: options.gitlabHosts ?? [] }),
  });
  const projectHost = createProjectRepoHost({ store, repos, gitlabHosts });
  const project = projects[0]!;
  const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "Opened the MR.", subject: "Retries" }).message.id;
  let handler: ((input: Record<string, unknown>) => Promise<{ isError?: boolean }>) | null = null;
  const fake = { registerTool: (_name: string, _config: unknown, call: typeof handler) => (handler = call) } as unknown as McpServer;
  registerInboxThreadPullsTool(fake, { store, projectHost });
  const tryAdd = (ref: string) => handler!({ thread_id: thread, add: [ref], agent_session: "ses_a", agent_host: "claude-code", agent_name: "Claude Code" });
  const add = async (ref: string) => {
    const result = await tryAdd(ref);
    expect(result.isError).toBeFalsy();
    return store.threadPulls(thread).map((pull) => pull.url);
  };
  return { add, tryAdd, store, thread, projectHost, project, glabRuns };
}

describe("a short owner/repo#123 reads the project's own remote host (#4700)", () => {
  test("on a self-hosted Forgejo it is refused and nothing is stored; on GitHub Enterprise it is on that host", async () => {
    const forgejo = await world({ remotes: ["forgejo.example.com"], glab: ["gitlab.com"] });
    expect((await forgejo.tryAdd("alice/private-repo#123")).isError).toBe(true);
    expect(forgejo.store.threadPulls(forgejo.thread)).toEqual([]);
    expect(await forgejo.add("https://github.com/alice/private-repo/pull/123")).toEqual(["https://github.com/alice/private-repo/pull/123"]);
    const ghe = await world({ remotes: ["github.acme.dev"] });
    expect(await ghe.add("alice/app#7")).toEqual(["https://github.acme.dev/alice/app/pull/7"]);
  });

  test("a folder with no remote stays on github.com, even where a short !45 would take the person's GitLab", async () => {
    const w = await world({ remotes: [null, "gitlab.example.com"], glab: ["gitlab.com", "gitlab.example.com"] });
    expect(await w.add("alice/app#7")).toEqual(["https://github.com/alice/app/pull/7"]);
    expect(await w.add("group/project!45")).toEqual(["https://github.com/alice/app/pull/7", "https://gitlab.example.com/group/project/-/merge_requests/45"]);
  });

  test("an unnamed self-managed GitLab glab lists is a GitLab, so its owner/repo#123 stays github.com's", async () => {
    const w = await world({ remotes: ["code.acme.dev"], glab: ["gitlab.com", "code.acme.dev"] });
    expect(await w.add("alice/app#7")).toEqual(["https://github.com/alice/app/pull/7"]);
  });

  test("on a self-managed GitLab or Bitbucket the project's own acme/app#7 is refused and nothing is stored; another repository's is github.com's", async () => {
    for (const host of ["gitlab.acme.dev", "bitbucket.org"]) {
      const w = await world({ remotes: [host], glab: ["gitlab.com"] });
      expect((await w.tryAdd("Acme/App#7")).isError).toBe(true);
      expect(w.store.threadPulls(w.thread)).toEqual([]);
      expect(await w.add("alice/app#7")).toEqual(["https://github.com/alice/app/pull/7"]);
    }
    const github = await world({ remotes: ["github.com"] });
    expect(await github.add("acme/app#7")).toEqual(["https://github.com/acme/app/pull/7"]);
  });

  test("on a bare SSH nickname (e.g. forgejo-host) owner/repo#123 is refused even when a GitLab guess exists; !45 still uses the GitLab guess", async () => {
    const w = await world({ remotes: ["forgejo-host", "gitlab.example.com"], glab: ["gitlab.com", "gitlab.example.com"] });
    expect((await w.tryAdd("alice/private-repo#123")).isError).toBe(true);
    expect(w.store.threadPulls(w.thread)).toEqual([]);
    expect(await w.add("group/project!45")).toEqual(["https://gitlab.example.com/group/project/-/merge_requests/45"]);
  });
});

describe("a short group/project!45 in a project with no usable remote host (#4270)", () => {
  test("lands on the one GitLab glab knows besides gitlab.com, through the agent's thread_pulls", async () => {
    const w = await world({ remotes: [null, "github.com"], glab: ["gitlab.com", "gitlab.example.com"] });
    expect(await w.add("group/project!45")).toEqual(["https://gitlab.example.com/group/project/-/merge_requests/45"]);
    // glab was asked where its file is, and nothing about any host.
    expect(w.glabRuns).toEqual([["glab", "config", "path"]]);
  });

  test("a self-managed GitLab only in config.json's gitlabHosts counts the same, with its port", async () => {
    const w = await world({ remotes: [null], glab: ["gitlab.com"], gitlabHosts: ["code.acme.dev:8443"] });
    expect(await w.add("group/project!45")).toEqual(["https://code.acme.dev:8443/group/project/-/merge_requests/45"]);
  });

  test("with several GitLabs known, the one most projects' remotes use", async () => {
    const w = await world({
      remotes: [null, "gitlab.example.com", "gitlab.example.com", "gitlab.com", "github.com", "github.com"],
      glab: ["gitlab.com", "gitlab.example.com", "gitlab.other.example"],
    });
    expect(await w.add("group/project!45")).toEqual(["https://gitlab.example.com/group/project/-/merge_requests/45"]);
  });

  test("a project on an unnamed self-managed host glab lists counts as a GitLab remote", async () => {
    const w = await world({ remotes: [null, "code.acme.dev", "code.acme.dev"], glab: ["gitlab.com", "code.acme.dev", "gitlab.other.example"] });
    expect(await w.add("group/project!45")).toEqual(["https://code.acme.dev/group/project/-/merge_requests/45"]);
  });

  test("a dotless SSH alias is no usable host either: the person's GitLab, not gitlab.com", async () => {
    const w = await world({ remotes: ["work-gl"], glab: ["gitlab.com", "gitlab.example.com"] });
    expect(await w.add("group/project!45")).toEqual(["https://gitlab.example.com/group/project/-/merge_requests/45"]);
  });

  test("nothing points elsewhere: gitlab.com, as before", async () => {
    const w = await world({ remotes: [null, "github.com", "gitlab.com"], glab: ["gitlab.com"] });
    expect(await w.add("group/project!45")).toEqual(["https://gitlab.com/group/project/-/merge_requests/45"]);
  });

  test("a project with a remote keeps its own host, and a GitHub remote still means gitlab.com", async () => {
    const own = await world({ remotes: ["gitlab.acme.dev"], glab: ["gitlab.com", "gitlab.example.com"] });
    expect(await own.add("group/project!45")).toEqual(["https://gitlab.acme.dev/group/project/-/merge_requests/45"]);
    const github = await world({ remotes: ["github.com"], glab: ["gitlab.com", "gitlab.example.com"] });
    expect(await github.add("group/project!45")).toEqual(["https://gitlab.com/group/project/-/merge_requests/45"]);
  });
});

describe("the guess's rule", () => {
  test("a tie between gitlab.com and a self-managed GitLab goes to the self-managed one; between two, the first by name", () => {
    expect(shortRefHostWithoutRemote(["gitlab.com", "b.example", "a.example"], ["gitlab.com", "gitlab.b.example"])).toBe("gitlab.b.example");
    expect(shortRefHostWithoutRemote([], ["gitlab.z.example", "gitlab.a.example"])).toBe("gitlab.a.example");
  });

  test("most projects on gitlab.com is gitlab.com; GitHub and Bitbucket hosts in the lists never count", () => {
    expect(shortRefHostWithoutRemote(["gitlab.com", "a.example", "b.example"], ["gitlab.com", "gitlab.com", "gitlab.a.example"])).toBeNull();
    expect(shortRefHostWithoutRemote(["github.com", "bitbucket.org", "gitlab.com"], ["github.com", "bitbucket.org"])).toBeNull();
  });
});
