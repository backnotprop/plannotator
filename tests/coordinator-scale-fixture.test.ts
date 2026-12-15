/**
 * The coordinator scale fixture (scripts/dev/coordinator-scale-fixture.ts) must fill the sandbox it is given with the
 * states it promises, and must refuse to run outside a temp data dir, so a dev run can never reach a real Inbox.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "..", "scripts", "dev", "coordinator-scale-fixture.ts");
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const run = (env: Record<string, string>, ...args: string[]) =>
  Bun.spawnSync(["bun", script, ...args], { env: { PATH: process.env.PATH ?? "", HOME: env.HOME ?? process.env.HOME ?? "", ...env }, stdout: "pipe", stderr: "pipe" });

test("25 threads spread over the states, with 100 asks", () => {
  const dir = mkdtempSync(join(tmpdir(), "coordinator-fixture-"));
  dirs.push(dir);
  const out = run({ PLANNOTATOR_DATA_DIR: dir }, "--threads", "25", "--seed", "7", "--json");
  expect(out.exitCode).toBe(0);
  const s = JSON.parse(out.stdout.toString());
  expect(s.threads).toBe(25);
  expect(s.states).toEqual({ working: 10, needs_you: 5, in_review: 5, done: 5 });
  expect(s.asks).toBe(100);
  expect(s.open_questions).toBeGreaterThanOrEqual(5);
});

test("refuses without a data dir under the temp folder", () => {
  const refused = (r: ReturnType<typeof run>) => {
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain("coordinator-scale-fixture");
  };
  refused(run({}, "--threads", "3"));
  const home = mkdtempSync(join(tmpdir(), "coordinator-fixture-home-"));
  dirs.push(home);
  refused(run({ HOME: home, PLANNOTATOR_DATA_DIR: join(home, ".plannotator") }, "--threads", "3"));
  refused(run({ PLANNOTATOR_DATA_DIR: "/var/lib/plannotator-fixture" }, "--threads", "3"));
});
