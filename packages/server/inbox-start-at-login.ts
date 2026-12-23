/**
 * Start at login: Settings → General → This computer, off until the person turns it on. The item on the computer is the
 * only record of it, read again each time Settings is, so the switch never says what is not so.
 *
 * The item runs `plannotator inbox --background` once: it opens no window, connects no agents, starts nothing where an
 * Inbox already runs, and ends, so launchd and systemd never hold, stop or restart the Inbox itself. Writing or removing
 * the item runs no command, so neither touches a running Inbox.
 *
 * Its names differ from the item older versions added by themselves, which every start still removes
 * (inbox-scheduled-login.ts), so neither this version's clean-up nor an older one's reaches it.
 *
 * Not on Windows: a console program started from the Run key opens a terminal window at each login, which Microsoft
 * documents a way around only from Windows 11 24H2 (the executable's `consoleAllocationPolicy`).
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const START_AT_LOGIN_LABEL = "ai.plannotator.inbox-at-login";
export const START_AT_LOGIN_UNIT = "plannotator-inbox-at-login.service";

export interface StartAtLoginOptions {
  platform: NodeJS.Platform;
  home: string;
  /** The installed binary, at the path updates replace. */
  program: string;
  dataDir: string;
  /** PATH for the Inbox it starts: launchd and systemd give almost none, and agents are looked up on it. */
  path?: string;
}

/** The item's files, the one that holds it first; none where there is no item (Windows). */
export function startAtLoginFiles(platform: NodeJS.Platform, home: string): string[] {
  if (platform === "darwin") return [join(home, "Library", "LaunchAgents", `${START_AT_LOGIN_LABEL}.plist`)];
  if (platform !== "linux") return [];
  const units = join(home, ".config", "systemd", "user");
  // The link is what `systemctl --user enable` makes: systemd reads it as the unit being enabled.
  return [join(units, START_AT_LOGIN_UNIT), join(units, "default.target.wants", START_AT_LOGIN_UNIT)];
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const quoted = (s: string) => `"${s.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%")}"`;
const unquoted = (s: string) => s.replace(/\\(.)/g, "$1").replace(/%%/g, "%");
const CONTROL = /[\u0000-\u001f\u007f]/;

function itemText(o: StartAtLoginOptions): string {
  if (CONTROL.test(o.program) || CONTROL.test(o.dataDir)) throw new Error("a folder's name holds a control character");
  const env: [string, string][] = [["PLANNOTATOR_DATA_DIR", o.dataDir], ...(o.path && !CONTROL.test(o.path) ? [["PATH", o.path] as [string, string]] : [])];
  const argv = [o.program, "inbox", "--background"];
  if (o.platform === "darwin") {
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      `  <key>Label</key><string>${START_AT_LOGIN_LABEL}</string>`,
      "  <key>ProgramArguments</key>",
      "  <array>",
      ...argv.map((arg) => `    <string>${xml(arg)}</string>`),
      "  </array>",
      "  <key>EnvironmentVariables</key>",
      "  <dict>",
      ...env.map(([key, value]) => `    <key>${key}</key><string>${xml(value)}</string>`),
      "  </dict>",
      "  <key>RunAtLoad</key><true/>",
      // The Inbox outlives this job, and anything but Interactive has launchd slow what the job starts (#4257).
      "  <key>AbandonProcessGroup</key><true/>",
      "  <key>ProcessType</key><string>Interactive</string>",
      "</dict>",
      "</plist>",
      "",
    ].join("\n");
  }
  return [
    "[Unit]",
    "Description=Start Plannotator Inbox at login",
    "",
    "[Service]",
    `ExecStart=${argv.map((arg) => quoted(arg).replace(/\$/g, "$$$$")).join(" ")}`,
    ...env.map(([key, value]) => `Environment=${quoted(`${key}=${value}`)}`),
    // The Inbox outlives this unit.
    "KillMode=process",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** On: the item is there, starts this data dir's Inbox, and its program still exists. */
export function startsAtLogin(o: Pick<StartAtLoginOptions, "platform" | "home" | "dataDir">): boolean {
  const files = startAtLoginFiles(o.platform, o.home);
  if (files.length === 0 || !files.every(present)) return false;
  let text: string;
  try {
    text = readFileSync(files[0]!, "utf8");
  } catch {
    return false;
  }
  const mac = o.platform === "darwin";
  const program = (mac ? /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)</ : /^ExecStart="((?:[^"\\]|\\.)*)"/m).exec(text)?.[1];
  const dataDir = (mac ? /<key>PLANNOTATOR_DATA_DIR<\/key>\s*<string>([^<]*)</ : /^Environment="PLANNOTATOR_DATA_DIR=((?:[^"\\]|\\.)*)"$/m).exec(text)?.[1];
  if (program === undefined || dataDir === undefined) return false;
  const read = mac ? unxml : unquoted;
  return resolve(read(dataDir)) === resolve(o.dataDir) && existsSync(mac ? read(program) : read(program).replace(/\$\$/g, "$"));
}

/** Remove the item, whichever data dir it names (`plannotator uninstall`): the files removed. */
export function removeStartAtLogin(platform: NodeJS.Platform, home: string): string[] {
  const found = startAtLoginFiles(platform, home).filter(present);
  for (const file of found) rmSync(file, { force: true });
  return found;
}

/** Turn it on (write the item, over another data dir's: the last press wins) or off. Off leaves another data dir's alone. */
export function setStartAtLogin(o: StartAtLoginOptions, on: boolean): void {
  if (!on) {
    if (startsAtLogin(o)) removeStartAtLogin(o.platform, o.home);
    return;
  }
  const [file, link] = startAtLoginFiles(o.platform, o.home);
  if (!file) throw new Error("there is no start at login on this system");
  const text = itemText(o);
  mkdirSync(dirname(link ?? file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text, { mode: 0o644 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  if (link) {
    rmSync(link, { force: true });
    symlinkSync(file, link);
  }
}
