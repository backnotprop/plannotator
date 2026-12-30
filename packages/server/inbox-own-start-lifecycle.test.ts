/**
 * An own start's pairing never outlives what it was for (inbox-own-start.ts): a restart that lost its command ends it,
 * a deleted thread or project ends it, a command that ignores SIGTERM still ends, and no command runs without a
 * pairing. The started agent's whoami names its one thread, never the Inbox's projects. Every command is a tiny
 * script in the test's temp folder; the pairing maker is a stand-in.
 *
 * What regresses: a "failed" start whose pairing stays valid after a restart, a delete that leaves the remote agent a
 * working key, a hung start line, a command run with no PLANNOTATOR_PAIRING, a long non-ASCII message in the
 * environment past its limit, ended records kept forever, or whoami telling a started agent it can use every thread.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startedWhoami } from "./inbox-agent-door";
import { createInboxOwnStarts, INBOX_OWN_START_ENV_MESSAGE_MAX, OWN_START_RESTARTED, OWN_STARTS_FILE, type InboxOwnStartEntry } from "./inbox-own-start";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "own-start-life-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await Bun.sleep(20);
  expect(ok()).toBe(true);
};

function sh(dir: string, name: string, body: string) {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The engine over a stand-in pairing maker; `threads` are the threads the store still has. */
function world(entry: InboxOwnStartEntry, opts: { dataDir?: string; pairing?: string | null; known?: string[]; timeoutMs?: number; killGraceMs?: number } = {}) {
  const dataDir = opts.dataDir ?? temp();
  const root = temp();
  const agents = new Map<string, { session: string; started: { thread_id: string } }>();
  for (const session of opts.known ?? []) agents.set(session, { session, started: { thread_id: "msg_thread" } });
  const removed: string[] = [];
  const threads = new Set(["msg_thread"]);
  let n = 0;
  const cloud = {
    pairStarted: async () => {
      const session = `cloud.${String(++n).padStart(12, "0")}`;
      agents.set(session, { session, started: { thread_id: "" } });
      return { agent: { session } as never, pairing: opts.pairing === undefined ? `plannotator-pairing-2.fake${n}` : opts.pairing };
    },
    startedFor: () => {},
    remove: (session: string) => (removed.push(session), agents.delete(session)),
    agent: (session: string) => (agents.get(session) ?? null) as never,
    list: () => [...agents.values()] as never,
  };
  const store = {
    project: (id: string) => (id === "prj_harbor" ? ({ id, name: "harbor", root } as never) : null),
    thread: (id: string) => (threads.has(id) ? ({ thread_id: id } as never) : null),
  };
  const starts = createInboxOwnStarts({ dataDir, store, cloudAgents: cloud, entries: () => [entry], timeoutMs: opts.timeoutMs, killGraceMs: opts.killGraceMs });
  const send = async (message = "hi") => {
    const target = starts.target({ launch: { agent: "claude-code", project_id: "prj_harbor", start_in: `own:${entry.name}` } })!;
    const paired = await starts.prepare(target);
    starts.begin({ thread_id: "msg_thread", message, agent: target.agent, entry: target.entry, session: paired.agent.session, pairing: paired.pairing, project_id: "prj_harbor" });
    return paired.agent.session;
  };
  return { starts, agents, removed, threads, send, dataDir, link: () => starts.runOf("msg_thread")?.own?.link };
}

test("after a restart, a start whose command was still running is failed and its pairing ends; a waiting one keeps its pairing", () => {
  const dataDir = temp();
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  const record = (id: string, session: string, link: string, ended_at?: string) => ({ id, thread_id: id === "own_a" ? "msg_thread" : "msg_other", name: "boxd", session, agent: "claude-code", project: "harbor", folder: "/x", link, cause: null, stop: null, started_at: "2026-12-01T00:00:00.000Z", ...(ended_at ? { ended_at } : {}) });
  const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  const starts = [record("own_a", "cloud.aaaaaaaaaaaa", "starting"), record("own_b", "cloud.bbbbbbbbbbbb", "waiting"), record("own_c", "cloud.cccccccccccc", "stopped", old)];
  writeFileSync(join(dataDir, "inbox", OWN_STARTS_FILE), JSON.stringify({ v: 1, starts }));
  // A pairing no start knows (a Send refused before its thread was written) ends too.
  const w = world({ name: "boxd", start: ["/x"], stop: null }, { dataDir, known: ["cloud.aaaaaaaaaaaa", "cloud.bbbbbbbbbbbb", "cloud.dddddddddddd"] });
  w.starts.sweep();
  expect(w.removed.sort()).toEqual(["cloud.aaaaaaaaaaaa", "cloud.dddddddddddd"]);
  expect(w.starts.runOf("msg_thread")).toMatchObject({ state: "failed", cause: OWN_START_RESTARTED });
  expect(w.starts.open()).toEqual(["own_b"]);
  // An ended record older than 30 days is left out of the file at the next save.
  w.starts.stop("own_b");
  const kept = (JSON.parse(readFileSync(join(dataDir, "inbox", OWN_STARTS_FILE), "utf8")) as { starts: { id: string }[] }).starts.map((r) => r.id);
  expect(kept).toEqual(["own_a", "own_b"]);
});

test("deleting the thread (or its project) ends its start: the pairing goes and the stop command runs", async () => {
  const dir = temp();
  const stopped = join(dir, "stopped");
  const w = world({ name: "boxd", start: [sh(dir, "start", "exit 0")], stop: [sh(dir, "stop", `touch "${stopped}"`)] });
  const session = await w.send();
  await until(() => w.link() === "waiting");
  w.threads.delete("msg_thread");
  w.starts.threadsGone();
  await w.starts.settled();
  expect(w.agents.has(session)).toBe(false);
  expect(readFileSync(stopped, "utf8")).toBe("");
  expect(w.starts.open()).toEqual([]);
});

test("a start command that ignores SIGTERM is killed after the grace, and its line fails rather than starting forever", async () => {
  const dir = temp();
  const stubborn = sh(dir, "stubborn", "trap '' TERM\nfor _ in $(seq 300); do sleep 1; done");
  const w = world({ name: "boxd", start: [stubborn], stop: null }, { timeoutMs: 150, killGraceMs: 150 });
  await w.send();
  await until(() => w.link() === "failed", 4000);
});

test("the Inbox stopping kills a start command still running", async () => {
  const dir = temp();
  const w = world({ name: "boxd", start: [sh(dir, "slow", "exec sleep 30")], stop: null });
  await w.send();
  expect(w.link()).toBe("starting");
  w.starts.close();
  await until(() => w.link() === "failed");
});

test("with no pairing to give (this Inbox can't pair yet), nothing runs and the Send is refused", async () => {
  const dir = temp();
  const ran = join(dir, "ran");
  const w = world({ name: "boxd", start: [sh(dir, "start", `touch "${ran}"`)], stop: null }, { pairing: null });
  await expect(w.send()).rejects.toThrow("boxd can't start yet. Try again in a moment. Nothing was sent.");
  expect(w.agents.size).toBe(0);
  expect(w.starts.open()).toEqual([]);
});

test("a message is in the environment only while its UTF-8 bytes fit; stdin always has it", async () => {
  const dir = temp();
  const out = join(dir, "out");
  const start = sh(dir, "start", `printf '%s' "\${PLANNOTATOR_START_MESSAGE-unset}" > "${out}.env"\ncat > "${out}.stdin"`);
  const w = world({ name: "boxd", start: [start], stop: null });
  // Under the limit in characters, over it in bytes (three bytes each).
  const message = "修".repeat(Math.floor(INBOX_OWN_START_ENV_MESSAGE_MAX / 2));
  await w.send(message);
  await until(() => w.link() === "waiting");
  expect(readFileSync(`${out}.env`, "utf8")).toBe("unset");
  expect(readFileSync(`${out}.stdin`, "utf8")).toBe(message);
});

test("a started agent's whoami names its one thread and how to answer, and no other project", () => {
  const store = { thread: (id: string) => (id === "thr_mine" ? ({ subject: "Ledger sync", project: { name: "harbor" } } as never) : null) };
  const agent = { session: "cloud.0a", name: "boxd", started: { thread_id: "thr_mine", start: "boxd" } } as never;
  const result = startedWhoami(store, agent) as { content: { text: string }[]; structuredContent?: Record<string, unknown> };
  const text = result.content.map((part) => part.text).join("");
  expect(text).toContain('thr_mine ("Ledger sync") in harbor');
  expect(text).toContain("reply_to");
  expect(text).not.toContain("every thread");
  expect(result.structuredContent).toEqual({ name: "boxd", thread_id: "thr_mine", subject: "Ledger sync", project: "harbor" });
});
