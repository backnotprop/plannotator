/**
 * Settings → Storage's "Delete old archived threads" (#4776), through the real routes on a real store in a temp folder.
 * What would regress: a thread that is not archived deleted (never archived, or come back from the archive), a recent
 * archived thread deleted, age read from the first message instead of the last, a deleted thread's files left on disk
 * or a file another thread still uses removed, the preview's count or size not what the delete then removes, the delete
 * removing a thread the person was not shown or one that left the archive since, a thread holding unsent words deleted,
 * a thread exactly the age deleted, a ghost thread counted on its own or its recent words ignored, a write failing
 * partway leaving memory unlike the disk, or the delete routes losing the guards Delete from Inbox has.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxBlobPath, recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { jsonlInboxLog } from "../shared/inbox/store-log/jsonl-log";
import type { InboxLog, InboxLogFactory } from "../shared/inbox/store-log/log";
import { joinSwarm, saySwarm, startSwarm } from "@plannotator/shared/inbox/swarm";
import { createInboxAttachmentRoutes } from "./inbox-attachments";
import { deleteOldArchived, oldArchivedPreview } from "./inbox-old-archived";

const DAY = 24 * 3600_000;
// The routes read the real clock: the world is written in the past, relative to it.
const NOW = Date.now();
const T0 = NOW - 200 * DAY;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: "Claude Code" });
type Age = { days: number; threads: number; bytes: number; thread_ids: string[] };
type Deleted = { ok: boolean; deleted: number; bytes: number; thread_ids: string[]; error?: string };

async function world(log?: InboxLogFactory) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-old-archived-")));
  roots.push(root);
  let clock = T0;
  const store = InboxStore.open(join(root, "data"), { now: () => new Date(clock), ...(log ? { log } : {}) });
  const at = (ms: number) => (clock = ms);
  const harbor = store.ensureProject({ name: "harbor", root });
  const fern = store.ensureProject({ name: "fern-api", root: join(root, "fern-api") });
  const file = async (name: string, text: string) => {
    writeFileSync(join(root, name), text);
    return recordInboxAttachments(store.dir, [name], { base: root, at: new Date(clock).toISOString() });
  };
  const send = (project: { id: string }, subject: string, attachments?: Awaited<ReturnType<typeof file>>) =>
    store.sendMessage({ project_id: project.id, author: agent(`ses_${subject}`), subject, body: subject, ...(attachments ? { attachments } : {}) }).message;
  const handle = createInboxAttachmentRoutes({ store, serverSession: "srv_1", readBody: async (req) => (await req.json()) as Record<string, unknown> });
  const call = async (path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
    const req = new Request(`http://127.0.0.1/api/inbox${path}`, {
      method: init?.method ?? "GET",
      headers: { ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}), ...init?.headers },
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return (await handle(req, new URL(req.url)))!;
  };
  const preview = async () => ((await (await call("/settings/storage/old-archived")).json()) as { ages: Age[] }).ages;
  const age = async (days: number) => (await preview()).find((a) => a.days === days)!;
  const remove = async (days: number, threadIds: string[]) =>
    (await (await call("/settings/storage/old-archived/delete", { method: "POST", body: { days, thread_ids: threadIds, serverSession: "srv_1" } })).json()) as Deleted;
  return { root, store, at, harbor, fern, file, send, call, preview, age, remove };
}

test("only archived threads whose last message is older than the age go, with their files; the count and size are what goes", async () => {
  const w = await world();
  const shared = "# Shared notes\n";
  // Archived and old, with its own file and one another thread also uses: the one to delete.
  const oldArchived = w.send(w.harbor, "old-archived", await w.file("only-old.md", "# Only the old thread\n"));
  const oldSharedFile = w.send(w.fern, "old-archived-shared", await w.file("shared-a.md", shared));
  w.store.resolveThread(oldArchived.id, true, "person");
  w.store.resolveThread(oldSharedFile.id, true, "person");
  // Old, never archived, using the same shared file: stays, and so does the file.
  const oldOpen = w.send(w.harbor, "old-open", await w.file("shared-b.md", shared));
  // Started long ago, archived, but its last message is recent: stays.
  const lateReply = w.send(w.fern, "late-reply");
  w.store.resolveThread(lateReply.id, true, "person");
  // Archived long ago, then an agent wrote in it after the archive: back in the list, not archived: stays.
  const cameBack = w.send(w.harbor, "came-back");
  w.store.resolveThread(cameBack.id, true, "person");
  w.at(T0 + DAY);
  w.store.sendMessage({ project_id: w.harbor.id, author: agent("ses_came-back"), body: "One more thing.", reply_to: cameBack.id });
  w.at(NOW - 10 * DAY);
  w.store.sendMessage({ project_id: w.fern.id, author: agent("ses_late-reply"), body: "Still here.", reply_to: lateReply.id });
  // Archived and recent: stays.
  const recentArchived = w.send(w.fern, "recent-archived");
  w.store.resolveThread(recentArchived.id, true, "person");
  w.at(NOW);

  expect(w.store.listRows().find((row) => row.thread_id === cameBack.id)?.back_from_archive).toBe(true);
  const onlyOldBlob = inboxBlobPath(w.store.dir, oldArchived.attachments![0]!.sent_sha256);
  const sharedBlob = inboxBlobPath(w.store.dir, oldOpen.attachments![0]!.sent_sha256);
  expect(sharedBlob).toBe(inboxBlobPath(w.store.dir, oldSharedFile.attachments![0]!.sent_sha256));
  expect(existsSync(onlyOldBlob)).toBe(true);

  const sizes = new Map(w.store.diskUsage().projects.flatMap((p) => p.threads.map((t) => [t.thread_id, t.bytes] as const)));
  const expectedBytes = sizes.get(oldArchived.id)! + sizes.get(oldSharedFile.id)!;
  const both = [oldArchived.id, oldSharedFile.id].sort();
  const ages = await w.preview();
  // 30 days: the two old archived threads (the recent one is 10 days old, the late reply's last message too).
  for (const days of [30, 90]) {
    const one = ages.find((age) => age.days === days)!;
    expect({ threads: one.threads, bytes: one.bytes, ids: [...one.thread_ids].sort() }).toEqual({ threads: 2, bytes: expectedBytes, ids: both });
  }
  expect(ages.find((age) => age.days === 365)).toEqual({ days: 365, threads: 0, bytes: 0, thread_ids: [] });

  const answer = await w.remove(90, ages.find((age) => age.days === 90)!.thread_ids);
  expect(answer.ok).toBe(true);
  expect(answer.deleted).toBe(2);
  expect(answer.bytes).toBe(expectedBytes);
  expect([...answer.thread_ids].sort()).toEqual(both);

  expect(w.store.thread(oldArchived.id)).toBeNull();
  expect(w.store.thread(oldSharedFile.id)).toBeNull();
  for (const kept of [oldOpen, lateReply, cameBack, recentArchived]) expect(w.store.thread(kept.id)).not.toBeNull();
  expect(existsSync(onlyOldBlob)).toBe(false);
  expect(existsSync(sharedBlob)).toBe(true);
  // A reopened store reads the same: the delete is on disk, not only in memory.
  const reopened = InboxStore.open(join(w.store.dir, ".."));
  expect(reopened.thread(oldArchived.id)).toBeNull();
  expect(reopened.thread(oldOpen.id)).not.toBeNull();

  expect((await w.preview()).map((age) => age.threads)).toEqual([0, 0, 0]);
});

test("the delete removes only threads the person was shown that are still archived and old: never more, never one that came back", async () => {
  const w = await world();
  const shown = w.send(w.harbor, "shown");
  const leftArchive = w.send(w.harbor, "left-archive");
  const archivedLater = w.send(w.fern, "archived-later");
  w.store.resolveThread(shown.id, true, "person");
  w.store.resolveThread(leftArchive.id, true, "person");
  w.at(NOW);
  const ids = (await w.age(30)).thread_ids;
  expect([...ids].sort()).toEqual([shown.id, leftArchive.id].sort());
  // Between the count and the click: one more old thread is archived, and one shown leaves the archive.
  w.store.resolveThread(archivedLater.id, true, "person");
  w.store.resolveThread(leftArchive.id, false, "person");
  expect((await w.age(30)).threads).toBe(2);

  const answer = await w.remove(30, ids);
  expect(answer).toMatchObject({ ok: true, deleted: 1, thread_ids: [shown.id] });
  expect(w.store.message(shown.id)).toBeNull();
  expect(w.store.message(leftArchive.id)).not.toBeNull();
  expect(w.store.message(archivedLater.id)).not.toBeNull();
  // An id the window never had cannot widen it either: no ids, nothing goes.
  expect((await w.remove(30, [])).deleted).toBe(0);
  expect(w.store.message(archivedLater.id)).not.toBeNull();
});

test("an archived thread holding unsent words is neither counted nor deleted", async () => {
  const w = await world();
  const drafted = w.send(w.harbor, "drafted");
  const plain = w.send(w.harbor, "plain");
  w.store.resolveThread(drafted.id, true, "person");
  w.store.resolveThread(plain.id, true, "person");
  w.at(NOW);
  w.store.saveReplyDraft(drafted.id, { body: "Half a reply I meant to send.", base: null });
  const age = await w.age(30);
  expect(age.thread_ids).toEqual([plain.id]);
  const answer = await w.remove(30, [drafted.id, plain.id]);
  expect(answer.thread_ids).toEqual([plain.id]);
  expect(w.store.message(drafted.id)).not.toBeNull();
  expect(w.store.replyDraft(drafted.id)?.body).toBe("Half a reply I meant to send.");
});

test("older than means strictly older: a thread exactly the age stays, a millisecond more and it goes", async () => {
  const w = await world();
  const thread = w.send(w.harbor, "boundary");
  w.store.resolveThread(thread.id, true, "person");
  const last = Date.parse(w.store.listRows().find((row) => row.thread_id === thread.id)!.last_at);
  const exactly = last + 30 * DAY;
  expect(oldArchivedPreview(w.store, w.store.diskUsage(), exactly).ages.find((a) => a.days === 30)!.threads).toBe(0);
  expect(deleteOldArchived(w.store, w.store.diskUsage(), 30, [thread.id], exactly).deleted).toBe(0);
  expect(w.store.message(thread.id)).not.toBeNull();
  expect(oldArchivedPreview(w.store, w.store.diskUsage(), exactly + 1).ages.find((a) => a.days === 30)!.threads).toBe(1);
  expect(deleteOldArchived(w.store, w.store.diskUsage(), 30, [thread.id], exactly + 1).deleted).toBe(1);
  expect(w.store.message(thread.id)).toBeNull();
});

test("a ghost thread is never deleted on its own; its recent words keep its old archived parent; it goes with its parent", async () => {
  const w = await world();
  const caller = { session: "ses_claude", host: "claude-code", name: null };
  // Parent long quiet, but its swarm spoke 5 days ago: not old.
  const busy = w.send(w.harbor, "busy-swarm");
  const busyGhost = startSwarm(w.store, busy.id).ghost_id!;
  joinSwarm(w.store, busy.id, caller);
  // Parent and swarm both quiet since T0: old.
  const quiet = w.send(w.fern, "quiet-swarm");
  const quietGhost = startSwarm(w.store, quiet.id).ghost_id!;
  joinSwarm(w.store, quiet.id, caller);
  saySwarm(w.store, quiet.id, caller, "Done here.");
  w.at(NOW - 5 * DAY);
  saySwarm(w.store, busy.id, caller, "Still working on the price endpoint.");
  w.store.resolveThread(busy.id, true, "person");
  w.store.resolveThread(quiet.id, true, "person");
  w.at(NOW);
  expect(Date.parse(w.store.listRows().find((row) => row.thread_id === busy.id)!.last_at)).toBeLessThan(NOW - 100 * DAY);

  const age = await w.age(30);
  expect(age.thread_ids).toEqual([quiet.id]);
  // A ghost id sent on its own is never a candidate.
  const answer = await w.remove(30, [busyGhost, quietGhost, quiet.id]);
  expect(answer.thread_ids).toEqual([quiet.id]);
  expect(w.store.message(quiet.id)).toBeNull();
  expect(w.store.message(quietGhost)).toBeNull();
  expect(w.store.message(busy.id)).not.toBeNull();
  expect(w.store.message(busyGhost)).not.toBeNull();
});

test("a write that fails partway still reads the store again, and the answer counts only what went", async () => {
  let failOn = 0;
  let calls = 0;
  const failing: InboxLogFactory = (dir) => {
    const inner = jsonlInboxLog(dir);
    const log = Object.create(inner) as InboxLog;
    log.deleteThreads = (...args) => {
      calls += 1;
      if (calls === failOn) throw new Error("The disk is full.");
      inner.deleteThreads(...args);
    };
    return log;
  };
  const w = await world(failing);
  const a = w.send(w.harbor, "in-harbor");
  const b = w.send(w.fern, "in-fern");
  w.store.resolveThread(a.id, true, "person");
  w.store.resolveThread(b.id, true, "person");
  w.at(NOW);
  const ids = (await w.age(30)).thread_ids;
  failOn = calls + 2; // one rewrite per project: the second project's fails
  const answer = await w.remove(30, ids);
  expect(answer.ok).toBe(false);
  expect(answer.error).toContain("The disk is full.");
  expect(answer.deleted).toBe(1);
  const [gone] = answer.thread_ids;
  const kept = gone === a.id ? b.id : a.id;
  // Memory matches the disk: what the answer says went is gone in both, the other is in both.
  expect(w.store.message(gone!)).toBeNull();
  expect(w.store.message(kept)).not.toBeNull();
  const reopened = InboxStore.open(join(w.store.dir, ".."));
  expect(reopened.message(gone!)).toBeNull();
  expect(reopened.message(kept)).not.toBeNull();
});

test("the delete keeps Delete from Inbox's guards: POST only, a stale window refused, a bad age refused", async () => {
  const w = await world();
  const thread = w.send(w.harbor, "old-archived");
  w.store.resolveThread(thread.id, true, "person");
  w.at(NOW);
  const ids = [thread.id];
  expect((await w.call("/settings/storage/old-archived/delete")).status).toBe(405);
  expect((await w.call("/settings/storage/old-archived", { method: "POST", body: {} })).status).toBe(405);
  expect((await w.call("/settings/storage/old-archived/delete", { method: "POST", body: { days: 30, thread_ids: ids, serverSession: "srv_old" } })).status).toBe(409);
  // 0, negative, missing, a string, a fraction, null: refused, nothing deleted.
  for (const days of [0, -30, undefined, "30", 2.5, null]) {
    const body = { ...(days !== undefined ? { days } : {}), thread_ids: ids, serverSession: "srv_1" };
    await expect(w.call("/settings/storage/old-archived/delete", { method: "POST", body })).rejects.toThrow("days");
  }
  await expect(w.call("/settings/storage/old-archived/delete", { method: "POST", body: { days: 30, serverSession: "srv_1" } })).rejects.toThrow("thread_ids");
  expect(w.store.message(thread.id)).not.toBeNull();
});

test("another site's request is refused as the other delete routes refuse it, and deletes nothing", async () => {
  const w = await world();
  const thread = w.send(w.harbor, "old-archived");
  w.store.resolveThread(thread.id, true, "person");
  w.at(NOW);
  for (const site of ["cross-site", "same-site"]) {
    const headers = { "Sec-Fetch-Site": site };
    const read = await w.call("/settings/storage/old-archived", { headers });
    expect(read.status).toBe(403);
    expect(((await read.json()) as { code: string }).code).toBe("cross_origin");
    const write = await w.call("/settings/storage/old-archived/delete", { method: "POST", headers, body: { days: 30, thread_ids: [thread.id], serverSession: "srv_1" } });
    expect(write.status).toBe(403);
    expect(((await write.json()) as { code: string }).code).toBe("cross_origin");
  }
  expect(w.store.message(thread.id)).not.toBeNull();
});

test("one long project is counted in many short steps, so the Inbox answers in between", async () => {
  const w = await world();
  for (let i = 0; i < 600; i++) w.send(w.harbor, `Line ${i}`);
  const steps = (w.store as unknown as { readDiskUsage(): Generator<void, unknown> }).readDiskUsage();
  let count = 0;
  while (!steps.next().done) count++;
  expect(count).toBeGreaterThan(5);
  expect(await w.store.diskUsageInTurns()).toEqual(w.store.diskUsage());
});
