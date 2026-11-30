/**
 * Multiple Inboxes in the store: a thread's Inbox is its root's `inbox` field (appended again, as Archive does),
 * kept across a replay, never served with the message; a new thread is placed by the server's rule and a reply never
 * moves; an unknown or deleted Inbox reads as the first; a root line with fields this build does not know still reads.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxesInOrder, inboxOf, INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { InboxStore } from "./store";
import { readInboxDefs, writeInboxDefs, readSessionInboxes, writeSessionInboxes } from "./inboxes";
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

describe("a thread's Inbox in the store", () => {
  test("Move writes the root again; the field survives a replay and an Archive, and is never served", () => {
    const { root, store, project } = open();
    const thread = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Deploy window?", thread: "Harbor deploy" }).message;
    expect(store.threadInboxField(thread.id)).toBeNull();
    store.setThreadInbox(thread.id, HOME);
    expect(store.threadInboxField(thread.id)).toBe(HOME);
    // Archive spreads the root, as an older build's own rewrites do: the field rides along.
    store.resolveThread(thread.id, true, "person");
    const again = InboxStore.open(root);
    expect(again.threadInboxField(thread.id)).toBe(HOME);
    expect(JSON.stringify(again.thread(thread.id))).not.toContain(HOME);
    // Back to the first: null; moving to where it already is writes nothing.
    again.setThreadInbox(thread.id, null);
    expect(again.threadInboxField(thread.id)).toBeNull();
    const cursor = again.cursor();
    again.setThreadInbox(thread.id, null);
    expect(again.cursor()).toBe(cursor);
  });

  test("a new thread is placed by the rule; a reply never is, and no rule leaves it in the first", () => {
    const { store, project } = open();
    const plain = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "One.", thread: "One" }).message;
    expect(store.threadInboxField(plain.id)).toBeNull();
    const seen: string[] = [];
    store.placeNewThreads((rootMessage) => {
      seen.push(rootMessage.id);
      return HOME;
    });
    const placed = store.sendMessage({ project_id: project.id, author: agent("ses_b"), body: "Two.", thread: "Two" }).message;
    expect(store.threadInboxField(placed.id)).toBe(HOME);
    store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Reply.", reply_to: plain.id });
    expect(store.threadInboxField(plain.id)).toBeNull();
    expect(seen).toEqual([placed.id]);
  });

  test("a root line carrying fields this build does not know still reads, with its Inbox", () => {
    const { root, store, project } = open();
    const thread = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Ledger close.", thread: "Ledger" }).message;
    store.setThreadInbox(thread.id, HOME);
    const file = join(inboxDir(root), "projects", project.key, "messages.jsonl");
    const lines = readFileSync(file, "utf8").trim().split("\n");
    const last = JSON.parse(lines[lines.length - 1]!);
    appendFileSync(file, `${JSON.stringify({ ...last, seq: last.seq + 1, record: { ...last.record, a_future_field: { x: 1 } } })}\n`);
    const again = InboxStore.open(root);
    expect(again.thread(thread.id)?.thread_id).toBe(thread.id);
    expect(again.threadInboxField(thread.id)).toBe(HOME);
  });
});

describe("inboxOf and the side files", () => {
  test("unknown, deleted or absent reads as the first Inbox; the first is always listed", () => {
    const known = new Set([INBOX_FIRST_ID, HOME]);
    expect(inboxOf(HOME, known)).toBe(HOME);
    expect(inboxOf(undefined, known)).toBe(INBOX_FIRST_ID);
    expect(inboxOf(null, known)).toBe(INBOX_FIRST_ID);
    expect(inboxOf("box_01KZZZZZZZZZZZZZZZZZZZZZZZ", known)).toBe(INBOX_FIRST_ID);
    expect(inboxesInOrder([]).map((def) => def.id)).toEqual([INBOX_FIRST_ID]);
  });

  test("inboxes.json and session-inboxes.json round-trip; a bad file or entry reads as nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inboxes-files-"));
    roots.push(dir);
    expect(readInboxDefs(dir)).toEqual([]);
    writeFileSync(join(dir, "inboxes.json"), "{not json");
    expect(readInboxDefs(dir)).toEqual([]);
    const def = { id: HOME, name: "Home lab", colour: "teal" as const, order: 1, created_at: "2026-11-30T00:00:00.000Z" };
    writeInboxDefs(dir, [def, { ...def, id: "nope", name: "Bad" } as never]);
    expect(readInboxDefs(dir)).toEqual([def]);
    writeSessionInboxes(dir, new Map([["claude-code:abc", HOME]]));
    expect([...readSessionInboxes(dir)]).toEqual([["claude-code:abc", HOME]]);
  });
});
