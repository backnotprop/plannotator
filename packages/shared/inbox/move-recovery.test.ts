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
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxId } from "@plannotator/core/inbox-types";
import { readInboxCommentDraft, saveInboxCommentDraft } from "./comment-drafts";
import { INBOX_MOVES_FILE, readMoveLines, type InboxMoveStage } from "./move";
import type { InboxLog, InboxRawLine } from "./store-log/log";
import { jsonlInboxLog } from "./store-log/jsonl-log";
import { openInboxStores, type InboxStores } from "./stores";
import { inboxStorePath, inboxUploadAttachments, receiveInboxUpload } from "./uploads";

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
const COMMENT_KEY = "file:notes.txt";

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
  first.setPinned(root.id, true);
  saveInboxCommentDraft(first.dir, root.id, { key: COMMENT_KEY, text: "a comment on the notes" }, NOW);
  // A tag on the thread and one on its card: the move makes both in the destination by name and re-tags the card there.
  first.setThreadTagNamed(root.id, "Ledger", true);
  const person = { kind: "person" } as InboxAuthor;
  first.createCard({ project_id: fern.id, by: person, threads: [root.id], title: "Auth card", initiative: first.createInitiative({ name: "Quill docs", by: person }).id });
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
  const other = first.sendMessage({ project_id: fern.id, author: agent, body: "other", subject: "Other" }).message;
  return { dataDir, stores, thread: root.id, other: other.id };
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
  // A tag a move makes in another Inbox by name has a fresh id each run: every `ini_` id reads as its tag's name.
  const names = new Map<string, string>();
  for (const [name, text] of Object.entries(out)) {
    if (!name.endsWith("initiatives.jsonl")) continue;
    for (const raw of text.split("\n")) {
      const line = JSON.parse(raw) as { record: { id: string; name: string } };
      names.set(line.record.id, line.record.name);
    }
  }
  for (const [name, text] of Object.entries(out)) {
    const read = text.replace(/ini_[0-9A-HJKMNP-TV-Z]{26}/g, (id) => `tag:${names.get(id) ?? id}`);
    // A tags file with no mark and no colour reads as no file (an undone move empties the one it wrote).
    if (name.endsWith("/tags.json") && read.trim() === JSON.stringify({ v: 1, marks: [] })) delete out[name];
    else out[name] = name.endsWith(".jsonl") ? read.split("\n").map(freshSeq).sort().join("\n") : read;
  }
  return out;
}

/**
 * A line a move writes rather than copies (a tag it makes, a card's re-tag line) takes the next free number, which a
 * move cut short may have used, as a project instance's line does: tag and card lines are compared without their seq.
 */
function freshSeq(raw: string): string {
  const line = JSON.parse(raw) as { kind?: string; seq?: number };
  return line.kind === "initiative" || line.kind === "card" ? JSON.stringify({ ...line, seq: 0 }) : raw;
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

  for (const [stage, outcome] of cases) {
    test(`two threads moved together (the start-up fold), a crash ${stage === "file" ? "mid file copy" : `after "${stage}"`}: every file of both Inboxes is as if the batch was ${outcome === "kept" ? "never moved" : "moved cleanly"}`, async () => {
      const { dataDir, stores, thread, other } = await world();
      const expected = reference(dataDir, (clean) => {
        if (outcome === "moved") clean.moveThreads([thread, other], WORK, { placed: true });
      });
      expect(() => stores.moveThreads([thread, other], WORK, { placed: true, fault: crash(stage) })).toThrow("crash");
      const { again, after } = restartTwice(dataDir);
      expect(after).toEqual(expected);
      const keeps = outcome === "kept" ? INBOX_FIRST_ID : WORK;
      expect([holders(again, thread), holders(again, other)]).toEqual([[keeps], [keeps]]);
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

  test("a move back to the first Inbox cut short whose settle fails at the next start too: reads and writes stay on the whole copy", async () => {
    const { dataDir, stores, thread } = await world();
    stores.moveThread(thread, WORK);
    expect(() => stores.moveThread(thread, INBOX_FIRST_ID, { fault: crash("lines") })).toThrow("crash");
    // The disk is still full at the next start: the settle cannot rewrite the first Inbox's files.
    faults.deleteThread = () => {
      throw new Error("ENOSPC");
    };
    const full = open(dataDir);
    expect(full.ofThread(thread)).toBe(full.opened(WORK));
    const project = full.first.message(thread)!.project_id;
    const reply = full.ofThread(thread)!.sendMessage({ project_id: project, author: agent, body: "written while the disk was full", reply_to: thread }).message;
    faults.deleteThread = null;
    const { again } = restartTwice(dataDir);
    expect(holders(again, thread)).toEqual([WORK]);
    expect(again.opened(WORK)!.message(reply.id)?.body).toBe("written while the disk was full");
    expect(again.first.threadMessageIds(thread)).toEqual([]);
  });

  test("two copies of a move cut short that each took a write: the whole copy takes the other's lines, the other goes, moves work again", async () => {
    const { dataDir, stores, thread } = await world();
    stores.moveThread(thread, WORK);
    expect(() => stores.moveThread(thread, INBOX_FIRST_ID, { fault: crash("lines") })).toThrow("crash");
    const project = stores.first.message(thread)!.project_id;
    // An older build read and wrote the copy that was not whole, and the whole one took a write too.
    const partial = stores.first.sendMessage({ project_id: project, author: agent, body: "into the partial copy", reply_to: thread }).message;
    const whole = stores.opened(WORK)!.sendMessage({ project_id: project, author: agent, body: "into the whole copy", reply_to: thread }).message;
    const { again } = restartTwice(dataDir);
    expect(holders(again, thread)).toEqual([WORK]);
    const work = again.opened(WORK)!;
    expect([work.message(partial.id)?.body, work.message(whole.id)?.body]).toEqual(["into the partial copy", "into the whole copy"]);
    expect(again.first.threadMessageIds(thread)).toEqual([]);
    expect(() => again.moveThread(thread, HOME)).not.toThrow();
    expect(holders(again, thread)).toEqual([HOME]);
    expect(again.opened(HOME)!.message(partial.id)?.body).toBe("into the partial copy");
  });

  test("Delete while a move is not settled removes every copy: the next start does not bring the thread back", async () => {
    const { dataDir, stores, thread } = await world();
    const messages = stores.first.threadMessageIds(thread);
    expect(() => stores.moveThread(thread, WORK, { fault: crash("copied") })).toThrow("crash");
    stores.deleteThread(thread);
    const { again } = restartTwice(dataDir);
    expect(holders(again, thread)).toEqual([]);
    for (const box of again.boxes()) for (const id of messages) expect(again.opened(box)!.message(id)).toBeNull();
  });

  test("a lost journal with two copies that differ: the copy with every line is kept; when each has its own line, they are joined in one", async () => {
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
    const seqs = [two.stores.first.messageCursor(here.id), two.stores.opened(WORK)!.messageCursor(there.id)];
    // Each copy has a line the other lacks; their roots' newest lines tie, so the copy that is not the first Inbox's
    // takes the other's lines (their seqs kept), and the other goes: one thread, in one Inbox, nothing lost.
    const { again: both } = restartTwice(two.dataDir);
    expect(holders(both, two.thread)).toEqual([WORK]);
    const work = both.opened(WORK)!;
    expect([work.message(here.id)?.body, work.message(there.id)?.body]).toEqual(["first's own", "Work's own"]);
    expect([work.messageCursor(here.id), work.messageCursor(there.id)]).toEqual(seqs);
    expect(both.first.threadMessageIds(two.thread)).toEqual([]);
    expect(() => both.moveThread(two.thread, INBOX_FIRST_ID)).not.toThrow();
    expect(holders(both, two.thread)).toEqual([INBOX_FIRST_ID]);
  });

  test("the star and the comment drafts go with the thread, there and back", async () => {
    const { dataDir, stores, thread } = await world();
    stores.moveThread(thread, WORK);
    const work = stores.opened(WORK)!;
    expect(work.pins().map((pin) => pin.thread_id)).toEqual([thread]);
    expect(stores.first.pins()).toEqual([]);
    expect(readInboxCommentDraft(work.dir, thread, COMMENT_KEY)?.text).toBe("a comment on the notes");
    expect(readInboxCommentDraft(stores.first.dir, thread, COMMENT_KEY)).toBeNull();
    const again = open(dataDir);
    expect(again.opened(WORK)!.pins().map((pin) => pin.thread_id)).toEqual([thread]);
    again.moveThread(thread, INBOX_FIRST_ID);
    expect(again.first.pins().map((pin) => pin.thread_id)).toEqual([thread]);
    expect(readInboxCommentDraft(again.first.dir, thread, COMMENT_KEY)?.text).toBe("a comment on the notes");
    expect(readInboxCommentDraft(again.opened(WORK)!.dir, thread, COMMENT_KEY)).toBeNull();
  });

  test("an older draft left in the destination never replaces the person's newer one", async () => {
    const { dataDir, stores, thread } = await world();
    // An undone move (an older build) left copies of both drafts in Work.
    expect(() => stores.moveThread(thread, WORK, { fault: crash("files") })).toThrow("crash");
    const work = join(dataDir, "inboxes", WORK);
    const comment = readdirSync(join(stores.first.dir, "comment-drafts"))[0]!;
    const stale = { reply: readFileSync(join(stores.first.dir, "reply-drafts", `${thread}.json`), "utf8"), comment: readFileSync(join(stores.first.dir, "comment-drafts", comment), "utf8") };
    const again = open(dataDir);
    mkdirSync(join(work, "reply-drafts"), { recursive: true });
    mkdirSync(join(work, "comment-drafts"), { recursive: true });
    writeFileSync(join(work, "reply-drafts", `${thread}.json`), stale.reply);
    writeFileSync(join(work, "comment-drafts", comment), stale.comment);
    // The person keeps writing in the first Inbox, then moves the thread.
    again.first.saveReplyDraft(thread, { body: "the newer reply", base: again.first.replyDraft(thread)!.updated_at });
    saveInboxCommentDraft(again.first.dir, thread, { key: COMMENT_KEY, text: "the newer comment", base: readInboxCommentDraft(again.first.dir, thread, COMMENT_KEY)!.updated_at }, new Date(NOW.getTime() + 60_000));
    again.moveThread(thread, WORK);
    expect(again.opened(WORK)!.replyDraft(thread)?.body).toBe("the newer reply");
    expect(readInboxCommentDraft(work, thread, COMMENT_KEY)?.text).toBe("the newer comment");
  });

  test("a moved thread's own upload reads from its new Inbox's copy through every record accessor", async () => {
    const { stores, thread } = await world();
    stores.moveThread(thread, WORK);
    const work = stores.opened(WORK)!;
    const [hit] = work.threadAttachments(thread);
    expect(hit!.attachment.path.startsWith(`${work.dir}/`)).toBe(true);
    expect(readFileSync(hit!.attachment.path, "utf8")).toBe("the notes");
    expect(work.attachment(hit!.attachment.id)!.attachment.path).toBe(hit!.attachment.path);
    // The record on disk is unchanged: it still names the folder it was sent in.
    expect(work.message(hit!.message.id)!.attachments![0]!.path).toContain("/inbox/uploads/");
  });

  test("a path is mapped only when it is one of this data folder's Inbox folders, with either separator", () => {
    const data = "/d/plannotator";
    const box = `${data}/inboxes/${WORK}`;
    expect(inboxStorePath(box, `${data}/inbox/uploads/att_1/a.png`)).toBe(`${box}/uploads/att_1/a.png`);
    expect(inboxStorePath(`${data}/inbox`, `${box}/uploads/att_1/a.png`)).toBe(`${data}/inbox/uploads/att_1/a.png`);
    // An agent's own folder named `inbox`, or another data folder: as it is.
    expect(inboxStorePath(box, "/home/ada/code/inbox/uploads/logo.png")).toBe("/home/ada/code/inbox/uploads/logo.png");
    expect(inboxStorePath(box, `/other/inboxes/${WORK}/uploads/att_1/a.png`)).toBe(`/other/inboxes/${WORK}/uploads/att_1/a.png`);
    expect(inboxStorePath(box, `${data}/inbox/uploads/att_1/a.png`.replace(/\//g, "\\"))).toBe(join(box, "uploads", "att_1", "a.png"));
  });

  test("one folder is one project on this computer: moving a folder's last thread out never splits it, moves stay possible both ways", async () => {
    const { stores } = await world();
    const first = stores.first;
    const solo = first.ensureProject({ name: "solo", root: "/work/solo" });
    const only = first.sendMessage({ project_id: solo.id, author: agent, body: "alone", subject: "Solo" }).message;
    stores.moveThread(only.id, WORK);
    // The first Inbox keeps the project (its id and settings) for the folder's next thread.
    expect(first.projectByRoot("/work/solo")?.id).toBe(solo.id);
    const next = first.sendMessage({ project_id: first.ensureProject({ name: "solo", root: "/work/solo" }).id, author: agent, body: "again", subject: "Again" }).message;
    expect(() => stores.moveThread(next.id, WORK)).not.toThrow();
    expect(() => stores.moveThread(only.id, INBOX_FIRST_ID)).not.toThrow();
    // A folder new to another Inbox takes the id the first keeps it under (a routine's run there, a send).
    expect(stores.opened(HOME)!.ensureProject({ name: "fern-api", root: "/work/fern-api" }).id).toBe(first.projectByRoot("/work/fern-api")!.id);
    // And the first takes another Inbox's id for a folder only that one knows.
    const late = stores.opened(HOME)!.ensureProject({ name: "late", root: "/work/late" });
    expect(first.ensureProject({ name: "late", root: "/work/late" }).id).toBe(late.id);
  });

  test("no temp file of a copy cut short is left after the next start", async () => {
    const { dataDir, stores, thread } = await world();
    expect(() => stores.moveThread(thread, WORK, { fault: crash("file") })).toThrow("crash");
    open(dataDir);
    expect(Object.keys(disk(dataDir)).filter((name) => name.endsWith(".move.tmp"))).toEqual([]);
    expect(existsSync(join(dataDir, "inboxes", WORK))).toBe(true);
  });
});
