/**
 * Fallen behind's "Nudge on its own" (inbox-behind-auto.ts) on a real Inbox in a temp data dir, with the switch
 * already on in config.json: its one check when the Inbox starts. Starts an Inbox: CI runs it.
 *
 * What regresses: the start-up check running before everything its pass reads exists. It ran in the setup, before
 * Tidy's `const` (inbox.ts), so every start with the switch on threw a ReferenceError inside the pass; the clock
 * caught it and wrote "nudging on its own failed" to stderr, and the check never ran. Also: the clock started more
 * than once, or left running after the Inbox stops.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { startInboxServer, type InboxServer } from "./inbox";
import type { BehindAutoTimers } from "./inbox-behind-auto";

const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_BROWSER", "PLANNOTATOR_RELAY_URL"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const savedStderrWrite = process.stderr.write;
const roots: string[] = [];
const servers: InboxServer[] = [];
afterEach(() => {
  process.stderr.write = savedStderrWrite;
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

test("with Nudge on its own on, the Inbox's start-up check runs without failing, starts the clock once, and stop clears it", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-behind-auto-start-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ updateCheck: false, inboxBehindNudge: true }));

  // The clock's handle is a token the test owns: `clear` must be given exactly this one.
  const handle = { clock: "behind-auto" };
  const sets: number[] = [];
  const cleared: unknown[] = [];
  const timers: BehindAutoTimers = {
    set: (_run, ms) => {
      sets.push(ms);
      return handle;
    },
    clear: (h) => {
      cleared.push(h);
    },
  };

  // Every stderr line from before the start (the old setup-time check wrote there during startInboxServer itself).
  const stderr: string[] = [];
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    stderr.push(String(chunk));
    return (savedStderrWrite as (...args: unknown[]) => boolean).call(process.stderr, chunk, ...rest);
  }) as typeof process.stderr.write;

  const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, readProjectRepo: async () => null, behindNudgeTimers: timers });
  servers.push(server);

  // The check runs in the block after listening; `sync` makes its pass before it sets the timer, so once `set` was
  // called any failure line has already been written.
  const deadline = Date.now() + 10_000;
  while (sets.length === 0 && Date.now() < deadline) await Bun.sleep(10);
  await Bun.sleep(50);
  process.stderr.write = savedStderrWrite;

  expect(sets).toHaveLength(1);
  expect(stderr.filter((line) => line.includes("nudging on its own failed"))).toEqual([]);
  expect(cleared).toEqual([]);

  servers.splice(servers.indexOf(server), 1);
  server.stop();
  expect(cleared).toHaveLength(1);
  expect(cleared[0]).toBe(handle);
});
