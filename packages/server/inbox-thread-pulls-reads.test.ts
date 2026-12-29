/**
 * A thread's PRs read no thread from disk: the state reader's refresh (gh failing and answering) and the Inbox's first
 * list, on more threads with PRs than the thread cache holds, answer as a store holding every thread does.
 *
 * The failure this guards: every PR read walked every PR on every thread and read each one's thread to see that it
 * exists, so an Inbox with more threads with PRs than the cache holds read threads from disk thousands of times and
 * stalled its first list for seconds.
 */
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInboxThreadPullRefs, type InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { startInboxServer, type InboxServer } from "./inbox";
import { createThreadPullStates, threadPullsAnswer } from "./inbox-thread-pulls";

process.env.PLANNOTATOR_BROWSER = NO_BROWSER;

const roots: string[] = [];
const servers: InboxServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const THREADS = 60;
const LIMITED = { maxThreads: 8, maxBytes: 64 * 1024 * 1024, idleMs: 10 * 60_000 };
const UNLIMITED = { maxThreads: 1_000_000, maxBytes: Number.MAX_SAFE_INTEGER, idleMs: 10 * 60_000 };
const T0 = Date.parse("2026-11-08T10:00:00.000Z");

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-pulls-reads-")));
  roots.push(dir);
  return dir;
}

/** THREADS threads, each with two or three PRs (one in four shares a PR with the thread before), some merged, closed, open or never read; checklists (some waiting on the person), the person's replies, an agent back after a merge, archived threads. */
function writeWorld(dataDir: string): void {
  let clock = T0;
  const store = InboxStore.open(dataDir, { now: () => new Date((clock += 60_000)) });
  const project = store.ensureProject({ name: "billing", root: "/work/billing" });
  const agent = (i: number): Extract<InboxAuthor, { kind: "agent" }> => ({ kind: "agent", host: "claude-code", session: `ses_reads_${i % 9}`, name: null });
  let pr = 0;
  for (let t = 0; t < THREADS; t++) {
    const author = agent(t);
    const root = store.sendMessage({ project_id: project.id, author, subject: `Invoice retries ${t}`, body: "Opened the PRs." }).message;
    const refs = Array.from({ length: 2 + (t % 2) }, () => `acme/billing-${pr % 3}#${++pr}`);
    if (t % 4 === 3) refs.push(`acme/billing-${(pr - 3) % 3}#${pr - 3}`);
    const parsed = parseInboxThreadPullRefs(refs, "add");
    if ("error" in parsed) throw new Error(parsed.error);
    store.changeThreadPulls({ thread_id: root.id, add: parsed.refs, by: { kind: "agent", host: author.host, session: author.session, name: null } });
    for (const [i, ref] of parsed.refs.entries()) {
      const state = (["merged", "closed", "open", "draft", null] as const)[(t + i) % 5];
      if (state) store.setThreadPullState(root.id, ref.key, { state: t % 3 === 0 ? "merged" : state, title: `PR ${ref.key}`, base: "main", head: `b${t}-${i}` });
    }
    if (t % 3 === 0) store.setThreadSteps({ thread_id: root.id, agent: author, steps: [{ step: "Ship it", status: t % 9 === 0 ? "waiting" : "done" }] });
    if (t % 5 === 0) store.sendReply(root.id, { words: "Looks right.", idempotency_key: `reply-${t}` });
    if (t % 6 === 0) {
      clock += 3 * 3_600_000;
      store.sendMessage({ project_id: project.id, author, body: "One more thing.", reply_to: root.id });
    }
    if (t % 7 === 0) store.resolveThread(root.id, true, "person");
  }
}

type Run = (cli: string, args: string[]) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

/** gh unreachable: every call fails as a network error does. */
const failing: Run = async () => ({ stdout: "", stderr: "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com", exitCode: 1 });

/** gh signed in: every PR open with passing checks, except numbers divisible by 4, merged. */
const answering: Run = async (_cli, args) => {
  if (args[0] !== "api") return { stdout: "", stderr: "github.com\n  ✓ Logged in to github.com account dana (keyring)\n", exitCode: 0 };
  const repository: Record<string, unknown> = {};
  for (const [, n] of args.join(" ").matchAll(/n(\d+): pullRequest/g)) {
    const merged = Number(n) % 4 === 0;
    repository[`n${n}`] = { state: merged ? "MERGED" : "OPEN", isDraft: false, title: `PR ${n} read`, baseRefName: "main", headRefName: `h${n}`, reviewDecision: "APPROVED", commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] } };
  }
  return { stdout: JSON.stringify({ data: { repository } }), stderr: "", exitCode: 0 };
};

function threadReads(store: InboxStore): () => number {
  const { cache } = store.kept();
  const before = cache.stats().reads;
  return () => cache.stats().reads - before;
}

const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

for (const [name, run] of [
  ["gh failing", failing],
  ["gh answering", answering],
] as const) {
  test(`the PR reader's refresh reads no thread and answers as a store holding every thread (${name})`, async () => {
    const dataDir = tempDir();
    writeWorld(dataDir);
    const read = (threadCache: typeof LIMITED) => {
      const now = T0 + 86_400_000;
      const store = InboxStore.open(dataDir, { now: () => new Date(now), threadCache });
      const told: string[][] = [];
      const logged: string[] = [];
      const reader = createThreadPullStates({ store, run: run as never, now: () => now, onLiveChange: (ids) => told.push([...ids]), log: (line) => logged.push(line) });
      return { store, reader, told, logged, now };
    };
    const held = read(UNLIMITED);
    const limited = read(LIMITED);
    limited.store.kept().cache.evictAll();
    const reads = threadReads(limited.store);

    for (const w of [held, limited]) {
      await w.reader.refresh(w.store.allThreadPulls());
      await settle();
    }
    expect(limited.store.allThreadPulls().length).toBeGreaterThan(LIMITED.maxThreads * 10);
    expect(new Set(limited.store.allThreadPulls().map((pull) => pull.thread_id)).size).toBeGreaterThan(LIMITED.maxThreads * 5);
    expect(reads()).toBe(0);
    expect(limited.told).toEqual(held.told);
    expect(limited.told.length).toBeGreaterThan(10);
    expect(limited.logged).toEqual(held.logged);
    expect(limited.store.allThreadPulls()).toEqual(held.store.allThreadPulls());
    expect(limited.store.cursor()).toBe(held.store.cursor());
    for (const threadId of held.store.threadIds()) expect(threadPullsAnswer(limited.store, limited.reader, threadId, limited.now)).toEqual(threadPullsAnswer(held.store, held.reader, threadId, held.now));
  });
}

async function startOn(dataDir: string, threadCache: typeof LIMITED, run: Run): Promise<InboxServer> {
  const server = await startInboxServer({ dataDir, threadCache, refRunner: run as never, storeNow: () => new Date(T0 + 86_400_000) });
  servers.push(server);
  return server;
}

const list = async (server: InboxServer) => {
  const response = await fetch(`${server.url}/api/inbox/threads?archived=include`, { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { sections: { threads: Record<string, unknown>[] }[] };
  return body.sections.flatMap((section) => section.threads);
};

test("the Inbox's first list and the PR reads behind it read no thread, and list as a store holding every thread", async () => {
  const dataDir = tempDir();
  writeWorld(dataDir);
  const heldDir = join(tempDir(), "data");
  cpSync(dataDir, heldDir, { recursive: true });

  for (const run of [failing, answering]) {
    const limited = await startOn(dataDir, LIMITED, run);
    const held = await startOn(heldDir, UNLIMITED, run);
    limited.store.kept().cache.evictAll();
    const reads = threadReads(limited.store);
    const first = await list(limited);
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(reads()).toBe(0);
    const expected = await list(held);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(first.length).toBe(THREADS);
    expect(first.some((row) => (row.done as { back_at?: string } | undefined)?.back_at)).toBe(true);
    expect(first).toEqual(expected);
    expect(await list(limited)).toEqual(await list(held));
    for (const server of servers.splice(0)) server.stop();
  }
});
