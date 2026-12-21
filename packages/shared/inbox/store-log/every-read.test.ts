/**
 * Every read, before and after: a store written through a record log answers every read the server makes
 * after a restart exactly as it did while it was being written.
 *
 * The failures this guards: a record log that loses or changes a record, a seq, an order, an archive line, a
 * PR event, a card's history or a deletion, so that after a restart a list row, a thread, an agent's pending
 * replies, the Board or Decision data reads differently. The JSONL log also runs reading 97 bytes at a time, so
 * every line crosses a read and many are longer than one; and with a file out of seq order.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { InboxStore } from "../store";
import { jsonlInboxLog } from "./jsonl-log";
import { LOGS_UNDER_TEST } from "./logs-under-test";
import { everyRead } from "./reads";
import { writeInboxWorld } from "./world";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSIONS = ["ses_world_a", "ses_world_b", "ses_world_c"];

const LOGS = [...LOGS_UNDER_TEST, { name: "jsonl read 97 bytes at a time", log: (dir: string) => jsonlInboxLog(dir, { readBytes: 97 }) }];

describe.each(LOGS)("every read through the $name log", ({ name, log }) => {
  test(
    "a generated Inbox reads the same while written and after a restart",
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
          const dataDir = mkdtempSync(join(tmpdir(), `plannotator-every-read-${name}-`));
          roots.push(dataDir);
          const world = writeInboxWorld({ dataDir, seed, steps: 220, log });
          const live = everyRead(world.store, { sessions: SESSIONS, bytes: true });
          const reference = everyRead(InboxStore.open(dataDir, { now: world.now, log }), { sessions: SESSIONS, bytes: true });
          // The world wrote something worth comparing: threads, questions, a Send, the Board.
          expect((reference.threads as unknown[]).length).toBeGreaterThan(10);
          expect(live).toEqual(reference);
        }),
        { numRuns: 4 },
      );
    },
    120_000,
  );
});

/** One thread in memory at a time, and none after each line: every read after a line reads its thread back from disk. */
const READ_BACK = { maxThreads: 1, maxBytes: 0, idleMs: 0 };

test(
  "a generated Inbox whose threads are read back from disk after every line reads the same as one that holds them all",
  () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        const dataDir = mkdtempSync(join(tmpdir(), "plannotator-every-read-cache-"));
        roots.push(dataDir);
        const world = writeInboxWorld({
          dataDir,
          seed,
          steps: 220,
          threadCache: READ_BACK,
          onOpen: (store) => {
            store.subscribe(() => store.kept().cache.evictAll());
          },
        });
        const reference = everyRead(InboxStore.open(dataDir, { now: world.now }), { sessions: SESSIONS, bytes: true });
        expect((reference.threads as unknown[]).length).toBeGreaterThan(10);
        world.store.kept().cache.evictAll();
        expect(everyRead(world.store, { sessions: SESSIONS, bytes: true })).toEqual(reference);
        expect(world.store.kept().cache.stats().reads).toBeGreaterThan(100);
        const restarted = InboxStore.open(dataDir, { now: world.now, threadCache: READ_BACK });
        expect(everyRead(restarted, { sessions: SESSIONS, bytes: true })).toEqual(reference);
      }),
      { numRuns: 4 },
    );
  },
  180_000,
);

test("a store file out of seq order reads as if it were in order", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-every-read-order-"));
  roots.push(dataDir);
  const world = writeInboxWorld({ dataDir, seed: 5, steps: 220 });
  const inOrder = everyRead(InboxStore.open(dataDir, { now: world.now }), { sessions: SESSIONS, bytes: true });
  const projects = join(dataDir, "inbox", "projects");
  const largest = readdirSync(projects)
    .map((key) => join(projects, key, "messages.jsonl"))
    .sort((a, b) => readFileSync(b, "utf8").length - readFileSync(a, "utf8").length)[0]!;
  const lines = readFileSync(largest, "utf8").split("\n").filter(Boolean);
  expect(lines.length).toBeGreaterThan(2);
  writeFileSync(largest, `${lines.reverse().join("\n")}\n`);
  expect(everyRead(InboxStore.open(dataDir, { now: world.now }), { sessions: SESSIONS, bytes: true })).toEqual(inOrder);
});
