import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { accountName, createClaudeAccounts } from "./inbox-claude-accounts";
import { claudeAccountDir, readClaudeAccountFolders } from "./inbox-claude-usage";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const LINK = "https://claude.ai/oauth/authorize?code=true&client_id=stand-in";
const HANDS_BACK = "https://claude.ai/oauth/authorize?client_id=stand-in&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback";

/**
 * A fake `claude`, alone on the PATH. `auth login` logs its folder and whether a login variable reached it, prints the
 * link, then does what `login-mode` says: `ok <uuid>` saves that account in its folder; `code <uuid>` waits for a typed
 * line and saves it only if it is `the-code`; `slow-code <uuid>` takes any code and saves after a pause; `code-hang` takes a code, then hangs;
 * `saved-exit-1 <uuid>` saves, then exits 1; `hang` waits to
 * be stopped; anything else fails. The link comes in two writes, as a pipe may split it. `auth logout` logs its
 * folder and exits with `logout-exit` (default 0). Before printing, it hands `$BROWSER` the link in `opens` (by
 * default one that hands back to localhost, as Claude Code's does) and logs what `BROWSER` was.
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
  echo "\${BROWSER:-none}" > "$BIN/browser"
  opens='${HANDS_BACK}'; [ -f "$BIN/opens" ] && opens=$(/bin/cat "$BIN/opens")
  [ -f "$BIN/no-link" ] && { while :; do /bin/sleep 0.05; done; }
  [ -n "$BROWSER" ] && "$BROWSER" "$opens"
  echo "Opening browser to sign in…"
  echo "If the browser didn't open, visit:"
  printf "%s" "${LINK.slice(0, 30)}"; /bin/sleep 0.1; echo "${LINK.slice(30)}"
  set -- $(/bin/cat "$BIN/login-mode")
  case "$1" in
    ok) save "$2"; exit 0 ;;
    code) printf "Paste code here if prompted > "; read typed; [ "$typed" = "the-code" ] && { save "$2"; exit 0; }; exit 1 ;;
    hang) while :; do /bin/sleep 0.05; done ;;
    slow-code) read typed; /bin/sleep 1; save "$2"; exit 0 ;;
    code-hang) read typed; while :; do /bin/sleep 0.05; done ;;
    saved-exit-1) save "$2"; exit 1 ;;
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
  for (let i = 0; i < 200 && accounts.status(id)?.state === "signing_in"; i++) await Bun.sleep(20);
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

  test.skipIf(process.platform === "win32")("this computer's window gets the link that hands back by itself, with no code box; no browser opens, and the stand-in goes", async () => {
    const t = setup();
    t.mode("hang");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    const started = await accounts.add("Work", { here: true });
    expect(started).toMatchObject({ state: "signing_in", url: HANDS_BACK, code: false });
    const browser = readFileSync(join(t.bin, "browser"), "utf8").trim();
    expect(browser).toStartWith(tmpdir().replace(/\/$/, ""));
    expect(await accounts.remove(started.id)).toEqual({ state: "removed" });
    for (let i = 0; i < 100 && existsSync(browser); i++) await Bun.sleep(20);
    expect(existsSync(browser)).toBe(false);
  });

  test("anywhere else, or when the opened link would not hand back here, it is the printed link and its code", async () => {
    const t = setup();
    t.mode("hang");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    const away = await accounts.add("Phone");
    expect(away).toMatchObject({ state: "signing_in", url: LINK, code: true });
    if (process.platform === "win32") return;
    // A link whose redirect is not this computer can't hand back here: after a short wait, the printed one.
    writeFileSync(join(t.bin, "opens"), "https://claude.ai/oauth/authorize?redirect_uri=https%3A%2F%2Fplatform.claude.com%2Fcallback");
    const elsewhere = await accounts.add("Work", { here: true });
    expect(elsewhere).toMatchObject({ state: "signing_in", url: LINK, code: true });
    await Promise.all([accounts.remove(away.id), accounts.remove(elsewhere.id)]);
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
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir, signInLimitMs: 600 });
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

  test("cancelled after a code went in, it is not stopped mid-save, nor by its limit: once it ends, what it saved is signed out and the folder goes", async () => {
    const t = setup();
    t.mode("slow-code work-account");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir, signInLimitMs: 600 });
    const { id } = await accounts.add("Work");
    expect(accounts.code(id, "any-code")).toBe(true);
    expect(await accounts.remove(id)).toEqual({ state: "removed" });
    for (let i = 0; i < 200 && accounts.status(id) !== null; i++) await Bun.sleep(20);
    expect(accounts.status(id)).toBeNull();
    expect(t.calls()).toEqual([`auth login|${claudeAccountDir(t.dataDir, id)}|`, `auth logout|${claudeAccountDir(t.dataDir, id)}|`]);
    expect(t.folders()).toEqual([]);
    expect(readClaudeAccountFolders(t.dataDir)).toEqual([]);
  });

  test("a sign-in stuck after its code is stopped at the hard limit; one that saved a login but exited 1 still counts", async () => {
    const t = setup();
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir, signInLimitMs: 1500, hardLimitMs: 3000 });
    t.mode("code-hang");
    const started = Date.now();
    const stuck = await accounts.add("Stuck");
    expect(accounts.code(stuck.id, "any-code")).toBe(true);
    // Past the sign-in limit it goes on: a code went in.
    await Bun.sleep(Math.max(0, started + 1800 - Date.now()));
    expect(accounts.status(stuck.id)?.state).toBe("signing_in");
    expect(await settled(accounts, stuck.id)).toEqual({ state: "failed" });
    expect(t.folders()).toEqual([]);
    t.mode("saved-exit-1 work-account");
    const saved = await accounts.add("Work");
    expect(await settled(accounts, saved.id)).toEqual({ state: "done" });
    expect(t.folders()).toEqual([saved.id]);
  });

  test("cancelled after its code, a login whose sign-out fails is kept on the list, never deleted signed in", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "logout-exit"), "1");
    t.mode("slow-code work-account");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    const { id } = await accounts.add("Work");
    accounts.code(id, "any-code");
    await accounts.remove(id);
    for (let i = 0; i < 200 && accounts.status(id) !== null; i++) await Bun.sleep(20);
    expect(readClaudeAccountFolders(t.dataDir)).toEqual([{ id, name: "Work" }]);
    expect(t.folders()).toEqual([id]);
  });

  test("a list it cannot read is never overwritten: the sign-in fails, is signed out, and leaves no folder", async () => {
    const t = setup();
    mkdirSync(join(t.dataDir, "inbox"));
    writeFileSync(join(t.dataDir, "inbox", "accounts.json"), "{ not json");
    t.mode("ok work-account");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    const { id } = await accounts.add("Work");
    expect(await settled(accounts, id)).toEqual({ state: "failed" });
    expect(readFileSync(join(t.dataDir, "inbox", "accounts.json"), "utf8")).toBe("{ not json");
    expect(t.calls().at(-1)).toBe(`auth logout|${claudeAccountDir(t.dataDir, id)}|`);
    expect(t.folders()).toEqual([]);
  });

  test("names: one line, at most 80 characters", () => {
    expect(accountName("  Work  ")).toBe("Work");
    expect(accountName("")).toBeNull();
    expect(accountName("a\nb")).toBeNull();
    expect(accountName("x".repeat(81))).toBeNull();
  });
});

describe("a sign-in left behind", () => {
  test("no link at all: the sign-in stops at once and its folder goes", async () => {
    const t = setup();
    t.mode("hang");
    writeFileSync(join(t.bin, "no-link"), "");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir, linkWaitMs: 300 });
    const started = await accounts.add("Work", { here: true });
    expect(started.state).toBe("failed");
    expect(t.folders()).toEqual([]);
  });

  test("cancelled after it showed a link, a sign-in is signed out before its folder goes: a login may be arriving with no code", async () => {
    const t = setup();
    t.mode("hang");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    const started = await accounts.add("Work", { here: true });
    expect(started).toMatchObject({ code: false });
    const dir = claudeAccountDir(t.dataDir, started.id);
    await accounts.remove(started.id);
    for (let i = 0; i < 100 && existsSync(dir); i++) await Bun.sleep(20);
    expect(existsSync(dir)).toBe(false);
    expect(t.calls()).toContain(`auth logout|${dir}|`);
  });

  test("an earlier Inbox's folders no one lists go once past any sign-in's time; Main, listed, recent, linked ones stay", async () => {
    const t = setup();
    const mainFile = join(t.home, ".claude.json");
    writeFileSync(mainFile, '{"oauthAccount":{"accountUuid":"main-account"}}');
    const before = readFileSync(mainFile);
    const root = join(t.dataDir, "accounts", "claude");
    const folder = (id: string, account: string | null, old = true) => {
      const dir = join(root, id);
      mkdirSync(dir, { recursive: true });
      if (account) writeFileSync(join(dir, ".claude.json"), `{"oauthAccount":{"accountUuid":"${account}"}}`);
      if (old) utimesSync(dir, new Date(0), new Date(0));
    };
    mkdirSync(join(t.dataDir, "inbox"), { recursive: true });
    writeFileSync(join(t.dataDir, "inbox", "accounts.json"), JSON.stringify({ claude: [{ id: "kept-1", name: "Kept" }] }));
    folder("kept-1", "kept-account");
    folder("empty-1", null);
    folder("main-again-1", "main-account");
    folder("listed-again-1", "kept-account");
    folder("new-login-1", "stray-account");
    folder("recent-1", "recent-account", false);
    symlinkSync(t.home, join(root, "link-1"));
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir, signInLimitMs: 1000, hardLimitMs: 60_000 });
    await accounts.sweep();
    expect(t.folders().sort()).toEqual(["kept-1", "link-1", "recent-1"]);
    // A repeat of an account kept is never signed out; anything else is, an empty one too (it may hold a login it doesn't name).
    expect(t.calls().sort()).toEqual([`auth logout|${join(root, "empty-1")}|`, `auth logout|${join(root, "new-login-1")}|`]);
    expect(readFileSync(mainFile).equals(before)).toBe(true);
  });

  test("a new login that will not sign out stays for the next sweep; an unreadable list sweeps nothing", async () => {
    const t = setup();
    writeFileSync(join(t.bin, "logout-exit"), "1");
    const root = join(t.dataDir, "accounts", "claude");
    for (const id of ["stray-1", "empty-1"]) {
      mkdirSync(join(root, id), { recursive: true });
      if (id === "stray-1") writeFileSync(join(root, id, ".claude.json"), '{"oauthAccount":{"accountUuid":"stray"}}');
      utimesSync(join(root, id), new Date(0), new Date(0));
    }
    mkdirSync(join(t.dataDir, "inbox"), { recursive: true });
    writeFileSync(join(t.dataDir, "inbox", "accounts.json"), "{ not json");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir, signInLimitMs: 1000, hardLimitMs: 60_000 });
    await accounts.sweep();
    expect(t.folders().sort()).toEqual(["empty-1", "stray-1"]);
    rmSync(join(t.dataDir, "inbox", "accounts.json"));
    await accounts.sweep();
    expect(t.folders()).toEqual(["stray-1"]);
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

  test("with no claude to sign it out, the account is kept; the other tools' lists are kept as they are", async () => {
    const t = setup();
    t.mode("ok work-account");
    const accounts = createClaudeAccounts({ environment: t.environment, dataDir: t.dataDir });
    const { id } = await accounts.add("Work");
    await settled(accounts, id);
    const list = JSON.parse(readFileSync(join(t.dataDir, "inbox", "accounts.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(t.dataDir, "inbox", "accounts.json"), JSON.stringify({ ...list, codex: [{ id: "kept" }] }));
    const noClaude = createAgentEnvironmentFor({ platform: process.platform, homeDir: t.home, env: { HOME: t.home, PATH: t.home } });
    expect(await createClaudeAccounts({ environment: noClaude, dataDir: t.dataDir }).remove(id)).toEqual({ state: "failed" });
    expect(t.folders()).toEqual([id]);
    expect(await accounts.remove(id)).toEqual({ state: "removed" });
    expect(JSON.parse(readFileSync(join(t.dataDir, "inbox", "accounts.json"), "utf8"))).toEqual({ claude: [], codex: [{ id: "kept" }] });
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
    const crossSite = await fetch(base + "/claude", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://elsewhere.example" }, body: JSON.stringify({ name: "Work" }) });
    expect(crossSite.status).toBe(403);
    expect((await post("/claude", { name: "Work", serverSession: "an-earlier-inbox" })).status).toBe(409);
    expect(t.calls()).toEqual([]);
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
