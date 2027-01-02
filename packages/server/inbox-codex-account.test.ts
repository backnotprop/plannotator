/**
 * Codex's account line (inbox-codex-account.ts) against a fake `codex` app-server (tests/helpers/fake-codex-launch.ts),
 * never the real one: the plan and the limits used from Codex's own answers, an API key without limits, a signed-out
 * Codex as signed out, its address but no id passed on, a limits read that fails leaving the plan, one run per 30 s.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "../../tests/helpers/inbox-world";
import { installFakeCodexLaunch, type FakeCodexLaunchState } from "../../tests/helpers/fake-codex-launch";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { codexAccountOf, codexLimitsOf, codexPlanName, createInboxCodexAccount } from "./inbox-codex-account";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function setup(state: FakeCodexLaunchState, withCodex = true, ready?: () => Promise<{ ok: true } | { ok: false; code?: string }>, limitsMs?: number, resetWaitMs?: number) {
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
  const open = () => createInboxCodexAccount({
    environment: () => createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } }),
    dataDir: data,
    extraClis: [],
    ...(ready ? { ready } : {}),
    ...(limitsMs ? { limitsMs } : {}),
    ...(resetWaitMs ? { resetWaitMs } : {}),
    resetReadGapMs: 10,
    now: () => clock.now,
  });
  const reader = open();
  cleanup.push(() => reader.stop());
  return { fake, reader, clock, open };
}

describe("Codex's account, read from Codex", () => {
  test("a ChatGPT login: its address, the plan from the limits read, and the 5h and weekly limits used", async () => {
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
      email: "someone@example.com",
    });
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
    expect(await reader.read()).toEqual({ state: "signed_in", kind: "chatgpt", plan: "ChatGPT Plus", limits: null, email: "someone@example.com" });
    await reader.read();
    expect(fake.starts()).toHaveLength(1);
    clock.now += 30_001;
    // `last` keeps what was read and when, past the 30 s too, and starts no Codex.
    expect(reader.last()).toEqual({ at: 1_000_000, read: { state: "signed_in", kind: "chatgpt", plan: "ChatGPT Plus", limits: null, email: "someone@example.com" } });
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

  test("launch's check comes first: a Codex too old is never run, and one only not connected to the Inbox is read", async () => {
    const off = setup({ login: "chatgpt" }, true, async () => ({ ok: false, code: "too_old" }));
    expect(await off.reader.read()).toEqual({ state: "unknown" });
    expect(off.fake.starts()).toHaveLength(0);
    // No Inbox MCP entry: the Usage page still shows this computer's figures, a linked computer's too.
    const unconnected = setup({ login: "chatgpt", plan: "pro" }, true, async () => ({ ok: false, code: "tool_off" }));
    expect(await unconnected.reader.read()).toMatchObject({ state: "signed_in", plan: "ChatGPT Pro", limits: [{ used_percent: 21 }, { used_percent: 40 }] });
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

describe("a banked limit reset, used by the person's press", () => {
  const JAN = Date.parse("2099-01-04T10:00:00Z") / 1000;
  const consumes = (fake: ReturnType<typeof setup>["fake"]) => fake.rpc("account/rateLimitResetCredit/consume").map((call) => call.params);

  test("a read says how many are left and the first use-by date, and never uses one; a press uses that one and reads the limits again", async () => {
    const { reader, fake } = setup({ login: "chatgpt", resets: [null, JAN + 86_400, JAN] });
    const read = await reader.read();
    expect(read).toMatchObject({ resets: { available: 3, use_by: "2099-01-04T10:00:00.000Z" } });
    expect(JSON.stringify(read)).not.toContain("credit-");
    expect(JSON.stringify(read)).not.toContain("kept out");
    expect(consumes(fake)).toEqual([]);
    const used = await reader.useReset(3);
    expect(used).toMatchObject({ outcome: "reset", account: { limits: [{ used_percent: 0 }, { used_percent: 0 }], resets: { available: 2 } } });
    expect(consumes(fake)).toEqual([{ idempotencyKey: expect.any(String), creditId: "credit-3" }]);
    // The next read in its 30 s is what the reset left, not the figures before it.
    expect(await reader.read()).toEqual(used.account!);
  });

  test("a double press, and a second window's press on the old count, use one", async () => {
    const { reader, fake } = setup({ login: "chatgpt", resets: [JAN, JAN], consumeMs: 200 });
    const [first, second] = await Promise.all([reader.useReset(2), reader.useReset(2)]);
    expect([first.outcome, second.outcome]).toEqual(["reset", "reset"]);
    expect((await reader.useReset(2)).outcome).toBe("changed");
    expect(consumes(fake)).toHaveLength(1);
  });

  test("a lost answer: the next press, also after a restart of the Inbox, asks for the same one and uses no second", async () => {
    const { reader, fake, open } = setup({ login: "chatgpt", resets: [JAN, JAN], consume: "lost" });
    expect(await reader.useReset(2)).toEqual({ outcome: "not_sure", account: null });
    fake.set({ login: "chatgpt", resets: [JAN, JAN] });
    const again = open();
    cleanup.push(() => again.stop());
    expect(await again.useReset(1)).toMatchObject({ outcome: "already_used", account: { resets: { available: 1 } } });
    expect(consumes(fake)).toHaveLength(1);
  });

  test("a press that never reached Codex's service is tried again with the same key, and uses one", async () => {
    const { reader, fake } = setup({ login: "chatgpt", resets: [JAN, JAN], consume: "fail" });
    expect((await reader.useReset(2)).outcome).toBe("not_sure");
    fake.set({ login: "chatgpt", resets: [JAN, JAN] });
    expect((await reader.useReset(2)).outcome).toBe("reset");
    const [one, two] = consumes(fake);
    expect(two).toEqual(one!);
  });

  test("a slow Codex: the person hears it is not sure, and the next press joins the same one", async () => {
    const { reader, fake } = setup({ login: "chatgpt", resets: [JAN, JAN], consumeMs: 1_500 }, true, undefined, undefined, 1_000);
    expect((await reader.useReset(2)).outcome).toBe("not_sure");
    let last = await reader.useReset(2);
    for (let i = 0; i < 5 && last.outcome === "not_sure"; i++) last = await reader.useReset(2);
    expect(last.outcome).toBe("reset");
    expect(consumes(fake)).toHaveLength(1);
  }, 20_000);

  test("nothing is asked for when one would be wasted, none is left, or the count moved", async () => {
    const limits = (primary: number, secondary: number) => ({ limitId: "codex", primary: { usedPercent: primary, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: secondary, windowDurationMins: 10080, resetsAt: 1900500000 } });
    const low = setup({ login: "chatgpt", resets: [JAN], rateLimits: limits(3, 9) });
    expect(await low.reader.useReset(1)).toMatchObject({ outcome: "nothing_to_reset", account: { resets: { available: 1 } } });
    const none = setup({ login: "chatgpt", resets: [], rateLimits: limits(100, 40) });
    expect((await none.reader.useReset(1)).outcome).toBe("none_left");
    const moved = setup({ login: "chatgpt", resets: [JAN], rateLimits: limits(100, 40) });
    expect(await moved.reader.useReset(2)).toMatchObject({ outcome: "changed", account: { resets: { available: 1 } } });
    for (const { fake } of [low, none, moved]) expect(consumes(fake)).toEqual([]);
  });

  test("Codex's own refusals, and a Codex too old to know the request: none used, and the next press is a new one", async () => {
    for (const [consume, outcome] of [["nothingToReset", "nothing_to_reset"], ["noCredit", "changed"], ["old", "old"]] as const) {
      const { reader, fake } = setup({ login: "chatgpt", resets: [JAN], consume });
      expect((await reader.useReset(1)).outcome).toBe(outcome);
      fake.set({ login: "chatgpt", resets: [JAN] });
      expect((await reader.useReset(1)).outcome).toBe("reset");
      const [one, two] = consumes(fake);
      expect(two!.idempotencyKey).not.toBe(one!.idempotencyKey);
    }
  });
});
