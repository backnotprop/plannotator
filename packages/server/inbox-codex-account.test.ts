/**
 * Codex's account line (inbox-codex-account.ts) against a fake `codex` app-server (tests/helpers/fake-codex-launch.ts),
 * never the real one: the plan and the limits used from Codex's own answers, an API key without limits, a signed-out
 * Codex as signed out, no email or id passed on, a limits read that fails leaving the plan, one run per 30 s.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "../../tests/helpers/inbox-world";
import { installFakeCodexLaunch, type FakeCodexLaunchState } from "../../tests/helpers/fake-codex-launch";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { codexAccountOf, codexLimitsOf, codexPlanName, createInboxCodexAccount } from "./inbox-codex-account";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function setup(state: FakeCodexLaunchState, withCodex = true, ready?: () => Promise<{ ok: true } | { ok: false; code?: string }>, limitsMs?: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-codex-account-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const data = join(root, "data");
  mkdirSync(home, { recursive: true });
  mkdirSync(data, { recursive: true });
  const fake = installFakeCodexLaunch(join(root, "fake"), state);
  const bin = withCodex ? fake.bin : join(root, "empty");
  mkdirSync(bin, { recursive: true });
  const clock = { now: 1_000_000 };
  const reader = createInboxCodexAccount({
    environment: () => createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } }),
    dataDir: data,
    extraClis: [],
    ...(ready ? { ready } : {}),
    ...(limitsMs ? { limitsMs } : {}),
    now: () => clock.now,
  });
  cleanup.push(() => reader.stop());
  return { fake, reader, clock };
}

describe("Codex's account, read from Codex", () => {
  test("a ChatGPT login: the plan from the limits read, and the 5h and weekly limits used; no email", async () => {
    const { reader, fake } = setup({ login: "chatgpt", plan: "pro" });
    const account = await reader.read();
    expect(account).toEqual({
      state: "signed_in",
      kind: "chatgpt",
      plan: "ChatGPT Pro",
      limits: [
        { used_percent: 21, window_mins: 300, resets_at: new Date(1900000000 * 1000).toISOString() },
        { used_percent: 40, window_mins: 10080, resets_at: new Date(1900500000 * 1000).toISOString() },
      ],
    });
    expect(JSON.stringify(account)).not.toContain("example.com");
    expect(fake.rpc().map((call) => call.method)).toEqual(["initialize", "initialized", "account/read", "account/rateLimits/read"]);
    // Never signs in or out.
    expect(fake.rpc().some((call) => call.method.startsWith("account/login") || call.method === "account/logout")).toBe(false);
  });

  test("an API key has no limits; signed out is signed out; no codex is missing", async () => {
    expect(await setup({ login: "apikey" }).reader.read()).toEqual({ state: "signed_in", kind: "api_key", plan: null, limits: null });
    expect(await setup({ login: "none" }).reader.read()).toEqual({ state: "signed_out" });
    expect(await setup({}, false).reader.read()).toEqual({ state: "missing" });
  });

  test("a limits read that fails keeps the plan; one run serves 30 s", async () => {
    const { reader, fake, clock } = setup({ login: "chatgpt", plan: "plus", rateLimits: "fail" });
    expect(await reader.read()).toEqual({ state: "signed_in", kind: "chatgpt", plan: "ChatGPT Plus", limits: null });
    await reader.read();
    expect(fake.starts()).toHaveLength(1);
    clock.now += 30_001;
    // `last` keeps what was read and when, past the 30 s too, and starts no Codex.
    expect(reader.last()).toEqual({ at: 1_000_000, read: { state: "signed_in", kind: "chatgpt", plan: "ChatGPT Plus", limits: null } });
    expect(fake.starts()).toHaveLength(1);
    await reader.read();
    expect(fake.starts()).toHaveLength(2);
  });

  test("a failed read later keeps the last good figures in `last`, and counts as a read", async () => {
    let up = true;
    const { reader, clock } = setup({ login: "chatgpt", plan: "pro" }, true, async () => (up ? { ok: true } : { ok: false, code: "offline" }));
    await reader.read();
    up = false;
    clock.now += 60_000;
    expect(await reader.read()).toEqual({ state: "unknown" });
    expect(reader.last()).toMatchObject({ at: 1_000_000, read: { plan: "ChatGPT Pro", limits: [{ used_percent: 21 }, { used_percent: 40 }] } });
    expect(reader.readAt()).toBe(1_060_000);
  });

  test("a slow limits read is left to finish, since Codex may be renewing its login; no second Codex starts meanwhile", async () => {
    const { reader, fake, clock } = setup({ login: "chatgpt", plan: "pro", rateLimitsMs: 600 }, true, undefined, 50);
    expect(await reader.read()).toMatchObject({ plan: "ChatGPT Pro", limits: null });
    const pid = fake.starts()[0]!.pid;
    expect(fake.alive(pid)).toBe(true);
    clock.now += 60_000;
    await reader.read();
    expect(fake.starts()).toHaveLength(1);
    await waitFor("the first Codex to end", () => !fake.alive(pid));
    expect(reader.last()).toMatchObject({ read: { limits: [{ used_percent: 21 }, { used_percent: 40 }] } });
  });

  test("Codex runs only where New message could start it: launch's check first", async () => {
    // No Inbox MCP entry (or too old, or not found): no row, and Codex never ran.
    const off = setup({ login: "chatgpt" }, true, async () => ({ ok: false, code: "tool_off" }));
    expect(await off.reader.read()).toEqual({ state: "unknown" });
    expect(off.fake.starts()).toHaveLength(0);
    // Launch's check says signed out: that is the answer, without running Codex.
    const out = setup({ login: "chatgpt" }, true, async () => ({ ok: false, code: "signed_out" }));
    expect(await out.reader.read()).toEqual({ state: "signed_out" });
    expect(out.fake.starts()).toHaveLength(0);
    const ok = setup({ login: "apikey" }, true, async () => ({ ok: true }));
    expect(await ok.reader.read()).toEqual({ state: "signed_in", kind: "api_key", plan: null, limits: null });
  });

  test("the parsers take named fields only", () => {
    expect(codexPlanName("team")).toBe("ChatGPT Business");
    expect(codexPlanName("someday_new")).toBe("ChatGPT");
    expect(codexAccountOf({ account: null, requiresOpenaiAuth: false })).toEqual({ state: "signed_in", kind: "other", plan: null, limits: null });
    // The `codex` limit first; a window with no finite percent is left out, never read as 0.
    expect(codexLimitsOf({ rateLimits: { primary: { usedPercent: 99 } }, rateLimitsByLimitId: { codex: { primary: { usedPercent: 12.4, windowDurationMins: 300 }, secondary: { usedPercent: "x" }, planType: "go" } } })).toEqual({
      limits: [{ used_percent: 12, window_mins: 300, resets_at: null }],
      plan: "go",
    });
  });
});
