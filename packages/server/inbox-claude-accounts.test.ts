import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { accountName, createClaudeAccounts } from "./inbox-claude-accounts";
import { claudeAccountDir, readClaudeAccountFolders } from "./inbox-claude-usage";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const LINK = "https://claude.ai/oauth/authorize?code=true&client_id=stand-in";

/**
 * A fake `claude`, alone on the PATH. `auth login` logs its folder and whether a login variable reached it, prints the
 * link, then does what `login-mode` says: `ok <uuid>` saves that account in its folder; `code <uuid>` waits for a typed
 * line and saves it only if it is `the-code`; `hang` waits to be stopped; anything else fails. `auth logout` logs its
 * folder and exits with `logout-exit` (default 0).
 */
function setup(env: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-acct-add-")));
  roots.push(root);
  const bin = join(root, "bin");
  const home = join(root, "home");
  const dataDir = join(root, "data");
  for (const dir of [bin, home, dataDir]) mkdirSync(dir);
  const script = `#!/bin/sh
BIN='${bin}'
printf "%s %s|%s|%s\\n" "$1" "$2" "\${CLAUDE_CONFIG_DIR:-main}" "\${CLAUDE_CODE_OAUTH_TOKEN:+oauth}\${ANTHROPIC_API_KEY:+key}" >> "$BIN/calls.log"
save() { printf '{"oauthAccount":{"accountUuid":"%s"}}' "$1" > "$CLAUDE_CONFIG_DIR/.claude.json"; }
if [ "$1 $2" = "auth logout" ]; then
  [ -f "$BIN/logout-exit" ] && exit "$(/bin/cat "$BIN/logout-exit")"
  /bin/rm -f "$CLAUDE_CONFIG_DIR/.claude.json"; exit 0
fi
if [ "$1 $2" = "auth login" ]; then
  echo "Opening browser to sign in…"
  echo "If the browser didn't open, visit:"
  echo "${LINK}"
  set -- $(/bin/cat "$BIN/login-mode")
  case "$1" in
    ok) save "$2"; exit 0 ;;
    code) printf "Paste code here if prompted > "; read typed; [ "$typed" = "the-code" ] && { save "$2"; exit 0; }; exit 1 ;;
    hang) while :; do /bin/sleep 0.05; done ;;
    *) exit 1 ;;
  esac
fi
exit 2
`;
  writeFileSync(join(bin, "claude"), script);
  chmodSync(join(bin, "claude"), 0o755);
  const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: bin, ...env } });
  const calls = () => (existsSync(join(bin, "calls.log")) ? readFileSync(join(bin, "calls.log"), "utf8").trim().split("\n") : []);
  const mode = (text: string) => writeFileSync(join(bin, "login-mode"), text);
  const folders = () => (existsSync(join(dataDir, "accounts", "claude")) ? readdirSync(join(dataDir, "accounts", "claude")) : []);
  return { root, bin, home, dataDir, environment, calls, mode, folders };
}

const settled = async (accounts: ReturnType<typeof createClaudeAccounts>, id: string) => {
  for (let i = 0; i < 100 && accounts.status(id)?.state === "signing_in"; i++) await Bun.sleep(20);
  return accounts.status(id);
};

describe("Add", () => {
  test("signs in in a new folder of its own, with no login variable, and lists it; Main's file is untouched", async () => {
    const t = setup({ CLAUDE_CODE_OAUTH_TOKEN: "stand-in", ANTHROPIC_API_KEY: "stand-in" });
    const mainFile = join(t.home, ".claude.json");
    writeFileSync(mainFile, '{"oauthAccount":{"accountUuid":"main-account"}}');
    const before = readFileSync(mainFile);
    t.mode("ok work-account");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    const started = await accounts.add("Work");
    expect(started.id).toMatch(/^work-[0-9a-f]{8}$/);
    expect(started.state === "signing_in" ? started.url : LINK).toBe(LINK);
    expect(await settled(accounts, started.id)).toEqual({ state: "done" });
    expect(readClaudeAccountFolders(t.dataDir)).toEqual([{ id: started.id, name: "Work" }]);
    expect(t.calls()).toEqual([`auth login|${claudeAccountDir(t.dataDir, started.id)}|`]);
    expect(readFileSync(mainFile).equals(before)).toBe(true);
  });

  test("a code the sign-in page shows is typed where Claude Code asks for it", async () => {
    const t = setup();
    t.mode("code work-account");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    const { id } = await accounts.add("Work");
    expect(accounts.code(id, "two words")).toBe(false);
    expect(accounts.code(id, "  the-code  ")).toBe(true);
    expect(await settled(accounts, id)).toEqual({ state: "done" });
  });

  test("the same account again is not added, and its new folder goes without signing out", async () => {
    const t = setup();
    writeFileSync(join(t.home, ".claude.json"), '{"oauthAccount":{"accountUuid":"main-account"}}');
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    t.mode("ok work-account");
    const work = await accounts.add("Work");
    await settled(accounts, work.id);
    t.mode("ok main-account");
    const again = await accounts.add("Main again");
    expect(await settled(accounts, again.id)).toEqual({ state: "duplicate", sameAs: 1 });
    t.mode("ok work-account");
    const workAgain = await accounts.add("Work again");
    expect(await settled(accounts, workAgain.id)).toEqual({ state: "duplicate", sameAs: 2 });
    expect(readClaudeAccountFolders(t.dataDir).map((f) => f.name)).toEqual(["Work"]);
    expect(t.folders()).toEqual([work.id]);
    expect(t.calls().some((call) => call.startsWith("auth logout"))).toBe(false);
  });

  test("a failed sign-in, a cancelled one and one left past its limit leave no folder and no entry", async () => {
    const t = setup();
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir, signInLimitMs: 300 });
    t.mode("fail");
    const failed = await accounts.add("Failed");
    expect(await settled(accounts, failed.id)).toEqual({ state: "failed" });
    t.mode("hang");
    const cancelled = await accounts.add("Cancelled");
    expect(await accounts.remove(cancelled.id)).toEqual({ state: "removed" });
    const left = await accounts.add("Left");
    expect(await settled(accounts, left.id)).toEqual({ state: "failed" });
    for (let i = 0; i < 50 && t.folders().length > 0; i++) await Bun.sleep(20);
    expect(t.folders()).toEqual([]);
    expect(accounts.status(cancelled.id)).toBeNull();
    expect(readClaudeAccountFolders(t.dataDir)).toEqual([]);
  });

  test("names: one line, at most 80 characters", () => {
    expect(accountName("  Work  ")).toBe("Work");
    expect(accountName("")).toBeNull();
    expect(accountName("a\nb")).toBeNull();
    expect(accountName("x".repeat(81))).toBeNull();
  });
});

describe("Remove", () => {
  test("signs that folder out, then deletes it and its entry; a failed sign-out keeps both", async () => {
    const t = setup({ ANTHROPIC_API_KEY: "stand-in" });
    t.mode("ok work-account");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    const { id } = await accounts.add("Work");
    await settled(accounts, id);
    writeFileSync(join(t.bin, "logout-exit"), "1");
    expect(await accounts.remove(id)).toEqual({ state: "failed" });
    expect(readClaudeAccountFolders(t.dataDir)).toHaveLength(1);
    expect(t.folders()).toEqual([id]);
    rmSync(join(t.bin, "logout-exit"));
    expect(await accounts.remove(id)).toEqual({ state: "removed" });
    expect(readClaudeAccountFolders(t.dataDir)).toEqual([]);
    expect(t.folders()).toEqual([]);
    expect(t.calls().filter((call) => call.startsWith("auth logout"))).toEqual([`auth logout|${claudeAccountDir(t.dataDir, id)}|`, `auth logout|${claudeAccountDir(t.dataDir, id)}|`]);
    expect(await accounts.remove(id)).toEqual({ state: "not_found" });
  });
});

describe("the routes", () => {
  const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  const savedExperimental = process.env.PLANNOTATOR_EXPERIMENTAL;
  const stops: (() => void)[] = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
    if (savedExperimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
    else process.env.PLANNOTATOR_EXPERIMENTAL = savedExperimental;
  });

  test("absent while the switch is off; on, Add then Remove, and the read lists the account with its id in between", async () => {
    const { startInboxServer } = await import("./inbox");
    const t = setup();
    t.mode("ok work-account");
    process.env.PLANNOTATOR_DATA_DIR = t.dataDir;
    delete process.env.PLANNOTATOR_EXPERIMENTAL;
    const server = await startInboxServer({ dataDir: t.dataDir, binaryPath: null, version: "dev", agentEnvironment: t.environment, accounts: { cacheMs: 0 } });
    stops.push(() => server.stop());
    const base = `http://127.0.0.1:${server.port}/api/inbox/accounts`;
    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/claude", { name: "Work" })).status).toBe(404);
    expect(t.calls()).toEqual([]);
    writeFileSync(join(t.dataDir, "config.json"), JSON.stringify({ experimental: { accounts: true } }));
    expect((await post("/claude", { name: "" })).status).toBe(422);
    const added = (await (await post("/claude", { name: "Work" })).json()) as { id: string };
    let state = "";
    for (let i = 0; i < 100 && state !== "done"; i++) {
      state = ((await (await fetch(`${base}/claude/${added.id}`)).json()) as { state: string }).state;
      if (state !== "done") await Bun.sleep(20);
    }
    expect(state).toBe("done");
    // The read has no usage answer from this fake; it only needs to list the row with its id.
    const read = (await (await fetch(`${base}?fresh=1`)).json()) as { accounts: { alias: string; id?: string }[] };
    expect(read.accounts.map((a) => [a.alias, a.id ?? null])).toEqual([
      ["Main", null],
      ["Work", added.id],
    ]);
    const removed = await fetch(`${base}/claude/${added.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(await removed.json()).toEqual({ state: "removed" });
    expect(readClaudeAccountFolders(t.dataDir)).toEqual([]);
  });
});
