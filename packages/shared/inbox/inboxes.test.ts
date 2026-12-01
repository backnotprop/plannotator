/**
 * Multiple Inboxes in the store: a thread's Inbox lives in thread-inboxes.json, never in the event log (a move writes no
 * line), and survives a restart; a new thread is placed by the server's rule and a reply never moves; an unknown or
 * deleted Inbox reads as the first; inboxes.json keeps per-field stamps, a tombstone for a deleted Inbox and its own
 * order, and still reads the v1 shape; a newer version's file is never written over; a deleted thread leaves the file.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxOf, INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { InboxStore } from "./store";
import { InboxInboxes, type InboxesChange } from "./inboxes";
import { inboxDir } from "./schema";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent = (session: string): InboxAuthor => ({ kind: "agent", host: "claude-code", session, name: null });
const HOME = "box_01KAAAAAAAAAAAAAAAAAAAAAAA";

function open(dir?: string) {
  const root = dir ?? mkdtempSync(join(tmpdir(), "plannotator-inboxes-"));
  if (!dir) roots.push(root);
  const store = InboxStore.open(root);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  return { root, store, project };
}

const messagesFile = (root: string, key: string) => join(inboxDir(root), "projects", key, "messages.jsonl");

describe("a thread's Inbox in the store", () => {
  test("a move writes no store line and nothing into the message; it is in thread-inboxes.json and survives a restart", () => {
    const { root, store, project } = open();
    const thread = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Deploy window? ".repeat(200), thread: "Harbor deploy" }).message;
    const id = store.inboxes.create("Home lab", "teal", HOME).id;
    const log = readFileSync(messagesFile(root, project.key), "utf8");
    const cursor = store.cursor();
    const lines: unknown[] = [];
    store.subscribe((line) => lines.push(line));
    store.inboxes.setThread(thread.id, id);
    expect(store.inboxes.inboxOf(thread.id)).toBe(HOME);
    // Not one byte more in the log, no line for the event stream, the phone relay or search.
    expect(store.cursor()).toBe(cursor);
    expect(lines).toEqual([]);
    expect(readFileSync(messagesFile(root, project.key), "utf8")).toBe(log);
    expect(JSON.parse(readFileSync(join(inboxDir(root), "thread-inboxes.json"), "utf8"))).toEqual({ v: 1, threads: { [thread.id]: HOME } });
    const again = InboxStore.open(root);
    expect(again.inboxes.inboxOf(thread.id)).toBe(HOME);
    expect(JSON.stringify(again.thread(thread.id))).not.toContain(HOME);
    // Back to the first: no entry left, and the file goes.
    again.inboxes.setThread(thread.id, INBOX_FIRST_ID);
    expect(again.inboxes.inboxOf(thread.id)).toBe(INBOX_FIRST_ID);
    expect(existsSync(join(inboxDir(root), "thread-inboxes.json"))).toBe(false);
  });

  test("a new thread is placed by the rule before its line is written; a reply never is; no rule leaves it in the first", () => {
    const { store, project } = open();
    const plain = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "One.", thread: "One" }).message;
    expect(store.inboxes.inboxOf(plain.id)).toBe(INBOX_FIRST_ID);
    store.inboxes.create("Home lab", "teal", HOME);
    const seen: string[] = [];
    store.placeNewThreads((rootMessage) => {
      seen.push(rootMessage.id);
      return HOME;
    });
    // The line's listeners already read the thread's Inbox (the event stream stamps it).
    const placedAs: string[] = [];
    store.subscribe((line) => {
      if (line.kind === "message" && line.record.id === line.record.thread_id) placedAs.push(store.inboxes.inboxOf(line.record.thread_id));
    });
    const placed = store.sendMessage({ project_id: project.id, author: agent("ses_b"), body: "Two.", thread: "Two" }).message;
    expect(store.inboxes.inboxOf(placed.id)).toBe(HOME);
    expect(placedAs).toEqual([HOME]);
    store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Reply.", reply_to: plain.id });
    expect(store.inboxes.inboxOf(plain.id)).toBe(INBOX_FIRST_ID);
    expect(seen).toEqual([placed.id]);
  });

  test("rowsIn: one Inbox's rows, or every Inbox's", () => {
    const { store, project } = open();
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "A.", thread: "A" }).message;
    const b = store.sendMessage({ project_id: project.id, author: agent("ses_b"), body: "B.", thread: "B" }).message;
    store.inboxes.create("Home lab", "teal", HOME);
    store.inboxes.setThread(b.id, HOME);
    expect(store.rowsIn({ inbox: HOME }).map((row) => row.thread_id)).toEqual([b.id]);
    expect(store.rowsIn({ inbox: INBOX_FIRST_ID }).map((row) => row.thread_id)).toEqual([a.id]);
    expect(store.rowsIn({ inbox: "all" }).map((row) => row.thread_id).sort()).toEqual([a.id, b.id].sort());
    expect(store.rowsIn({ inbox: HOME, projectId: project.id }).map((row) => row.thread_id)).toEqual([b.id]);
  });

  test("a deleted thread leaves thread-inboxes.json after the next load", () => {
    const { root, store, project } = open();
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "A.", thread: "A" }).message;
    store.inboxes.create("Home lab", "teal", HOME);
    store.inboxes.setThread(a.id, HOME);
    store.inboxes.setThread("msg_01KZZZZZZZZZZZZZZZZZZZZZZZ", HOME);
    const again = InboxStore.open(root);
    expect(again.inboxes.inboxOf(a.id)).toBe(HOME);
    expect(again.inboxes.placedThreads()).toEqual([[a.id, HOME]]);
    expect(JSON.parse(readFileSync(join(inboxDir(root), "thread-inboxes.json"), "utf8")).threads).toEqual({ [a.id]: HOME });
  });

  test("a store opened with one Inbox reads none of the Inboxes' side files until one is asked for", () => {
    const { root, store, project } = open();
    const thread = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "A.", thread: "A" }).message;
    // Written after the store opened (as another Inbox object would): what the store answers comes from these files.
    const writer = new InboxInboxes(inboxDir(root));
    writer.create("Home lab", "teal", HOME);
    writer.setThread(thread.id, HOME);
    writer.bindSession("ses_a", HOME);
    writer.setLastShown(HOME);
    expect(store.inboxes.list().map((def) => def.name)).toEqual(["Inbox", "Home lab"]);
    expect(store.inboxes.inboxOf(thread.id)).toBe(HOME);
    expect(store.inboxes.sessionInbox("ses_a")).toBe(HOME);
    expect(store.inboxes.lastShown()).toBe(HOME);
  });
});

describe("inboxOf and the side files", () => {
  test("unknown, deleted or absent reads as the first Inbox; the first is always listed", () => {
    const live = new Set([INBOX_FIRST_ID, HOME]);
    expect(inboxOf(HOME, live)).toBe(HOME);
    expect(inboxOf(undefined, live)).toBe(INBOX_FIRST_ID);
    expect(inboxOf(null, live)).toBe(INBOX_FIRST_ID);
    expect(inboxOf("box_01KZZZZZZZZZZZZZZZZZZZZZZZ", live)).toBe(INBOX_FIRST_ID);
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inboxes-files-"));
    roots.push(dir);
    expect(new InboxInboxes(dir).list().map((def) => [def.id, def.name])).toEqual([[INBOX_FIRST_ID, "Inbox"]]);
  });

  test("inboxes.json: per-field stamps, a tombstone that keeps a deleted Inbox from coming back, an order of its own", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inboxes-files-"));
    roots.push(dir);
    let clock = 1_000;
    const inboxes = new InboxInboxes(dir, () => clock);
    inboxes.stampAs(() => "ibx_01KAAAAAAAAAAAAAAAAAAAAAAA");
    const changes: InboxesChange[] = [];
    inboxes.onChange((change) => changes.push(change));
    inboxes.create("Home lab", "teal", HOME);
    clock = 2_000;
    inboxes.update(HOME, { colour: "blue" });
    const file = JSON.parse(readFileSync(join(dir, "inboxes.json"), "utf8"));
    expect(file.v).toBe(2);
    expect(file.inboxes[HOME].name).toEqual({ value: "Home lab", at: 1_000, by: "ibx_01KAAAAAAAAAAAAAAAAAAAAAAA" });
    expect(file.inboxes[HOME].colour).toEqual({ value: "blue", at: 2_000, by: "ibx_01KAAAAAAAAAAAAAAAAAAAAAAA" });
    expect(file.order.value).toEqual([INBOX_FIRST_ID, HOME]);
    inboxes.setThread("msg_01KAAAAAAAAAAAAAAAAAAAAAAA", HOME);
    clock = 3_000;
    inboxes.delete(HOME);
    // Its thread is in the first Inbox; the Inbox stays as a tombstone, so it is not listed again after a restart.
    expect(inboxes.inboxOf("msg_01KAAAAAAAAAAAAAAAAAAAAAAA")).toBe(INBOX_FIRST_ID);
    const after = JSON.parse(readFileSync(join(dir, "inboxes.json"), "utf8"));
    expect(after.inboxes[HOME].deleted).toEqual({ at: 3_000, by: "ibx_01KAAAAAAAAAAAAAAAAAAAAAAA" });
    expect(new InboxInboxes(dir).list().map((def) => def.id)).toEqual([INBOX_FIRST_ID]);
    // A thread entry naming the tombstoned Inbox (from a linked computer, later) reads as the first.
    const reopened = new InboxInboxes(dir);
    reopened.setThread("msg_01KBBBBBBBBBBBBBBBBBBBBBBB", HOME);
    expect(reopened.inboxOf("msg_01KBBBBBBBBBBBBBBBBBBBBBBB")).toBe(INBOX_FIRST_ID);
    expect(changes.map((change) => change.kind)).toEqual(["inboxes", "inboxes", "move", "inboxes"]);
  });

  test("the v1 shape early drafts wrote still reads; a newer version's file is never written over; a bad one is moved aside", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inboxes-files-"));
    roots.push(dir);
    writeFileSync(join(dir, "inboxes.json"), JSON.stringify({ v: 1, inboxes: [{ id: HOME, name: "Home lab", colour: "teal", order: 1, created_at: "2026-11-30T00:00:00.000Z" }, { id: "nope", name: "Bad" }] }));
    expect(new InboxInboxes(dir).list().map((def) => [def.id, def.name, def.colour])).toEqual([
      [INBOX_FIRST_ID, "Inbox", "violet"],
      [HOME, "Home lab", "teal"],
    ]);
    writeFileSync(join(dir, "inboxes.json"), JSON.stringify({ v: 3, inboxes: {} }));
    expect(() => new InboxInboxes(dir).create("Errands", "red", "box_01KBBBBBBBBBBBBBBBBBBBBBBB")).toThrow(expect.objectContaining({ code: "inboxes_newer" }));
    expect(JSON.parse(readFileSync(join(dir, "inboxes.json"), "utf8")).v).toBe(3);
    writeFileSync(join(dir, "inboxes.json"), "{not json");
    const fresh = new InboxInboxes(dir);
    expect(fresh.list()).toHaveLength(1);
    fresh.create("Errands", "red", "box_01KBBBBBBBBBBBBBBBBBBBBBBB");
    expect(readdirSync(dir).some((name) => name.startsWith("inboxes.json.unreadable-"))).toBe(true);
    expect(new InboxInboxes(dir).list()).toHaveLength(2);
  });

  test("session-inboxes.json: a session's Inbox is fixed once; the Inbox last shown is kept; both survive a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inboxes-files-"));
    roots.push(dir);
    const inboxes = new InboxInboxes(dir);
    inboxes.bindSession("ses_a", HOME);
    inboxes.bindSession("ses_a", INBOX_FIRST_ID);
    inboxes.setLastShown(HOME);
    const again = new InboxInboxes(dir);
    expect(again.sessionInbox("ses_a")).toBe(HOME);
    expect(again.sessionInbox("ses_b")).toBeUndefined();
    expect(again.lastShown()).toBe(HOME);
  });

  test("a session still bound to a deleted Inbox (its placement write was lost) is bound again, and kept", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inboxes-files-"));
    roots.push(dir);
    const inboxes = new InboxInboxes(dir);
    inboxes.create("Home lab", "teal", HOME);
    inboxes.delete(HOME);
    // What a delete whose session-inboxes.json write failed leaves behind: the session still names the tombstone.
    writeFileSync(join(dir, "session-inboxes.json"), `${JSON.stringify({ v: 1, last_shown: null, sessions: { ses_a: HOME } })}\n`);
    const again = new InboxInboxes(dir);
    expect(again.sessionInbox("ses_a")).toBe(HOME);
    again.bindSession("ses_a", INBOX_FIRST_ID);
    expect(again.sessionInbox("ses_a")).toBe(INBOX_FIRST_ID);
    expect(new InboxInboxes(dir).sessionInbox("ses_a")).toBe(INBOX_FIRST_ID);
  });

  test("hadAnother: false with only the first Inbox; true once another was made, deleted since or not", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inboxes-files-"));
    roots.push(dir);
    const inboxes = new InboxInboxes(dir);
    expect(inboxes.hadAnother()).toBe(false);
    inboxes.create("Home lab", "teal", HOME);
    expect(inboxes.hadAnother()).toBe(true);
    inboxes.delete(HOME);
    expect(new InboxInboxes(dir).hadAnother()).toBe(true);
  });
});
