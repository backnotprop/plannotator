import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createSharedSessions } from "./inbox-shared-session";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-17T12:00:00Z");
const row = (thread_id: string, ago: number, resolved = false) => ({ thread_id, last_at: new Date(NOW - ago).toISOString(), resolved_at: resolved ? new Date(NOW).toISOString() : null });

test("only another open thread of the last days takes the line out; a coordinator's own chat always keeps it", () => {
  let wrote = [row("harbor", 0)];
  let asked: string[] = [];
  let now = NOW;
  const shared = createSharedSessions({ wrote: () => wrote, asked: () => asked, ownChat: (thread) => thread === "desk", now: () => now });
  expect(shared.elsewhere(["s"], "harbor")).toBe(false);

  // Archived, or quiet for longer than the last days: it does not count.
  wrote = [row("harbor", 0), row("fern-api", 0, true), row("quill-docs", 4 * DAY)];
  now += 60_000;
  expect(shared.elsewhere(["s"], "harbor")).toBe(false);

  // Asked in another thread, or written in one: the line goes, in every thread of the session but a coordinator's chat.
  asked = ["fern-api"];
  now += 60_000;
  expect(shared.elsewhere(["s"], "harbor")).toBe(true);
  expect(shared.elsewhere(["s"], "desk")).toBe(false);
  asked = [];
  wrote = [row("harbor", 0), row("quill-docs", DAY)];
  now += 60_000;
  expect(shared.elsewhere(["other", "s"], "harbor")).toBe(true);
});

test("store.sessionThreadDates matches listRows({ session }) without calling listRow or scanning unrelated threads", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-session-thread-dates-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date("2026-12-17T12:00:00.000Z") });
  const project = store.ensureProject({ name: "web", root: "/work/web" });
  for (let i = 0; i < 20; i++) {
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_other_${i}`, name: null }, body: `Noise ${i}` });
  }
  const open = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_target", name: null }, body: "Open" }).message;
  const arch = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session: "ses_target", name: null }, body: "Archived" }).message;
  store.resolveThread(arch.id, true, "person");

  const expected = store.listRows({ session: "ses_target" }).map(({ thread_id, resolved_at, last_at }) => ({ thread_id, resolved_at, last_at })).sort((a, b) => a.thread_id.localeCompare(b.thread_id));
  let listRowCalls = 0;
  const orig = store.listRow.bind(store);
  store.listRow = (threadId: string) => {
    listRowCalls++;
    return orig(threadId);
  };
  const actual = store.sessionThreadDates("ses_target").sort((a, b) => a.thread_id.localeCompare(b.thread_id));
  expect(listRowCalls).toBe(0);
  expect(actual).toEqual(expected);
  expect(actual.map((entry) => entry.thread_id)).toEqual([open.thread_id, arch.thread_id].sort());
});

test("store.threadHolder and store.farSessions stay cached across repeated calls without disk reads, and invalidate on new messages", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-holder-cache-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date("2026-12-21T21:00:00.000Z") });
  const project = store.ensureProject({ name: "web", root: "/work/web" });
  const root = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: "Hello" }).message;
  expect(store.threadHolder(root.thread_id)?.session).toBe("ses_a");
  expect(store.farSessions(root.thread_id).size).toBe(0);

  // Evict message cache and forbid disk reads: cached holder + farSessions must still answer without touching disk.
  store.kept().cache.clear();
  store.kept().failReads(() => true);
  expect(store.threadHolder(root.thread_id)?.session).toBe("ses_a");
  expect(store.farSessions(root.thread_id).size).toBe(0);

  // A new message invalidates both memos immediately.
  store.kept().failReads(null);
  store.sendReply(root.id, { words: "Take over", questions: [], idempotency_key: "k-take", to: { host: "codex", session: "ses_b", machine: "ibx_01FAR000000000000000000000" }, took_over: true } as never);
  expect(store.threadHolder(root.thread_id)?.session).toBe("ses_b");
  expect(store.farSessions(root.thread_id).get("ses_b")).toEqual({ machine: "ibx_01FAR000000000000000000000", host: "codex" });
});
