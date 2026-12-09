/**
 * Settings → Storage's "Delete old archived threads" (#4776), through the real routes on a real store in a temp folder.
 * What would regress: a thread that is not archived deleted (never archived, or come back from the archive), a recent
 * archived thread deleted, age read from the first message instead of the last, a deleted thread's files left on disk
 * or a file another thread still uses removed, the preview's count or size not what the delete then removes, or the
 * delete routes losing the guards Delete from Inbox has.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxBlobPath, recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxAttachmentRoutes } from "./inbox-attachments";

const DAY = 24 * 3600_000;
// The routes read the real clock: the world is written in the past, relative to it.
const NOW = Date.now();
const T0 = NOW - 200 * DAY;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: "Claude Code" });

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-old-archived-")));
  roots.push(root);
  let clock = T0;
  const store = InboxStore.open(join(root, "data"), { now: () => new Date(clock) });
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
  const call = async (path: string, init?: { method?: string; body?: unknown }) => {
    const req = new Request(`http://127.0.0.1/api/inbox${path}`, {
      method: init?.method ?? "GET",
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body), headers: { "Content-Type": "application/json" } } : {}),
    });
    return (await handle(req, new URL(req.url)))!;
  };
  return { store, at, harbor, fern, file, send, call };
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
  const preview = (await (await w.call("/settings/storage/old-archived")).json()) as { ages: { days: number; threads: number; bytes: number }[] };
  const ages = preview.ages.map((age) => ({ ...age }));
  // 30 days: the two old archived threads (the recent one is 10 days old, the late reply's last message too).
  expect(ages.find((age) => age.days === 30)).toEqual({ days: 30, threads: 2, bytes: expectedBytes });
  expect(ages.find((age) => age.days === 90)).toEqual({ days: 90, threads: 2, bytes: expectedBytes });
  expect(ages.find((age) => age.days === 365)).toEqual({ days: 365, threads: 0, bytes: 0 });

  const answer = (await (await w.call("/settings/storage/old-archived/delete", { method: "POST", body: { days: 90, serverSession: "srv_1" } })).json()) as {
    ok: boolean;
    deleted: number;
    bytes: number;
    thread_ids: string[];
  };
  expect(answer.ok).toBe(true);
  expect(answer.deleted).toBe(2);
  expect(answer.bytes).toBe(expectedBytes);
  expect([...answer.thread_ids].sort()).toEqual([oldArchived.id, oldSharedFile.id].sort());

  expect(w.store.thread(oldArchived.id)).toBeNull();
  expect(w.store.thread(oldSharedFile.id)).toBeNull();
  for (const kept of [oldOpen, lateReply, cameBack, recentArchived]) expect(w.store.thread(kept.id)).not.toBeNull();
  expect(existsSync(onlyOldBlob)).toBe(false);
  expect(existsSync(sharedBlob)).toBe(true);
  // A reopened store reads the same: the delete is on disk, not only in memory.
  const reopened = InboxStore.open(join(w.store.dir, ".."));
  expect(reopened.thread(oldArchived.id)).toBeNull();
  expect(reopened.thread(oldOpen.id)).not.toBeNull();

  const after = (await (await w.call("/settings/storage/old-archived")).json()) as { ages: { days: number; threads: number }[] };
  expect(after.ages.map((age) => age.threads)).toEqual([0, 0, 0]);
});

test("the delete keeps Delete from Inbox's guards: POST only, a stale window refused, a bad age refused", async () => {
  const w = await world();
  const thread = w.send(w.harbor, "old-archived");
  w.store.resolveThread(thread.id, true, "person");
  w.at(NOW);
  expect((await w.call("/settings/storage/old-archived/delete")).status).toBe(405);
  expect((await w.call("/settings/storage/old-archived", { method: "POST", body: {} })).status).toBe(405);
  expect((await w.call("/settings/storage/old-archived/delete", { method: "POST", body: { days: 30, serverSession: "srv_old" } })).status).toBe(409);
  await expect(w.call("/settings/storage/old-archived/delete", { method: "POST", body: { days: "30", serverSession: "srv_1" } })).rejects.toThrow("days");
  expect(w.store.thread(thread.id)).not.toBeNull();
});
