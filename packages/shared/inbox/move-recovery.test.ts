/**
 * Multiple Inboxes: a move cut short anywhere, and what the next start (or the next move) makes of it (move.ts).
 *
 * The failures this guards: a message, reply, read mark, card, routine, draft, sent file or blob lost or kept twice
 * after a crash inside any stage (mid file copy, mid line append, mid eviction) or between two; a settle that throws
 * followed by another move of the same thread; a store that does not open at start being marked settled without its
 * eviction; a lost journal keeping the copy that lacks a reply; and recovery that cannot run twice.
 *
 * Every case compares every file of both Inboxes (each line of each `.jsonl`, every other file's bytes) with a copy of
 * the same world that took the clean path: the move done, or never started.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxId } from "@plannotator/core/inbox-types";
import { INBOX_MOVES_FILE, readMoveLines, type InboxMoveStage } from "./move";
import type { InboxLog, InboxRawLine } from "./store-log/log";
import { jsonlInboxLog } from "./store-log/jsonl-log";
import { openInboxStores, type InboxStores } from "./stores";
import { inboxUploadAttachments, receiveInboxUpload } from "./uploads";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-move-recovery-"));
  roots.push(dir);
  return dir;
};

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_mover", name: null };
const WORK = `box_01KWRK${"0".repeat(20)}`;
const HOME = `box_01KHME${"0".repeat(20)}`;
const NOW = new Date("2026-06-01T12:00:00.000Z");

/** The log's failures, switched on by a test: a disk that fills mid-append or mid-rewrite. */
const faults: {
  appendRaw: ((log: InboxLog, project: Parameters<InboxLog["appendRaw"]>[0], lines: readonly InboxRawLine[]) => void) | null;
  deleteThread: ((log: InboxLog, ...args: Parameters<InboxLog["deleteThread"]>) => void) | null;
} = { appendRaw: null, deleteThread: null };

function faultyLog(dir: string): InboxLog {
  const real = jsonlInboxLog(dir);
  return new Proxy(real, {
    get(target, key) {
      if (key === "appendRaw" && faults.appendRaw) return (project: Parameters<InboxLog["appendRaw"]>[0], lines: readonly InboxRawLine[]) => faults.appendRaw!(target, project, lines);
      if (key === "deleteThread" && faults.deleteThread) return (...args: Parameters<InboxLog["deleteThread"]>) => faults.deleteThread!(target, ...args);
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const open = (dataDir: string) => openInboxStores(dataDir, { now: () => NOW, log: faultyLog });

/**
 * A first Inbox with thread T: the person's message with a sent file, an agent's reply with a question, a read mark,
 * a reply draft, a Board card whose only thread it is and a routine posting to it; and a thread that stays.
 */
async function world() {
  faults.appendRaw = null;
  faults.deleteThread = null;
  const dataDir = tempDir();
  const stores = open(dataDir);
  stores.of(WORK);
  stores.of(HOME);
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const at = NOW.toISOString();
  const sent = await receiveInboxUpload(first.dir, "notes.txt", new Blob(["the notes"]).stream(), { at });
  const attachments = await inboxUploadAttachments(first.dir, [sent.upload_id], at);
  const root = first.startPersonThread({ project_id: fern.id, body: "files", to: { host: "pi", session: "s" }, idempotency_key: "k", attachments }).message;
  first.sendMessage({ project_id: fern.id, author: agent, body: "which one?", reply_to: root.id, questions: [{ id: "pick", kind: "single_select", prompt: "Which?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] });
  first.markRead(root.id);
  first.saveReplyDraft(root.id, { body: "half a reply" });
  first.createCard({ project_id: fern.id, by: agent, threads: [root.id], title: "Auth card" });
  first.putScheduledThread({
    id: inboxId("sch"),
    name: "Morning triage",
    enabled: true,
    approved_at: at,
    prompt: "Triage.",
    schedule: { cron: "0 14 * * *", tz: "UTC" },
    if_missed: "run_once",
    runs_on: "this_computer",
    folder: { project_id: fern.id },
    agent: "codex",
    attachments: [],
    thread_id: root.id,
    handled_through: at,
    created_at: at,
    updated_at: at,
  } as never);
  first.sendMessage({ project_id: fern.id, author: agent, body: "other", subject: "Other" });
  return { dataDir, stores, thread: root.id };
}

/** Files that differ between two runs of the same history for reasons that are not data: the journal (random move ids) and the seq floor. */
const NOT_DATA = new Set([INBOX_MOVES_FILE, "seq.json"]);

/** Every file under the data folder: each `.jsonl` as its sorted lines, every other file as its bytes. */
function disk(dataDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path, name);
      else if (!NOT_DATA.has(entry.name)) {
        const text = readFileSync(path, "utf8");
        // A project instance's line: its record (its seq is the next free number, which a move cut short may have used).
        if (entry.name === "project.json") out[name] = JSON.stringify(JSON.parse(text).record);
        // An empty log file reads as no file (an eviction can leave the routines' file empty).
        else if (entry.name.endsWith(".jsonl") && text === "") continue;
        else out[name] = entry.name.endsWith(".jsonl") ? text.split("\n").filter(Boolean).sort().join("\n") : text;
      }
    }
  };
  walk(dataDir, "");
  return out;
}

/** A copy of the world as it is now, and what it is once `then` runs on it (the clean path). */
function reference(dataDir: string, then: (stores: InboxStores) => void): Record<string, string> {
  const copy = tempDir();
  cpSync(dataDir, copy, { recursive: true });
  then(open(copy));
  return disk(copy);
}

function holders(stores: InboxStores, threadId: string): string[] {
  return stores.boxes().filter((box) => stores.opened(box)!.isThreadRoot(threadId));
}

const crash = (stage: InboxMoveStage) => (at: InboxMoveStage) => {
  if (at === stage) throw new Error("crash");
};

/** The next start, then one more: the second changes nothing (recovery is idempotent and settles the journal). */
function restartTwice(dataDir: string) {
  const again = open(dataDir);
  const after = disk(dataDir);
  const phases = readMoveLines(again.first.dir).length;
  const third = open(dataDir);
  expect(disk(dataDir)).toEqual(after);
  expect(readMoveLines(third.first.dir)).toHaveLength(phases);
  for (const entry of new Map(readMoveLines(third.first.dir).map((line) => [line.move, line])).values()) expect(["done", "aborted"]).toContain(entry.phase);
  return { again, after };
}

describe("a move cut short is settled with nothing lost", () => {
  const cases: [InboxMoveStage, "kept" | "moved"][] = [
    ["begin", "kept"],
    ["file", "kept"],
    ["files", "kept"],
    ["lines", "kept"],
    ["copied", "moved"],
    ["evicted", "moved"],
    ["done", "moved"],
  ];
  for (const [stage, outcome] of cases) {
    test(`a crash ${stage === "file" ? "mid file copy" : `after "${stage}"`}: every file of both Inboxes is as if the move was ${outcome === "kept" ? "never made" : "made cleanly"}`, async () => {
      const { dataDir, stores, thread } = await world();
      const expected = reference(dataDir, (clean) => {
        if (outcome === "moved") clean.moveThread(thread, WORK);
      });
      expect(() => stores.moveThread(thread, WORK, { fault: crash(stage) })).toThrow("crash");
      const { again, after } = restartTwice(dataDir);
      expect(after).toEqual(expected);
      expect(holders(again, thread)).toEqual([outcome === "kept" ? INBOX_FIRST_ID : WORK]);
    });
  }

  test("a crash mid line append (half the lines, the last one torn) whose settle fails too: the next start undoes it", async () => {
    const { dataDir, stores, thread } = await world();
    const expected = reference(dataDir, () => {});
    faults.appendRaw = (log, project, lines) => {
      const half = lines.slice(0, Math.ceil(lines.length / 2));
      const torn = half.at(-1)!;
      log.appendRaw(project, [...half.slice(0, -1), { ...torn, raw: torn.raw.slice(0, Math.floor(torn.raw.length / 2)) }]);
      throw new Error("ENOSPC");
    };
    faults.deleteThread = () => {
      throw new Error("ENOSPC");
    };
    expect(() => stores.moveThread(thread, WORK)).toThrow("ENOSPC");
    // Mid-move the thread reads from the copy that is whole, and the move is not marked settled while Work has part of it.
    expect(stores.ofThread(thread)).toBe(stores.first);
    expect(readMoveLines(stores.first.dir).at(-1)?.phase).toBe("begin");
    faults.appendRaw = null;
    faults.deleteThread = null;
    const { again, after } = restartTwice(dataDir);
    expect(after).toEqual(expected);
    expect(holders(again, thread)).toEqual([INBOX_FIRST_ID]);
  });

  test("a crash mid eviction (one message gone from the source) whose settle fails too: the next start finishes it", async () => {
    const { dataDir, stores, thread } = await world();
    const expected = reference(dataDir, (clean) => clean.moveThread(thread, WORK));
    const reply = stores.first.threadMessageIds(thread)[1]!;
    faults.deleteThread = (log, project, threadId, _ids, seq, also) => {
      log.deleteThread(project, threadId, new Set([reply]), seq, also);
      faults.deleteThread = () => {
        throw new Error("ENOSPC");
      };
      throw new Error("ENOSPC");
    };
    expect(() => stores.moveThread(thread, WORK)).toThrow("ENOSPC");
    expect(stores.ofThread(thread)).toBe(stores.opened(WORK));
    faults.deleteThread = null;
    const { again, after } = restartTwice(dataDir);
    expect(after).toEqual(expected);
    expect(holders(again, thread)).toEqual([WORK]);
  });

  test("recovery that throws (and recovery cut short mid eviction) is finished by the next start", async () => {
    const { dataDir, stores, thread } = await world();
    const expected = reference(dataDir, (clean) => clean.moveThread(thread, WORK));
    expect(() => stores.moveThread(thread, WORK, { fault: crash("copied") })).toThrow("crash");
    // The first start's recovery evicts part of the source, then fails.
    const reply = stores.first.threadMessageIds(thread)[1]!;
    faults.deleteThread = (log, project, threadId, _ids, seq, also) => {
      log.deleteThread(project, threadId, new Set([reply]), seq, also);
      throw new Error("EIO");
    };
    const broken = open(dataDir);
    expect(readMoveLines(broken.first.dir).at(-1)?.phase).toBe("copied");
    faults.deleteThread = null;
    const { after } = restartTwice(dataDir);
    expect(after).toEqual(expected);
  });

  test("a settle that throws, then the person moves the thread again: the first move is settled first, nothing is lost", async () => {
    const { dataDir, stores, thread } = await world();
    const expected = reference(dataDir, (clean) => {
      clean.moveThread(thread, WORK);
      clean.moveThread(thread, INBOX_FIRST_ID);
    });
    faults.deleteThread = () => {
      throw new Error("ENOSPC");
    };
    expect(() => stores.moveThread(thread, WORK)).toThrow("ENOSPC");
    // While the first move cannot be settled, another move is refused before anything is written.
    const journal = readMoveLines(stores.first.dir).length;
    const before = disk(dataDir);
    expect(() => stores.moveThread(thread, INBOX_FIRST_ID)).toThrow("still moving");
    expect(readMoveLines(stores.first.dir)).toHaveLength(journal);
    expect(disk(dataDir)).toEqual(before);
    faults.deleteThread = null;
    stores.moveThread(thread, INBOX_FIRST_ID);
    expect(holders(stores, thread)).toEqual([INBOX_FIRST_ID]);
    expect(disk(dataDir)).toEqual(expected);
    const { after } = restartTwice(dataDir);
    expect(after).toEqual(expected);
  });

  test("two unsettled moves of one thread in the journal (an older build): the partial copy goes, the whole one stays", async () => {
    const { dataDir, stores, thread } = await world();
    const expected = reference(dataDir, (clean) => clean.moveThread(thread, HOME));
    expect(() => stores.moveThread(thread, WORK, { fault: crash("lines") })).toThrow("crash");
    const journal = join(stores.first.dir, INBOX_MOVES_FILE);
    const firstMove = readFileSync(journal, "utf8");
    // An older build ran a second move without settling the first.
    writeFileSync(journal, "");
    stores.moveThread(thread, HOME);
    writeFileSync(journal, firstMove + readFileSync(journal, "utf8"));
    const { again, after } = restartTwice(dataDir);
    expect(after).toEqual(expected);
    expect(holders(again, thread)).toEqual([HOME]);
  });

  test("an Inbox that does not open at start: the move stays unsettled, a reply written meanwhile is kept when it opens", async () => {
    const { dataDir, stores, thread } = await world();
    expect(() => stores.moveThread(thread, WORK, { fault: crash("copied") })).toThrow("crash");
    const work = join(dataDir, "inboxes", WORK);
    renameSync(work, `${work}-away`);
    const without = open(dataDir);
    expect(readMoveLines(without.first.dir).at(-1)?.phase).toBe("copied");
    expect(holders(without, thread)).toEqual([INBOX_FIRST_ID]);
    const reply = without.first.sendMessage({ project_id: without.first.message(thread)!.project_id, author: agent, body: "written while Work was away", reply_to: thread }).message;
    renameSync(`${work}-away`, work);
    const back = open(dataDir);
    expect(holders(back, thread)).toEqual([INBOX_FIRST_ID]);
    expect(back.first.message(reply.id)?.body).toBe("written while Work was away");
    expect(back.opened(WORK)!.threadMessageIds(thread)).toEqual([]);
    expect(readMoveLines(back.first.dir).at(-1)?.phase).toBe("aborted");
  });

  test("a lost journal with two copies that differ: the copy with every line is kept; when each has its own line, both stay", async () => {
    const { dataDir, stores, thread } = await world();
    expect(() => stores.moveThread(thread, WORK, { fault: crash("copied") })).toThrow("crash");
    writeFileSync(join(stores.first.dir, INBOX_MOVES_FILE), "");
    const project = stores.first.message(thread)!.project_id;
    // A reply only the first Inbox's copy has (the root line is unchanged by it).
    const reply = stores.first.sendMessage({ project_id: project, author: agent, body: "only here", reply_to: thread }).message;
    const again = open(dataDir);
    expect(holders(again, thread)).toEqual([INBOX_FIRST_ID]);
    expect(again.first.message(reply.id)?.body).toBe("only here");
    expect(again.opened(WORK)!.threadMessageIds(thread)).toEqual([]);

    const two = await world();
    expect(() => two.stores.moveThread(two.thread, WORK, { fault: crash("copied") })).toThrow("crash");
    writeFileSync(join(two.stores.first.dir, INBOX_MOVES_FILE), "");
    const twoProject = two.stores.first.message(two.thread)!.project_id;
    const here = two.stores.first.sendMessage({ project_id: twoProject, author: agent, body: "first's own", reply_to: two.thread }).message;
    const there = two.stores.opened(WORK)!.sendMessage({ project_id: twoProject, author: agent, body: "Work's own", reply_to: two.thread }).message;
    const both = open(two.dataDir);
    expect(both.first.message(here.id)?.body).toBe("first's own");
    expect(both.opened(WORK)!.message(there.id)?.body).toBe("Work's own");
  });

  test("no temp file of a copy cut short is left after the next start", async () => {
    const { dataDir, stores, thread } = await world();
    expect(() => stores.moveThread(thread, WORK, { fault: crash("file") })).toThrow("crash");
    open(dataDir);
    expect(Object.keys(disk(dataDir)).filter((name) => name.endsWith(".move.tmp"))).toEqual([]);
    expect(existsSync(join(dataDir, "inboxes", WORK))).toBe(true);
  });
});
