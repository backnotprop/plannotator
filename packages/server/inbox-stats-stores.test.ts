/**
 * Multiple Inboxes: Settings → Decision data and Storage count every Inbox (inbox-stats-stores.ts).
 *
 * The failures this guards: a thread moved into another Inbox dropping out of the person's decision numbers and of
 * Storage's sizes (its store not read); a thread deleted in another Inbox losing the decision lines kept for it; a
 * project kept in two Inboxes shown as two rows, or a thread caught mid-move counted twice; and, with one Inbox, any
 * number, copy or read that differs from the first store's own.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decisionDataSummary, readDecisionLines } from "@plannotator/shared/inbox/decision-data";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { decisionDataEverywhere, diskUsageEverywhere } from "./inbox-stats-stores";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRK${"0".repeat(20)}`;
/** A day ahead: every question of the test is inside the range read. */
const NOW = Date.now() + 86_400_000;
const agent = { kind: "agent" as const, host: "claude-code", session: "ses_stats", name: null };

/** A store's world: questions asked in the first Inbox, one answered per thread named. */
function world(two: boolean) {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-stats-stores-")));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  if (two) stores.of(WORK);
  const first = stores.first;
  const harbor = first.ensureProject({ name: "harbor", root: "/work/harbor" });
  let keys = 0;
  const answered = (thread: string) => {
    const asked = first.sendMessage({ project_id: harbor.id, author: agent, thread, body: ":::question\nWhich one?\n\n- [ ] A\n- [ ] B\n\nRecommended: A\n:::", idempotency_key: `k${keys++}` }).message;
    const q = first.questionsOf(asked.id)[0]!;
    first.savePicks(asked.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["A"] } }]);
    const picked = first.questionsOf(asked.id)[0]!;
    first.sendReply(asked.id, { questions: [{ key: picked.key, revision: picked.revision }], idempotency_key: `k${keys++}` });
    return asked.thread_id;
  };
  const summary = async () => decisionDataSummary(await decisionDataEverywhere(stores), { since: null, until: NOW, tz_offset_min: 0, now: NOW });
  return { dataDir, stores, first, harbor, answered, summary };
}

test("one Inbox: Decision data reads the first store's own records and kept lines, and Storage is its own answer", async () => {
  const w = world(false);
  w.answered("auth");
  const gone = w.answered("cleanup");
  w.first.deleteThread(gone);
  const input = await decisionDataEverywhere(w.stores);
  // The store's own map, not a copy; the same kept lines.
  expect(input.byId).toBe(w.first.decisionDataInput().byId);
  expect(input.deleted).toBe(await readDecisionLines(w.first.dir));
  const query = { since: null, until: NOW, tz_offset_min: 0, now: NOW };
  expect(await decisionDataSummary(input, query)).toEqual(await decisionDataSummary({ ...w.first.decisionDataInput(), deleted: await readDecisionLines(w.first.dir) }, query));
  expect((await w.summary()).counts.answered).toBe(2);
  expect(diskUsageEverywhere(w.stores)).toEqual(w.first.diskUsage());
  // Nothing new on disk for it.
  expect(existsSync(join(w.dataDir, "inboxes"))).toBe(false);
});

test("a thread moved to another Inbox, and one deleted there, keep every decision number; Storage adds Work's bytes in one row", async () => {
  const w = world(true);
  const moved = w.answered("auth");
  const stays = w.answered("billing");
  const deleted = w.answered("cleanup");
  const before = await w.summary();
  expect(before.counts.answered).toBe(3);

  w.stores.moveThread(moved, WORK);
  w.stores.moveThread(deleted, WORK);
  expect(await w.summary()).toEqual(before);

  // Deleted in Work: its decision lines are kept in Work's folder, and still counted.
  w.stores.of(WORK).deleteThread(deleted);
  expect((await w.summary()).counts).toEqual(before.counts);

  // Storage: both stores' bytes; the project once, with each thread once.
  const usage = diskUsageEverywhere(w.stores);
  expect(usage.dir).toBe(w.first.dir);
  expect(usage.bytes).toBe(w.first.diskUsage().bytes + w.stores.of(WORK).diskUsage().bytes);
  expect(usage.projects.map((project) => project.id)).toEqual([w.harbor.id]);
  expect(usage.projects[0]!.name).toBe("harbor");
  expect(usage.projects[0]!.threads.map((thread) => thread.thread_id).sort()).toEqual([moved, stays].sort());
  expect(usage.projects[0]!.bytes).toBe(w.first.diskUsage().projects[0]!.bytes + w.stores.of(WORK).diskUsage().projects[0]!.bytes);
});

test("a thread caught mid-move is counted once in Decision data and listed once in Storage", async () => {
  const w = world(true);
  const moving = w.answered("auth");
  w.answered("billing");
  const before = await w.summary();
  expect(() =>
    w.stores.moveThread(moving, WORK, {
      fault: (stage) => {
        if (stage === "copied") throw new Error("crash");
      },
    }),
  ).toThrow("crash");
  expect(w.first.isThreadRoot(moving) && w.stores.of(WORK).isThreadRoot(moving)).toBe(true);
  expect(await w.summary()).toEqual(before);
  const threads = diskUsageEverywhere(w.stores).projects.flatMap((project) => project.threads.map((thread) => thread.thread_id));
  expect(threads.filter((id) => id === moving)).toHaveLength(1);
});
