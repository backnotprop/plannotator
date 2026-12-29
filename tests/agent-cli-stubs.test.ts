/**
 * The e2e agent CLI stubs (tests/e2e/agent-cli-stubs.ts) cover every agent
 * CLI a Plannotator server can look up or spawn, and every e2e spec that
 * builds its own PATH gives its Inbox the test sandbox. A registry that gains
 * a CLI, or a new spec with a PATH of its own, fails here until it is covered.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { AGENT_SPECS, type AgentEnvironment } from "../packages/server/inbox-agents";
import { MARKER_ENGINES } from "../packages/server/marker-review";
import { AGENT_CLIS, agentCliCalls, WINDOW_READS, writeAgentCliStubs } from "./e2e/agent-cli-stubs";
import { OPENCODE_USAGE_ARGS } from "../packages/server/inbox-opencode-usage";
import { CLAUDE_USAGE_ARGS } from "../packages/server/inbox-claude-usage";
import { codexAskAiConfigArgs } from "../packages/ai/providers/ask-ai-env";
import { stubbedAgentClis } from "./helpers/agent-cli-guard";
import { GH_TRIPWIRE_BIN } from "./setup/gh-tripwire";

const repoRoot = resolve(import.meta.dir, "..");
/** A Codex config whose Inbox entry is a `url`. */
const INBOX_ENTRY = '[mcp_servers.plannotator-inbox]\nurl = "http://127.0.0.1:1/mcp"\n';
const stubbed = new Set<string>(AGENT_CLIS);
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Tools the servers look up that are not agents: never stubbed (git, openssl and the rest must keep working). */
const NOT_AGENTS = new Set(["node", "npm", "glimpseui", "dns-sd", "avahi-publish", "openssl", "git", "gh", "curl", "lsof", "rg", "pwsh", "pwsh.exe", "powershell.exe", "tailscale", "sh", "bash", "osascript", "secret-tool", "wl-copy", "xclip", "xsel", "ffmpeg", "xz"]);

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "vendor") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, found);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) found.push(path);
  }
  return found;
}

describe("the agent CLI stubs cover", () => {
  test("the Inbox's agents (AGENT_SPECS): every name they look up or remove with", async () => {
    const looked = new Set<string>();
    const home = mkdtempSync(join(tmpdir(), "agent-cli-stubs-home-"));
    tempDirs.push(home);
    const e: AgentEnvironment = {
      platform: "darwin",
      homeDir: home,
      env: { HOME: home, PATH: "" },
      which: (command) => {
        looked.add(command);
        return null;
      },
      run: () => {
        throw new Error("nothing runs here");
      },
    };
    for (const spec of AGENT_SPECS) {
      spec.detect(e);
      await spec.way(e, false);
      if (spec.remove) looked.add(spec.remove.bin);
    }
    expect(looked.size).toBeGreaterThan(5);
    expect([...looked].filter((name) => !stubbed.has(name))).toEqual([]);
  });

  test("the review engines (MARKER_ENGINES), their other names included", () => {
    const names = Object.values(MARKER_ENGINES).flatMap((engine) => [engine.binary, ...(engine.altBinaries ?? [])]);
    expect(names).toContain("copilot");
    expect(names.filter((name) => !stubbed.has(name))).toEqual([]);
  });

  test("uninstall's plugin removals", () => {
    const source = readFileSync(join(repoRoot, "packages/server/uninstall.ts"), "utf8");
    const names = [...source.matchAll(/\bcommand:\s*"([\w.-]+)"/g)].map((m) => m[1]!);
    expect(names).toContain("droid");
    expect(names.filter((name) => !stubbed.has(name))).toEqual([]);
  });

  test("every name a server looks up on PATH by a literal (Bun.which, onPath), or it is a known non-agent tool", () => {
    const roots = ["packages/server", "packages/ai", "packages/shared", "apps/hook/server", "apps/pi-extension/server"].map((dir) => join(repoRoot, dir));
    const missing: string[] = [];
    let seen = 0;
    for (const file of roots.flatMap((dir) => sourceFiles(dir))) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/\b(?:which|onPath)\(\s*["'`]([\w.-]+)["'`]/g)) {
        seen++;
        const name = match[1]!;
        if (!stubbed.has(name) && !NOT_AGENTS.has(name)) missing.push(`${relative(repoRoot, file)}: ${name}`);
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });
});

describe("the e2e guard lets through", () => {
  // A changed read would no longer match, and every spec whose Inbox has the runner's PATH would fail the run.
  test("only the window's usage reads, exactly as the server makes them", () => {
    expect([...WINDOW_READS].sort()).toEqual([["claude", ...CLAUDE_USAGE_ARGS].join(" "), ...["opencode2", "opencode"].map((bin) => [bin, ...OPENCODE_USAGE_ARGS].join(" ")), "agy --version", ...[[], [INBOX_ENTRY]].map((texts) => ["codex", ...codexAskAiConfigArgs(texts), "app-server"].join(" "))].sort());
  });
});

describe("a stub", () => {
  test.skipIf(process.platform === "win32")("records its call and answers no version, so nothing takes it for a usable CLI", () => {
    const dir = writeAgentCliStubs(join(mkdtempSync(join(tmpdir(), "agent-cli-stubs-")), "bin"));
    tempDirs.push(resolve(dir, ".."));
    const run = spawnSync(join(dir, "codex"), ["--version"], { encoding: "utf8" });
    expect(run.status).toBe(127);
    expect(run.stdout).toBe("");
    expect(agentCliCalls(dir)).toEqual(["codex --version"]);
  });
});

describe("a bun test's child PATH (tests/helpers/agent-cli-guard.ts)", () => {
  const agents = stubbedAgentClis();

  test.skipIf(process.platform === "win32")("finds every agent CLI in the stubs, and bun, with no other folder that could hold an agent", () => {
    const { PATH } = agents.env;
    expect(AGENT_CLIS.filter((name) => Bun.which(name, { PATH }) !== join(agents.bin, name))).toEqual([]);
    expect(PATH.split(":")).toEqual([agents.bin, GH_TRIPWIRE_BIN, "/usr/bin", "/bin"]);
    expect(spawnSync("bun", ["--version"], { env: { PATH }, encoding: "utf8" }).status).toBe(0);
  });

  /** Test files that start the CLI's Inbox: each gives it this PATH, or a copy of an old env brings the real CLIs back. */
  test("is the one a CLI test that starts an Inbox gives its child", () => {
    const dir = join(repoRoot, "apps/hook/server");
    const exposed = readdirSync(dir)
      .filter((name) => name.endsWith(".test.ts") && /inboxEntryOf|stopProvenInboxes|"inbox"/.test(readFileSync(join(dir, name), "utf8")))
      .filter((name) => /^\s*PATH: process\.env\.PATH\b/m.test(readFileSync(join(dir, name), "utf8")));
    expect(exposed).toEqual([]);
  });
});

/**
 * Specs that need the agents they set up under HOME found (the sandbox would hide them), so their PATH holds only
 * their own folder and the system's /usr/bin:/bin, never a folder that holds agents.
 */
const OWN_FAKES = new Set([
  "inbox-first-run.spec.ts",
  "inbox-send-later-new.spec.ts",
  "inbox-send-later-linked.spec.ts",
  "inbox-codex-reachable-machines.spec.ts",
  "inbox-tailnet-owner.spec.ts",
  "inbox.spec.ts",
  "voice-inbox.ts",
  "inbox-accounts.spec.ts",
  "inbox-accounts-page.spec.ts",
  "inbox-coordinator-chat-box.spec.ts",
  "inbox-coordinator-projects.spec.ts",
  "inbox-launch-claude.spec.ts",
  "inbox-subagents.spec.ts",
  "inbox-launch-permission.spec.ts",
  "inbox-launch-scratch.spec.ts",
  "inbox-launch-trust.spec.ts",
  "inbox-launch-trust-compose.spec.ts",
  "inbox-launch-pi.spec.ts",
  "inbox-rolling-lines.spec.ts",
  "inbox-linked-live-steps.spec.ts",
  "inbox-coordinator-feed.spec.ts",
  "inbox-coordinator-bubbles.spec.ts",
  "inbox-coordinator-chat-box.spec.ts",
  "inbox-coordinator-work-popover.spec.ts",
  "inbox-coordinator-rename.spec.ts",
  "inbox-send-lands-at-end.spec.ts",
  "inbox-waiting-on.spec.ts",
  "inbox-remote-launch-picker.spec.ts",
  "inbox-cloud-linked.spec.ts",
  "inbox-cloud-sessions.spec.ts",
]);

describe("an e2e spec that builds its own PATH", () => {
  test("gives that Inbox the test sandbox (or keeps the runner's PATH, where the stubs come first)", () => {
    const dir = join(repoRoot, "tests/e2e");
    const unguarded: string[] = [];
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const lines = readFileSync(join(dir, name), "utf8").split("\n");
      lines.forEach((line, i) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) return;
        const at = line.indexOf("PATH:");
        if (at < 0 || /\w$/.test(line.slice(0, at))) return;
        if (line.slice(at).includes("process.env.PATH")) return;
        // The env literal: this line when it closes here, else the next lines up to its close.
        const end = /}\s*[;,)]*\s*$/.test(line) ? i : lines.findIndex((l, j) => j > i && /^\s*}/.test(l));
        const literal = lines.slice(i, end < 0 ? i + 1 : end + 1).join("\n");
        if (literal.includes("PLANNOTATOR_TEST_SANDBOX") || OWN_FAKES.has(name)) return;
        unguarded.push(`tests/e2e/${name}:${i + 1}`);
      });
    }
    expect(unguarded).toEqual([]);
  });
});
