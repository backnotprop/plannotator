import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { CLAUDE_USAGE_ARGS, CLAUDE_USAGE_INPUT, claudeAccountDir, createClaudeUsage, parseClaudeUsage, readClaudeAccountFolders } from "./inbox-claude-usage";

const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const line = (id: string, response: unknown) => JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: id, response } });
const signedIn = (five: number, week: number, extra: Record<string, unknown> = {}) =>
  [
    line("init", { commands: [{ name: "x".repeat(200_000) }], account: { tokenSource: "claude.ai", email: "someone@example.test", organizationName: "Org" } }),
    line("usage", {
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: five, resets_at: soon(2) }, seven_day: { utilization: week, resets_at: soon(48) }, seven_day_opus: null, seven_day_sonnet: null, ...extra },
    }),
  ].join("\n");
// What Claude Code 2.1.346 answered in an empty folder, and with only ANTHROPIC_API_KEY set (boat, 2026-12-14).
const noLogin = [line("init", { account: { tokenSource: "none", apiProvider: "firstParty" } }), line("usage", { subscription_type: null, rate_limits_available: false, rate_limits: null })].join("\n");
const apiKey = [line("init", { account: { tokenSource: "none", apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" } }), line("usage", { subscription_type: null, rate_limits_available: false, rate_limits: null })].join("\n");

describe("parseClaudeUsage", () => {
  test("a signed-in folder: its windows and plan, and nothing else of what Claude Code says", () => {
    const read = parseClaudeUsage(signedIn(42, 7, { seven_day_opus: { utilization: 12, resets_at: soon(30) } }));
    expect(read.usageStatus).toBe("ok");
    expect(read.plan).toBe("max");
    expect(read.usage?.fiveHour?.pct).toBe(42);
    expect(read.usage?.sevenDay?.pct).toBe(7);
    expect(read.usage?.scoped).toEqual([expect.objectContaining({ name: "Opus", pct: 12 })]);
    expect(JSON.stringify(read)).not.toContain("example.test");
    expect(JSON.stringify(read)).not.toContain("Org");
  });

  test("no login and an API key are told apart by initialize's account", () => {
    expect(parseClaudeUsage(noLogin).usageStatus).toBe("no_credentials");
    expect(parseClaudeUsage(apiKey).usageStatus).toBe("api_key");
  });

  test("a window whose reset has passed shows no figure; no answer at all is a failed read", () => {
    const passed = parseClaudeUsage(signedIn(99, 5).replace(/"five_hour":\{"utilization":99,"resets_at":"[^"]+"\}/, `"five_hour":{"utilization":99,"resets_at":"${new Date(Date.now() - 60_000).toISOString()}"}`));
    expect(passed.usage?.fiveHour).toBeNull();
    expect(passed.usage?.sevenDay?.pct).toBe(5);
    expect(parseClaudeUsage("not json\n")).toMatchObject({ usageStatus: null, usageError: "no_answer", usage: null });
  });
});

describe("readClaudeAccountFolders", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  test("only ids that stay inside the accounts folder, each once", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "pn-acct-list-"));
    dirs.push(dataDir);
    mkdirSync(join(dataDir, "inbox"));
    writeFileSync(
      join(dataDir, "inbox", "accounts.json"),
      JSON.stringify({ claude: [{ id: "work", name: "Work" }, { id: "../../.claude", name: "Escape" }, { id: "work", name: "Twice" }, { id: "Home", name: "Upper" }, { id: "side", name: "" }, { id: "play", name: "Play" }] }),
    );
    expect(readClaudeAccountFolders(dataDir)).toEqual([
      { id: "work", name: "Work" },
      { id: "play", name: "Play" },
    ]);
  });
});

describe("createClaudeUsage", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  /**
   * A fake `claude`, alone on the PATH: it keeps its input, logs its arguments and CLAUDE_CONFIG_DIR, then prints
   * `answer` from its folder (Main: the bin folder; an account: that folder), after `delay` seconds if one is there.
   */
  function setup() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-acct-usage-")));
    dirs.push(root);
    const bin = join(root, "bin");
    const dataDir = join(root, "data");
    const home = join(root, "home");
    mkdirSync(bin);
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    mkdirSync(home);
    const script = [
      "#!/bin/sh",
      `BIN='${bin}'`,
      'HERE="${CLAUDE_CONFIG_DIR:-$BIN}"',
      'N=$$',
      '/bin/cat > "$BIN/stdin-$N"',
      'printf "%s|%s|%s\\n" "${CLAUDE_CONFIG_DIR:-main}" "$PWD" "$*" >> "$BIN/calls.log"',
      'if [ -f "$HERE/delay" ]; then /bin/sleep "$(/bin/cat "$HERE/delay")"; fi',
      '/bin/cat "$HERE/answer"',
    ].join("\n");
    writeFileSync(join(bin, "claude"), script + "\n");
    chmodSync(join(bin, "claude"), 0o755);
    const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: bin } });
    const calls = () => (existsSync(join(bin, "calls.log")) ? readFileSync(join(bin, "calls.log"), "utf8").trim().split("\n") : []);
    const account = (id: string, name: string, answer: string) => {
      const dir = claudeAccountDir(dataDir, id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "answer"), answer);
      const file = join(dataDir, "inbox", "accounts.json");
      const list = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { claude: [] };
      list.claude.push({ id, name });
      writeFileSync(file, JSON.stringify(list));
      return dir;
    };
    return { bin, dataDir, home, environment, calls, account };
  }

  test("`keepMs`: only a folder not read in that time runs; a failed run later leaves the last good figures in `last`", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "answer"), signedIn(30, 60));
    const usage = createClaudeUsage({ on: () => true, environment: t.environment, dataDir: t.dataDir, cacheMs: 0 });
    await usage.read();
    t.account("work", "Work", signedIn(80, 10));
    expect(usage.readAt()).toBeNull();
    await usage.read({ keepMs: 60_000 });
    expect(t.calls()).toHaveLength(2);
    expect(t.calls()[1]).toContain(claudeAccountDir(t.dataDir, "work"));
    writeFileSync(join(t.bin, "answer"), "");
    const failed = await usage.read();
    expect(failed.state === "accounts" && failed.accounts[0]!.usage).toBeNull();
    const last = usage.last()!.read;
    expect(last.state === "accounts" && last.accounts.map((a) => a.usage?.fiveHour?.pct)).toEqual([30, 80]);
  });

  test("Main runs with the environment as it is, each added account with only its own folder, and both read in one answer", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "answer"), signedIn(30, 60));
    const work = t.account("work", "Work", signedIn(80, 10));
    t.account("spare", "Spare", noLogin);
    const read = await createClaudeUsage({ on: () => true, environment: t.environment, dataDir: t.dataDir }).read();
    expect(read.state).toBe("accounts");
    if (read.state !== "accounts") return;
    expect(read.accounts.map((a) => [a.alias, a.active, a.usageStatus, a.usage?.fiveHour?.pct ?? null, a.plan, a.email])).toEqual([
      ["Main", true, "ok", 30, "max", null],
      ["Work", false, "ok", 80, "max", null],
      ["Spare", false, "no_credentials", null, null, null],
    ]);
    const calls = t.calls().sort();
    expect(calls).toHaveLength(3);
    const byDir = new Map(calls.map((call) => [call.split("|")[0], call]));
    expect(byDir.has("main")).toBe(true);
    expect(byDir.get(work)).toBeDefined();
    // The exact arguments, run from home: no prompt, no settings or MCP servers of the folder's, no transcript.
    expect(byDir.get("main")!.split("|").slice(1)).toEqual([t.home, CLAUDE_USAGE_ARGS.join(" ")]);
    for (const file of readdirSync(t.bin).filter((name) => name.startsWith("stdin-"))) expect(readFileSync(join(t.bin, file), "utf8")).toBe(CLAUDE_USAGE_INPUT);
  });

  test("the same login has the same stand-in on two machines, another organization or a key has not, and no id or address is answered", async () => {
    const saved = (account: string, organization: string) => JSON.stringify({ oauthAccount: { accountUuid: account, organizationUuid: organization, emailAddress: "someone@example.test" } });
    const rows = async (t: ReturnType<typeof setup>, env: Record<string, string> = {}) => {
      const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: t.home, env: { ...t.environment.env, ...env } });
      const read = await createClaudeUsage({ on: () => true, environment, dataDir: t.dataDir }).read();
      expect(JSON.stringify(read)).not.toMatch(/acct-|org-|example/);
      return read.state === "accounts" ? read.accounts.map((a) => a.login) : [];
    };
    const here = setup();
    writeFileSync(join(here.bin, "answer"), signedIn(1, 1));
    writeFileSync(join(here.home, ".claude.json"), saved("acct-1", "org-1"));
    writeFileSync(join(here.account("other", "Other org", signedIn(2, 2)), ".claude.json"), saved("acct-1", "org-2"));
    writeFileSync(join(here.account("out", "Signed out", noLogin), ".claude.json"), saved("acct-1", "org-1"));
    const there = setup();
    writeFileSync(join(there.bin, "answer"), signedIn(1, 1));
    writeFileSync(join(there.account("work", "Work", signedIn(3, 3)), ".claude.json"), saved("acct-1", "org-1"));

    const [main, other, out] = await rows(here);
    const [unnamed, work] = await rows(there);
    expect(main).toMatch(/^[0-9a-f]{16}$/);
    expect(work).toBe(main);
    expect(other).toMatch(/^[0-9a-f]{16}$/);
    expect(other).not.toBe(main);
    expect([out, unnamed]).toEqual([undefined, undefined]);
    // A token in the environment is what Main runs on, whoever its file names.
    expect((await rows(here, { CLAUDE_CODE_OAUTH_TOKEN: "stand-in" }))[0]).toBeUndefined();
  });

  test("an added account named main is read from its own folder, not served Main's reading", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "answer"), signedIn(11, 11));
    t.account("main", "Main too", signedIn(77, 77));
    const read = await createClaudeUsage({ on: () => true, environment: t.environment, dataDir: t.dataDir }).read();
    expect(read.state === "accounts" && read.accounts.map((a) => [a.alias, a.usage?.fiveHour?.pct])).toEqual([
      ["Main", 11],
      ["Main too", 77],
    ]);
    expect(t.calls()).toHaveLength(2);
  });

  test("an added account runs without the login variables that would outrank its folder; Main keeps them", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "answer"), signedIn(1, 1));
    t.account("work", "Work", signedIn(2, 2));
    // The fake logs which of the variables it was given, per folder.
    const script = readFileSync(join(t.bin, "claude"), "utf8").replace("/bin/cat \"$HERE/answer\"", 'printf "%s:%s%s%s\\n" "${CLAUDE_CONFIG_DIR:-main}" "${CLAUDE_CODE_OAUTH_TOKEN:+oauth}" "${ANTHROPIC_API_KEY:+key}" "${ANTHROPIC_AUTH_TOKEN:+auth}" >> "$BIN/vars.log"\n/bin/cat "$HERE/answer"');
    writeFileSync(join(t.bin, "claude"), script);
    const env = { ...t.environment.env, CLAUDE_CODE_OAUTH_TOKEN: "stand-in", ANTHROPIC_API_KEY: "stand-in", ANTHROPIC_AUTH_TOKEN: "stand-in" };
    const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: t.home, env });
    await createClaudeUsage({ on: () => true, environment, dataDir: t.dataDir }).read();
    const vars = readFileSync(join(t.bin, "vars.log"), "utf8").trim().split("\n").sort();
    expect(vars).toEqual([`${claudeAccountDir(t.dataDir, "work")}:`, "main:oauthkeyauth"].sort());
  });

  test("one run per account at a time, and its answer serves the next read; Refresh reads again once that time has passed", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "answer"), signedIn(10, 10));
    writeFileSync(join(t.bin, "delay"), "0.2");
    const usage = createClaudeUsage({ on: () => true, environment: t.environment, dataDir: t.dataDir, cacheMs: 1_500 });
    await Promise.all([usage.read(), usage.read(), usage.read({ fresh: true })]);
    expect(t.calls()).toHaveLength(1);
    await usage.read({ fresh: true });
    expect(t.calls()).toHaveLength(1);
    await Bun.sleep(1_600);
    await usage.read({ fresh: true });
    expect(t.calls()).toHaveLength(2);
  });

  test("a slow run is waited for only so long, never killed: its answer is the next read's", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "answer"), signedIn(55, 5));
    writeFileSync(join(t.bin, "delay"), "0.6");
    const usage = createClaudeUsage({ on: () => true, environment: t.environment, dataDir: t.dataDir, timeoutMs: 100, hardLimitMs: 10_000 });
    const first = await usage.read();
    expect(first.state === "accounts" && first.accounts[0]).toMatchObject({ usageStatus: null, usageError: "timeout", usageAgeSeconds: null });
    await Bun.sleep(800);
    const second = await usage.read();
    expect(second.state === "accounts" && second.accounts[0]?.usage?.fiveHour?.pct).toBe(55);
    expect(t.calls()).toHaveLength(1);
  });

  test("a home folder that is not there (a sandbox's agent home) still reads: the run starts in the Inbox's own folder", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "answer"), signedIn(30, 10));
    rmSync(t.environment.homeDir, { recursive: true });
    const read = await createClaudeUsage({ on: () => true, environment: t.environment, dataDir: t.dataDir, cacheMs: 0 }).read();
    expect(read.state === "accounts" ? read.accounts[0]!.usage?.fiveHour?.pct : null).toBe(30);
  });

  test("off: no way in looks for Claude Code, runs it, or opens a file, with accounts there and a reading kept from before", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "answer"), signedIn(30, 60));
    t.account("work", "Work", signedIn(80, 10));
    let on = true;
    const touched: string[] = [];
    const environment = new Proxy(t.environment, { get: (target, key, self) => (on || touched.push(String(key)), Reflect.get(target, key, self)) });
    const usage = createClaudeUsage({ on: () => on, environment, dataDir: t.dataDir, cacheMs: 0 });
    await usage.read();
    const before = t.calls().length;
    on = false;
    for (const options of [{}, { fresh: true }, { keepMs: 0 }]) expect(await usage.read(options)).toEqual({ state: "off" });
    expect(usage.last()).toBeNull();
    // Nothing is due, so a coordinator's `usage` asks for no read.
    expect(Date.now() - usage.readAt()!).toBeLessThan(1_000);
    expect(touched).toEqual([]);
    expect(t.calls()).toHaveLength(before);
  });

  test("no claude on the PATH is not installed, and runs nothing", async () => {
    const t = setup();
    rmSync(join(t.bin, "claude"));
    expect(await createClaudeUsage({ on: () => true, environment: t.environment, dataDir: t.dataDir }).read()).toEqual({ state: "not_installed", tool: "claude" });
  });
});

describe("GET /api/inbox/accounts", () => {
  const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  const savedExperimental = process.env.PLANNOTATOR_EXPERIMENTAL;
  const savedSandbox = process.env.PLANNOTATOR_TEST_SANDBOX;
  const stops: (() => void)[] = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
    if (savedExperimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
    else process.env.PLANNOTATOR_EXPERIMENTAL = savedExperimental;
    if (savedSandbox === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = savedSandbox;
  });

  test("off until experimental.accounts is on, then Claude Code's own read, and off again at once", async () => {
    const { startInboxServer } = await import("./inbox");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-acct-route-")));
    const bin = join(root, "bin");
    const home = join(root, "home");
    const dataDir = join(root, "data");
    for (const dir of [bin, home, dataDir]) mkdirSync(dir);
    stops.push(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(bin, "claude"), `#!/bin/sh\n/bin/cat > /dev/null\nprintf x >> '${bin}/runs'\n/bin/cat '${bin}/answer'\n`);
    chmodSync(join(bin, "claude"), 0o755);
    writeFileSync(join(bin, "answer"), signedIn(64, 20));
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    delete process.env.PLANNOTATOR_EXPERIMENTAL;
    const server = await startInboxServer({
      dataDir,
      binaryPath: null,
      version: "dev",
      agentEnvironment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: bin } }),
      accounts: { cacheMs: 0 },
    });
    stops.unshift(() => server.stop());
    const read = async () => (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/accounts?fresh=1`)).json()) as { state: string; accounts?: { alias: string; usage: { fiveHour: { pct: number } | null } | null }[] };
    expect(await read()).toEqual({ state: "off" });
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ experimental: { accounts: true } }));
    expect((await read()).accounts?.map((a) => [a.alias, a.usage?.fiveHour?.pct])).toEqual([["Main", 64]]);
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ experimental: { accounts: false } }));
    expect(await read()).toEqual({ state: "off" });
    expect(readFileSync(join(bin, "runs"), "utf8")).toBe("x");
  });

  test("a coordinator's `usage` reads once when nothing was read, then shows that and the page's reads without another", async () => {
    const { startInboxServer } = await import("./inbox");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-acct-coordinator-")));
    const [bin, home, dataDir, folder] = ["bin", "home", "data", "ledger"].map((name) => join(root, name)) as [string, string, string, string];
    for (const dir of [bin, home, dataDir, folder]) mkdirSync(dir);
    stops.push(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(bin, "claude"), `#!/bin/sh\n/bin/cat > /dev/null\nprintf x >> '${bin}/runs'\n/bin/cat '${bin}/answer'\n`);
    chmodSync(join(bin, "claude"), 0o755);
    writeFileSync(join(bin, "answer"), signedIn(90, 20));
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator,accounts";
    // Never the Codex in this computer's apps.
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    const server = await startInboxServer({
      dataDir,
      binaryPath: null,
      version: "dev",
      agentEnvironment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: bin } }),
      accounts: { cacheMs: 0 },
    });
    stops.unshift(() => server.stop());
    const base = `http://127.0.0.1:${server.port}`;
    const chat = server.store.startPersonThread({
      project_id: server.store.ensureProject({ name: "ledger", root: folder }).id,
      body: "Keep the release moving.",
      to: { host: "claude-code", session: "launch:lch_usage" },
      idempotency_key: "coordinator-usage-1",
      launch: { id: "lch_usage", agent: "claude-code", session_ref: null, folder, scratch: false, started_at: new Date().toISOString() },
    }).message;
    const made = await fetch(`${base}/api/inbox/coordinators`, {
      method: "POST",
      headers: { Origin: base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" },
      body: JSON.stringify({ thread_id: chat.thread_id, serverSession: server.serverSession }),
    });
    expect(made.status).toBe(200);
    const session = server.store.threadOwner(chat.thread_id)!.session;
    const usage = async () => {
      const res = await fetch(`${base}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ verb: "usage", by: { host: "claude-code", session } }) });
      expect(res.status).toBe(200);
      return (await res.json()) as { text: string; json: { accounts: { agent: string; account: string; five_hour: { used_percent: number } | null }[]; not_read: string[] } };
    };
    // A run that `usage` started would write its mark a moment after the answer: wait for it before counting.
    const runs = async () => {
      await Bun.sleep(500);
      return existsSync(join(bin, "runs")) ? readFileSync(join(bin, "runs"), "utf8").length : 0;
    };
    const first = await usage();
    expect(first.json).toMatchObject({ accounts: [{ agent: "claude-code", account: "Main", five_hour: { used_percent: 90 } }], computer: { agents: { working: expect.any(Number) } } });
    expect(first.text).toStartWith("This computer · memory ");
    expect(first.text).toContain("Claude Code · Main (max) · 5 hours 90% used");
    expect(await runs()).toBe(1);
    expect(first.text).not.toContain("linked");
    writeFileSync(join(dataDir, "inbox", "cloud-accounts.json"), JSON.stringify({ conductor: { last4: "1234", store: "file", account: null } }));
    // The switch `cloud-agents` (inbox-cloud-agents-switch.test.ts): off, not a word of it.
    process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator,-cloud-agents,accounts";
    expect((await usage()).text).not.toContain("linked");
    process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator,accounts";
    const linked = (await usage()).text;
    expect(linked).toContain("\nConductor: linked;");
    expect(linked).not.toContain("boat");
    writeFileSync(join(bin, "answer"), signedIn(95, 21));
    await fetch(`${base}/api/inbox/accounts?fresh=1`);
    expect(await runs()).toBe(2);
    expect((await usage()).json.accounts).toMatchObject([{ five_hour: { used_percent: 95 } }]);
    expect(await runs()).toBe(2);
  });
});
