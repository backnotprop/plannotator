import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createClaudePluginInstallReader, createClaudeSessionJudge } from "./inbox-restart";
import { createInboxLiveSessions } from "./inbox-sessions";

// #3623: every list read, the 5 s restart watch and every poll answer judge every live Claude Code session again, and
// the judgment compares real paths. A session started on another machine names folders this one does not have
// (`/home/<user>/...`, which macOS sends through the automount at 20-60 ms a lookup), so resolving them on each read
// made the thread list take seconds. Each path is resolved once until the registry changes.
//
// And the judgment itself reads Claude Code's plugin registry, resolves those paths and stats the install folder off
// the event loop: a list read answers with the verdict last published, whatever the file system is doing.

const VERSION = "0.28.70";

function sandbox(options: { readFile?: (path: string) => Promise<string | null>; realpath?: (path: string) => Promise<string> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-restart-paths-")));
  const claudeDir = join(root, "claude");
  const pluginsDir = join(claudeDir, "plugins");
  const folderOf = (version: string) => join(pluginsDir, "cache", "plannotator", "plannotator", version);
  const registry = (version: string) =>
    JSON.stringify({ version: 2, plugins: { "plannotator@plannotator": [{ scope: "user", version, installPath: folderOf(version), lastUpdated: "2026-11-01T00:00:00Z" }] } });
  /** Install a version as Claude Code's update does: its folder, then the registry's user record. */
  const install = (version: string) => {
    mkdirSync(join(folderOf(version), ".claude-plugin"), { recursive: true });
    writeFileSync(join(folderOf(version), ".claude-plugin", "plugin.json"), JSON.stringify({ version }));
    writeFileSync(join(pluginsDir, "installed_plugins.json"), registry(version));
  };
  install(VERSION);
  const calls: string[] = [];
  const state = { reads: 0, changes: 0, clock: 1_000_000 };
  const reader = createClaudePluginInstallReader(
    createAgentEnvironmentFor({ platform: process.platform, homeDir: root, env: { HOME: root, CLAUDE_CONFIG_DIR: claudeDir, PATH: "" } }),
    () => state.clock,
    {
      realpath:
        options.realpath ??
        (async (path) => {
          calls.push(path);
          return realpathSync(path);
        }),
      readFile:
        options.readFile ??
        (async (path) => {
          state.reads += 1;
          return readFileSync(path, "utf8");
        }),
    },
  );
  const judge = createClaudeSessionJudge(
    createAgentEnvironmentFor({ platform: process.platform, homeDir: root, env: { HOME: root, CLAUDE_CONFIG_DIR: claudeDir, PATH: "" } }),
    {
      reader,
      now: () => state.clock,
      onChange: () => {
        state.changes += 1;
      },
    },
  );
  const live = createInboxLiveSessions({
    store: InboxStore.open(join(root, "data")),
    serverSession: "s",
    resolveRoot: async (path) => path,
    // As the Inbox wires it (inbox.ts).
    outdatedOf: (host, plugin, folder) => (host === "claude-code" ? judge.get({ loaded: plugin, folder, cliVersion: VERSION }) : null),
  });
  return {
    root,
    folderOf,
    install,
    registry,
    calls,
    state,
    reader,
    judge,
    live,
    tick: (ms: number) => {
      state.clock += ms;
    },
  };
}

const loadedFrom = (folderOf: (version: string) => string, version: string, loadedAt = 1_000) => ({
  version,
  root: folderOf(version),
  loadedAt,
});

describe("the restart judgment's real paths (#3623)", () => {
  test("a repeated read resolves no path again, until an update rewrites the registry", async () => {
    const box = sandbox();
    try {
      // A session on this machine one release behind, and one started on another machine (folders this one lacks).
      const here = { loaded: loadedFrom(box.folderOf, "0.28.69"), folder: null, cliVersion: VERSION };
      const away = join(box.root, "other-machine", "home", "dev");
      const elsewhere = { loaded: loadedFrom((version) => join(away, ".claude", "plugins", "cache", "plannotator", "plannotator", version), "0.28.60"), folder: join(away, "project"), cliVersion: VERSION };
      // Nothing is known yet: the list answers now, and the judgment lands when the read does.
      expect(box.judge.get(here)).toBeNull();
      expect(box.judge.get(elsewhere)).toBeNull();
      await box.judge.settle();
      expect(box.judge.get(here)).toEqual({ loaded: "0.28.69", installed: VERSION, fix: "restart" });
      expect(box.judge.get(elsewhere)).toBeNull();
      expect(box.calls.some((path) => path.startsWith(away))).toBe(true);
      const first = box.calls.length;

      // Later reads, past the registry's 2 s reuse (it is read again, unchanged): the list, the thread's session
      // route, a poll answer, Settings → Agents. Same answers, no path resolved again.
      for (let i = 0; i < 3; i++) {
        box.tick(5_000);
        box.judge.get(here);
        box.judge.get(elsewhere);
        await box.judge.settle();
        expect(box.judge.get(here)).toEqual({ loaded: "0.28.69", installed: VERSION, fix: "restart" });
        expect(box.judge.get(elsewhere)).toBeNull();
      }
      expect(box.calls.length).toBe(first);

      // An update into a new folder rewrites the registry: the paths are resolved again, and the judgment follows it.
      box.install("0.28.71");
      box.tick(5_000);
      box.judge.get(here);
      await box.judge.settle();
      expect(box.judge.get(here)).toEqual({ loaded: "0.28.69", installed: "0.28.71", fix: "restart" });
      expect(box.calls.length).toBeGreaterThan(first);
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  test("the judgment is published, never waited on: a list read answers at once while the registry is being read", async () => {
    let release!: (text: string | null) => void;
    const gate = new Promise<string | null>((resolve) => {
      release = resolve;
    });
    const box = sandbox({ readFile: () => gate });
    try {
      const input = { loaded: loadedFrom(box.folderOf, "0.28.69"), folder: null, cliVersion: VERSION };
      const started = performance.now();
      expect(box.judge.get(input)).toBeNull();
      expect(performance.now() - started).toBeLessThan(50);
      // The loop is free while that read waits: a timer runs, and the judgment still answers at once.
      await Bun.sleep(20);
      expect(box.judge.get(input)).toBeNull();
      expect(box.reader.reading()).toBe(true);
      // The read lands: the verdict is published, and the sidebar is told once.
      release(box.registry(VERSION));
      await box.judge.settle();
      expect(box.judge.get(input)).toEqual({ loaded: "0.28.69", installed: VERSION, fix: "restart" });
      expect(box.state.changes).toBe(1);
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  test("concurrent judgments share one read, and a session's folder resolves once", async () => {
    const box = sandbox();
    try {
      const folder = join(box.root, "code", "billing-api");
      const inputs = ["0.28.61", "0.28.62", "0.28.63"].map((version) => ({ loaded: loadedFrom(box.folderOf, version), folder, cliVersion: VERSION }));
      await Promise.all(inputs.map((input) => box.judge.refresh(input)));
      expect(box.state.reads).toBe(1);
      expect(box.calls.filter((path) => path === folder)).toHaveLength(1);
      for (const input of inputs) expect(box.judge.get(input)).toEqual({ loaded: input.loaded.version, installed: VERSION, fix: "restart" });
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  test("the sidebar's count does not wait for the registry: a live session's verdict lands when the read does", async () => {
    let release!: (text: string | null) => void;
    const gate = new Promise<string | null>((resolve) => {
      release = resolve;
    });
    const box = sandbox({ readFile: () => gate });
    try {
      await box.live.pollStarted("ses-old", "claude-code", { plugin: loadedFrom(box.folderOf, "0.28.69"), busy: true });
      const started = performance.now();
      // The list's own call (restartStatus → restartAgents), with the registry still being read.
      expect(box.live.restartAgents()).toEqual({ total: 0, runtimes: {} });
      expect(performance.now() - started).toBeLessThan(50);
      await Bun.sleep(20);
      expect(box.live.restartAgents()).toEqual({ total: 0, runtimes: {} });
      // The read lands: the same call counts the session, and a window hears it without reading anything.
      release(box.registry(VERSION));
      await box.judge.settle();
      expect(box.live.restartAgents()).toEqual({ total: 1, runtimes: { "claude-code": 1 } });
      expect(box.state.changes).toBe(1);
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });
});
