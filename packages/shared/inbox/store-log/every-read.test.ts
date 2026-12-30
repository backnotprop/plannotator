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
import { ownApprovals } from "../approvals";
import { parseInboxThreadPullRefs } from "@plannotator/core/inbox-types";
import { InboxStore } from "../store";
import { inboxTidyPlan } from "../tidy";
import { jsonlInboxLog } from "./jsonl-log";
import { LOGS_UNDER_TEST } from "./logs-under-test";
import { everyRead, everyThreadReads } from "./reads";
import { writeInboxWorld } from "./world";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSIONS = ["ses_world_a", "ses_world_b", "ses_world_c"];

/** The reference reads every thread where a read looks at a few (Decide's queue, the set-aside check, approvals, Tidy), as they did. */
function scanningEveryThread(store: InboxStore): InboxStore {
  store.kept().scanEveryThread(true);
  return store;
}

const LOGS = [...LOGS_UNDER_TEST, { name: "jsonl read 97 bytes at a time", log: (dir: string) => jsonlInboxLog(dir, { readBytes: 97 }) }];

describe.each(LOGS)("every read through the $name log", ({ name, log }) => {
  test(
    "a generated Inbox reads the same while written, after a restart, and as a scan of every thread",
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
          const dataDir = mkdtempSync(join(tmpdir(), `plannotator-every-read-${name}-`));
          roots.push(dataDir);
          const world = writeInboxWorld({ dataDir, seed, steps: 220, log });
          const live = everyRead(world.store, { sessions: SESSIONS, bytes: true });
          const reference = everyRead(scanningEveryThread(InboxStore.open(dataDir, { now: world.now, log })), { sessions: SESSIONS, bytes: true });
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

test("Decide's queue, the set-aside check, approvals and Tidy answer as a scan of every thread, on 40 generated Inboxes", () => {
  // Each kind of thread they pass over turns up in a few of these seeds only.
  for (let seed = 1; seed <= 40; seed++) {
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-every-thread-scan-"));
    roots.push(dataDir);
    const world = writeInboxWorld({ dataDir, seed, steps: 220 });
    expect({ seed, reads: everyThreadReads(world.store) }).toEqual({ seed, reads: everyThreadReads(scanningEveryThread(InboxStore.open(dataDir, { now: world.now }))) });
  }
}, 120_000);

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
        const reference = everyRead(scanningEveryThread(InboxStore.open(dataDir, { now: world.now })), { sessions: SESSIONS, bytes: true });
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

test("Decide's queue, the set-aside check, approvals and Tidy read only the threads that can answer, not every thread", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-every-thread-"));
  roots.push(dataDir);
  let clock = Date.parse("2026-10-01T09:00:00.000Z");
  const now = () => new Date((clock += 1000));
  const writer = InboxStore.open(dataDir, { now });
  const project = writer.ensureProject({ name: "web", root: "/work/web" });
  const send = (session: string, body: string) =>
    writer.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: null }, body, subject: `s ${clock}`, reply_to: null }).message;
  for (let i = 0; i < 40; i++) send("ses_ended", `quiet ${i}`);
  const question = ":::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::";
  const asking = send("ses_live", `asks\n\n${question}`);
  const setAside = send("ses_ended", `asked\n\n${question}`);
  writer.markRead(setAside.id, true);
  const told = send("ses_ended", "done");
  writer.linkApproval(told.id, "", { told: { at: new Date(clock).toISOString(), quote: "yes" } });
  // A picture nobody marked is an item once its thread's pull request merged: its 👍 is a yes.
  const shot = { id: `att_${"0".repeat(25)}1`, path: "/work/web/shot.png", named_path: null, name: "shot.png", kind: "image" as const, sent_sha256: "a".repeat(64), size: 1, sent_at: "", sent_mtime: "2026-10-01T00:00:00.000Z" };
  const look = writer.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_ended", name: null }, body: "the page", subject: "page", reply_to: null, attachments: [shot] }).message;
  const refs = parseInboxThreadPullRefs(["o/r#1"], "add");
  if ("error" in refs) throw new Error(refs.error);
  const pulls = writer.changeThreadPulls({ thread_id: look.id, add: refs.refs, by: { kind: "person" } });
  writer.setThreadPullState(look.id, pulls.added[0]!.pull, { state: "merged", title: null, base: null, head: null });
  writer.ackMessage(look.id, true);

  const reachOf = (session: string) => (session === "ses_live" ? ("wakes" as const) : null);
  const reads = () => {
    const out: Record<string, unknown> = {};
    const count: Record<string, number> = {};
    const measure = (name: string, read: () => unknown) => {
      store.kept().cache.evictAll();
      const before = store.kept().cache.stats().reads;
      out[name] = read();
      count[name] = store.kept().cache.stats().reads - before;
    };
    const late = Date.parse("2026-10-02T09:00:00.000Z");
    measure("decisions", () => store.openDecisions().map((d) => d.id));
    measure("decisionsBare", () => store.openDecisions({ bare: true, projectId: project.id }).map((d) => d.id));
    measure("setAside", () => store.setAsideDue(0));
    measure("approvals", () => ownApprovals(store, "all").map((a) => a.id));
    measure("tidy", () => inboxTidyPlan(store, { inbox: "all", projectId: null, surface: "list", now: late, reachOf, boardOn: false }).agents.map((a) => a.items.map((i) => i.thread_id)));
    return { out, count };
  };
  let store = InboxStore.open(dataDir, { now: () => new Date(clock) });
  store.kept().scanEveryThread(true);
  const everyThread = reads();
  store = InboxStore.open(dataDir, { now: () => new Date(clock) });
  const held = reads();
  expect(held.out).toEqual(everyThread.out);
  store = InboxStore.open(dataDir, { now: () => new Date(clock), threadCache: READ_BACK });
  // The list read every thread's summary once: Decide's queue answers from those and the questions, reading none.
  store.listRows();
  const readBack = reads();
  expect(readBack.out).toEqual(held.out);
  const decision = `${asking.id}/${writer.questionsOf(asking.id)[0]!.key}`;
  expect(held.out).toEqual({ decisions: [decision], decisionsBare: [decision], setAside: [setAside.id], approvals: [told.id, look.id], tidy: [[asking.id]] });
  // On every thread before: 43 reads each.
  expect(Object.entries(readBack.count).filter(([, n]) => n > 4)).toEqual([]);
  expect([readBack.count.decisions, readBack.count.decisionsBare]).toEqual([0, 0]);
});

test("a project's threads, their removed PRs and its list read no thread once summaries are kept, taken-back threads too", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-kept-reads-"));
  roots.push(dataDir);
  let clock = Date.parse("2026-10-01T09:00:00.000Z");
  const writer = InboxStore.open(dataDir, { now: () => new Date((clock += 1000)) });
  const project = writer.ensureProject({ name: "web", root: "/work/web" });
  for (let i = 0; i < 40; i++) writer.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: `note ${i}`, subject: `s ${i}`, reply_to: null });
  for (let i = 0; i < 3; i++) writer.takeBack(writer.sendMessage({ project_id: project.id, author: { kind: "person" }, body: `draft ${i}`, subject: null, reply_to: null }).message.id);

  const whole = InboxStore.open(dataDir, { now: () => new Date(clock) });
  const store = InboxStore.open(dataDir, { now: () => new Date(clock), threadCache: { maxThreads: 5, maxBytes: Number.POSITIVE_INFINITY, idleMs: Number.POSITIVE_INFINITY } });
  const measured = <T>(read: () => T) => {
    const before = store.kept().cache.stats().reads;
    const value = read();
    return { value, reads: store.kept().cache.stats().reads - before };
  };
  const threads = measured(() => store.threadsOf(project.id));
  const removed = measured(() => threads.value.flatMap((thread) => store.threadPullsRemoved(thread.thread_id, "")));
  const list = measured(() => store.listRows({ projectId: project.id }));
  const listAgain = measured(() => store.listRows({ projectId: project.id }));
  expect([threads.reads, removed.reads, list.reads, listAgain.reads]).toEqual([0, 0, 0, 0]);
  expect(threads.value).toHaveLength(40);
  expect(threads.value).toEqual(whole.threadsOf(project.id));
  expect(threads.value).toEqual(threads.value.map((thread) => store.threadSummary(thread.thread_id)!));
  expect(list.value).toEqual(whole.listRows({ projectId: project.id }));
});
