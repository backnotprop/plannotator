/**
 * The Inbox's background compaction end to end: its child (the `inbox-compact` command, at background priority) copies
 * and checks a project, the Inbox swaps it in, the store reads the same after a restart, and the original stays beside
 * each file until the next start's first pass removes it. The failure this guards: a child whose answer the Inbox
 * misreads, a swap off the store's own log, or an original never removed (or removed before the next start).
 */
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { everyRead } from "../shared/inbox/store-log/reads";
import { writeInboxWorld } from "../shared/inbox/store-log/world";
import { InboxCompactDied, startInboxCompaction } from "./inbox-compact";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSIONS = ["ses_world_a", "ses_world_b", "ses_world_c"];

function kept(dataDir: string): string[] {
  const projects = join(dataDir, "inbox", "projects");
  return readdirSync(projects).flatMap((key) => readdirSync(join(projects, key)).filter((name) => /pre-compact|compact-\d+\.tmp/.test(name)));
}

test("the child compacts, the Inbox swaps, and the originals stay until the next start", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-compact-"));
  roots.push(dataDir);
  const { now } = writeInboxWorld({ dataDir, seed: 17, steps: 500 });
  // The child's entry in a source run: the command alone (the compiled binary dispatches it from index.ts).
  const entry = join(dataDir, "compact-entry.ts");
  writeFileSync(entry, `import { runInboxCompactCommand } from ${JSON.stringify(resolve(import.meta.dir, "inbox-compact.ts"))};\nprocess.exit(await runInboxCompactCommand());\n`);
  const store = InboxStore.open(dataDir, { now });
  const expected = everyRead(store, { sessions: SESSIONS, bytes: false });
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const stop = startInboxCompaction(store, {
    firstAfterMs: 0,
    quietMs: 20,
    minBytes: 0,
    worth: { share: 0, bytes: 0 },
    invocation: { binary: process.execPath, entry },
    log: (event, data) => events.push({ event, data }),
  });
  const deadline = Date.now() + 60_000;
  while (events.filter((e) => e.event === "compacted").length < store.allProjects().length && Date.now() < deadline) await Bun.sleep(50);
  stop();
  expect(events.filter((e) => e.event !== "compacted")).toEqual([]);
  expect(events.length).toBe(store.allProjects().length);
  expect(kept(dataDir).length).toBeGreaterThan(0);
  expect(kept(dataDir).every((name) => name.endsWith(".pre-compact"))).toBe(true);
  expect(everyRead(InboxStore.open(dataDir, { now }), { sessions: SESSIONS, bytes: false })).toEqual(expected);

  // The next start: its first pass removes the originals, and runs nothing else here (nothing grew).
  const restarted = InboxStore.open(dataDir, { now });
  let runs = 0;
  const stopAgain = startInboxCompaction(restarted, {
    firstAfterMs: 0,
    quietMs: 20,
    minBytes: 1024 ** 3,
    run: async () => {
      runs++;
      throw new Error("not expected");
    },
  });
  while (kept(dataDir).length > 0 && Date.now() < deadline) await Bun.sleep(20);
  stopAgain();
  expect(kept(dataDir)).toEqual([]);
  expect(runs).toBe(0);
  expect(everyRead(InboxStore.open(dataDir, { now }), { sessions: SESSIONS, bytes: false })).toEqual(expected);
}, 90_000);

test("a big project's answer comes back whole: the child exits only once the pipe took all of it", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-compact-big-"));
  roots.push(dataDir);
  const entry = join(dataDir, "compact-entry.ts");
  writeFileSync(entry, `import { runInboxCompactCommand } from ${JSON.stringify(resolve(import.meta.dir, "inbox-compact.ts"))};\nprocess.exit(await runInboxCompactCommand());\n`);
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "app", root: join(dataDir, "app") });
  const author = { kind: "agent" as const, host: "claude-code" as const, session: "ses_big", name: null };
  const root = store.sendMessage({ project_id: project.id, subject: "Big", body: "First.", author }).message;
  // Looks at a growing thread: old versions that go, so every line after them moves and is in the answer.
  for (let i = 0; i < 20; i++) {
    store.sendMessage({ project_id: project.id, reply_to: root.id, body: `${i}`, author });
    store.markSeen(root.id);
  }
  const path = join(dataDir, "inbox", "projects", project.key, "messages.jsonl");
  const sent = store.sendMessage({ project_id: project.id, reply_to: root.id, body: "Line.", author }).message.id;
  const line = readFileSync(path, "utf8").trimEnd().split("\n").at(-1)!;
  const seq = (JSON.parse(line) as { seq: number }).seq;
  appendFileSync(path, Array.from({ length: 60_000 }, (_, i) => `${line.replaceAll(sent, `${sent.slice(0, -5)}${String(i).padStart(5, "0")}`).replace(`"seq":${seq}`, `"seq":${seq + i + 1}`)}\n`).join(""));

  const events: { event: string; error: unknown }[] = [];
  const stop = startInboxCompaction(InboxStore.open(dataDir), { firstAfterMs: 0, quietMs: 20, minBytes: 0, worth: { share: 0, bytes: 0 }, invocation: { binary: process.execPath, entry }, log: (event, data) => events.push({ event, error: data.error }) });
  // The Inbox's loop is busy as the answer comes.
  const busy = setInterval(() => Bun.sleepSync(80), 1);
  const deadline = Date.now() + 60_000;
  while (events.length === 0 && Date.now() < deadline) await Bun.sleep(20);
  clearInterval(busy);
  stop();
  expect(events).toEqual([{ event: "compacted", error: undefined }]);
}, 90_000);

test("a child of another version (the binary updated under a running Inbox) does no work, and the Inbox stops compacting until it restarts", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-compact-skew-"));
  roots.push(dataDir);
  const { now } = writeInboxWorld({ dataDir, seed: 19, steps: 300 });
  const entry = join(dataDir, "compact-entry.ts");
  writeFileSync(entry, `import { runInboxCompactCommand } from ${JSON.stringify(resolve(import.meta.dir, "inbox-compact.ts"))};\nprocess.exit(await runInboxCompactCommand("0.28.99"));\n`);
  const store = InboxStore.open(dataDir, { now });
  const expected = everyRead(store, { sessions: SESSIONS, bytes: false });
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const stop = startInboxCompaction(store, {
    firstAfterMs: 0,
    everyMs: 10,
    quietMs: 20,
    minBytes: 0,
    worth: { share: 0, bytes: 0 },
    version: "0.28.98",
    invocation: { binary: process.execPath, entry },
    log: (event, data) => events.push({ event, data }),
  });
  const deadline = Date.now() + 30_000;
  while (events.length === 0 && Date.now() < deadline) await Bun.sleep(50);
  await Bun.sleep(500);
  stop();
  expect(events).toEqual([{ event: "compact_skew", data: { version: "0.28.98", child: "0.28.99" } }]);
  expect(kept(dataDir)).toEqual([]);
  expect(everyRead(InboxStore.open(dataDir, { now }), { sessions: SESSIONS, bytes: false })).toEqual(expected);
}, 60_000);

test("a try whose child died is not made again after a restart, until the files grew or the version changed; one cut short by a stop is made once more", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-compact-died-"));
  roots.push(dataDir);
  const { now } = writeInboxWorld({ dataDir, seed: 23, steps: 200 });
  const store = InboxStore.open(dataDir, { now });
  const projects = store.allProjects().length;
  /** One start of the Inbox: how many projects it tried, each ending as `run` says. */
  const start = async (version: string, run: () => Promise<never>) => {
    let runs = 0;
    const stop = startInboxCompaction(store, {
      firstAfterMs: 0,
      everyMs: 5,
      quietMs: 1,
      minBytes: 1,
      version,
      run: () => {
        runs++;
        return run();
      },
    });
    await Bun.sleep(400);
    stop();
    await Bun.sleep(20);
    return runs;
  };
  const died = () => Promise.reject(new InboxCompactDied("inbox-compact ended with SIGKILL"));
  const cut = () => new Promise<never>(() => {});
  expect(await start("1", died)).toBe(projects);
  expect(await start("1", died)).toBe(0);
  // Another version may do it in less; its Inbox stops while the first child runs, twice.
  expect(await start("2", cut)).toBe(1);
  expect(await start("2", cut)).toBe(1);
  // That project is left alone now; the pass goes on to the next.
  expect(await start("2", died)).toBe(projects - 1);
  expect(await start("2", died)).toBe(0);
  for (const project of store.allProjects()) {
    const path = join(dataDir, "inbox", "projects", project.key, "messages.jsonl");
    appendFileSync(path, " ".repeat(readFileSync(path).length * 4));
  }
  expect(await start("2", died)).toBeGreaterThan(0);
}, 30_000);

test("a child that failed or was asked to stop is tried again at the next start; one that was killed is not", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-compact-failed-"));
  roots.push(dataDir);
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "app", root: join(dataDir, "app") });
  store.sendMessage({ project_id: project.id, subject: "One", body: "First.", author: { kind: "agent", host: "codex", session: "ses_one", name: null } });
  const entry = join(dataDir, "failing-entry.ts");
  const ran = join(dataDir, "ran");
  /** One start of the Inbox whose child ends by `end`: how many children ran. */
  const start = async (version: string, end: string) => {
    writeFileSync(ran, "");
    writeFileSync(entry, `import { appendFileSync } from "node:fs";\nawait Bun.stdin.text();\nappendFileSync(${JSON.stringify(ran)}, "x");\n${end};\nawait Bun.sleep(10_000);\n`);
    let failed = 0;
    const stop = startInboxCompaction(store, { firstAfterMs: 0, everyMs: 5, quietMs: 1, minBytes: 1, version, invocation: { binary: process.execPath, entry }, log: () => failed++ });
    const deadline = Date.now() + 1_500;
    while (failed === 0 && Date.now() < deadline) await Bun.sleep(10);
    stop();
    return readFileSync(ran, "utf8").length;
  };
  for (const [version, end, again] of [
    ["1", "process.exit(1)", 1],
    ["2", 'process.kill(process.pid, "SIGTERM")', 1], // inbox-guard: own child (it signals itself)
    ["3", 'process.kill(process.pid, "SIGKILL")', 0], // inbox-guard: own child (it signals itself)
  ] as const) {
    expect(await start(version, end)).toBe(1);
    expect([end, await start(version, end)]).toEqual([end, again]);
  }
}, 30_000);
