/**
 * `InboxStore.deleteThreads` (Settings → Storage's "Delete old archived threads"), over a real store in a temp folder.
 * What would regress: a batch that rewrites a project's files once per thread (hundreds of whole-file rewrites, the
 * Inbox frozen meanwhile), or a batch that leaves on disk anything other than what deleting the threads one at a time
 * leaves (a question, a ghost thread, another thread's line).
 */
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";
import { jsonlInboxLog } from "./store-log/jsonl-log";
import type { InboxLog, InboxLogFactory } from "./store-log/log";
import { joinSwarm, saySwarm, startSwarm } from "./swarm";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const START = Date.parse("2026-06-01T12:00:00Z");
const claude = { kind: "agent" as const, host: "claude-code", session: "ses_claude", name: "Claude Code" };
const caller = { session: "ses_claude", host: "claude-code", name: null };

/** A store with two projects: threads with replies, a question, a swarm, and threads that stay. */
function world(dir: string, log?: InboxLogFactory) {
  let clock = START;
  const open = () => InboxStore.open(dir, { now: () => new Date((clock += 1000)), ...(log ? { log } : {}) });
  const store = open();
  const harbor = store.ensureProject({ name: "harbor", root: join(dir, "harbor") });
  const fern = store.ensureProject({ name: "fern-api", root: join(dir, "fern-api") });
  const send = (project: string, subject: string, body = subject) => store.sendMessage({ project_id: project, author: claude, subject, body }).message.id;
  const reply = (project: string, threadId: string, body: string) => store.sendMessage({ project_id: project, author: claude, body, reply_to: threadId });
  const a = send(harbor.id, "pricing", ":::question\nPer berth or per foot?\n\n- [ ] Per berth\n- [ ] Per foot\n:::");
  reply(harbor.id, a, "Also the docks.");
  const b = send(harbor.id, "swarmed");
  startSwarm(store, b);
  joinSwarm(store, b, caller);
  saySwarm(store, b, caller, "Working on it.");
  const keptHarbor = send(harbor.id, "kept-harbor");
  reply(harbor.id, keptHarbor, "Stays.");
  const c = send(fern.id, "retry");
  reply(fern.id, c, "Retried.");
  const keptFern = send(fern.id, "kept-fern", ":::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::");
  return { store, open, doomed: [a, b, c], kept: [keptHarbor, keptFern] };
}

function filesOf(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rel of readdirSync(dir, { recursive: true }) as string[]) {
    if (statSync(join(dir, rel)).isFile()) out.set(rel, readFileSync(join(dir, rel), "utf8"));
  }
  return out;
}

test("a batch rewrites each project's files once, not once per thread", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-delete-threads-")));
  dirs.push(dir);
  const batches: number[] = [];
  const counting: InboxLogFactory = (inboxDir) => {
    const inner = jsonlInboxLog(inboxDir);
    const log = Object.create(inner) as InboxLog;
    log.deleteThreads = (project, threadIds, messageIds, seq) => {
      batches.push(threadIds.size);
      inner.deleteThreads(project, threadIds, messageIds, seq);
    };
    return log;
  };
  const w = world(dir, counting);
  w.store.deleteThreads(w.doomed);
  // Two projects: harbor's two threads and the swarm's ghost thread in one pass, fern's one thread in another.
  expect(batches.sort()).toEqual([1, 3]);
  for (const id of w.doomed) expect(w.store.message(id)).toBeNull();
  for (const id of w.kept) expect(w.store.message(id)).not.toBeNull();
});

test("what a batch leaves on disk is exactly what deleting the threads one at a time leaves", () => {
  const one = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-delete-one-")));
  const batch = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-delete-batch-")));
  dirs.push(one, batch);
  const w = world(one);
  cpSync(one, batch, { recursive: true });
  expect(filesOf(batch)).toEqual(filesOf(one));
  // The same store twice, on the same clock: one at a time in the first, one batch in the second.
  const single = InboxStore.open(one, { now: () => new Date(START + 3600_000) });
  for (const id of w.doomed) single.deleteThread(id);
  const many = InboxStore.open(batch, { now: () => new Date(START + 3600_000) });
  many.deleteThreads(w.doomed);
  const left = filesOf(one);
  expect(filesOf(batch)).toEqual(left);
  // And the deletes did remove lines: the comparison is not of two untouched folders.
  const messages = [...left.entries()].filter(([rel]) => rel.endsWith("messages.jsonl")).map(([, text]) => text).join("");
  for (const id of w.doomed) expect(messages).not.toContain(id);
  for (const id of w.kept) expect(messages).toContain(id);
});
