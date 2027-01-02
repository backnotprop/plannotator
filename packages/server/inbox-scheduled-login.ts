/**
 * No start at login by itself (Settings' own switch is inbox-start-at-login.ts, an item with other names, which nothing
 * here touches). Routines once added a login item that started the Inbox at login (the owner, 2026-11-15). The
 * owner, 2026-12-05 (Inbox thread "Start at login separate from Routines"): "Yes, remove it: no login item, no new
 * setting". Routines run while the Inbox is running, and turning them on adds nothing at login.
 *
 * What older versions wrote is removed: by every Inbox start (`removeInboxLoginItem` with its data dir; once it is gone
 * there is nothing more to do) and by `plannotator uninstall` (with none). Only ours, exactly: on macOS
 * `~/Library/LaunchAgents/ai.plannotator.inbox.plist` whose `Label` is `ai.plannotator.inbox` (plutil; a file plutil
 * cannot read is left); on Linux the systemd user unit `~/.config/systemd/user/plannotator-inbox.service` whose
 * `Description` is `Plannotator Inbox`, disabled, then removed. Older versions wrote a regular file: a symbolic link, a
 * FIFO (a read of one would hold the start) or anything else there is someone else's and is left. A start removes only the one naming its data dir, none,
 * or one that no longer exists: another data dir's is left to that data dir's Inbox. Only the file: an unload or a stop
 * would end the Inbox the login started. A failure is a log line, never shown. Tests pass their own `home` and `run`.
 */
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

export const INBOX_LOGIN_LABEL = "ai.plannotator.inbox";
export const INBOX_LOGIN_UNIT = "plannotator-inbox.service";
export type LoginRunner = (argv: string[]) => Promise<{ code: number; stdout?: string }>;

/** The real runner for `systemctl` or `plutil`: its exit code and output, killed after 10 s so a hung command never holds a start or an uninstall. */
export const execLoginCommand: LoginRunner = ([file, ...args]) =>
  new Promise((resolve) => execFile(file!, args, { timeout: 10_000, windowsHide: true }, (error, stdout) => resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout ?? "") })));

/**
 * String-valued entries of the existing plist's `EnvironmentVariables`, read by `plutil` so any plist launchd reads
 * reads the same here (binary, as `defaults write` leaves it; XML with comments, CDATA or character references).
 * Other values are skipped. A missing file, no such key, or plutil missing, failing, timing out or printing anything
 * but a JSON object gives none. The values can be secrets: never logged.
 */
export async function inboxLoginItemEnv(path: string, run: LoginRunner): Promise<Record<string, string>> {
  if (!existsSync(path)) return {};
  try {
    const { code, stdout } = await run(["/usr/bin/plutil", "-extract", "EnvironmentVariables", "json", "-o", "-", path]);
    if (code !== 0 || !stdout) return {};
    const parsed: unknown = JSON.parse(stdout);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") env[key] = value;
    }
    return env;
  } catch {
    return {};
  }
}

/** Where an older version wrote its login item, or null where it wrote none (Windows). */
export function inboxLoginItemPath(platform: NodeJS.Platform, home: string): string | null {
  if (platform === "darwin") return join(home, "Library", "LaunchAgents", `${INBOX_LOGIN_LABEL}.plist`);
  if (platform === "linux") return join(home, ".config", "systemd", "user", INBOX_LOGIN_UNIT);
  return null;
}

/** The data dir a unit older versions wrote names (`Environment="PLANNOTATOR_DATA_DIR=…"`, quoted with `%` doubled). */
const unitDataDir = (text: string): string | undefined =>
  /^Environment="PLANNOTATOR_DATA_DIR=((?:[^"\\]|\\.)*)"$/m
    .exec(text)?.[1]
    ?.replace(/\\(.)/g, "$1")
    .replace(/%%/g, "%");

/**
 * Remove the login item an older version wrote (the file comment): `removed`; `none` when there is no file; `left`
 * when it is not ours, cannot be told, or names another data dir that still exists. `dataDir` undefined (uninstall):
 * whichever data dir it names.
 */
export async function removeInboxLoginItem(o: { platform: NodeJS.Platform; home: string; run: LoginRunner; dataDir?: string }): Promise<"removed" | "none" | "left"> {
  const path = inboxLoginItemPath(o.platform, o.home);
  const found = path ? lstatSync(path, { throwIfNoEntry: false }) : undefined;
  if (!path || !found) return "none";
  if (!found.isFile()) return "left";
  const mine = (named: string | undefined) => o.dataDir === undefined || !named || resolve(named) === resolve(o.dataDir) || !existsSync(named);
  if (o.platform === "darwin") {
    const label = await o.run(["/usr/bin/plutil", "-extract", "Label", "raw", "-o", "-", path]).catch(() => ({ code: 1, stdout: "" }));
    if (label.code !== 0 || label.stdout?.trim() !== INBOX_LOGIN_LABEL) return "left";
    if (!mine((await inboxLoginItemEnv(path, o.run)).PLANNOTATOR_DATA_DIR)) return "left";
    rmSync(path, { force: true });
    return "removed";
  }
  const text = readFileSync(path, "utf8");
  if (!/^Description=Plannotator Inbox$/m.test(text) || !mine(unitDataDir(text))) return "left";
  await o.run(["systemctl", "--user", "disable", INBOX_LOGIN_UNIT]).catch(() => undefined);
  rmSync(path, { force: true });
  return "removed";
}
