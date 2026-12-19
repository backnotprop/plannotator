/**
 * `plannotator inbox` as a process: a running Inbox outlives one unhandled
 * promise rejection and writes it to inbox/inbox.log (inbox-stray-rejection.ts,
 * installed by inbox-command.ts `serveInbox`). The test sandbox's knob
 * (`PLANNOTATOR_TEST_STRAY_REJECTION=1`) makes the serving Inbox leave one
 * rejection unhandled shortly after it serves. Without the listener Bun ends the
 * process with exit code 1: no "kept running" line, and nothing answers.
 *
 * The CLI from source, or the compiled binary when PLANNOTATOR_INBOX_TEST_BINARY
 * names one. Temp worlds only; only the Inbox this test started is signalled
 * (tests/helpers/inbox-process.ts, through destroyInboxWorld).
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isPidAlive } from "@plannotator/shared/inbox/registry";
import { createInboxWorld, destroyInboxWorld, registry, removeStubbedHtml, stubBuiltHtml, waitFor, worldEnv, type InboxWorld } from "../../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../../tests/helpers/real-process-timeout";
realProcessTimeout();

const worlds: InboxWorld[] = [];
let stubs: string[] = [];

afterEach(async () => {
  for (const w of worlds.splice(0)) await destroyInboxWorld(w);
  removeStubbedHtml(stubs.splice(0));
});

const KEPT = "Unhandled promise rejection; the Inbox kept running: Error: stray rejection asked for by the test sandbox";

test("a running Inbox writes a stray rejection to inbox.log and keeps answering", async () => {
  stubs = stubBuiltHtml();
  const w = createInboxWorld("plannotator-inbox-stray-rejection-", "stray-rejection", "stray-rejection");
  worlds.push(w);
  const run = Bun.spawnSync([join(w.bin, "plannotator"), "inbox", "--background"], {
    env: { ...process.env, ...worldEnv(w), PLANNOTATOR_TEST_SANDBOX: process.env.PLANNOTATOR_TEST_SANDBOX || "1", PLANNOTATOR_TEST_STRAY_REJECTION: "1" },
    cwd: w.root,
  });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  const { pid, port } = registry(w);
  const log = join(w.dataDir, "inbox", "inbox.log");
  const kept = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line.includes(KEPT)).length : 0);
  await waitFor("the kept-running line in inbox.log", () => kept() > 0);
  // Still the same Inbox, still serving, after the rejection.
  await Bun.sleep(300);
  expect(isPidAlive(pid)).toBe(true);
  const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`, { signal: AbortSignal.timeout(5_000) })).json()) as { pid?: number };
  expect(health.pid).toBe(pid);
  expect(kept()).toBe(1);
}, 60_000);
