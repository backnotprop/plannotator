/**
 * Multiple Inboxes: the router over a computer's Inbox stores.
 *
 * The failures this guards: the event stream, the phone relay or a wake missing a line written in another Inbox
 * (or in an Inbox opened after it subscribed), getting a line twice or out of seq order, a reply by id not finding
 * the thread in another Inbox, and the router making a folder for a second Inbox nobody wrote to.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxAuthor, InboxLine } from "@plannotator/core/inbox-types";
import { byMessageStore, INBOXES_DIR, oneInbox, openInboxStores } from "./stores";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-stores-"));
  roots.push(dir);
  return dir;
};

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_router", name: null };
const WORK = `box_01KWRK${"0".repeat(20)}`;
const HOME = `box_01KHM${"0".repeat(21)}`;

describe("the Inbox router", () => {
  test("opens no second Inbox and makes no folder for one until something is written there", () => {
    const dataDir = tempDir();
    const stores = openInboxStores(dataDir);
    expect(stores.boxes()).toEqual([INBOX_FIRST_ID]);
    expect(stores.opened(WORK)).toBeNull();
    expect(existsSync(join(dataDir, INBOXES_DIR))).toBe(false);
    stores.of(WORK);
    expect(existsSync(join(dataDir, INBOXES_DIR, WORK))).toBe(true);
  });

  test("at start it opens every Inbox on disk, and only folders named as Inboxes", () => {
    const dataDir = tempDir();
    const before = openInboxStores(dataDir);
    const harbor = before.of(WORK).ensureProject({ name: "harbor", root: "/work/harbor" });
    before.of(WORK).sendMessage({ project_id: harbor.id, author: agent, body: "in Work", subject: "Work thread" });
    mkdirSync(join(dataDir, INBOXES_DIR, "not-an-inbox"));
    const after = openInboxStores(dataDir);
    expect(after.boxes()).toEqual([INBOX_FIRST_ID, WORK]);
    expect(after.of(WORK).threadIds()).toHaveLength(1);
    expect(after.cursor()).toBe(before.cursor());
  });

  test("the feed merges every Inbox's lines in seq order, once each, and reaches an Inbox opened later", () => {
    const dataDir = tempDir();
    const stores = openInboxStores(dataDir);
    const heard: InboxLine[] = [];
    const off = stores.subscribe((line) => heard.push(line));
    const fern = stores.first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
    const inFirst = stores.first.sendMessage({ project_id: fern.id, author: agent, body: "first", subject: "Fern" }).message;
    // Work is opened after the subscription.
    const work = stores.of(WORK);
    const quill = work.ensureProject({ name: "quill-docs", root: "/work/quill-docs" });
    const inWork = work.sendMessage({ project_id: quill.id, author: agent, body: "work", subject: "Quill" }).message;
    stores.first.sendMessage({ project_id: fern.id, author: agent, body: "again", reply_to: inFirst.id });
    const home = stores.of(HOME);
    const ledger = home.ensureProject({ name: "ledger", root: "/work/ledger" });
    home.sendMessage({ project_id: ledger.id, author: agent, body: "home", subject: "Ledger" });

    const merged = stores.changesSince(0);
    const seqs = merged.map((line) => line.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    // Complete: every store's every line.
    const each = stores.everywhere("feed").flatMap((store) => store.changesSince(0)).map((line) => line.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(each);
    // The listener heard every line in the order written, from all three Inboxes.
    expect(heard.map((line) => line.seq)).toEqual(seqs);
    // A cursor in the middle gives exactly what came after it.
    const middle = seqs[3]!;
    expect(stores.changesSince(middle).map((line) => line.seq)).toEqual(seqs.filter((seq) => seq > middle));
    expect(stores.cursor()).toBe(seqs.at(-1)!);

    // By id, wherever it is.
    expect(stores.ofThread(inWork.id)).toBe(work);
    expect(stores.ofMessage(inWork.id)).toBe(work);
    expect(stores.ofThread(inFirst.id)).toBe(stores.first);
    expect(stores.ofThread("msg_01KNOTHERE000000000000000")).toBeNull();
    expect(stores.boxOf(home)).toBe(HOME);
    // The store to write in or read from: the one holding the id, else the first (a new or a far id).
    const reply = stores.first.message(inFirst.id) && stores.first.thread(inFirst.id)!.messages.at(-1)!;
    expect(stores.forThread(inWork.id)).toBe(work);
    expect(stores.forMessage(inWork.id)).toBe(work);
    expect(stores.forMessage(reply.id)).toBe(stores.first);
    expect(stores.forThread("msg_01KNOTHERE000000000000000")).toBe(stores.first);
    expect(stores.forMessage("msg_01KNOTHERE000000000000000")).toBe(stores.first);
    expect(byMessageStore(stores, [inWork.id, inFirst.id, reply.id])).toEqual(new Map([[work, [inWork.id]], [stores.first, [inFirst.id, reply.id]]]));

    off();
    home.sendMessage({ project_id: ledger.id, author: agent, body: "unheard", subject: "Ledger 2" });
    expect(heard.map((line) => line.seq)).toEqual(seqs);
  });

  test("a second Inbox that cannot be read is skipped: the Inbox still starts, and the first reads and writes", () => {
    const dataDir = tempDir();
    const good = openInboxStores(dataDir);
    const quill = good.of(HOME).ensureProject({ name: "quill-docs", root: "/work/quill-docs" });
    good.of(HOME).sendMessage({ project_id: quill.id, author: agent, body: "kept", subject: "Quill" });
    // A file where a box's folder should be, and a box whose projects folder is a file.
    writeFileSync(join(dataDir, INBOXES_DIR, WORK), "not a folder");
    const broken = `box_01KBRK${"0".repeat(20)}`;
    mkdirSync(join(dataDir, INBOXES_DIR, broken));
    writeFileSync(join(dataDir, INBOXES_DIR, broken, "projects"), "not a folder");
    const stores = openInboxStores(dataDir);
    expect(stores.boxes()).toEqual([INBOX_FIRST_ID, HOME]);
    const fern = stores.first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
    const sent = stores.first.sendMessage({ project_id: fern.id, author: agent, body: "still here", subject: "Fern" }).message;
    expect(stores.first.message(sent.id)?.body).toBe("still here");
    expect(stores.first.messageCursor(sent.id)).toBeGreaterThan(good.cursor());

    // `inboxes` itself a file: only the first Inbox.
    const plain = tempDir();
    writeFileSync(join(plain, INBOXES_DIR), "not a folder");
    expect(openInboxStores(plain).boxes()).toEqual([INBOX_FIRST_ID]);
  });

  test("eachStore sets up every store, the first first, and each store opened later; its undo stops them all", () => {
    const dataDir = tempDir();
    openInboxStores(dataDir).of(HOME);
    const stores = openInboxStores(dataDir);
    const setUp: string[] = [];
    const pinsChanged: string[] = [];
    const off = stores.eachStore((one, box) => {
      setUp.push(box);
      return one.onPinsChange(() => pinsChanged.push(box));
    });
    expect(setUp).toEqual([INBOX_FIRST_ID, HOME]);
    const work = stores.of(WORK);
    expect(setUp).toEqual([INBOX_FIRST_ID, HOME, WORK]);
    const quill = work.ensureProject({ name: "quill-docs", root: "/work/quill-docs" });
    const sent = work.sendMessage({ project_id: quill.id, author: agent, body: "pin me", subject: "Quill" }).message;
    work.setPinned(sent.thread_id, true);
    expect(pinsChanged).toEqual([WORK]);
    off();
    work.setPinned(sent.thread_id, false);
    expect(pinsChanged).toEqual([WORK]);
  });

  test("every store's cursor is the router's: one clock", () => {
    const dataDir = tempDir();
    const stores = openInboxStores(dataDir);
    const work = stores.of(WORK);
    const fern = stores.first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
    const quill = work.ensureProject({ name: "quill-docs", root: "/work/quill-docs" });
    work.sendMessage({ project_id: quill.id, author: agent, body: "in Work", subject: "Quill" });
    expect(stores.first.cursor()).toBe(stores.cursor());
    expect(work.cursor()).toBe(stores.cursor());
    stores.first.sendMessage({ project_id: fern.id, author: agent, body: "in the first", subject: "Fern" });
    expect(work.cursor()).toBe(stores.cursor());
    expect(stores.first.cursor()).toBe(stores.cursor());
  });

  test("one store as a router answers every lookup with that store", () => {
    const dataDir = tempDir();
    const stores = openInboxStores(dataDir);
    const one = oneInbox(stores.first);
    const harbor = stores.first.ensureProject({ name: "harbor", root: "/work/harbor" });
    const sent = stores.first.sendMessage({ project_id: harbor.id, author: agent, body: "x", subject: "Harbor" }).message;
    expect(one.everywhere("agent")).toEqual([stores.first]);
    expect(one.ofThread(sent.id)).toBe(stores.first);
    expect(one.ofMessage("msg_01KNOTHERE000000000000000")).toBeNull();
    expect(one.forMessage("msg_01KNOTHERE000000000000000")).toBe(stores.first);
    expect(one.changesSince(0)).toEqual(stores.first.changesSince(0));
    expect(one.cursor()).toBe(stores.first.cursor());
    // With one Inbox, the computer's router never looks an id up: the first store, whatever the id.
    expect(stores.forThread("not even an id")).toBe(stores.first);
  });

  test("a line in two stores (a thread caught mid-move) is in the feed once", () => {
    const dataDir = tempDir();
    const stores = openInboxStores(dataDir);
    const harbor = stores.first.ensureProject({ name: "harbor", root: "/work/harbor" });
    stores.first.sendMessage({ project_id: harbor.id, author: agent, body: "x", subject: "Harbor" });
    const work = stores.of(WORK);
    // The same project line, same seq, in both: what a copy before its eviction leaves.
    const duplicate = stores.first.changesSince(0)[0]!;
    (work as unknown as { applyAndTell(line: InboxLine): void }).applyAndTell(duplicate);
    const merged = stores.changesSince(0);
    expect(merged.filter((line) => line.seq === duplicate.seq)).toHaveLength(1);
  });

  test("two different lines under one seq (the one-clock rule broken) are both in the feed", () => {
    const dataDir = tempDir();
    const stores = openInboxStores(dataDir);
    const harbor = stores.first.ensureProject({ name: "harbor", root: "/work/harbor" });
    const sent = stores.first.sendMessage({ project_id: harbor.id, author: agent, body: "x", subject: "Harbor" }).message;
    const work = stores.of(WORK);
    const quill = work.ensureProject({ name: "quill-docs", root: "/work/quill-docs" });
    const taken = stores.first.messageCursor(sent.id)!;
    // An older build that opened only the first Inbox handed this seq out again, to another record.
    const OTHER = "prj_01KTHER0000000000000000000";
    const quillLine = work.changesSince(0).find((line) => line.id === quill.id)!;
    const other = { ...quillLine, seq: taken, id: OTHER, record: { ...quill, id: OTHER, key: "ledger", name: "ledger", root: "/work/ledger" } } as InboxLine;
    (work as unknown as { applyAndTell(line: InboxLine): void }).applyAndTell(other);
    const atTaken = stores.changesSince(0).filter((line) => line.seq === taken).map((line) => line.id);
    expect(atTaken.sort()).toEqual([sent.id, OTHER].sort());
  });
});
