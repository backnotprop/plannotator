import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { claudeAccountDir, createClaudeUsage } from "./inbox-claude-usage";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const line = (id: string, response: unknown) => JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: id, response } });
const signedIn = (five: number, week: number) =>
  [
    line("init", { account: { tokenSource: "claude.ai" } }),
    line("usage", { subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: { utilization: five, resets_at: soon(2) }, seven_day: { utilization: week, resets_at: soon(48) } } }),
  ].join("\n");

/**
 * A Linux home where Claude Code's native installer put `claude` in `~/.local/bin`, and an Inbox whose PATH does not
 * have that folder (started by a service or another app). Main and one added account, made up.
 */
function linuxHome() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pn-claude-cli-")));
  dirs.push(root);
  const home = join(root, "home", "ada");
  const bin = join(home, ".local", "bin");
  const dataDir = join(root, "data");
  const shortPath = join(root, "usr-bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(shortPath);
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  const script = [
    "#!/bin/sh",
    `BIN='${bin}'`,
    'HERE="${CLAUDE_CONFIG_DIR:-$BIN}"',
    '/bin/cat > /dev/null',
    'printf "%s|%s\\n" "${CLAUDE_CONFIG_DIR:-main}" "$PATH" >> "$BIN/calls.log"',
    '/bin/cat "$HERE/answer"',
  ].join("\n");
  writeFileSync(join(bin, "claude"), `${script}\n`);
  chmodSync(join(bin, "claude"), 0o755);
  writeFileSync(join(bin, "answer"), signedIn(97, 60));
  const added = claudeAccountDir(dataDir, "second");
  mkdirSync(added, { recursive: true });
  writeFileSync(join(added, "answer"), signedIn(12, 30));
  writeFileSync(join(dataDir, "inbox", "accounts.json"), JSON.stringify({ claude: [{ id: "second", name: "Second" }] }));
  const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: shortPath } });
  return { bin, dataDir, shortPath, environment, calls: () => readFileSync(join(bin, "calls.log"), "utf8").trim().split("\n") };
}

test.skipIf(process.platform === "win32")("a `claude` in ~/.local/bin that the Inbox's PATH lacks is read, for Main and an added account, as a launch finds it", async () => {
  const t = linuxHome();
  const usage = createClaudeUsage({ environment: t.environment, dataDir: t.dataDir, cacheMs: 0, alsoIn: () => [join(t.environment.homeDir, ".local", "bin"), join(t.environment.homeDir, ".claude", "local")] });
  const read = await usage.read();
  expect(read.state).toBe("accounts");
  const accounts = read.state === "accounts" ? read.accounts : [];
  expect(accounts.map((account) => [account.alias, account.usage?.fiveHour?.pct])).toEqual([
    ["Main", 97],
    ["Second", 12],
  ]);
  // It runs with its own folder first on PATH (an npm install's `claude` runs the `node` beside it), the Inbox's after.
  for (const call of t.calls()) expect(call.split("|")[1]).toBe(`${t.bin}:${t.shortPath}`);
});

test.skipIf(process.platform === "win32")("without those folders the read stays on the PATH: not installed, nothing run", async () => {
  const t = linuxHome();
  expect(await createClaudeUsage({ environment: t.environment, dataDir: t.dataDir, cacheMs: 0 }).read()).toEqual({ state: "not_installed", tool: "claude" });
});
