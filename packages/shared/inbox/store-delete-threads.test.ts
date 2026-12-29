/**
 * `InboxStore.deleteThreads` (Settings → Storage's "Delete old archived threads"), over a real store in a temp folder.
 * What would regress: a batch that rewrites a project's files once per thread (hundreds of whole-file rewrites, the
 * Inbox frozen meanwhile), or a batch that leaves on disk anything other than what deleting the threads one at a time
 * leaves (a question, a ghost thread, another thread's line).
 *
 * A deletion takes the threads out of memory instead of reading every other one again. What would regress: the running
 * Inbox saying something other than a restart says (a session's latest message, a question's state, a host, a line read
 * from its old place in a rewritten file), a file another thread uses removed or a deleted thread's own left behind, a
 * thread back after a crash between two files, or the whole store read again.
 */
import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeRunner, random, SESSIONS, storeChanges } from "../../../tests/helpers/inbox-random-changes";
import { inboxBlobPath, recordInboxAttachments } from "./attachments";
import { InboxStore } from "./store";
import { jsonlInboxLog } from "./store-log/jsonl-log";
import { keptAgainstToday } from "./store-log/kept-check";
import type { InboxLog, InboxLogFactory } from "./store-log/log";
import { everyRead } from "./store-log/reads";
import { writeInboxWorld } from "./store-log/world";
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
    log.deleteThreads = (project, threadIds, messageIds, seq, rewritten) => {
      batches.push(threadIds.size);
      inner.deleteThreads(project, threadIds, messageIds, seq, rewritten);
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

const temp = (name: string): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `plannotator-delete-${name}-`)));
  dirs.push(dir);
  return dir;
};

/** Everything a store answers, with its own folder's name out of it. */
function said(store: InboxStore, sessions: readonly string[]): unknown {
  const reads = { ...everyRead(store, { sessions, bytes: true }), changes: [0, 0.5, 0.9].map((part) => [...store.eachChangeSince(Math.floor(store.cursor() * part))]) };
  return JSON.parse(JSON.stringify(reads).replaceAll(store.dir, "<inbox>"));
}

/** A store opened on a copy of the folder as it is now: what a restart, or a start after a crash here, reads. */
function restarted(dir: string, now: () => Date): InboxStore {
  const copy = temp("copy");
  cpSync(dir, copy, { recursive: true });
  return InboxStore.open(copy, { now });
}

for (const seed of [2, 5, 7, 40]) {
  test(`after a deletion the running store says what a restart says, and reads no other thread again (seed ${seed})`, async () => {
    const dir = temp("random");
    const grown = seed % 2 ? writeInboxWorld({ dataDir: dir, seed, steps: 80, growOnly: true }) : null;
    let clock = grown?.now().getTime() ?? START;
    const now = () => new Date(clock);
    // Few threads stay in memory: the rest are read from their places in the rewritten files.
    const store = InboxStore.open(dir, { now, threadCache: { maxThreads: 3, maxBytes: 1_000_000, idleMs: 1000 } });
    if (!grown) store.ensureProject({ name: "shop", root: join(dir, "shop") });
    const next = random(seed);
    const { changes, counted } = storeChanges({ next, store: () => store, now, dir, seed });
    // Being handed over is known only to the running Inbox, never to a restart.
    for (const name of ["a thread deleted", "threads deleted", "a project deleted", "an item is handed to its session", "an item is given back"]) delete changes[name];
    const change = changeRunner(changes, next, new Map());
    const sessions = [...SESSIONS, ...(grown?.agents.map((agent) => agent.session) ?? [])];
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 60; i++) {
        clock += 1000 + Math.floor(next() * 90_000);
        counted();
        await change();
      }
      const ids = store.threadIds();
      const doomed = [...new Set(Array.from({ length: 1 + (round % 3) }, () => ids[Math.floor(next() * ids.length)]!))];
      const kept = ids.find((id) => !doomed.includes(id) && !store.message(id)!.ghost_of)!;
      const version = store.threadVersion(kept);
      store.deleteThreads(doomed);
      expect(store.threadVersion(kept)).toBe(version);
      for (const id of doomed) expect(store.message(id)).toBeNull();
      expect(said(store, sessions)).toEqual(said(restarted(dir, now), sessions));
      const { kept: indexes, today } = keptAgainstToday(store);
      expect(indexes).toEqual(today);
    }
  }, 60_000);
}

test("a deleted thread's own files go, a file another thread uses stays, on the first deletion and on the next", async () => {
  const dir = temp("files");
  const store = InboxStore.open(dir, { now: () => new Date(START) });
  const project = store.ensureProject({ name: "harbor", root: dir });
  const send = async (subject: string, texts: string[]) => {
    const names = texts.map((text, i) => {
      writeFileSync(join(dir, `${subject}-${i}.md`), text);
      return `${subject}-${i}.md`;
    });
    const attachments = await recordInboxAttachments(store.dir, names, { base: dir, at: new Date(START).toISOString() });
    for (const { id } of attachments) mkdirSync(join(store.dir, "uploads", id), { recursive: true });
    const { id } = store.sendMessage({ project_id: project.id, author: claude, subject, body: subject, attachments }).message;
    return { id, blobs: attachments.map((a) => inboxBlobPath(store.dir, a.sent_sha256!)), uploads: attachments.map((a) => join(store.dir, "uploads", a.id)) };
  };
  const stays = await send("stays", ["shared"]);
  for (const round of ["first", "next"]) {
    const goes = await send(round, ["shared", `only ${round}`]);
    store.setPinned(goes.id, true);
    store.saveReplyDraft(goes.id, { body: "Half a word", base: null });
    expect([...goes.blobs, ...goes.uploads].every((path) => existsSync(path))).toBe(true);
    store.deleteThread(goes.id);
    expect(goes.blobs.map((path) => existsSync(path))).toEqual([true, false]);
    expect(goes.uploads.map((path) => existsSync(path))).toEqual([false, false]);
    expect([...stays.blobs, ...stays.uploads].every((path) => existsSync(path))).toBe(true);
    for (const [, text] of filesOf(store.dir)) expect(text).not.toContain(goes.id);
  }
});

test("stopped before or after any file, a restart finishes the deletion and has every other thread whole", () => {
  const seedDir = temp("crash");
  const w = world(seedDir);
  const now = () => new Date(START + 3600_000);
  const finished = InboxStore.open(cpDir(seedDir), { now });
  finished.deleteThread(w.doomed[0]!);
  const end = said(finished, ["ses_claude"]);
  const goes = [...finishedIds(w.store, w.doomed[0]!)];
  let files = 0;
  for (let stop = 0; stop <= Math.max(files, 1); stop++) {
    const dir = cpDir(seedDir);
    let crashed: InboxStore | null = null;
    files = 0;
    const store = InboxStore.open(dir, {
      now,
      log: (inboxDir) => {
        const inner = jsonlInboxLog(inboxDir);
        const log = Object.create(inner) as InboxLog;
        log.deleteThreads = (project, threadIds, messageIds, seq, rewritten) => {
          if (stop === 0) {
            // The deletion noted, no file rewritten yet.
            const noted = inner as unknown as { writeDeleting(list: unknown[]): void };
            const write = noted.writeDeleting.bind(inner);
            noted.writeDeleting = (list) => {
              write(list);
              crashed ??= restarted(dir, now);
            };
          }
          inner.deleteThreads(project, threadIds, messageIds, seq, (file, offsetOf) => {
            rewritten?.(file, offsetOf);
            if (++files === stop) crashed = restarted(dir, now);
          });
        };
        return log;
      },
    });
    store.deleteThread(w.doomed[0]!);
    const after: InboxStore = crashed!;
    for (const id of [...w.kept, ...w.doomed.slice(1)]) expect(after.threadMessageIds(id).map((m) => after.message(m))).toEqual(finished.threadMessageIds(id).map((m) => finished.message(m)));
    expect(after.message(w.doomed[0]!)).toBeNull();
    for (const [rel, text] of filesOf(after.dir)) if (!rel.startsWith("decision-lines")) for (const id of goes) expect([rel, text.includes(id)]).toEqual([rel, false]);
    expect(said(store, ["ses_claude"])).toEqual(end);
  }
  expect(files).toBeGreaterThan(1);
});

test("two deletions that broke off are both finished at the next start", () => {
  const dir = temp("two");
  const w = world(dir);
  const now = () => new Date(START + 3600_000);
  const full = () => {
    throw new Error("ENOSPC");
  };
  const store = InboxStore.open(dir, {
    now,
    log: (inboxDir) => {
      const inner = jsonlInboxLog(inboxDir);
      const log = Object.create(inner) as InboxLog;
      log.deleteThreads = (project, threadIds, messageIds, seq) => inner.deleteThreads(project, threadIds, messageIds, seq, full);
      return log;
    },
  });
  const gone = [w.doomed[0]!, w.doomed[2]!];
  const goes = gone.flatMap((id) => finishedIds(store, id));
  for (const id of gone) expect(() => store.deleteThread(id)).toThrow("ENOSPC");
  const after = InboxStore.open(dir, { now });
  for (const id of w.kept) expect(after.message(id)).not.toBeNull();
  for (const [rel, text] of filesOf(after.dir)) if (!rel.startsWith("decision-lines")) for (const id of goes) expect([rel, text.includes(id)]).toEqual([rel, false]);
  expect(existsSync(join(after.dir, "deleting.json"))).toBe(false);
});

/** A store stopped just after it noted the deletion of `ids`, with no file rewritten. */
function stoppedAfterNote(ids: (w: ReturnType<typeof world>) => string[]) {
  const from = temp("noted");
  let dir = "";
  const w = world(from, (inboxDir) => {
    const inner = jsonlInboxLog(inboxDir);
    const noted = inner as unknown as { writeDeleting(list: unknown[]): void };
    const write = noted.writeDeleting.bind(inner);
    noted.writeDeleting = (list) => {
      write(list);
      dir ||= cpDir(from);
    };
    return inner;
  });
  w.store.deleteThreads(ids(w));
  return { w, dir, note: join(dir, w.store.dir.slice(from.length), "deleting.json"), now: () => new Date(START + 3600_000) };
}

/** Every project file at the next start and the one after, against what they were. */
function staysWhole(dir: string, note: string, now: () => Date) {
  const records = () => [...filesOf(dir)].filter(([rel]) => rel.includes("projects/") && rel.endsWith(".jsonl")).sort();
  const before = records();
  for (let start = 0; start < 2; start++) {
    InboxStore.open(dir, { now });
    expect(records()).toEqual(before);
    expect(existsSync(note)).toBe(false);
  }
}

test("a thread an older Inbox showed and the person wrote in after its deletion was noted stays whole, its ghost thread too", () => {
  for (const write of [
    (store: InboxStore, id: string) => void store.sendReply(id, { words: "Keep going.", idempotency_key: "later" }),
    (store: InboxStore, id: string) => void store.sendMessage({ project_id: store.message(id)!.project_id, author: claude, body: "One more thing.", reply_to: id }),
    (store: InboxStore, id: string) => void joinSwarm(store, id, { session: "ses_late", host: "claude-code", name: null }),
  ]) {
    const { w, dir, note, now } = stoppedAfterNote((made) => [made.doomed[1]!]);
    const kept = readFileSync(note, "utf8");
    rmSync(note);
    write(InboxStore.open(dir, { now }), w.doomed[1]!);
    writeFileSync(note, kept);
    staysWhole(dir, note, now);
  }
});

test("a thread written in after a start could not finish its deletion stays whole", () => {
  const { w, dir, note, now } = stoppedAfterNote((made) => [made.doomed[0]!]);
  const messages = [...filesOf(dir)].filter(([rel, text]) => rel.endsWith("messages.jsonl") && text.includes(w.doomed[0]!)).map(([rel]) => join(dir, rel));
  const blocked = `${messages[0]!}.${process.pid}.tmp`;
  mkdirSync(blocked);
  const store = InboxStore.open(dir, { now });
  expect(existsSync(note)).toBe(true);
  store.sendReply(w.doomed[0]!, { words: "Per foot, please.", idempotency_key: "later" });
  rmSync(blocked, { recursive: true });
  staysWhole(dir, note, now);
  expect(InboxStore.open(dir, { now }).threadMessageIds(w.doomed[0]!).length).toBe(3);
});

/** The thread's messages: every record of it names one. */
const finishedIds = (store: InboxStore, id: string): string[] => [...store.threadMessageIds(id)];

function cpDir(from: string): string {
  const to = temp("copy");
  cpSync(from, to, { recursive: true });
  return to;
}
