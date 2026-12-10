import { describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createClaudeRestartVerdicts, type PluginVerdictFs } from "./inbox-restart-verdicts";
import { createInboxLiveSessions } from "./inbox-sessions";

// Claude Code's restart verdicts are read off the event loop (inbox-restart-verdicts.ts, based on #4217): a list read
// answers with the verdicts last published while the background read waits on the disk, simultaneous asks share one
// read, a route that acts on a verdict waits for it read now, and no path is resolved synchronously.
//
// #3623: a session started on another machine names folders this one does not have (`/home/<user>/...`, which macOS
// sends through the automount at 20-60 ms a lookup), so each path is resolved once until the registry changes.

const VERSION = "0.28.70";

function sandbox(options: { linkedConfigDir?: boolean; settleMaxMs?: number } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-restart-paths-")));
  const realClaudeDir = join(root, "claude");
  mkdirSync(join(realClaudeDir, "plugins"), { recursive: true });
  // CLAUDE_CONFIG_DIR may name a symlink (a dotfiles checkout): every path below is then named through it.
  const claudeDir = options.linkedConfigDir ? join(root, "claude-link") : realClaudeDir;
  if (options.linkedConfigDir) symlinkSync(realClaudeDir, claudeDir);
  const pluginsDir = join(claudeDir, "plugins");
  const folderOf = (version: string) => join(pluginsDir, "cache", "plannotator", "plannotator", version);
  const install = (version: string) => {
    mkdirSync(join(folderOf(version), ".claude-plugin"), { recursive: true });
    writeFileSync(join(folderOf(version), ".claude-plugin", "plugin.json"), JSON.stringify({ version }));
    writeFileSync(
      join(pluginsDir, "installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { "plannotator@plannotator": [{ scope: "user", version, installPath: folderOf(version), lastUpdated: "2026-11-01T00:00:00Z" }] } }),
    );
  };
  install(VERSION);
  // The file system the verdicts read with: the real answers, every call counted, and the registry read held on demand.
  const calls = { reads: 0, realpaths: [] as string[] };
  let gate: Promise<void> | null = null;
  const hold = () => {
    let open = () => {};
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    return () => {
      gate = null;
      open();
    };
  };
  const fs: PluginVerdictFs = {
    readText: async (path) => {
      calls.reads += 1;
      if (gate) await gate;
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    realpath: async (path) => {
      calls.realpaths.push(path);
      return realpathSync(path);
    },
    stat: async (path) => statSync(path),
    lstat: async (path) => lstatSync(path),
  };
  const state = { clock: 1_000_000, changes: 0 };
  const verdicts = createClaudeRestartVerdicts(
    createAgentEnvironmentFor({ platform: process.platform, homeDir: root, env: { HOME: root, CLAUDE_CONFIG_DIR: claudeDir, PATH: "" } }),
    { cliVersion: VERSION, now: () => state.clock, fs, onChange: () => (state.changes += 1), ...(options.settleMaxMs !== undefined ? { settleMaxMs: options.settleMaxMs } : {}) },
  );
  // As the Inbox wires it (inbox.ts).
  const live = createInboxLiveSessions({
    store: InboxStore.open(join(root, "data")),
    serverSession: "s",
    resolveRoot: async (path) => path,
    outdatedOf: (host, plugin, folder) => (host === "claude-code" ? verdicts.get({ loaded: plugin, folder }) : null),
    settleVerdicts: async () => {
      live.restartAgents();
      await verdicts.settle();
    },
  });
  const loaded = (version: string, at = 1_000) => ({ plugin: { version, root: folderOf(version), loaded_at: at } });
  return { root, realClaudeDir, folderOf, install, calls, hold, state, verdicts, live, loaded, tick: (ms: number) => (state.clock += ms) };
}

const none = { total: 0, runtimes: {} };
const one = { total: 1, runtimes: { "claude-code": 1 } };

describe("Claude Code's restart verdicts, read off the event loop", () => {
  test("a list read answers at once while the registry read waits; the count lands with the read", async () => {
    const box = sandbox();
    try {
      const release = box.hold();
      await box.live.pollStarted("ses-old", "claude-code", box.loaded("0.28.69"));
      // Before the first read lands the verdict is unknown: nothing is counted, never a wrong "restart needed".
      expect(box.live.restartAgents()).toEqual(none);
      // The loop is free while the read waits: a timer runs, and every list read still answers at once.
      let timerRan = false;
      setTimeout(() => (timerRan = true), 0);
      await Bun.sleep(10);
      expect(timerRan).toBe(true);
      for (let i = 0; i < 3; i++) expect(box.live.restartAgents()).toEqual(none);
      // One read in flight, not one per list read.
      expect(box.calls.reads).toBe(1);
      expect(box.state.changes).toBe(0);
      release();
      await box.verdicts.settle();
      // The read lands: the sidebar is told once, and the next list read counts the session.
      expect(box.state.changes).toBe(1);
      expect(box.live.restartAgents()).toEqual(one);
      expect(box.live.reloadOfferFor("ses-old")).toEqual({ installed: VERSION });
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  test("simultaneous asks share one read, and each path is resolved once", async () => {
    const box = sandbox();
    try {
      const folder = join(box.root, "code", "billing-api");
      for (const [session, version] of [["ses-a", "0.28.61"], ["ses-b", "0.28.62"], ["ses-c", "0.28.63"]] as const) {
        await box.live.pollStarted(session, "claude-code", { ...box.loaded(version), session_folder: folder });
      }
      const release = box.hold();
      box.live.restartAgents();
      box.live.hostSessions(() => ({ installed: null, update_command: null }));
      box.live.reloadOfferFor("ses-b");
      release();
      await box.verdicts.settle();
      expect(box.calls.reads).toBe(1);
      expect(box.calls.realpaths.filter((path) => path === folder)).toHaveLength(1);
      expect(box.live.restartAgents()).toEqual({ total: 3, runtimes: { "claude-code": 3 } });
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  test("a list read serves the last verdict; a route that acts on it waits for the disk", async () => {
    const box = sandbox();
    try {
      await box.live.pollStarted("ses-old", "claude-code", box.loaded("0.28.69"));
      box.live.restartAgents();
      await box.verdicts.settle();
      expect(box.live.reloadOfferFor("ses-old")).toEqual({ installed: VERSION });

      // Claude Code installs 0.28.71 into a new folder; the served verdict is past its 2 s reuse.
      box.install("0.28.71");
      box.tick(5_000);
      const release = box.hold();
      // The list answers with what it last read (and asks for a new read in the background).
      expect(box.live.reloadOfferFor("ses-old")).toEqual({ installed: VERSION });
      // The thread's sessions route waits for that read, off the loop.
      let answered = false;
      const route = box.live.route(new Request("http://127.0.0.1/api/inbox/threads/thr_none/sessions"), "/api/inbox/threads/thr_none/sessions");
      void route.then(
        () => (answered = true),
        () => (answered = true),
      );
      await Bun.sleep(10);
      expect(answered).toBe(false);
      release();
      await route.catch(() => null);
      expect(answered).toBe(true);
      expect(box.live.reloadOfferFor("ses-old")).toEqual({ installed: "0.28.71" });
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  test("a read that hangs (a dead network home folder) holds a route at most the cap; it publishes when it lands", async () => {
    const box = sandbox({ settleMaxMs: 60 });
    try {
      await box.live.pollStarted("ses-old", "claude-code", box.loaded("0.28.69"));
      box.live.restartAgents();
      await box.verdicts.settle();
      expect(box.live.reloadOfferFor("ses-old")).toEqual({ installed: VERSION });
      const changesBefore = box.state.changes;

      box.install("0.28.71");
      box.tick(5_000);
      const release = box.hold();
      // The thread's sessions route asks while the registry read hangs: it answers after the cap, with the last verdict.
      const started = performance.now();
      await box.live.route(new Request("http://127.0.0.1/api/inbox/threads/thr_none/sessions"), "/api/inbox/threads/thr_none/sessions").catch(() => null);
      const waited = performance.now() - started;
      expect(waited).toBeGreaterThanOrEqual(50);
      expect(waited).toBeLessThan(1_000);
      // Settings → Agents and a self-reloading poll hold the same way.
      const again = performance.now();
      await box.verdicts.settle();
      expect(performance.now() - again).toBeLessThan(1_000);
      expect(box.live.reloadOfferFor("ses-old")).toEqual({ installed: VERSION });
      expect(box.state.changes).toBe(changesBefore);

      // The disk answers at last: that same read publishes the new verdict, and the windows are told.
      release();
      await box.verdicts.settle();
      expect(box.live.reloadOfferFor("ses-old")).toEqual({ installed: "0.28.71" });
      expect(box.state.changes).toBe(changesBefore + 1);
      // One read in all (the hung one), not one per ask.
      expect(box.calls.reads).toBe(2);
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  test("a repeated read resolves no path again, until an update rewrites the registry (#3623)", async () => {
    const box = sandbox();
    try {
      // A session on this machine one release behind, and one started on another machine (folders this one lacks).
      await box.live.pollStarted("ses-here", "claude-code", box.loaded("0.28.69"));
      const away = join(box.root, "other-machine", "home", "dev");
      await box.live.pollStarted("ses-away", "claude-code", {
        plugin: { version: "0.28.60", root: join(away, ".claude", "plugins", "cache", "plannotator", "plannotator", "0.28.60"), loaded_at: 1_000 },
        session_folder: join(away, "project"),
      });
      box.live.restartAgents();
      await box.verdicts.settle();
      expect(box.live.restartAgents()).toEqual(one);
      expect(box.calls.realpaths.some((path) => path.startsWith(away))).toBe(true);
      const first = box.calls.realpaths.length;

      // Later reads, past the registry's 2 s reuse (it is read again, unchanged): same answers, no path resolved again.
      for (let i = 0; i < 3; i++) {
        box.tick(5_000);
        box.live.restartAgents();
        await box.verdicts.settle();
        expect(box.live.restartAgents()).toEqual(one);
        expect(box.live.connectionOf("ses-away")?.outdated).toBeNull();
      }
      expect(box.calls.realpaths.length).toBe(first);
      expect(box.calls.reads).toBe(4);

      // An update into a new folder rewrites the registry: the paths are resolved again, and the verdict follows it.
      box.install("0.28.71");
      box.tick(5_000);
      box.live.restartAgents();
      await box.verdicts.settle();
      expect(box.live.reloadOfferFor("ses-here")).toEqual({ installed: "0.28.71" });
      expect(box.calls.realpaths.length).toBeGreaterThan(first);
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  test("a symlinked Claude config folder: judged by real paths, Claude Code's plugin folder resolved once and never again", async () => {
    const box = sandbox({ linkedConfigDir: true });
    try {
      // Up to date, loaded through the link: not "outside the plugin folder", not "another folder".
      await box.live.pollStarted("ses-link", "claude-code", box.loaded(VERSION, Date.parse("2026-11-02T00:00:00Z")));
      // One release behind, its folder named by the real path: still inside Claude Code's plugin folder.
      const realFolder = join(box.realClaudeDir, "plugins", "cache", "plannotator", "plannotator", "0.28.69");
      await box.live.pollStarted("ses-real", "claude-code", { plugin: { version: "0.28.69", root: realFolder, loaded_at: 1_000 } });
      box.live.restartAgents();
      await box.verdicts.settle();
      expect(box.live.connectionOf("ses-link")?.outdated).toBeNull();
      expect(box.live.reloadOfferFor("ses-real")).toEqual({ installed: VERSION });
      expect(box.live.restartAgents()).toEqual(one);
      // The plugin folder is resolved under the name it is configured by, once; its real path is never resolved again.
      expect(box.calls.realpaths.filter((path) => path === join(box.root, "claude-link", "plugins"))).toHaveLength(1);
      expect(box.calls.realpaths).not.toContain(join(box.realClaudeDir, "plugins"));
      const first = box.calls.realpaths.length;
      for (let i = 0; i < 3; i++) {
        box.tick(5_000);
        box.live.restartAgents();
        await box.verdicts.settle();
        expect(box.live.restartAgents()).toEqual(one);
      }
      expect(box.calls.realpaths.length).toBe(first);
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });
});
