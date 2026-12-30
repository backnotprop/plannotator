/**
 * The Codex wake's wait for Codex's record of a whole read (inbox-codex-wake.ts `scheduleProof`, inbox-codex-unqueue.ts).
 * What regresses: a look that runs for ever (a proof that never comes: Codex closed, the rollout archived or continued
 * elsewhere), also after a restart; a thread with no rollout walked through every day folder on each look; a timer
 * with nothing waiting; many waiting threads making each look costly. A read that ends without proof keeps the copy.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import type { AgentEnvironment, AgentRunResult } from "./inbox-agents";
import { codexRolloutFiles, createInboxCodexWake, INBOX_CODEX_WHOLE_READ_WAIT_MS } from "./inbox-codex-wake";
import { codexRolloutShows } from "./inbox-codex-unqueue";
import { farWakeStore } from "./inbox-far-host-wakes";
import { createInboxFarWakes } from "./inbox-far-wakes";

const STUDIO = `ibx_01JZ${"0".repeat(20)}S1`;
const MSG = (n: number) => `msg_01JZ${"0".repeat(20)}${String(n).padStart(2, "0")}`;
const THREAD = (n: number) => `019a2b3c-4d5e-7f00-8a9b-${String(n).padStart(12, "0")}`;
const LOOK_MS = 5;

const roots: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const until = async (done: () => boolean, ms = 3_000) => {
  for (let waited = 0; waited < ms && !done(); waited += 5) await Bun.sleep(5);
};

/** One computer's Codex wake on a fake Codex CLI (no process runs), counting how often rollouts are looked for and read. */
function computer(root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-codex-proof-")))) {
  if (!roots.includes(root)) roots.push(root);
  writeFileSync(join(root, "codex-cli"), "#!/bin/sh\ncat > /dev/null\n", { mode: 0o755 });
  const runs: string[][] = [];
  const environment: AgentEnvironment = {
    platform: "linux",
    homeDir: root,
    env: { PLANNOTATOR_TEST_SANDBOX: "1", CODEX_HOME: join(root, "codex"), PATH: process.env.PATH ?? "" },
    which: (command) => (command === "codex" ? join(root, "codex-cli") : null),
    run: async (argv): Promise<AgentRunResult> => {
      runs.push([...argv]);
      const out = argv[1] === "--version" ? "codex-cli 0.178.0\n" : argv[1] === "queue" ? `Queued message fq-${runs.length} for thread ${argv.find((a) => a.startsWith("--thread="))?.slice(9) ?? ""}.\n` : argv[0] === "/bin/sh" ? `{"id":2,"result":{"deleted":true}}\n` : "";
      return { exitCode: 0, timedOut: false, stdout: out, stderr: "" };
    },
  };
  const store = InboxStore.open(join(root, "data"));
  const farWakes = createInboxFarWakes({ dataDir: join(root, "data") });
  const far = farWakeStore(store, farWakes, () => {});
  const counts = { walks: 0, reads: 0 };
  const clock = { now: Date.parse("2026-11-24T09:00:00.000Z") };
  const logs: string[] = [];
  const start = () => {
    const codex = createInboxCodexWake({
      store: far.store,
      environment,
      commandOf: (item, session) => far.commandOf(item, session)!,
      extraClis: [],
      now: () => clock.now,
      log: (line) => logs.push(line),
      wholeReadLookMs: LOOK_MS,
      rolloutFiles: (home, thread) => {
        counts.walks++;
        return codexRolloutFiles(home, thread);
      },
      rolloutShows: (...args) => {
        counts.reads++;
        return codexRolloutShows(...args);
      },
    });
    stops.push(() => codex.stop());
    return codex;
  };
  const queue = async (n: number) => {
    farWakes.receive(STUDIO, { reply_id: MSG(n), thread_id: MSG(0), session: THREAD(n), host: "codex", command: { type: "reply", id: MSG(n), thread_id: MSG(0), reply_to: MSG(0), subject: "Retry queue", body: `Reply ${n}.`, url: "http://studio/", tagged: { owner: "Claude Code" } } }, () => "");
  };
  const rollout = (n: number) => {
    const dir = join(root, "codex", "sessions", "2026", "11", "24");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `rollout-2026-11-24T09-00-00-${THREAD(n)}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id: THREAD(n) } })}\n`);
  };
  const removals = () => runs.filter((a) => a[0] === "/bin/sh").length;
  const queuedJson = (n: number) => JSON.parse(readFileSync(join(root, "data", "inbox", "codex-queue", `${MSG(n)}.${THREAD(n)}`, "queued.json"), "utf8")) as { whole_read?: { until: number } };
  return { root, runs, counts, clock, logs, start, queue, rollout, removals, queuedJson };
}
const answer = (n: number) => ({ content: [{ type: "text" as const, text: `[${MSG(n)} · you] Reply ${n}.` }] });

/** Lets fake time pass in steps, each long enough in real time for a look at the slowest pace (15 × LOOK_MS). */
async function pass(c: ReturnType<typeof computer>, ms: number, step = 30_000) {
  for (let gone = 0; gone < ms; gone += step) {
    c.clock.now += step;
    await Bun.sleep(LOOK_MS * 15 + 20);
  }
}

describe("a whole read waiting for Codex's record of it", () => {
  test("nothing waiting: no look at all", async () => {
    const c = computer();
    const codex = c.start();
    c.rollout(1);
    await c.queue(1);
    await until(() => c.runs.some((a) => a[1] === "queue"));
    await codex.sweep();
    await Bun.sleep(200);
    expect(c.counts).toEqual({ walks: 0, reads: 0 });
  });

  test("a proof that never comes ends after 10 minutes, the copy kept, also after a restart; then no look runs", async () => {
    const c = computer();
    let codex = c.start();
    c.rollout(1);
    await c.queue(1);
    await until(() => c.runs.some((a) => a[1] === "queue"));
    await codex.sweep();
    codex.noteWholeRead(THREAD(1), [MSG(1)], { threadId: THREAD(1), callId: "call_never" }, answer(1));
    expect(c.queuedJson(1).whole_read?.until).toBe(c.clock.now + INBOX_CODEX_WHOLE_READ_WAIT_MS);
    await pass(c, 4 * 60_000);
    expect(c.counts.reads).toBeGreaterThan(0);
    // A restart: the read and its deadline come back from queued.json, and the wait still ends on time.
    codex.stop();
    codex = c.start();
    await codex.sweep();
    await pass(c, 7 * 60_000);
    expect(c.queuedJson(1).whole_read).toBeUndefined();
    expect(c.logs.some((l) => l.includes("not found in time; its queued copy stays"))).toBe(true);
    expect(c.removals()).toBe(0);
    const after = { ...c.counts };
    await Bun.sleep(300);
    expect(c.counts).toEqual(after);
  });

  test("no rollout of the thread: its folders are walked a few times in 10 minutes, not on every look", async () => {
    const c = computer();
    const codex = c.start();
    await c.queue(1);
    await until(() => c.runs.some((a) => a[1] === "queue"));
    await codex.sweep();
    codex.noteWholeRead(THREAD(1), [MSG(1)], { threadId: THREAD(1), callId: "call_x" }, answer(1));
    await pass(c, 11 * 60_000);
    expect(c.counts.walks).toBeLessThanOrEqual(5);
    expect(c.counts.reads).toBe(0);
    expect(c.removals()).toBe(0);
    expect(c.queuedJson(1).whole_read).toBeUndefined();
  });

  test("50 threads waiting at once: each rollout found once, one bounded read per thread per look, and the looks slow down", async () => {
    const c = computer();
    const codex = c.start();
    for (let n = 1; n <= 50; n++) {
      c.rollout(n);
      await c.queue(n);
    }
    await until(() => c.runs.filter((a) => a[1] === "queue").length === 50, 10_000);
    await codex.sweep();
    for (let n = 1; n <= 50; n++) codex.noteWholeRead(THREAD(n), [MSG(n)], { threadId: THREAD(n), callId: `call_${n}` }, answer(n));
    // About 2 s of looks at the first pace and then slower (LOOK_MS stands for 2 s): 1, 2, 4, 8 and 15 times it.
    await Bun.sleep(LOOK_MS * 60);
    expect(c.counts.walks).toBe(50);
    expect(c.counts.reads).toBeLessThanOrEqual(50 * 8);
    expect(c.removals()).toBe(0);
  });
});
