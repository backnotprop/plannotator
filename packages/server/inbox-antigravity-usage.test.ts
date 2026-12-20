/**
 * Antigravity's usage read (inbox-antigravity-usage.ts) against a fake `agy` (tests/helpers/fake-agy-usage.ts), never
 * the real one. What regresses if one fails: a figure that is not room shown as room, Antigravity asked in a way that
 * could spend a model turn, or a run that may be renewing its sign-in killed.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGY_SIGNED_OUT, agyUsage, fakeAgyCalls, fakeAgyRuns, writeFakeAgy } from "../../tests/helpers/fake-agy-usage";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { antigravityUsageOf, createInboxAntigravityUsage, parsePeerAntigravityUsage } from "./inbox-antigravity-usage";
import { createAntigravityLaunchHost } from "./inbox-launch-antigravity";
import type { LaunchHostContext } from "./inbox-launch-host";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const RESET = "2099-12-16T00:00:00.000Z";
const GROUPS = [
  { name: "Gemini models", buckets: [{ name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.8, reset_time: "2099-12-16T00:00:00Z" }, { name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }] },
  { name: "Claude and GPT models", buckets: [{ name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0, reset_time: "2099-12-16T00:00:00Z" }] },
];

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function setup(answer: Parameters<typeof writeFakeAgy>[1] | null, waitMs?: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-agy-usage-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  if (answer) writeFakeAgy(bin, answer);
  const environment = async () => createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } });
  const host = createAntigravityLaunchHost({ platform: process.platform, homeDir: home, dataDir: root, environment } as unknown as LaunchHostContext);
  const clock = { now: 1_000_000 };
  const reader = createInboxAntigravityUsage({ run: (hardLimitMs) => host.usageRun(hardLimitMs), now: () => clock.now, waitMs });
  return { home, bin, reader, clock };
}

describe.skipIf(process.platform === "win32")("agy usage, as the Inbox runs it", () => {
  test("each group's used percent and reset; only its version and `usage` are asked, in the home folder, with no update; once per 30 s", async () => {
    const t = setup({ stdout: agyUsage(GROUPS) });
    const read = await t.reader.read();
    expect(read).toEqual({
      state: "read",
      groups: [
        { name: "Gemini models", limits: [{ window: "week", name: "Weekly Limit Remaining", used_percent: 20, left: null, resets_at: RESET }, { window: "5h", name: "Five Hour Limit Remaining", used_percent: 0, left: null, resets_at: null }] },
        { name: "Claude and GPT models", limits: [{ window: "week", name: "Weekly Limit Remaining", used_percent: 100, left: null, resets_at: RESET }] },
      ],
    });
    t.clock.now += 29_000;
    expect(await t.reader.read()).toEqual(read);
    expect(fakeAgyRuns(t.bin)).toEqual([["--version", "true", t.home], ["usage --json", "true", t.home]]);
  });

  test("an agy from before the command is never asked for usage; none, signed out and a failure are told apart", async () => {
    const old = setup({ version: "1.5.21", stdout: agyUsage(GROUPS) });
    expect(await old.reader.read()).toEqual({ state: "old" });
    const noVersion = setup({ version: "dev build", stdout: agyUsage(GROUPS) });
    expect(await noVersion.reader.read()).toEqual({ state: "unknown" });
    for (const t of [old, noVersion]) expect(fakeAgyCalls(t.bin)).toEqual(["--version"]);
    expect(await setup(null).reader.read()).toEqual({ state: "missing" });
    expect(await setup({ stderr: AGY_SIGNED_OUT, exit: 1 }).reader.read()).toEqual({ state: "signed_out" });
    expect(await setup({ stderr: "Error: network", exit: 1 }).reader.read()).toEqual({ state: "unknown" });
  });

  test("a slow run is waited for only so long and left to finish; its answer is the next read's, and a failure later keeps the last figures", async () => {
    const t = setup({ stdout: agyUsage(GROUPS), delay: 0.5 }, 100);
    expect(await t.reader.read()).toEqual({ state: "unknown" });
    await Bun.sleep(900);
    expect((await t.reader.read()).state).toBe("read");
    expect(fakeAgyCalls(t.bin)).toEqual(["--version", "usage --json"]);
    writeFakeAgy(t.bin, { stderr: "Error: network", exit: 1 });
    t.clock.now += 31_000;
    await t.reader.read();
    await Bun.sleep(300);
    expect(t.reader.last()?.read.state).toBe("read");
  });
});

describe("what agy prints", () => {
  const limits = (bucket: object) => {
    const read = antigravityUsageOf(agyUsage([{ name: "Gemini models", buckets: [bucket] }]));
    return read.state === "read" ? (read.groups[0]?.limits ?? []) : read.state;
  };
  test("no figure is ever made up: a count stays a count, and an unmetered or unreported limit is left out", () => {
    expect(limits({ window: "weekly", remaining_amount: "12" })).toMatchObject([{ used_percent: null, left: 12 }]);
    expect(limits({ window: "weekly", remaining_fraction: 1, disabled: true })).toEqual([]);
    expect(limits({ window: "weekly" })).toEqual([]);
    expect(limits({ window: "monthly", name: "Credits", remaining_fraction: 0.5 })).toMatchObject([{ window: "other", name: "Credits", used_percent: 50 }]);
    // A plan with informational groups only (shared Google Workspace plans).
    expect(antigravityUsageOf(agyUsage([{ name: "Gemini models", buckets: [] }]))).toEqual({ state: "read", groups: [] });
  });

  test("an unused group, as a real answer gives it: exactly 1 left and no reset time is 0% used with no reset; agy's own words stay out", () => {
    const bucket = (id: string, name: string, window: string, remaining_fraction: number, over: object = {}) => ({ id, name, window, remaining_fraction, ...over });
    const answer = {
      conversation_id: "kept out",
      status: "SUCCESS",
      response: "kept out",
      num_turns: 0,
      usage: { total_tokens: 0 },
      command: {
        name: "usage",
        data: {
          description: "kept out",
          groups: [
            { name: "Gemini Models", description: "kept out", buckets: [bucket("gemini-weekly", "Weekly Limit Remaining", "weekly", 0.7249, { description: "kept out", reset_time: "2099-12-16T00:00:00Z" }), bucket("gemini-5h", "Five Hour Limit Remaining", "5h", 0.5, { reset_time: "2099-12-10T05:00:00Z" })] },
            { name: "Claude and GPT models", description: "kept out", buckets: [bucket("3p-weekly", "Weekly Limit Remaining", "weekly", 1), bucket("3p-5h", "Five Hour Limit Remaining", "5h", 1)] },
          ],
        },
      },
    };
    const read = antigravityUsageOf(`${JSON.stringify(answer, null, 2)}\n`);
    expect(read.state === "read" && read.groups.map((group) => [group.name, ...group.limits.map((limit) => [limit.window, limit.used_percent, limit.resets_at])])).toEqual([
      ["Gemini Models", ["week", 28, RESET], ["5h", 50, "2099-12-10T05:00:00.000Z"]],
      ["Claude and GPT models", ["week", 0, null], ["5h", 0, null]],
    ]);
    expect(JSON.stringify(read)).not.toContain("kept out");
  });

  test("a warning before the answer is skipped; another shape is no answer", () => {
    expect(antigravityUsageOf(`warning: {slow}\n${agyUsage(GROUPS)}\n`).state).toBe("read");
    expect(antigravityUsageOf('{"status":"SUCCESS","response":"Hello"}')).toEqual({ state: "unknown" });
    expect(antigravityUsageOf("")).toEqual({ state: "unknown" });
  });
});

test("a linked machine's answer is picked by name, and a shape this build can't read needs an update", () => {
  const limit = { window: "5h", name: "Five", used_percent: 40, left: null, resets_at: RESET };
  expect(parsePeerAntigravityUsage({ state: "read", email: "kept out", groups: [{ name: "Gemini models", token: "kept out", limits: [{ ...limit, x: "kept out" }] }] })).toEqual({ state: "read", groups: [{ name: "Gemini models", limits: [limit] }] });
  expect(parsePeerAntigravityUsage({ state: "old" })).toEqual({ state: "old" });
  for (const answer of [null, { state: "newer" }, { state: "read", groups: [{ name: "G", limits: [{ ...limit, window: "year" }] }] }]) expect(parsePeerAntigravityUsage(answer)).toEqual({ state: "needs_update" });
});
