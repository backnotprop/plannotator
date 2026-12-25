/**
 * Each Inbox project's git `origin` on the thread payload (#1840), so the
 * window can link bare `#123` refs: a real Inbox on loopback, an agent
 * writing through the official MCP client, and temp git repositories with
 * fake remote URLs (nothing is fetched; `git remote get-url` only reads
 * config). Every test uses its own temp data dir.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxProjectRepo } from "@plannotator/core/inbox-types";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxRepoCache, readInboxProjectRepo } from "./inbox-repos";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

// Nothing here may reach the real tailscale CLI: a trap fails loudly first on
// PATH. The user's git config stays out too (an insteadOf rule rewrites the
// URL `remote get-url` prints).
const ENV_KEYS = ["PATH", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"] as const;
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  const bin = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-repos-bin-")));
  roots.push(bin);
  writeFileSync(join(bin, "tailscale"), "#!/bin/sh\necho 'inbox-repos.test: tailscale must not run' >&2\nexit 97\n");
  chmodSync(join(bin, "tailscale"), 0o755);
  process.env.PATH = `${bin}:${saved.PATH ?? ""}`;
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-repos-")));
  roots.push(root);
  return root;
}

function gitProject(root: string, name: string, origin: string | null): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
  if (origin) Bun.spawnSync(["git", "remote", "add", "origin", origin], { cwd: dir });
  return dir;
}

async function send(server: InboxServer, projectPath: string, body: string): Promise<string> {
  const client = new Client({ name: "inbox-repos-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const result = (await client.callTool({ name: "send_message", arguments: { project_path: projectPath, body } })) as {
    structuredContent: { thread_id: string };
  };
  return result.structuredContent.thread_id;
}

async function threadRepo(server: InboxServer, threadId: string): Promise<InboxProjectRepo | null | undefined> {
  const response = await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}`);
  return ((await response.json()) as { thread: { project: { repo?: InboxProjectRepo | null } } }).thread.project.repo;
}

/** The thread's repo once the background resolve has landed (a read never waits for git). */
async function settledRepo(server: InboxServer, threadId: string): Promise<InboxProjectRepo | null | undefined> {
  for (let i = 0; i < 100; i++) {
    const repo = await threadRepo(server, threadId);
    if (repo) return repo;
    await Bun.sleep(30);
  }
  return threadRepo(server, threadId);
}

test("a git project's origin rides on the thread payload; a folder without git, or without origin, reads null", async () => {
  const root = tempRoot();
  const widgets = gitProject(root, "widgets", "git@github.com:acme/widgets.git");
  const noOrigin = gitProject(root, "scratch", null);
  const notes = join(root, "notes");
  mkdirSync(notes);
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);

  const notesThread = await send(server, notes, "Notes from the meeting.");
  const scratchThread = await send(server, noOrigin, "A local experiment.");
  const widgetsThread = await send(server, widgets, "This fixes #123.");

  expect(await settledRepo(server, widgetsThread)).toEqual({ display: "acme/widgets", host: "github.com" });
  // The field is always present on the thread payload, null when there is no origin.
  expect(await threadRepo(server, notesThread)).toBeNull();
  expect(await threadRepo(server, scratchThread)).toBeNull();
  // The same answers straight from git, so null here is the resolved answer, not a pending one.
  expect(await readInboxProjectRepo(notes)).toBeNull();
  expect(await readInboxProjectRepo(noOrigin)).toBeNull();
  // Once resolved, the payload says so (`repo_known`): the window stops reading the thread again on every record
  // for a repo that will never come.
  const known = async (threadId: string) => {
    for (let i = 0; i < 100; i++) {
      const project = ((await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}`)).json()) as { thread: { project: { repo_known?: true } } }).thread.project;
      if (project.repo_known) return true;
      await Bun.sleep(30);
    }
    return false;
  };
  expect(await known(scratchThread)).toBe(true);
  expect(await known(notesThread)).toBe(true);
});

test("a remote written as a bare SSH nickname is resolved through the ssh config, and a full hostname is left alone (#4700)", async () => {
  const root = tempRoot();
  const sshConfig = ["Host forgejo-alias", "\tHostName forgejo.example.com"].join("\n");
  const aliased = gitProject(root, "aliased", "git@forgejo-alias:alice/private-repo.git");
  const named = gitProject(root, "named", "git@forgejo.example.com:alice/private-repo.git");
  expect(await readInboxProjectRepo(aliased, undefined, { sshConfig })).toEqual({ display: "alice/private-repo", host: "forgejo.example.com" });
  expect(await readInboxProjectRepo(named, undefined, { sshConfig })).toEqual({ display: "alice/private-repo", host: "forgejo.example.com" });
});

test("a fork checkout links refs to the remote `gh repo set-default` picked, not to origin (#3585)", async () => {
  const root = tempRoot();
  const fork = gitProject(root, "fork", "git@github.com:me/project.git");
  Bun.spawnSync(["git", "remote", "add", "upstream", "git@github.com:org/project.git"], { cwd: fork });
  // Without gh's choice, origin wins.
  expect(await readInboxProjectRepo(fork)).toEqual({ display: "me/project", host: "github.com" });
  Bun.spawnSync(["git", "config", "remote.upstream.gh-resolved", "base"], { cwd: fork });
  // origin's repository comes beside it (inbox-pull-upstream.ts tells a fork by it), and the cache
  // keeps it apart from the repository windows and links are given.
  expect(await readInboxProjectRepo(fork)).toEqual({ display: "org/project", host: "github.com", origin: { display: "me/project", host: "github.com" } });
  const cache = createInboxRepoCache();
  expect(await cache.refresh(fork)).toEqual({ display: "org/project", host: "github.com" });
  expect(cache.peek(fork)).toEqual({ display: "org/project", host: "github.com" });
  expect(cache.origin(fork)).toEqual({ display: "me/project", host: "github.com" });
  // A pick git cannot name (its URL gone) falls back to origin rather than linking nothing.
  const stale = gitProject(root, "stale", "git@github.com:me/project.git");
  Bun.spawnSync(["git", "config", "remote.gone.gh-resolved", "base"], { cwd: stale });
  expect(await readInboxProjectRepo(stale)).toEqual({ display: "me/project", host: "github.com" });
});

test("a repo not resolved yet is not known: the payload carries no repo_known until its read lands", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const cache = createInboxRepoCache({ read: async () => (await gate, null) });
  expect(cache.get("/p")).toBeNull();
  expect(cache.known("/p")).toBe(false);
  release();
  await cache.refresh("/p");
  expect(cache.get("/p")).toBeNull();
  expect(cache.known("/p")).toBe(true);
});

test("an Inbox that starts on an existing store resolves its projects' remotes; GitLab subgroups and https URLs parse", async () => {
  const root = tempRoot();
  const dataDir = join(root, "data");
  const platform = gitProject(root, "platform", "https://gitlab.example.com/group/sub/platform.git");
  const first = await startInboxServer({ dataDir });
  servers.push(first);
  const threadId = await send(first, platform, "See #7.");
  first.stop();
  servers.splice(servers.indexOf(first), 1);

  // A new process, no new message and no thread read yet: the Inbox resolves
  // the project by itself, and only once it is listening (after the start returned).
  const reads: { root: string; afterStart: boolean }[] = [];
  let returned = false;
  const second = await startInboxServer({
    dataDir,
    readProjectRepo: (root) => {
      reads.push({ root, afterStart: returned });
      return readInboxProjectRepo(root);
    },
  });
  returned = true;
  servers.push(second);
  for (let i = 0; i < 100 && reads.length === 0; i++) await Bun.sleep(10);
  expect(reads).toEqual([{ root: platform, afterStart: true }]);
  expect(await settledRepo(second, threadId)).toEqual({ display: "group/sub/platform", host: "gitlab.example.com" });
});

test("the projects list carries a project's origin host once resolved; a folder without a repo carries none", async () => {
  const root = tempRoot();
  const widgets = gitProject(root, "widgets", "git@gitlab.example.com:team/widgets.git");
  const notes = join(root, "notes");
  mkdirSync(notes);
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const widgetsThread = await send(server, widgets, "See #7.");
  await send(server, notes, "Notes from the meeting.");
  expect(await settledRepo(server, widgetsThread)).toEqual({ display: "team/widgets", host: "gitlab.example.com" });
  const response = await fetch(`http://127.0.0.1:${server.port}/api/inbox/projects`);
  const { projects } = (await response.json()) as { projects: { name: string; repo_host?: string | null }[] };
  expect(projects.find((p) => p.name === "widgets")?.repo_host).toBe("gitlab.example.com");
  expect(projects.find((p) => p.name === "notes")).not.toHaveProperty("repo_host");
});

test("peek answers what the cache holds, however old, and never reads", async () => {
  let clock = 0;
  const reads: string[] = [];
  const cache = createInboxRepoCache({
    ttlMs: 1_000,
    now: () => clock,
    read: async (root) => {
      reads.push(root);
      return { display: "acme/one", host: "github.com" };
    },
  });
  expect(cache.peek("/one")).toBeNull();
  await Bun.sleep(5);
  expect(reads).toEqual([]);
  await cache.refresh("/one");
  clock = 5_000;
  expect(cache.peek("/one")).toEqual({ display: "acme/one", host: "github.com" });
  await Bun.sleep(5);
  expect(reads).toEqual(["/one"]);
});

test("the cache runs at most four reads at once and queues the rest", async () => {
  let active = 0;
  let peak = 0;
  const cache = createInboxRepoCache({
    read: async (root) => {
      active++;
      peak = Math.max(peak, active);
      await Bun.sleep(5);
      active--;
      return { display: `acme/${root.slice(1)}`, host: "github.com" };
    },
  });
  const roots = Array.from({ length: 12 }, (_, i) => `/p${i}`);
  const answers = await Promise.all(roots.map((root) => cache.refresh(root)));
  expect(peak).toBe(4);
  expect(answers.map((a) => a?.display)).toEqual(roots.map((root) => `acme/${root.slice(1)}`));
});

test("the cache answers without waiting, dedupes a running resolve, and refreshes a stale entry in the background", async () => {
  let clock = 0;
  const calls: string[] = [];
  let answer: InboxProjectRepo | null = { display: "acme/one", host: "github.com" };
  const cache = createInboxRepoCache({
    ttlMs: 1_000,
    now: () => clock,
    read: async (root) => {
      calls.push(root);
      return answer;
    },
  });
  // Unknown: null now, one resolve started (a second read joins it).
  expect(cache.get("/r")).toBeNull();
  expect(cache.get("/r")).toBeNull();
  await cache.refresh("/r");
  expect(calls).toEqual(["/r"]);
  expect(cache.get("/r")).toEqual({ display: "acme/one", host: "github.com" });
  expect(calls).toEqual(["/r"]);

  // Stale: the old answer now, the new one after the background resolve.
  answer = { display: "acme/two", host: "github.com" };
  clock = 1_000;
  expect(cache.get("/r")).toEqual({ display: "acme/one", host: "github.com" });
  await cache.refresh("/r");
  expect(cache.get("/r")).toEqual({ display: "acme/two", host: "github.com" });
});

test("a folder that does not answer never holds up a thread, nor the Send that brings it back; its repos come once the folder answers", async () => {
  const root = tempRoot();
  const home = join(root, "home");
  const project = gitProject(root, "tide", "git@github.com:acme/tide.git");
  const other = gitProject(join(home, "Documents"), "harbor", "git@github.com:acme/harbor.git");
  let answer = () => {};
  const folder = new Promise<void>((done) => (answer = done));
  const server = await startInboxServer({ dataDir: join(root, "data"), folderGate: { home, probe: () => ({ answered: folder, kill: () => {} }) } });
  servers.push(server);
  const at = `http://127.0.0.1:${server.port}`;
  const { message } = server.store.sendMessage({
    project_id: server.store.ensureProject({ name: "tide", root: project }).id,
    author: { kind: "agent", host: "claude-code", session: "ses-tide", name: null },
    body: "Fixed in #7.",
    from_project: { name: "harbor", root: other },
  } as never);
  type Read = { repos_pending?: true; project: { repo?: InboxProjectRepo | null }; messages: { from_project?: { repo?: InboxProjectRepo | null } | null }[] };
  const quick = async <T>(ask: () => Promise<Response>): Promise<T> => {
    const started = performance.now();
    const body = (await (await ask()).json()) as T;
    // A folder has 3 s to answer: the read must not wait for it.
    expect(performance.now() - started).toBeLessThan(1_000);
    return body;
  };
  const read = async () => {
    const { thread } = await quick<{ thread: Read }>(() => fetch(`${at}/api/inbox/threads/${message.id}`));
    return [thread.repos_pending, thread.project.repo, thread.messages[0]!.from_project?.repo];
  };
  expect((await read())[0]).toBe(true);
  // Its own project is not in that folder: only the one the message was written from still waits.
  const tide = { display: "acme/tide", host: "github.com" };
  for (let i = 0; i < 100 && !(await read())[1]; i++) await Bun.sleep(30);
  expect(await read()).toEqual([true, tide, undefined]);
  const sent = await quick<{ thread_read?: { thread: Read } }>(() =>
    fetch(`${at}/api/inbox/messages/${message.id}/reply`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at }, body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: "go-on", words: "Go on.", with_thread: true }) }));
  expect(sent.thread_read?.thread.repos_pending).toBe(true);

  answer();
  for (let i = 0; i < 100 && (await read())[0]; i++) await Bun.sleep(30);
  expect(await read()).toEqual([undefined, tide, { display: "acme/harbor", host: "github.com" }]);
});

test("a folder that does not answer never holds up the decisions; its repo found later moves the thread's key and a window hears of it", async () => {
  const root = tempRoot();
  const project = gitProject(root, "tide", null);
  const other = gitProject(root, "harbor", null);
  const answer = new Map<string, () => void>();
  const folders = new Map([project, other].map((at) => [at, new Promise<void>((done) => answer.set(at, done))]));
  const server = await startInboxServer({
    dataDir: join(root, "data"),
    readProjectRepo: async (at) => {
      await folders.get(at);
      return at === project ? { display: "acme/tide", host: "github.com" } : { display: "acme/harbor", host: "github.com" };
    },
  });
  servers.push(server);
  const at = `http://127.0.0.1:${server.port}`;
  const author = { kind: "agent" as const, host: "claude-code", session: "ses-tide", name: null };
  const { message } = server.store.sendMessage({
    project_id: server.store.ensureProject({ name: "tide", root: project }).id,
    author,
    body: ["See #7.", "", ":::question", "Ship it?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n"),
    from_project: { name: "harbor", root: other },
  } as never);
  type Card = { thread: { project: { repo?: InboxProjectRepo | null } }; message: { repo?: InboxProjectRepo | null } };
  const card = async () => {
    const [one] = ((await (await fetch(`${at}/api/inbox/decisions?machines=1&counts=1&thread=${message.id}`)).json()) as { decisions: Card[] }).decisions;
    return [one!.thread.project.repo, one!.message.repo];
  };
  const key = async () =>
    ((await (await fetch(`${at}/api/inbox/threads?machines=1`)).json()) as { sections: { threads: { thread_id: string; decide_key?: string }[] }[] }).sections.flatMap((s) => s.threads).find((row) => row.thread_id === message.id)!.decide_key;

  const started = performance.now();
  expect(await card()).toEqual([null, null]);
  // The wait a slow git had was 3 s.
  expect(performance.now() - started).toBeLessThan(1_000);
  const before = await key();
  expect(before).toBeTruthy();

  const abort = new AbortController();
  const stream = await fetch(`${at}/api/inbox/events?cursor=0&window=win-0123456789abcdef&permission=granted&origin=http%3A%2F%2Flocalhost&machines=1`, { signal: abort.signal });
  let heard = "";
  void (async () => {
    for await (const chunk of stream.body as unknown as AsyncIterable<Uint8Array>) heard += new TextDecoder().decode(chunk);
  })().catch(() => {});
  await Bun.sleep(1_500);
  const labels = () => heard.split("\n\n").some((event) => event.includes("event: deliveries") && /"labels":true/.test(event));
  const tide = { display: "acme/tide", host: "github.com" };
  const harbor = { display: "acme/harbor", host: "github.com" };
  // The project the writer works in answers first, then the thread's own.
  let last = before;
  for (const [at, now] of [[other, [null, harbor]], [project, [tide, harbor]]] as const) {
    heard = "";
    answer.get(at)!();
    for (let i = 0; i < 100 && !labels(); i++) await Bun.sleep(30);
    expect(labels()).toBe(true);
    const moved = await key();
    expect(moved).not.toBe(last);
    last = moved;
    expect(await card()).toEqual([...now]);
  }
  abort.abort();
});

test("macOS's question about a folder outlasts the lookup: the decision has its writer's repo once the person answers, with no read in between", async () => {
  const root = tempRoot();
  const home = join(root, "home");
  const project = gitProject(root, "tide", "git@github.com:acme/tide.git");
  const other = gitProject(join(home, "Documents"), "harbor", "git@github.com:acme/harbor.git");
  let answer = () => {};
  const folder = new Promise<void>((done) => (answer = done));
  const server = await startInboxServer({ dataDir: join(root, "data"), folderGate: { home, timeoutMs: 50, probe: () => ({ answered: folder, kill: () => {} }) } });
  servers.push(server);
  const at = `http://127.0.0.1:${server.port}`;
  const { message } = server.store.sendMessage({
    project_id: server.store.ensureProject({ name: "tide", root: project }).id,
    author: { kind: "agent", host: "claude-code", session: "ses-tide", name: null },
    body: ["See #7.", "", ":::question", "Ship it?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n"),
    from_project: { name: "harbor", root: other },
  } as never);
  const card = async () => ((await (await fetch(`${at}/api/inbox/decisions`)).json()) as { decisions: { message: { repo?: InboxProjectRepo | null } }[] }).decisions[0]!.message.repo;
  const key = () => server.store.listRows().find((row) => row.thread_id === message.id)!.decide_key;
  expect(await card()).toBeNull();
  // The lookup has given up by now.
  await Bun.sleep(300);
  const before = key();
  answer();
  for (let i = 0; i < 100 && key() === before; i++) await Bun.sleep(30);
  expect(key()).not.toBe(before);
  expect(await card()).toEqual({ display: "acme/harbor", host: "github.com" });
});
