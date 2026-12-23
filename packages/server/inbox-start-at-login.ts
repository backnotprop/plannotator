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
  /** The Inbox's own environment: launchd and systemd give almost none of it. Only PATH and the names below are kept. */
  env: Readonly<Record<string, string | undefined>>;
}

/**
 * What the item carries besides the data dir and PATH, when set. Other accounts can read the file, so only names whose
 * value is never a secret: no token, key or proxy. Addresses: OWN_SERVERS.
 */
const OPT_OUTS = [
  "NO_ANON_PING",
  "DO_NOT_TRACK",
  "PLANNOTATOR_SHARE",
  "PLANNOTATOR_JINA",
  "PLANNOTATOR_UPDATE_CHECK",
  "PLANNOTATOR_LAUNCH_URL",
  "PLANNOTATOR_AI",
  "PLANNOTATOR_INBOX_NOTES",
  "PLANNOTATOR_INBOX_CONNECT",
  "PLANNOTATOR_INBOX_CF_ACCESS",
  "PLANNOTATOR_ANTIGRAVITY_LAUNCH",
  "PLANNOTATOR_PACKAGE_LOOKUP",
  "PLANNOTATOR_GIT_REMOTE_CHECK",
  "PLANNOTATOR_ANNOTATE_HISTORY",
  "PLANNOTATOR_FEEDBACK_HISTORY",
  "PLANNOTATOR_GUIDE_HISTORY",
] as const;
const SETTINGS = [
  "PLANNOTATOR_INBOX_PORT",
  "PLANNOTATOR_ALLOWED_HOSTS",
  "PLANNOTATOR_MACHINE_NAME",
  "PLANNOTATOR_EXPERIMENTAL",
  "PLANNOTATOR_AUTO_UPDATE",
  "PLANNOTATOR_INBOX_PHONES",
  "PLANNOTATOR_INBOX_TAILSCALE",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "QWEN_HOME",
  "OPENCODE_CONFIG_DIR",
  "T3CODE_HOME",
  "VIBE_HOME",
  "COPILOT_HOME",
  "HERMES_HOME",
  "FACTORY_CONFIG_DIR",
  "PI_CODING_AGENT_DIR",
] as const;
/**
 * Addresses of the person's own servers, where a missing one means a default service gets their data or requests. One that
 * could hold a secret is not written; what is written instead turns that service off.
 */
const OWN_SERVERS: Readonly<Record<string, readonly [name: string, off: string] | null>> = {
  PLANNOTATOR_SHARE_URL: ["PLANNOTATOR_SHARE", "disabled"],
  PLANNOTATOR_PASTE_URL: ["PLANNOTATOR_SHARE", "disabled"],
  PLANNOTATOR_GUIDE_SHARE_URL: ["PLANNOTATOR_SHARE", "disabled"],
  PLANNOTATOR_RELAY_URL: ["PLANNOTATOR_RELAY_URL", "off"],
  PLANNOTATOR_ACCOUNT_URL: ["PLANNOTATOR_ACCOUNT_URL", "off"],
  PLANNOTATOR_FEEDBACK_URL: ["PLANNOTATOR_FEEDBACK_URL", "off"],
  PLANNOTATOR_ICON_SETS_URL: ["PLANNOTATOR_ICON_SETS_URL", "off"],
  PLANNOTATOR_UPDATE_API_URL: ["PLANNOTATOR_UPDATE_CHECK", "0"],
  PLANNOTATOR_UPDATE_LATEST_URL: ["PLANNOTATOR_UPDATE_CHECK", "0"],
  PLANNOTATOR_INSTALL_SCRIPT_URL: ["PLANNOTATOR_UPDATE_CHECK", "0"],
  PLANNOTATOR_RELEASE_DOWNLOAD_URL: ["PLANNOTATOR_UPDATE_CHECK", "0"],
  // Not an address: Power Up then refuses to send.
  PLANNOTATOR_OPINION_URL: ["PLANNOTATOR_OPINION_URL", "off"],
  // It has no off; a closed port on this computer.
  PLANNOTATOR_BITBUCKET_API_URL: ["PLANNOTATOR_BITBUCKET_API_URL", "http://127.0.0.1:1"],
  // Only the script an exported guide loads: nothing of the person's goes there.
  PLANNOTATOR_GUIDE_VIEWER_URL: null,
};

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

/** `names` as `env` sets them; a value with a control character is left out. */
const carried = (env: StartAtLoginOptions["env"], names: readonly string[]): [string, string][] =>
  names.flatMap((name) => (env[name] && !CONTROL.test(env[name]) ? [[name, env[name]] as [string, string]] : []));

/** No user name, password, query or fragment. */
function plainAddress(value: string): boolean {
  if (CONTROL.test(value) || /[?#]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
}

/** What `env` puts into the item, of `names` and the person's own servers. An off wins over the same name's own value. */
function kept(env: StartAtLoginOptions["env"], names: readonly string[]): Map<string, string> {
  const out = new Map(carried(env, names));
  const offs: (readonly [string, string])[] = [];
  for (const [name, off] of Object.entries(OWN_SERVERS)) {
    const value = env[name]?.trim();
    if (!value) continue;
    if (plainAddress(value)) out.set(name, value);
    else if (off) offs.push(off);
  }
  for (const [name, value] of offs) out.set(name, value);
  return out;
}

function itemText(platform: NodeJS.Platform, program: string, env: ReadonlyMap<string, string>): string {
  const argv = [program, "inbox", "--background"];
  if (platform === "darwin") {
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
      ...[...env].map(([key, value]) => `    <key>${key}</key><string>${xml(value)}</string>`),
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
    ...[...env].map(([key, value]) => `Environment=${quoted(`${key}=${value}`)}`),
    // The Inbox outlives this unit.
    "KillMode=process",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** The item, when it is there, starts this data dir's Inbox, and its program still exists. */
function ownItem(o: Pick<StartAtLoginOptions, "platform" | "home" | "dataDir">): { program: string; env: Map<string, string> } | null {
  const files = startAtLoginFiles(o.platform, o.home);
  if (files.length === 0 || !files.every(present)) return null;
  let text: string;
  try {
    text = readFileSync(files[0]!, "utf8");
  } catch {
    return null;
  }
  const mac = o.platform === "darwin";
  const read = mac ? unxml : unquoted;
  const named = (mac ? /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)</ : /^ExecStart="((?:[^"\\]|\\.)*)"/m).exec(text)?.[1];
  const set = mac ? (/<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)?.[1] ?? "") : text;
  const pairs = set.matchAll(mac ? /<key>(\w+)<\/key>\s*<string>([^<]*)</g : /^Environment="(\w+)=((?:[^"\\]|\\.)*)"$/gm);
  const env = new Map([...pairs].map(([, name, value]) => [name!, read(value!)]));
  const dataDir = env.get("PLANNOTATOR_DATA_DIR");
  if (named === undefined || dataDir === undefined || resolve(dataDir) !== resolve(o.dataDir)) return null;
  const program = mac ? read(named) : read(named).replace(/\$\$/g, "$");
  return existsSync(program) ? { program, env } : null;
}

export const startsAtLogin = (o: Pick<StartAtLoginOptions, "platform" | "home" | "dataDir">): boolean => ownItem(o) !== null;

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
  if (CONTROL.test(o.program) || CONTROL.test(o.dataDir)) throw new Error("a folder's name holds a control character");
  mkdirSync(dirname(link ?? file), { recursive: true });
  writeItem(file, itemText(o.platform, o.program, new Map([["PLANNOTATOR_DATA_DIR", o.dataDir], ...kept(o.env, ["PATH", ...OPT_OUTS, ...SETTINGS])])));
  if (link) {
    rmSync(link, { force: true });
    symlinkSync(file, link);
  }
}

/**
 * Each start of the Inbox: an opt-out or own server set since the switch was turned on goes into the item too. One this start's
 * environment lacks stays: an agent or an update may have started it without the person's shell. Never makes an item.
 */
export function refreshStartAtLogin(o: Omit<StartAtLoginOptions, "program">): void {
  const item = ownItem(o);
  const changed = item ? [...kept(o.env, OPT_OUTS)].filter(([name, value]) => item.env.get(name) !== value) : [];
  if (!item || changed.length === 0) return;
  writeItem(startAtLoginFiles(o.platform, o.home)[0]!, itemText(o.platform, item.program, new Map([...item.env, ...changed])));
}

function writeItem(file: string, text: string): void {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text, { mode: 0o644 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
