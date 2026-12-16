/**
 * The person renames a thread (Rename… in its ⋯ menu): the name every reader shows changes, and an agent that named
 * the thread can still reach it. What can regress: an agent's later send with the OLD name starting a second thread,
 * one with the NEW name not reaching it, routing changing after a replay of the log, a name another open thread has or
 * answers to being taken (its sends would move here), the refusal not pointing at the thread that holds the name, an
 * invalid name being stored, a rename writing a line when nothing changes, and a retry of the Send or the agent's send
 * that started the thread (same idempotency key) being refused once the thread was renamed.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-rename-"));
  roots.push(dir);
  // A clock a second on per write: a rename never shares its root's time.
  let tick = Date.parse("2026-11-29T10:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((tick += 1000)) });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  return { dir, store, project };
}

const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: null });

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof InboxError) return error.code;
    throw error;
  }
  return "ok";
}

function refusal(fn: () => unknown): InboxError {
  try {
    fn();
  } catch (error) {
    if (error instanceof InboxError) return error;
    throw error;
  }
  throw new Error("not refused");
}

describe("renaming a thread", () => {
  test("an agent's thread: the new name shows everywhere, and the agent's sends with the old name or the new one land in it, after a replay too", () => {
    const { dir, store, project } = world();
    const first = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Step 3 goes first.", thread: "Harbor rollback notes" });
    const threadId = first.message.thread_id;

    expect(store.renameThread(threadId, "  Rollback drill  ")).toEqual({ thread_id: threadId, thread_name: "Rollback drill" });
    expect(store.thread(threadId)!.thread_name).toBe("Rollback drill");
    expect(store.listRow(threadId)!.thread_name).toBe("Rollback drill");
    expect(store.threadShortName(threadId)).toBe("Rollback drill");
    expect(store.message(threadId)!.named_by).toMatchObject({ kind: "person" });

    const old = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Timings checked.", thread: "Harbor rollback notes" });
    const renamed = store.sendMessage({ project_id: project.id, author: agent("ses_b"), body: "Second look.", thread: "rollback DRILL" });
    expect([old.message.thread_id, renamed.message.thread_id]).toEqual([threadId, threadId]);

    // A replay of the log routes the same.
    const again = InboxStore.open(dir);
    expect(again.thread(threadId)!.thread_name).toBe("Rollback drill");
    expect(again.threadRoutedBy(project.id, "Harbor rollback notes")).toBe(threadId);
    expect(again.threadRoutedBy(project.id, "Rollback drill")).toBe(threadId);
  });

  test("a thread the person started and an agent named: both names still reach it once the person renames it", () => {
    const { store, project } = world();
    const { message: root } = store.startPersonThread({ project_id: project.id, body: "Check the berth list.", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "k1" });
    store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Sorted.", reply_to: root.id, thread: "Harbor berth list" });
    store.renameThread(root.id, "Berths by arrival");
    expect(store.threadRoutedBy(project.id, "Harbor berth list")).toBe(root.id);
    expect(store.threadRoutedBy(project.id, "Berths by arrival")).toBe(root.id);
    // The agent may not name it again: the person's name stays.
    expect(store.canNameThread(root.id, "ses_a")).toBe(false);
  });

  test("a name the person gave in compose routes nothing, renamed or not; its old name is free again, its new one taken", () => {
    const { store, project } = world();
    const { message: root } = store.startPersonThread({ project_id: project.id, body: "Plan the drill.", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "k1", thread_name: "Drill plan" });
    store.renameThread(root.id, "Friday drill");
    expect(store.threadRoutedBy(project.id, "Friday drill")).toBeNull();
    const to = { host: "claude-code", session: "ses_b" };
    expect(code(() => store.startPersonThread({ project_id: project.id, body: "Another.", to, idempotency_key: "k2", thread_name: "Friday drill" }))).toBe("thread_name_taken");
    expect(code(() => store.startPersonThread({ project_id: project.id, body: "Another.", to, idempotency_key: "k3", thread_name: "Drill plan" }))).toBe("ok");
  });

  test("a name another open thread has, or still answers to, is refused and nothing is written; an archived thread's name is free", () => {
    const { store, project } = world();
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "A.", thread: "Harbor rollback notes" }).message.thread_id;
    const b = store.sendMessage({ project_id: project.id, author: agent("ses_b"), body: "B.", thread: "Harbor berth list" }).message.thread_id;
    expect(code(() => store.renameThread(b, "harbor ROLLBACK notes"))).toBe("thread_name_taken");
    store.renameThread(a, "Rollback drill");
    // A's old name still routes to A: B may not take it, or the agent's sends would move from A to B. The refusal
    // points at A, by the name A shows now, so the person can find it.
    const held = refusal(() => store.renameThread(b, "Harbor rollback notes"));
    expect(held.code).toBe("thread_name_taken");
    expect(held.details.thread_id).toBe(a);
    expect(held.message).toContain('"Rollback drill"');
    expect(store.thread(b)!.thread_name).toBe("Harbor berth list");
    store.resolveThread(a, true);
    expect(code(() => store.renameThread(b, "Rollback drill"))).toBe("ok");
  });

  test("a retry of the Send that started a thread, with the same key, after the person renamed it, is the same Send", () => {
    const { store, project } = world();
    const to = { host: "claude-code", session: "ses_a" };
    for (const [key, named] of [
      ["k-typed", { thread_name: "Drill plan" }],
      ["k-auto", { thread_name: "Plan the drill", thread_name_auto: true }],
      ["k-none", {}],
    ] as const) {
      const send = () => store.startPersonThread({ project_id: project.id, body: `Plan the drill (${key}).`, to, idempotency_key: key, ...named });
      const first = send().message;
      store.renameThread(first.id, `Friday drill ${key}`);
      const retry = send();
      expect([retry.replayed, retry.message.id]).toEqual([true, first.id]);
      expect(store.thread(first.id)!.thread_name).toBe(`Friday drill ${key}`);
    }
  });

  test("an agent's retry of its first send, with the same key, after the person renamed the thread, is the same send", () => {
    const { store, project } = world();
    const send = () => store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Step 3 goes first.", thread: "Harbor rollback notes", idempotency_key: "k-agent" });
    const first = send().message;
    store.renameThread(first.thread_id, "Rollback drill");
    const retry = send();
    expect([retry.replayed, retry.message.id]).toEqual([true, first.id]);
    expect(store.listRow(first.thread_id)!.thread_name).toBe("Rollback drill");
    // A different body with that key is still another message.
    expect(code(() => store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Another.", thread: "Harbor rollback notes", idempotency_key: "k-agent" }))).toBe("idempotency_key_reused");
  });

  test("an invalid name is refused and the old one stays; the same name writes nothing", () => {
    const { store, project } = world();
    const id = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "A.", thread: "Harbor rollback notes" }).message.thread_id;
    for (const bad of ["", "   ", "two\nlines", "x".repeat(121), 42]) expect(code(() => store.renameThread(id, bad))).toBe("validation_error");
    expect(code(() => store.renameThread("msg_01M8MZMFB6QGC79A3JXQPM1BAD", "Anything"))).toBe("thread_not_found");
    const cursor = store.cursor();
    store.renameThread(id, "Harbor rollback notes");
    expect(store.cursor()).toBe(cursor);
    expect(store.thread(id)!.thread_name).toBe("Harbor rollback notes");
  });
});
