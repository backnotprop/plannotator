/**
 * The saved index never shows wrong data: a start from it reads exactly what a start from the record files reads,
 * with lines written after it (by this store or by a store that keeps no index, as an older version), days later;
 * and an index that is torn, or whose files were changed or rewritten, is not used.
 */
import { afterAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInboxPins, writeInboxPins } from "../pins";
import { InboxStore } from "../store";
import { inboxDir } from "../schema";
import { everyRead, usageComparedFrom } from "./reads";
import { jsonlInboxLog } from "./jsonl-log";
import { deserialize, serialize } from "bun:jsc";
import { inboxIndexPath, readInboxIndex, writeInboxIndex } from "./saved-index";
import { inboxSavedIndex } from "./saved-index-bun";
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
  const saved = InboxStore.saveIndexFromFiles(dataDir, inboxSavedIndex, { now });
  expect({ written: saved.written, error: saved.error }).toEqual({ written: true, error: null });
  if (restored !== undefined) expect(saved.restored).toBe(restored);
}

const reads = (store: InboxStore, usageFrom?: string) => everyRead(store, { sessions: SESSIONS, bytes: true, usageFrom });

function sameAsRebuilt(dataDir: string, now: () => Date, restored: boolean) {
  const fromIndex = InboxStore.open(dataDir, { now, savedIndex: inboxSavedIndex });
  expect(fromIndex.indexStatus().restored).toBe(restored);
  const rebuilt = InboxStore.open(dataDir, { now });
  const from = usageComparedFrom(fromIndex, rebuilt);
  expect(reads(fromIndex, from)).toEqual(reads(rebuilt, from));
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

/** The index as another release would have written it: its header changed, its state the same. */
function rewriteMeta(index: string, change: (meta: Record<string, unknown>) => void) {
  const bytes = readFileSync(index);
  const headEnd = 12 + bytes.readUInt32LE(8);
  const meta = JSON.parse(bytes.subarray(12, headEnd).toString("utf8"));
  change(meta);
  const head = Buffer.from(JSON.stringify(meta));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  writeFileSync(index, Buffer.concat([bytes.subarray(0, 8), size, head, bytes.subarray(headEnd)]));
}

test("an index from another release of the same shape is read; one of another shape is not", () => {
  const { dataDir, now } = world(13);
  const index = inboxIndexPath(inboxDir(dataDir));
  saves(dataDir, now);
  rewriteMeta(index, (meta) => {
    meta.build = "/Applications/plannotator-0.28.1";
  });
  sameAsRebuilt(dataDir, now, true);
  rewriteMeta(index, (meta) => {
    meta.shape = `${meta.shape}0`;
  });
  sameAsRebuilt(dataDir, now, false);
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

/** The index rewritten whole, its state changed by `change`, with a valid checksum: what a bug in the code that wrote or reads it looks like. */
function rewriteState(dataDir: string, change: (saved: { state: Record<string, unknown>; instances: object[]; kinds: number[] }) => void) {
  const dir = inboxDir(dataDir);
  const read = readInboxIndex(dir, inboxSavedIndex.shape()!)!;
  const saved = deserialize(read.payload) as { state: Record<string, unknown>; instances: object[]; kinds: number[] };
  change(saved);
  const { bytes: _b, hash: _h, zstd: _z, ...meta } = read.meta;
  writeInboxIndex(dir, meta, serialize(saved, { binaryType: "nodebuffer" }) as Buffer);
}

function startsFromFiles(dataDir: string, now: () => Date, thrown: RegExp) {
  const store = InboxStore.open(dataDir, { now, savedIndex: inboxSavedIndex });
  expect(store.indexStatus()).toMatchObject({ restored: false, failed: expect.stringMatching(thrown) });
  expect(existsSync(inboxIndexPath(inboxDir(dataDir)))).toBe(false);
  expect(reads(store)).toEqual(reads(InboxStore.open(dataDir, { now })));
  const project = store.ensureProject({ name: "web", root: "/work/web" });
  store.sendMessage({ project_id: project.id, author: AGENT, thread: "After the fall back", body: "Written by the store that dropped the index." });
  saves(dataDir, now, false);
  sameAsRebuilt(dataDir, now, true);
}

test("an index whose state throws as it is replayed, or a throw in its replay or its end, starts from the files and drops the index", () => {
  const { dataDir, store: first, now } = world(31);
  const project = first.ensureProject({ name: "api", root: "/work/api" });
  // Each time from a store opened now: the stores before it wrote seqs it would not know of.
  const later = (n: number) => {
    const store = InboxStore.open(dataDir, { now });
    const sent = store.sendMessage({ project_id: project.id, author: AGENT, thread: `Later ${n}`, body: "After the save.\n\n:::question\nShip?\n\n- [ ] Yes\n- [ ] No\n:::" }).message;
    store.markSeen(sent.thread_id);
  };

  saves(dataDir, now);
  later(1);
  rewriteState(dataDir, (saved) => {
    const a = saved.kinds[saved.instances.indexOf(saved.state.messageIndexes as object)]!;
    const b = saved.kinds.find((kind) => kind !== a)!;
    saved.kinds = saved.kinds.map((kind) => (kind === a ? b : kind === b ? a : kind));
  });
  startsFromFiles(dataDir, now, /messageIndexes/);

  saves(dataDir, now);
  later(2);
  rewriteState(dataDir, (saved) => {
    for (const [key, value] of Object.entries(saved.state)) if (value instanceof Map) saved.state[key] = null;
  });
  startsFromFiles(dataDir, now, /null is not an object/);

  const proto = InboxStore.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const step of ["apply", "endLoad"]) {
    saves(dataDir, now);
    later(3);
    const real = proto[step]!;
    let thrown = false;
    proto[step] = function (this: unknown, ...args: unknown[]) {
      if (!thrown) {
        thrown = true;
        throw new Error(`thrown in ${step}`);
      }
      return real.apply(this, args);
    };
    try {
      startsFromFiles(dataDir, now, new RegExp(`thrown in ${step}`));
    } finally {
      proto[step] = real;
    }
    expect(thrown).toBe(true);
  }
}, 120_000);

test("a start from the index writes its file repairs only once it holds: a throw after a pin was pruned keeps the pin the files keep", () => {
  const { dataDir, store, now } = world(37);
  const dir = inboxDir(dataDir);
  const kept = store.threadIds()[0]!;
  store.setPinned(kept, true);
  writeInboxPins(dir, [...readInboxPins(dir), { thread_id: "msg_gone", pinned_at: now().toISOString() }]);
  saves(dataDir, now);

  const proto = InboxStore.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const [isThreadRoot, loadArtifactPins] = [proto.isThreadRoot!, proto.loadArtifactPins!];
  let fromIndex = true;
  // The index's state says the pinned thread is gone; the files say it is there.
  proto.isThreadRoot = function (this: unknown, threadId: unknown) {
    return fromIndex && threadId === kept ? false : isThreadRoot.call(this, threadId);
  };
  proto.loadArtifactPins = function (this: unknown) {
    if (fromIndex) {
      fromIndex = false;
      throw new Error("thrown after the prunes");
    }
    return loadArtifactPins.call(this);
  };
  let opened: InboxStore;
  try {
    opened = InboxStore.open(dataDir, { now, savedIndex: inboxSavedIndex });
  } finally {
    proto.isThreadRoot = isThreadRoot;
    proto.loadArtifactPins = loadArtifactPins;
  }
  expect(opened.indexStatus()).toMatchObject({ restored: false, failed: "thrown after the prunes" });
  expect(opened.pins().map((pin) => pin.thread_id)).toEqual([kept]);
  expect(readInboxPins(dir).map((pin) => pin.thread_id)).toEqual([kept]);

  // A start from the index that holds writes the same repair.
  writeInboxPins(dir, [...readInboxPins(dir), { thread_id: "msg_gone", pinned_at: now().toISOString() }]);
  saves(dataDir, now);
  const restored = InboxStore.open(dataDir, { now, savedIndex: inboxSavedIndex });
  expect(restored.indexStatus().restored).toBe(true);
  expect(readInboxPins(dir).map((pin) => pin.thread_id)).toEqual([kept]);
}, 120_000);

test("a build that knows no shape reads and writes no index, and starts from the files", () => {
  const { dataDir, now } = world(21);
  saves(dataDir, now);
  const unknown = { ...inboxSavedIndex, shape: () => null };
  const store = InboxStore.open(dataDir, { now, savedIndex: unknown });
  expect(store.indexStatus()).toMatchObject({ restored: false, failed: null });
  expect(reads(store)).toEqual(reads(InboxStore.open(dataDir, { now })));
  expect(InboxStore.saveIndexFromFiles(dataDir, unknown, { now }).written).toBe(false);
  sameAsRebuilt(dataDir, now, true);
}, 120_000);

test("an index whose kept subjects are wrong, with a valid checksum, is not used", () => {
  const { dataDir, now } = world(27);
  saves(dataDir, now);
  rewriteState(dataDir, (saved) => {
    for (const kept of (saved.state.keptFacts as Map<string, { row: { subject: string | null } }>).values()) kept.row.subject = "Not this thread's subject";
  });
  sameAsRebuilt(dataDir, now, false);
}, 120_000);
