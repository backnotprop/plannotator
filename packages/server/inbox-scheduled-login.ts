/**
 * No start at login. Routines once added a login item that started the Inbox at login (the owner, 2026-11-15). The
 * owner, 2026-12-05 (Inbox thread "Start at login separate from Routines"): "Yes, remove it: no login item, no new
 * setting". Routines run while the Inbox is running, and nothing is added at login, by the window, a linked computer
 * or the CLI.
 *
 * What older versions wrote is removed: by every Inbox start (`removeInboxLoginItem` with its data dir; once it is gone
 * there is nothing more to do) and by `plannotator uninstall` (with none). Only ours, exactly: on macOS
 * `~/Library/LaunchAgents/ai.plannotator.inbox.plist` whose `Label` is `ai.plannotator.inbox` (plutil; a file plutil
 * cannot read is left); on Linux the systemd user unit `~/.config/systemd/user/plannotator-inbox.service` whose
 * `Description` is `Plannotator Inbox`, disabled, then removed. A start removes only the one naming its data dir, none,
 * or one that no longer exists: another data dir's is left to that data dir's Inbox. Only the file: an unload or a stop
 * would end the Inbox the login started. A failure is a log line, never shown. Tests pass their own `home` and `run`.
 *
 * The plist generator stays for the sign-in repair (inbox-launchd.ts): a start made outside the login session goes to
 * launchd through a job file in the data dir, never in LaunchAgents, so nothing loads it at login.
 */
import { execFile } from "node:child_process";
import { readFileSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

export const INBOX_LOGIN_LABEL = "ai.plannotator.inbox";
export const INBOX_LOGIN_UNIT = "plannotator-inbox.service";
/** Set by the launchd job (and older versions' login item) only; the Inbox it starts drops it at once (inbox-login-item-path.ts). */
export const INBOX_LOGIN_ITEM_ENV = "PLANNOTATOR_INBOX_LOGIN_ITEM";

export type LoginRunner = (argv: string[]) => Promise<{ code: number; stdout?: string }>;

/** A runner for `systemctl` or `plutil`: its exit code and output, the command killed after `timeoutMs`. */
export const loginCommandWithin =
  (timeoutMs: number): LoginRunner =>
  ([file, ...args]) =>
    new Promise((resolve) => execFile(file!, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout) => resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout ?? "") })));

/** The real runner, bounded so a hung command never holds a start or an uninstall. */
export const execLoginCommand: LoginRunner = loginCommandWithin(10_000);

// `\r` as a reference: an XML reader turns a literal one into `\n`.
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\r/g, "&#13;");
/** A character XML 1.0 cannot carry at all (a binary plist can): such an entry would make the whole file unloadable. */
const isXmlText = (s: string) => {
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 ? c !== 0x9 && c !== 0xa && c !== 0xd : (c >= 0xd800 && c <= 0xdfff) || c === 0xfffe || c === 0xffff) return false;
  }
  return true;
};

/**
 * String-valued entries of the existing plist's `EnvironmentVariables`, read by `plutil` so any plist launchd reads
 * reads the same here (binary, as `defaults write` leaves it; XML with comments, CDATA or character references).
 * Other values are skipped. A missing file, no such key, or plutil missing, failing, timing out or printing anything
 * but a JSON object gives none: the file is then written as on a fresh install. The values can be secrets: never logged.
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
      if (typeof value === "string" && isXmlText(key) && isXmlText(value)) env[key] = value;
    }
    return env;
  } catch {
    return {};
  }
}
/** One argument of a systemd ExecStart line: quoted, with `%` doubled (systemd's specifiers). */
/**
 * The launchd job's plist (inbox-launchd.ts): the Inbox, no window, its output in the Inbox's own log. Person-added env
 * entries are carried over; the generated data dir and marker stay authoritative. `ProcessType` is `Interactive`: the
 * Inbox is a server a person's window waits on, and `Background` (or `Standard`, the same as none) has launchd throttle
 * its CPU and disk, so a busy Mac made every thread open slowly (#4257).
 */
export function inboxLoginPlist(o: { argv: readonly string[]; dataDir: string; log: string }, env: Record<string, string> = {}): string {
  const string = (s: string) => `<string>${xml(s)}</string>`;
  const merged: Record<string, string> = { ...env, PLANNOTATOR_DATA_DIR: o.dataDir, [INBOX_LOGIN_ITEM_ENV]: "1" };
  const envEntries = Object.keys(merged).sort().map((k) => `    <key>${xml(k)}</key>${string(merged[k]!)}`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    `  <key>Label</key>${string(INBOX_LOGIN_LABEL)}`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...[...o.argv, "inbox", "--no-open"].map((a) => `    ${string(a)}`),
    "  </array>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...envEntries,
    "  </dict>",
    "  <key>RunAtLoad</key><true/>",
    // launchd holds a start back by this much less the time the last instance ran (10 s without it): an instance that
    // finds the Inbox running ends at once, and a restart from outside the login session would wait on it (inbox-launchd.ts).
    "  <key>ThrottleInterval</key><integer>1</integer>",
    "  <key>ProcessType</key><string>Interactive</string>",
    `  <key>StandardOutPath</key>${string(o.log)}`,
    `  <key>StandardErrorPath</key>${string(o.log)}`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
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
  if (!path || !existsSync(path)) return "none";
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
