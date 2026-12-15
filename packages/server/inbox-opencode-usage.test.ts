/**
 * OpenCode's usage read (inbox-opencode-usage.ts) against a fake `opencode` that prints what OpenCode's
 * `/api/experimental/usage/limits` answers, never the real one: Go's three windows by name with no workspace id or
 * name passed on, no Console login as signed out, a private server (`--standalone`), a slow run
 * left to finish after the person stopped waiting, and one run per 30 s.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runUntilExit } from "./inbox-agents";
import { createInboxOpenCodeUsage, OPENCODE_USAGE_ARGS, openCodeUsageOf } from "./inbox-opencode-usage";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const SIGNED_IN = {
  location: { directory: "/home" },
  data: {
    workspace: { id: "wrk_secret123", name: "Secret Org", usageURL: "https://opencode.ai/workspace/wrk_secret123/activity/overview" },
    go: {
      rolling: { percent: 8.4, limited: false, resetsAt: 1_900_000_000_000 },
      weekly: { percent: 30, limited: false, resetsAt: 1_900_500_000_000 },
      monthly: { percent: 100, limited: true, resetsAt: 1_901_000_000_000 },
    },
    budgets: [{ id: "bud_1", limit: 50, spent: 12 }],
  },
};

/** A fake `opencode` that records its argv and prints `answer` after `sleep` seconds. */
function fakeOpenCode(answer: unknown, options: { sleep?: number; exit?: number } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-opencode-usage-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const bin = join(root, "opencode");
  const out = join(root, "answer.json");
  const calls = join(root, "calls");
  writeFileSync(out, typeof answer === "string" ? answer : JSON.stringify(answer));
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\n${options.sleep ? `sleep ${options.sleep}\n` : ""}cat "${out}"\nexit ${options.exit ?? 0}\n`);
  chmodSync(bin, 0o755);
  return { bin, home, calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []) };
}

/** The host's run (`usageRun`) as the Inbox makes it, against the fake: never killed before the limit it is given. */
const runOf = (fake: { bin: string; home: string }) => (hardLimitMs: number) => runUntilExit([fake.bin, ...OPENCODE_USAGE_ARGS], { PATH: "/usr/bin:/bin" }, hardLimitMs, { cwd: fake.home });

describe("OpenCode's usage, read from OpenCode", () => {
  test("Go's three windows used, refused or not, with their resets; nothing of the workspace or its budgets", async () => {
    const fake = fakeOpenCode(SIGNED_IN);
    const reader = createInboxOpenCodeUsage({ run: runOf(fake), now: () => 1_800_000_000_000 });
    const usage = await reader.read();
    expect(usage).toEqual({
      state: "signed_in",
      go: true,
      read_at: new Date(1_800_000_000_000).toISOString(),
      limits: [
        { window: "5h", used_percent: 8, limited: false, resets_at: new Date(1_900_000_000_000).toISOString() },
        { window: "week", used_percent: 30, limited: false, resets_at: new Date(1_900_500_000_000).toISOString() },
        { window: "month", used_percent: 100, limited: true, resets_at: new Date(1_901_000_000_000).toISOString() },
      ],
    });
    const text = JSON.stringify(usage);
    for (const secret of ["wrk_secret123", "Secret Org", "opencode.ai", "bud_1"]) expect(text).not.toContain(secret);
    // A private server: never the background service the person may run.
    expect(fake.calls()).toEqual(["api --standalone GET /api/experimental/usage/limits"]);
  });

  test("no Console login is signed out; a login without Go is signed in with no windows; no OpenCode is missing", async () => {
    expect(openCodeUsageOf(JSON.stringify({ location: {}, data: null }), new Date(0))).toEqual({ state: "signed_out" });
    expect(openCodeUsageOf(JSON.stringify({ location: {}, data: { workspace: { id: "w" }, budgets: [] } }), new Date(0))).toEqual({ state: "signed_in", go: false, limits: [], read_at: new Date(0).toISOString() });
    expect(openCodeUsageOf("not json", new Date(0))).toEqual({ state: "unknown" });
    expect(openCodeUsageOf(JSON.stringify({ error: "x" }), new Date(0))).toEqual({ state: "unknown" });
    // A Go answer this build can't read is unknown, never "no Go plan".
    expect(openCodeUsageOf(JSON.stringify({ location: {}, data: { workspace: { id: "w" }, go: { rolling: { percent: "x" } }, budgets: [] } }), new Date(0))).toEqual({ state: "unknown" });
    const missing = createInboxOpenCodeUsage({ run: async () => null });
    expect(await missing.read()).toEqual({ state: "missing" });
  });

  test("OpenCode failing reads as unknown, never as signed out", async () => {
    const fake = fakeOpenCode({ location: {}, data: null }, { exit: 1 });
    const reader = createInboxOpenCodeUsage({ run: runOf(fake) });
    expect(await reader.read()).toEqual({ state: "unknown" });
  });

  test("a slow run is never killed: the person stops waiting, the run finishes, and the next ask gets its answer", async () => {
    const fake = fakeOpenCode(SIGNED_IN, { sleep: 1 });
    const reader = createInboxOpenCodeUsage({ run: runOf(fake), waitMs: 100 });
    expect(await reader.read()).toEqual({ state: "unknown" });
    await Bun.sleep(1_500);
    expect((await reader.read()).state).toBe("signed_in");
    expect(fake.calls()).toHaveLength(1);
  });

  test("one run per 30 s: asks inside that time get the kept answer, a later one runs again", async () => {
    const fake = fakeOpenCode(SIGNED_IN);
    const clock = { now: 1_000_000 };
    const reader = createInboxOpenCodeUsage({ run: runOf(fake), now: () => clock.now });
    await Promise.all([reader.read(), reader.read()]);
    clock.now += 29_000;
    await reader.read();
    expect(fake.calls()).toHaveLength(1);
    clock.now += 2_000;
    // `last` keeps it past that time, and runs nothing.
    expect(reader.last()).toEqual({ at: 1_000_000, read: expect.objectContaining({ state: "signed_in" }) });
    expect(fake.calls()).toHaveLength(1);
    await reader.read();
    expect(fake.calls()).toHaveLength(2);
  });

  test("a failed read later keeps the last good answer in `last`, and counts as a read", async () => {
    const answers = [JSON.stringify(SIGNED_IN), "not json"];
    const clock = { now: 1_000_000 };
    const reader = createInboxOpenCodeUsage({ run: async () => ({ stdout: answers.shift()!, stderr: "", exitCode: 0, timedOut: false }), now: () => clock.now });
    await reader.read();
    clock.now += 60_000;
    expect(await reader.read()).toEqual({ state: "unknown" });
    expect(reader.last()).toMatchObject({ at: 1_000_000, read: { state: "signed_in" } });
    expect(reader.readAt()).toBe(1_060_000);
  });
});
