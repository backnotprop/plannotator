/**
 * An agent renames a thread (`rename_thread`, `InboxStore.renameThreadByAgent`). What can regress: the new name of a
 * thread the person started routing other sessions' sends into it where a reply's naming never would (a name the
 * person typed, or another session's thread), the addressed session's rename not routing where its reply's naming
 * would, a replay of the log routing differently, and the person's retry of a Send (same idempotency key) being judged
 * by the wrong name: refused after an agent's rename, or let through with another name after a reply named the thread.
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
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-agent-rename-"));
  roots.push(dir);
  // A clock a second on per write: a rename never shares its root's time.
  let tick = Date.parse("2026-12-05T10:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((tick += 1000)) });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  return { dir, store, project };
}

const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: null });
const by = (session: string) => ({ actor: { host: "claude-code", session } });
const to = { host: "claude-code", session: "ses_a" };

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof InboxError) return error.code;
    throw error;
  }
  return "ok";
}

describe("an agent renames a thread the person started", () => {
  test("a name the person typed: the agent's new name shows but routes nothing, after a replay too, and no other thread takes it", () => {
    const { dir, store, project } = world();
    const { message: root } = store.startPersonThread({ project_id: project.id, body: "Plan the drill.", to, idempotency_key: "k1", thread_name: "Drill plan" });
    store.renameThreadByAgent(root.id, { name: "Friday drill", ...by("ses_a") });
    expect(store.thread(root.id)!.thread_name).toBe("Friday drill");
    expect(store.threadRoutedBy(project.id, "Friday drill")).toBeNull();
    expect(InboxStore.open(dir).threadRoutedBy(project.id, "Friday drill")).toBeNull();
    const other = store.startPersonThread({ project_id: project.id, body: "Another.", to: { host: "claude-code", session: "ses_b" }, idempotency_key: "k2" }).message;
    expect(code(() => store.renameThreadByAgent(other.id, { name: "friday DRILL", ...by("ses_b") }))).toBe("thread_name_taken");
  });

  test("another session's rename routes nothing; the addressed session's routes as its reply's naming would, after a replay too", () => {
    const { dir, store, project } = world();
    const elsewhere = store.startPersonThread({ project_id: project.id, body: "Check the berths.", to, idempotency_key: "k1" }).message;
    store.renameThreadByAgent(elsewhere.id, { name: "Berth check", ...by("ses_b") });
    expect(store.threadRoutedBy(project.id, "Berth check")).toBeNull();

    const own = store.startPersonThread({ project_id: project.id, body: "Plan the tides.", to, idempotency_key: "k2", thread_name: "Plan the tides", thread_name_auto: true }).message;
    expect(store.canNameThread(own.id, "ses_a")).toBe(true);
    store.renameThreadByAgent(own.id, { name: "Tide table", ...by("ses_a") });
    expect(store.threadRoutedBy(project.id, "Tide table")).toBe(own.id);
    expect(store.canNameThread(own.id, "ses_a")).toBe(false);
    // A later rename of a thread that routes keeps every name it had.
    store.renameThreadByAgent(own.id, { name: "Tides by week", ...by("ses_b") });
    const again = InboxStore.open(dir);
    expect([again.threadRoutedBy(project.id, "Tide table"), again.threadRoutedBy(project.id, "Tides by week"), again.threadRoutedBy(project.id, "Berth check")]).toEqual([own.id, own.id, null]);
  });

  test("the person's retry of a Send: replayed after an agent's rename, refused with another name after a reply named the thread", () => {
    const { store, project } = world();
    const typed = () => store.startPersonThread({ project_id: project.id, body: "Plan the drill.", to, idempotency_key: "k-typed", thread_name: "Drill plan" });
    const first = typed().message;
    store.renameThreadByAgent(first.id, { name: "Friday drill", ...by("ses_a") });
    expect([typed().replayed, typed().message.id]).toEqual([true, first.id]);

    const plain = store.startPersonThread({ project_id: project.id, body: "Check the berths.", to, idempotency_key: "k-plain" }).message;
    store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Sorted.", reply_to: plain.id, thread: "Harbor berth list" });
    expect(store.thread(plain.id)!.thread_name).toBe("Harbor berth list");
    expect(code(() => store.startPersonThread({ project_id: project.id, body: "Check the berths.", to, idempotency_key: "k-plain", thread_name: "Something else" }))).toBe("idempotency_key_reused");
    expect(store.startPersonThread({ project_id: project.id, body: "Check the berths.", to, idempotency_key: "k-plain" }).replayed).toBe(true);
  });
});
