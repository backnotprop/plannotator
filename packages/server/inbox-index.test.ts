/**
 * The saved index end to end: after a start that read every line, the child (the `inbox-index` command) writes the
 * index while the Inbox keeps writing, and the next start reads it and shows what a start from the files shows.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxSavedIndex } from "@plannotator/shared/inbox/store-log/saved-index-bun";
import { everyRead, usageComparedFrom } from "../shared/inbox/store-log/reads";
import { writeInboxWorld } from "../shared/inbox/store-log/world";
import { startInboxIndexSaves } from "./inbox-index";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSIONS = ["ses_world_a", "ses_world_b", "ses_world_c"];
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_world_a", name: "Tide" };

test("the child writes the index as the Inbox writes, and the next start reads it", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-index-"));
  roots.push(dataDir);
  const { now } = writeInboxWorld({ dataDir, seed: 21, steps: 300 });
  const entry = join(dataDir, "index-entry.ts");
  writeFileSync(entry, `import { runInboxIndexCommand } from ${JSON.stringify(resolve(import.meta.dir, "inbox-index.ts"))};\nprocess.exit(await runInboxIndexCommand());\n`);
  const store = InboxStore.open(dataDir, { now, savedIndex: inboxSavedIndex });
  expect(store.indexStatus().restored).toBe(false);
  const project = store.ensureProject({ name: "web", root: "/work/web" });
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const saves = startInboxIndexSaves(store, dataDir, { afterRebuildMs: 0, invocation: { binary: process.execPath, entry }, log: (event, data) => events.push({ event, data }) });
  let sent = 0;
  while (events.length === 0) {
    store.sendMessage({ project_id: project.id, author: AGENT, thread: `While it saves ${sent++}`, body: "Written while the child reads." });
    await Bun.sleep(5);
  }
  saves.stop();
  expect(events.map((e) => [e.event, e.data.written, e.data.error])).toEqual([["index_saved", true, null]]);
  expect(store.indexStatus().seqsSince).toBeLessThan(sent + 1);
  store.sendMessage({ project_id: project.id, author: AGENT, thread: "After the save", body: "Replayed from the tail." });
  const restarted = InboxStore.open(dataDir, { now, savedIndex: inboxSavedIndex });
  expect(restarted.indexStatus().restored).toBe(true);
  const rebuilt = InboxStore.open(dataDir, { now });
  // The child reads its own clock: its usage counts start two weeks before it ran (usageCountsFrom).
  const usageFrom = usageComparedFrom(restarted, rebuilt);
  expect(everyRead(restarted, { sessions: SESSIONS, bytes: true, usageFrom })).toEqual(everyRead(rebuilt, { sessions: SESSIONS, bytes: true, usageFrom }));
}, 120_000);

test("an entry that ignores the subcommand and starts an Inbox again starts no helper of its own", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-helper-"));
  roots.push(dir);
  const entry = join(dir, "entry.ts");
  const started = join(dir, "started.txt");
  writeFileSync(started, "");
  writeFileSync(entry, `import { appendFileSync, readFileSync } from "node:fs";
import { startInboxIndexSaves } from ${JSON.stringify(resolve(import.meta.dir, "inbox-index.ts"))};
appendFileSync(${JSON.stringify(started)}, "x");
if (readFileSync(${JSON.stringify(started)}, "utf8").length > 2) process.exit(1);
await new Promise((done) => {
  startInboxIndexSaves({ indexStatus: () => ({ restored: false, seqsSince: 0, failed: null }), noteIndexWritten() {} }, "/nowhere", { afterRebuildMs: 0, log: done });
  setTimeout(done, 1000);
});
process.exit(1);
`);
  await new Promise<void>((done) => {
    startInboxIndexSaves({ indexStatus: () => ({ restored: false, seqsSince: 0, failed: null }), noteIndexWritten() {} }, "/nowhere", { afterRebuildMs: 0, invocation: { binary: process.execPath, entry }, log: () => done() });
  });
  expect(readFileSync(started, "utf8")).toBe("x");
}, 30_000);

function fakeStore(seqsSince: { value: number }) {
  return {
    indexStatus: () => ({ restored: true, seqsSince: seqsSince.value, failed: null }),
    noteIndexWritten: () => {
      seqsSince.value = 0;
    },
  };
}

const failedSave = { written: false, restored: false, seq: 0, readMs: 0, saveMs: 0, bytes: 0, error: "no room" };

test("a save that keeps failing waits longer each time, and a success resets the wait", async () => {
  let clock = 0;
  let runs = 0;
  let fail = true;
  const since = { value: 5 };
  const saves = startInboxIndexSaves(fakeStore(since), "/nowhere", {
    now: () => clock,
    run: async () => {
      runs++;
      if (fail) throw new Error("inbox-index ended with 1");
      return { ...failedSave, written: true, error: null };
    },
  });
  const minutes = async (n: number) => {
    for (let i = 0; i < n; i++) {
      clock += 60_000;
      saves.tick();
      await Bun.sleep(0);
    }
  };
  await minutes(60);
  // Quiet from minute 10: tries at 10, 11, 13, 17, 25, 41.
  expect(runs).toBe(6);
  await minutes(24 * 60);
  // The wait stops doubling at four hours.
  expect(runs).toBeGreaterThan(6);
  expect(runs).toBeLessThan(20);
  fail = false;
  await minutes(4 * 60);
  const succeeded = runs;
  fail = true;
  since.value = 25_000;
  await minutes(3);
  expect(runs - succeeded).toBe(2);
  saves.stop();
});

test("a written: false result counts as a failure, and no child starts while one runs", async () => {
  let clock = 0;
  const since = { value: 25_000 };
  let runs = 0;
  let release: () => void = () => {};
  const saves = startInboxIndexSaves(fakeStore(since), "/nowhere", {
    now: () => clock,
    run: () => {
      runs++;
      return new Promise((resolve) => {
        release = () => resolve(failedSave);
      });
    },
  });
  for (let i = 0; i < 30; i++) {
    clock += 60_000;
    saves.tick();
    await Bun.sleep(0);
  }
  expect(runs).toBe(1);
  release();
  await Bun.sleep(0);
  clock += 30_000;
  saves.tick();
  expect(runs).toBe(1);
  clock += 30_000;
  saves.tick();
  expect(runs).toBe(2);
  saves.stop();
});

test("an installed update writes its index at once, past an earlier failure's wait, and again after a save that was running", async () => {
  let runs = 0;
  let release: () => void = () => {};
  const saves = startInboxIndexSaves(fakeStore({ value: 0 }), "/nowhere", {
    now: () => 0,
    afterStaleMs: 5,
    run: () => {
      runs++;
      return new Promise((resolve, reject) => {
        release = () => (runs === 1 ? reject(new Error("inbox-index ended with 1")) : resolve({ ...failedSave, written: true, error: null }));
      });
    },
  });
  saves.stale();
  await Bun.sleep(20);
  release();
  await Bun.sleep(20);
  saves.installed();
  expect(runs).toBe(2);
  saves.installed();
  expect(runs).toBe(2);
  release();
  await Bun.sleep(20);
  expect(runs).toBe(3);
  saves.stop();
});

test("a compaction saves the index soon after, again when one lands during a save, and never inside a failure's wait", async () => {
  let clock = 0;
  const since = { value: 0 };
  let runs = 0;
  let release: () => void = () => {};
  let fail = false;
  const saves = startInboxIndexSaves(fakeStore(since), "/nowhere", {
    now: () => clock,
    afterStaleMs: 5,
    run: () => {
      runs++;
      return new Promise((resolve, reject) => {
        release = () => (fail ? reject(new Error("inbox-index ended with 1")) : resolve({ ...failedSave, written: true, error: null }));
      });
    },
  });
  saves.stale();
  saves.stale();
  await Bun.sleep(20);
  expect(runs).toBe(1);
  saves.stale();
  release();
  await Bun.sleep(20);
  expect(runs).toBe(2);
  fail = true;
  release();
  await Bun.sleep(20);
  saves.stale();
  await Bun.sleep(20);
  expect(runs).toBe(2);
  clock += 60_000;
  saves.stale();
  await Bun.sleep(20);
  expect(runs).toBe(3);
  saves.stop();
});
