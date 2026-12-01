/**
 * Multiple Inboxes: moving a thread between two Inbox stores (move.ts).
 *
 * The failures this guards: a message lost or said twice by a move, a crash at any stage leaving the thread in no
 * Inbox or in two after the next start, a moved line whose bytes or seq changed (cursors and read marks would break),
 * the reply draft lost with the source's copy, the first Inbox's re-read pruning an Ask AI conversation of a thread
 * another Inbox holds, and a merged reader counting a thread caught in two stores twice.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxAuthor, InboxLine } from "@plannotator/core/inbox-types";
import { addInboxAskTurn, inboxAskFiles } from "./ask";
import { inboxBlobPath } from "./attachments";
import { inboxUploadAttachments, receiveInboxUpload } from "./uploads";
import { INBOX_MOVES_FILE, readMoveLines, type InboxMoveStage } from "./move";
import { inboxMoveSyncSeam } from "./move-sync";
import type { InboxStore } from "./store";
import { openInboxStores, type InboxStores } from "./stores";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-move-"));
  roots.push(dir);
  return dir;
};

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_mover", name: null };
const WORK = `box_01KWRK${"0".repeat(20)}`;

/** A first Inbox with one thread (root, a reply with a question, a reply draft) and another thread that stays. */
function world() {
  const dataDir = tempDir();
  const stores = openInboxStores(dataDir);
  // Work exists on disk (as after New Inbox and a first write), so a restart opens it.
  stores.of(WORK);
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const root = first.sendMessage({ project_id: fern.id, author: agent, body: "the plan", subject: "Auth", thread: "auth" }).message;
  first.sendMessage({ project_id: fern.id, author: agent, body: "which one?", reply_to: root.id, questions: [{ id: "pick", kind: "single_select", prompt: "Which?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] });
  first.markRead(root.id);
  const stays = first.sendMessage({ project_id: fern.id, author: agent, body: "other", subject: "Other" }).message;
  first.saveReplyDraft(root.id, { body: "half a reply" });
  addInboxAskTurn(first.dir, root.id, { id: "turn-0001", at: new Date().toISOString(), session: "ses_ask", host: null, question: "why?" });
  return { dataDir, stores, thread: root.id, stays: stays.id };
}

/** Every line of a thread a store says, as `seq kind id record` (the bytes a client gets). */
function linesOf(store: InboxStore, threadId: string): string[] {
  const ids = new Set(store.threadMessageIds(threadId));
  return store
    .changesSince(0)
    .filter((line: InboxLine) => (line.kind === "message" && line.record.thread_id === threadId) || (line.kind === "question" && ids.has(line.record.message_id)))
    .map((line) => `${line.seq} ${line.kind} ${line.id} ${JSON.stringify(line.record)}`);
}

/** The thread's raw lines on disk in one store's project folder. */
function stored(store: InboxStore, threadId: string): string[] {
  const thread = store.threadForMove(threadId);
  return thread ? thread.lines.map((line) => line.raw).sort() : [];
}

function holders(stores: InboxStores, threadId: string): string[] {
  return stores.boxes().filter((box) => stores.opened(box)!.isThreadRoot(threadId));
}

describe("moving a thread to another Inbox", () => {
  test("the thread's lines land in the other Inbox byte for byte and leave the first; the draft goes with it", () => {
    const { stores, thread, stays } = world();
    const before = linesOf(stores.first, thread);
    const raw = stored(stores.first, thread);
    const readMark = stores.first.lineSeqOf("message", thread);
    const cursor = stores.cursor();
    expect(stores.moveThread(thread, WORK)).toEqual({ thread_id: thread, from: INBOX_FIRST_ID, to: WORK });
    const work = stores.opened(WORK)!;
    expect(holders(stores, thread)).toEqual([WORK]);
    expect(linesOf(work, thread)).toEqual(before);
    expect(stored(work, thread)).toEqual(raw);
    expect(stores.first.isThreadRoot(stays)).toBe(true);
    expect(work.replyDraft(thread)?.body).toBe("half a reply");
    expect(stores.first.replyDraft(thread)).toBeNull();
    // Nothing new for a client already past the move's start: the copy is the same lines, said once.
    expect(stores.changesSince(cursor).filter((line) => line.kind !== "project")).toEqual([]);
    // The root's newest line (the read mark's) keeps its seq: marks compare against the same numbers.
    expect(work.lineSeqOf("message", thread)).toBe(readMark);
    // The first folder keeps the thread's Ask AI conversation (another Inbox holds it).
    expect(inboxAskFiles(stores.first.dir).map((file) => file.threadId)).toContain(thread);
    expect(readMoveLines(stores.first.dir).map((entry) => entry.phase)).toEqual(["begin", "copied", "done"]);
  });

  test("there and back again gives the same lines, and a restart reads it in one Inbox", () => {
    const { dataDir, stores, thread } = world();
    const before = linesOf(stores.first, thread);
    stores.moveThread(thread, WORK);
    stores.moveThread(thread, INBOX_FIRST_ID);
    expect(holders(stores, thread)).toEqual([INBOX_FIRST_ID]);
    expect(linesOf(stores.first, thread)).toEqual(before);
    const again = openInboxStores(dataDir);
    expect(holders(again, thread)).toEqual([INBOX_FIRST_ID]);
    expect(linesOf(again.first, thread)).toEqual(before);
  });

  const stages: [InboxMoveStage, string][] = [
    ["begin", INBOX_FIRST_ID],
    ["files", INBOX_FIRST_ID],
    ["lines", INBOX_FIRST_ID],
    ["copied", WORK],
    ["evicted", WORK],
    ["done", WORK],
  ];
  for (const [stage, keeps] of stages) {
    test(`a crash after "${stage}" leaves the thread whole in exactly one Inbox after the next start`, () => {
      const { dataDir, stores, thread, stays } = world();
      const before = linesOf(stores.first, thread);
      expect(() =>
        stores.moveThread(thread, WORK, {
          fault: (at) => {
            if (at === stage) throw new Error("crash");
          },
        }),
      ).toThrow("crash");
      const again = openInboxStores(dataDir);
      expect(holders(again, thread)).toEqual([keeps]);
      expect(linesOf(again.opened(keeps)!, thread)).toEqual(before);
      expect(again.first.isThreadRoot(stays)).toBe(true);
      // The journal is settled: a third start changes nothing.
      const phases = readMoveLines(again.first.dir).map((entry) => entry.phase);
      expect(phases.at(-1)).toBe(keeps === WORK ? "done" : "aborted");
      const third = openInboxStores(dataDir);
      expect(holders(third, thread)).toEqual([keeps]);
      expect(readMoveLines(third.first.dir)).toHaveLength(phases.length);
    });
  }

  for (const [stage, keeps] of stages) {
    test(`two threads moved together (the start-up fold): a crash after "${stage}" leaves each whole in exactly one Inbox after the next start`, () => {
      const { dataDir, stores, thread, stays } = world();
      const before = [linesOf(stores.first, thread), linesOf(stores.first, stays)];
      expect(() =>
        stores.moveThreads([thread, stays], WORK, {
          placed: true,
          fault: (at) => {
            if (at === stage) throw new Error("crash");
          },
        }),
      ).toThrow("crash");
      const again = openInboxStores(dataDir);
      expect([holders(again, thread), holders(again, stays)]).toEqual([[keeps], [keeps]]);
      expect([linesOf(again.opened(keeps)!, thread), linesOf(again.opened(keeps)!, stays)]).toEqual(before);
    });
  }

  test("two threads moved together land as two moves, each journaled; one that cannot go stays and is named, the other goes", () => {
    const { stores, thread, stays } = world();
    const before = linesOf(stores.first, thread);
    const result = stores.moveThreads([thread, "msg_01KZZZZZZZZZZZZZZZZZZZZZZZ", stays], WORK, { placed: true });
    expect(result.moved.map((moved) => moved.thread_id)).toEqual([thread, stays]);
    expect(result.refused.map((stay) => stay.thread_id)).toEqual(["msg_01KZZZZZZZZZZZZZZZZZZZZZZZ"]);
    expect([holders(stores, thread), holders(stores, stays)]).toEqual([[WORK], [WORK]]);
    expect(linesOf(stores.opened(WORK)!, thread)).toEqual(before);
    const journal = readMoveLines(stores.first.dir);
    for (const id of [thread, stays]) expect(journal.filter((entry) => entry.thread === id).map((entry) => entry.phase)).toEqual(["begin", "copied", "done"]);
  });

  test("a stage that throws (a full disk) is settled at once: the thread stays where it was, nothing in the other Inbox", () => {
    const { stores, thread } = world();
    const before = linesOf(stores.first, thread);
    const work = stores.opened(WORK)!;
    const take = work.takeMovedThreads.bind(work);
    work.takeMovedThreads = ([copy]) => {
      take([{ project: copy!.project, lines: copy!.lines.slice(0, 1) }]);
      throw new Error("ENOSPC");
    };
    expect(() => stores.moveThread(thread, WORK)).toThrow("ENOSPC");
    expect(holders(stores, thread)).toEqual([INBOX_FIRST_ID]);
    expect(stored(work, thread)).toEqual([]);
    expect(linesOf(stores.first, thread)).toEqual(before);
    expect(readMoveLines(stores.first.dir).at(-1)?.phase).toBe("aborted");
  });

  test("the start-up fold: one thread whose copy fails does not hold back the rest of its batch", () => {
    const { stores, thread, stays } = world();
    const work = stores.opened(WORK)!;
    const take = work.takeMovedThreads.bind(work);
    work.takeMovedThreads = (copies) => {
      if (copies.some((copy) => copy.moved?.threadId === thread)) throw new Error("ENOSPC");
      take(copies);
    };
    const result = stores.moveThreads([thread, stays], WORK, { placed: true });
    expect(result.moved.map((moved) => moved.thread_id)).toEqual([stays]);
    expect(result.refused.map((stay) => stay.thread_id)).toEqual([thread]);
    expect([holders(stores, thread), holders(stores, stays)]).toEqual([[INBOX_FIRST_ID], [WORK]]);
  });

  test("each journal line is on disk before the next stage, and what it vouches for is on disk before it", () => {
    const { stores, thread } = world();
    const events: string[] = [];
    inboxMoveSyncSeam.seen = (event, path) => events.push(`${event} ${path}`);
    try {
      stores.moveThread(thread, WORK);
    } finally {
      inboxMoveSyncSeam.seen = null;
    }
    const work = stores.opened(WORK)!;
    const key = work.project(work.message(thread)!.project_id)!.key;
    const journal = join(stores.first.dir, INBOX_MOVES_FILE);
    const at = (event: string) => events.indexOf(event);
    const lines = events.flatMap((event, i) => (event === `journal ${journal}` ? [i] : []));
    expect(lines).toHaveLength(3);
    // Each line is flushed before the next stage writes anything.
    for (const line of lines) expect(events[line + 1]).toBe(`sync ${journal}`);
    // "copied" vouches that the destination holds the thread's lines; "done" that the source's files no longer do.
    const copiedFiles = at(`sync ${join(work.dir, "projects", key, "messages.jsonl")}`);
    expect(copiedFiles).toBeGreaterThan(lines[0]!);
    expect(copiedFiles).toBeLessThan(lines[1]!);
    expect(at(`sync ${work.dir}`)).toBeLessThan(lines[1]!);
    const sourceKey = stores.first.project(work.message(thread)!.project_id)!.key;
    const evicted = events.lastIndexOf(`sync ${join(stores.first.dir, "projects", sourceKey, "messages.jsonl")}`);
    expect(evicted).toBeGreaterThan(lines[1]!);
    expect(evicted).toBeLessThan(lines[2]!);
  });

  test("a sweep that fails after the move is done does not make the finished move answer as failed", () => {
    const { stores, thread } = world();
    const work = stores.opened(WORK)!;
    work.sweepMovedFiles = () => {
      throw new Error("EACCES");
    };
    expect(stores.moveThread(thread, WORK)).toEqual({ thread_id: thread, from: INBOX_FIRST_ID, to: WORK });
    expect(holders(stores, thread)).toEqual([WORK]);
    expect(readMoveLines(stores.first.dir).at(-1)?.phase).toBe("done");
  });

  test("mid-move (copied, not yet evicted) the router names the new Inbox as the holder, and counts the thread there only", () => {
    const { stores, thread } = world();
    const reply = stores.first.threadMessageIds(thread)[1]!;
    expect(() =>
      stores.moveThread(thread, WORK, {
        fault: (at) => {
          if (at === "copied") throw new Error("crash");
        },
      }),
    ).toThrow("crash");
    const work = stores.opened(WORK)!;
    // Both stores have it on disk and in memory ...
    expect(stores.first.isThreadRoot(thread)).toBe(true);
    expect(work.isThreadRoot(thread)).toBe(true);
    // ... and one holds it.
    expect(stores.ofThread(thread)).toBe(work);
    expect(stores.forMessage(reply)).toBe(work);
    expect(stores.holds(work, thread)).toBe(true);
    expect(stores.holds(stores.first, thread)).toBe(false);
  });

  test("a lost journal: a thread found in two Inboxes is kept in one at start", () => {
    const { dataDir, stores, thread } = world();
    const before = linesOf(stores.first, thread);
    expect(() =>
      stores.moveThread(thread, WORK, {
        fault: (at) => {
          if (at === "lines") throw new Error("crash");
        },
      }),
    ).toThrow("crash");
    writeFileSync(join(stores.first.dir, INBOX_MOVES_FILE), "");
    const again = openInboxStores(dataDir);
    expect(holders(again, thread)).toHaveLength(1);
    expect(linesOf(again.opened(holders(again, thread)[0]!)!, thread)).toEqual(before);
  });

  test("a sent file moves with its message: the record keeps its bytes, the file is read in the new Inbox, the old copy stays for now", async () => {
    const { stores } = world();
    const first = stores.first;
    const project = first.ensureProject({ name: "repo", root: "/work/repo" });
    const sent = await receiveInboxUpload(first.dir, "notes.txt", new Blob(["the notes"]).stream(), { at: new Date().toISOString() });
    const attachments = await inboxUploadAttachments(first.dir, [sent.upload_id], new Date().toISOString());
    const { message } = first.startPersonThread({ project_id: project.id, body: "files", to: { host: "pi", session: "s" }, idempotency_key: "k", attachments });
    const recorded = attachments[0]!.path;
    stores.moveThread(message.thread_id, WORK);
    const work = stores.opened(WORK)!;
    // The stored record is the same bytes: its path still names where it was sent.
    expect(work.message(message.id)?.attachments?.[0]?.path).toBe(recorded);
    // Read here, it names this Inbox's copy, which is there; the first Inbox's copy is kept for a day (move-keep.test.ts).
    const shown = work.messageWire(message.id)!.attachments![0]!.path;
    expect(shown.startsWith(work.dir)).toBe(true);
    expect(readFileSync(shown, "utf8")).toBe("the notes");
    expect(existsSync(recorded)).toBe(true);
    expect(existsSync(inboxBlobPath(work.dir, sent.sha256))).toBe(true);
    // Moved back, it reads its first-Inbox path as recorded.
    stores.moveThread(message.thread_id, INBOX_FIRST_ID);
    expect(first.messageWire(message.id)!.attachments![0]!.path).toBe(recorded);
    expect(readFileSync(recorded, "utf8")).toBe("the notes");
  });

  test("the first Inbox's floor stays at or above every seq the move wrote, and is never lowered", () => {
    const { stores, thread } = world();
    const floor = () => JSON.parse(readFileSync(join(stores.first.dir, "seq.json"), "utf8")).seq as number;
    stores.moveThread(thread, WORK);
    expect(floor()).toBeGreaterThanOrEqual(stores.opened(WORK)!.cursor());
    const high = floor();
    stores.moveThread(thread, INBOX_FIRST_ID);
    stores.moveThread(thread, WORK);
    expect(floor()).toBeGreaterThanOrEqual(high);
    expect(existsSync(join(stores.first.dir, INBOX_MOVES_FILE))).toBe(true);
  });
});
