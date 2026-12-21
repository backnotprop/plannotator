/**
 * The saved index never shows wrong data: a start from it reads exactly what a start from the record files reads,
 * with lines written after it (by this store or by a store that keeps no index, as an older version), days later;
 * and an index that is torn, or whose files were changed or rewritten, is not used.
 */
import { afterAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "../store";
import { inboxDir } from "../schema";
import { everyRead } from "./reads";
import { jsonlInboxLog } from "./jsonl-log";
import { inboxIndexPath } from "./saved-index";
import { writeInboxWorld } from "./world";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSIONS = ["ses_world_a", "ses_world_b", "ses_world_c"];
const DAY = 86_400_000;
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_world_a", name: "Tide" };

function world(seed: number) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-saved-index-"));
  roots.push(dataDir);
  return { dataDir, ...writeInboxWorld({ dataDir, seed, steps: 220 }) };
}

function saves(dataDir: string, now: () => Date, restored?: boolean) {
  const saved = InboxStore.saveIndexFromFiles(dataDir, { now });
  expect({ written: saved.written, error: saved.error }).toEqual({ written: true, error: null });
  if (restored !== undefined) expect(saved.restored).toBe(restored);
}

const reads = (store: InboxStore) => everyRead(store, { sessions: SESSIONS, bytes: true });

function sameAsRebuilt(dataDir: string, now: () => Date, restored: boolean) {
  const fromIndex = InboxStore.open(dataDir, { now, savedIndex: true });
  expect(fromIndex.indexStatus().restored).toBe(restored);
  expect(reads(fromIndex)).toEqual(reads(InboxStore.open(dataDir, { now })));
}

test("a start from the saved index reads what a start from the files reads, with lines written after it by this store and by one without an index", () => {
  for (const seed of [3, 17, 4242]) {
    const { dataDir, store, now } = world(seed);
    saves(dataDir, now, false);
    sameAsRebuilt(dataDir, now, true);
    const project = store.ensureProject({ name: "web", root: "/work/web" });
    const opened = store.sendMessage({ project_id: project.id, author: AGENT, thread: "After the save", body: "Written after the index." }).message;
    store.resolveThread(opened.id, true, "person");
    const older = InboxStore.open(dataDir, { now });
    older.sendMessage({ project_id: project.id, author: AGENT, body: "Written by a store that keeps no index.", reply_to: opened.id });
    sameAsRebuilt(dataDir, now, true);
    const later = () => new Date(now().getTime() + 10 * DAY);
    sameAsRebuilt(dataDir, later, true);
    saves(dataDir, now, true);
    sameAsRebuilt(dataDir, now, true);
  }
}, 120_000);

test("an index saved while a line was half written covers the file only to the line before it", () => {
  const { dataDir, store, now } = world(5);
  const project = store.ensureProject({ name: "api", root: "/work/api" });
  const sent = store.sendMessage({ project_id: project.id, author: AGENT, thread: "Half written", body: "A line cut in two." }).message;
  const file = jsonlInboxLog(inboxDir(dataDir)).files!().find((path) => existsSync(path) && readFileSync(path, "utf8").includes(sent.id))!;
  const whole = readFileSync(file);
  const cut = whole.length - 20;
  truncateSync(file, cut);
  saves(dataDir, now);
  writeFileSync(file, whole.subarray(cut), { flag: "a" });
  InboxStore.open(dataDir, { now }).sendMessage({ project_id: project.id, author: AGENT, body: "And one after.", reply_to: sent.id });
  sameAsRebuilt(dataDir, now, true);
}, 120_000);

test("a torn or damaged index, a changed covered line and a rewritten file each start from the files", () => {
  const { dataDir, now } = world(9);
  const index = inboxIndexPath(inboxDir(dataDir));
  const fresh = () => saves(dataDir, now);

  fresh();
  truncateSync(index, statSync(index).size - 7);
  sameAsRebuilt(dataDir, now, false);

  fresh();
  const bytes = readFileSync(index);
  bytes[bytes.length - 100]! ^= 0xff;
  writeFileSync(index, bytes);
  sameAsRebuilt(dataDir, now, false);

  fresh();
  const file = jsonlInboxLog(inboxDir(dataDir)).files!().filter((path) => (statSync(path, { throwIfNoEntry: false })?.size ?? 0) > 0).at(-1)!;
  const text = readFileSync(file, "utf8");
  const at = text.lastIndexOf("\"at\":\"") + 6;
  writeFileSync(file, text.slice(0, at) + (text[at] === "2" ? "3" : "2") + text.slice(at + 1));
  sameAsRebuilt(dataDir, now, false);
  writeFileSync(file, text);

  fresh();
  copyFileSync(file, `${file}.copy`);
  renameSync(`${file}.copy`, file);
  sameAsRebuilt(dataDir, now, false);
}, 120_000);
