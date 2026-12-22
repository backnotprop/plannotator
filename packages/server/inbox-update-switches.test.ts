/**
 * Settings → About's "Reload sessions after an update" switch (`auto_reload` on `POST /api/inbox/settings`, saved by
 * inbox-update-switches.ts): off writes `autoReload: false` into config.json, and the two readers a new session runs
 * then say off: Pi's `resolveAutoReload(loadConfig(), env)` (apps/pi-extension/index.ts) and the Claude Code mod's
 * `resolveAutoReloadEnabled(env, config.json text)` (register.ts, at a module's first session.start). On puts it back.
 * Its neighbour "Run slash commands from the Inbox" (`inbox_commands`, `inboxCommands`) is saved the same way, off until turned on.
 * The Inbox's own PLANNOTATOR_AUTO_RELOAD neither locks the switch nor shows in the answer (sessions read their own
 * environment). No Inbox is started: the save is called directly, in a scratch data dir.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, resolveAutoReload } from "@plannotator/shared/config";
import { resolveAutoReloadEnabled, resolveInboxCommandsEnabled } from "../../apps/hook/hooks/mod/enabled";
import { saveUpdateSwitches, updateSwitchesState } from "./inbox-update-switches";

const KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_AUTO_RELOAD"] as const;
const saved: Record<string, string | undefined> = {};
let dataDir: string;

beforeEach(() => {
  for (const key of KEYS) saved[key] = process.env[key];
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-auto-reload-switch-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_AUTO_RELOAD;
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dataDir, { recursive: true, force: true });
});

/** What a session started now reads: Pi, and the Claude Code mod from the file itself. */
const sessionsRead = () => {
  const text = readFileSync(join(dataDir, "config.json"), "utf8");
  return { pi: resolveAutoReload(loadConfig(), {}), claudeCode: resolveAutoReloadEnabled(undefined, text) };
};

describe("Settings → About: reload sessions after an update", () => {
  test("on by default; off reaches config.json and both runtimes; on restores it", () => {
    expect(updateSwitchesState().auto_reload).toEqual({ on: true });

    const off = saveUpdateSwitches({ auto_reload: false });
    expect(off.auto_reload).toEqual({ on: false });
    expect(JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")).autoReload).toBe(false);
    expect(sessionsRead()).toEqual({ pi: false, claudeCode: false });

    const on = saveUpdateSwitches({ auto_reload: true });
    expect(on.auto_reload).toEqual({ on: true });
    expect(sessionsRead()).toEqual({ pi: true, claudeCode: true });
  });

  test("leaves the other update switches as they were", () => {
    const before = saveUpdateSwitches({ update_check: true, auto_update: true });
    saveUpdateSwitches({ auto_reload: false });
    const after = updateSwitchesState();
    expect(after.update_check).toEqual(before.update_check);
    expect(after.auto_update).toEqual(before.auto_update);
  });

  test("a value that is not a boolean is refused and nothing is written", () => {
    expect(() => saveUpdateSwitches({ auto_reload: "off" })).toThrow("auto_reload: must be a boolean.");
    expect(loadConfig().autoReload).toBeUndefined();
  });

  test("the Inbox's env var does not lock the switch; the config value is saved and answered", () => {
    process.env.PLANNOTATOR_AUTO_RELOAD = "1";
    expect(saveUpdateSwitches({ auto_reload: false }).auto_reload).toEqual({ on: false });
    expect(loadConfig().autoReload).toBe(false);
    process.env.PLANNOTATOR_AUTO_RELOAD = "0";
    expect(saveUpdateSwitches({ auto_reload: true }).auto_reload).toEqual({ on: true });
    expect(loadConfig().autoReload).toBe(true);
  });
});

// Catches: the switch reading on for someone who never turned it on, or turned on and never reaching Claude Code.
test("Settings → About: slash commands from the Inbox are off until turned on; on reaches the sessions Claude Code starts next", () => {
  const sessionReads = () => resolveInboxCommandsEnabled(undefined, readFileSync(join(dataDir, "config.json"), "utf8"));
  expect(updateSwitchesState().inbox_commands).toEqual({ on: false });
  expect(saveUpdateSwitches({ inbox_commands: true }).inbox_commands).toEqual({ on: true });
  expect(sessionReads()).toBe(true);
  expect(saveUpdateSwitches({ inbox_commands: false }).inbox_commands).toEqual({ on: false });
  expect(sessionReads()).toBe(false);
});
