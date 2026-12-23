import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { killWindowsProcessTree } from "@plannotator/ai/providers/command-path";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { acpProcessRuns, acpTurnProcessGone } from "./inbox-launch-acp-cut";
import { windowsProcessStartedAt } from "./inbox-windows-process";
realProcessTimeout();

const after: (() => void)[] = [];
afterAll(() => {
  for (const undo of after.reverse()) undo();
});
const alive = (pid: number) => windowsProcessStartedAt(pid) !== false;

test.skipIf(process.platform !== "win32")("Windows: the process a cut turn ran on is known by its pid and start, and ended with what it started", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator tree "));
  after.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  writeFileSync(join(dir, "parent.js"), "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000);");
  const startedAt = Date.now();
  const parent = Bun.spawn([Bun.which("node")!, join(dir, "parent.js")], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true });
  after.push(() => killWindowsProcessTree(parent.pid));
  const { value } = await parent.stdout.getReader().read();
  const child = Number(new TextDecoder().decode(value).trim());
  expect(Math.abs((windowsProcessStartedAt(parent.pid) as number) - startedAt)).toBeLessThan(3_000);
  expect(await acpProcessRuns(parent.pid, startedAt)).toBe(true);
  expect(await acpProcessRuns(parent.pid, startedAt - 60_000)).toBe(false);
  expect(alive(child)).toBe(true);
  const log: string[] = [];
  await acpTurnProcessGone({ ref: "r", pid: parent.pid, startedAt }, () => false, (line) => log.push(line));
  expect(log).toHaveLength(1);
  expect([alive(parent.pid), alive(child)]).toEqual([false, false]);
  expect(await acpProcessRuns(parent.pid, startedAt)).toBe(false);
});
