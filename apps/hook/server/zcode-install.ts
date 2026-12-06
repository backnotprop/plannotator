/**
 * `plannotator zcode-install` (internal): the one place that writes ZCode's
 * user-scope commands, hooks and MCP server.
 *
 * The installers run it after downloading the binary; install.cmd delegates
 * here instead of carrying a PowerShell JSON merge of its own. The merge keeps
 * every unrelated key and every entry the person changed, adds only its own
 * entries (see mergeConfig), and is idempotent.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const MANAGED_MARKER = "plannotator-managed";
const HOOK_TIMEOUT_MS = 345600000;
const CACHE_TIMEOUT_MS = 5000;

interface Options {
  config: string;
  binary: string;
  commandsSource?: string;
  commandsDest?: string;
  pluginSource?: string;
  pluginDest?: string;
}

function parseOptions(argv: string[]): Options | string {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (!argument.startsWith("--")) return `Unexpected argument: ${argument}`;
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) return `Missing value for ${argument}`;
    values.set(argument, value);
    index += 1;
  }

  const config = values.get("--config");
  const binary = values.get("--binary");
  if (!config) return "Missing --config <path>";
  if (!binary) return "Missing --binary <path>";

  const commandsSource = values.get("--commands-source");
  const commandsDest = values.get("--commands-dest");
  if (!!commandsSource !== !!commandsDest) return "--commands-source and --commands-dest go together";
  const pluginSource = values.get("--plugin-source");
  const pluginDest = values.get("--plugin-dest");
  if (!!pluginSource !== !!pluginDest) return "--plugin-source and --plugin-dest go together";

  return {
    config: resolve(config),
    binary: resolve(binary),
    ...(commandsSource && commandsDest && {
      commandsSource: resolve(commandsSource),
      commandsDest: resolve(commandsDest),
    }),
    ...(pluginSource && pluginDest && {
      pluginSource: resolve(pluginSource),
      pluginDest: resolve(pluginDest),
    }),
  };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A section of the config as an object: absent reads as empty, and a value of
 * another type is refused before anything is written, so the file stays as it
 * was instead of losing what the person put there.
 */
function objectSection(value: unknown, path: string, name: string): Record<string, unknown> {
  if (value === undefined) return {};
  const record = asObject(value);
  if (!record) throw new Error(`${path}: ${name} is not a JSON object; left the file unchanged`);
  return record;
}

/** A command run by a plannotator binary (any folder, `.exe` or not). */
function isPlannotatorCommand(command: unknown): boolean {
  if (typeof command !== "string" || !command) return false;
  return basename(command.replace(/\\/g, "/")).toLowerCase().replace(/\.exe$/, "") === "plannotator";
}

function stringArgs(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : null;
}

function sameArgs(a: readonly string[] | null, b: readonly string[]): boolean {
  return !!a && a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * The hooks this command writes, by event. An entry is ours when its command
 * is a plannotator binary and its args are exactly these; the uninstaller
 * (packages/server/uninstall.ts) removes only such entries.
 */
export const ZCODE_MANAGED_HOOKS = [
  { event: "PreToolUse", matcher: "EnterPlanMode", args: ["--origin", "zcode", "improve-context"], timeoutMs: CACHE_TIMEOUT_MS },
  { event: "PermissionRequest", matcher: "ExitPlanMode", args: ["--origin", "zcode"], timeoutMs: HOOK_TIMEOUT_MS },
  { event: "SessionStart", matcher: "compact", args: ["--origin", "zcode", "zcode-session-start"], timeoutMs: CACHE_TIMEOUT_MS },
  { event: "Stop", matcher: undefined, args: ["--origin", "zcode", "zcode-stop-cache"], timeoutMs: CACHE_TIMEOUT_MS },
] as const;

type MergeNote = string;

/**
 * Add Plannotator's entries to ZCode's config.json, the way the installer
 * treats the other hosts' configs: only our own entries are added; an entry
 * of ours already there keeps every field the person set and gets only the
 * binary's current path; a Plannotator entry the person wrote or changed is
 * left as it is (and ours is not added beside it); no global switch is
 * turned on that the person turned off (`hooks.enabled: false` stays); a
 * file that is not a JSON object is left untouched. Running it twice
 * changes nothing the second time.
 */
function mergeConfig(path: string, binary: string): { notes: MergeNote[]; changed: boolean } {
  const notes: MergeNote[] = [];
  // Set only when an entry is added or one of ours gets a new binary path; a
  // file that already holds all of ours is not rewritten.
  let changed = false;
  let config: Record<string, unknown> = {};
  let before = "";
  if (existsSync(path)) {
    before = readFileSync(path, "utf8");
    // A file ZCode created but never wrote (0 bytes) is not corrupt input:
    // read it as no settings.
    const parsed: unknown = before.trim() === "" ? {} : JSON.parse(before);
    const record = asObject(parsed);
    if (!record) throw new Error(`${path} is not a JSON object; left the file unchanged`);
    config = record;
  }

  const hooks = objectSection(config.hooks, path, "hooks");
  const events = objectSection(hooks.events, path, "hooks.events");
  // The four events this command writes must be arrays: rewriting another
  // type would destroy what the person (or another tool) put there.
  for (const managed of ZCODE_MANAGED_HOOKS) {
    const existing = events[managed.event];
    if (existing !== undefined && !Array.isArray(existing)) {
      throw new Error(`${path}: hooks.events.${managed.event} is not an array; left the file unchanged`);
    }
  }
  const mcp = objectSection(config.mcp, path, "mcp");
  const servers = objectSection(mcp.servers, path, "mcp.servers");

  // hooks.enabled: absent reads as not chosen, and ZCode runs no hooks
  // without it, so it is set; an explicit value (false included) is the
  // person's and stays.
  if (hooks.enabled === undefined) {
    hooks.enabled = true;
    changed = true;
  } else if (hooks.enabled === false) notes.push(`ZCode hooks are turned off in ${path} (hooks.enabled is false); Plannotator left that setting as it is.`);

  for (const managed of ZCODE_MANAGED_HOOKS) {
    const groups = (events[managed.event] as unknown[] | undefined) ?? [];
    let ours = false;
    let custom = false;
    for (const group of groups) {
      const record = asObject(group);
      if (!record || !Array.isArray(record.hooks)) continue;
      for (const hook of record.hooks) {
        const entry = asObject(hook);
        if (!entry || !isPlannotatorCommand(entry.command)) continue;
        if (sameArgs(stringArgs(entry.args), managed.args)) {
          if (entry.command !== binary) changed = true;
          entry.command = binary;
          ours = true;
        } else {
          custom = true;
        }
      }
    }
    if (custom && !ours) {
      notes.push(`ZCode already runs Plannotator on ${managed.event} in ${path}; left that entry as it is.`);
      continue;
    }
    if (ours) continue;
    const hook = { type: "process", command: binary, args: [...managed.args], timeoutMs: managed.timeoutMs };
    groups.push(managed.matcher ? { matcher: managed.matcher, hooks: [hook] } : { hooks: [hook] });
    events[managed.event] = groups;
    changed = true;
  }

  const inbox = asObject(servers["plannotator-inbox"]);
  if (servers["plannotator-inbox"] === undefined) {
    servers["plannotator-inbox"] = {
      type: "stdio",
      command: binary,
      args: ["inbox", "mcp"],
      enabled: true,
      timeoutMs: 60000,
    };
    changed = true;
  } else if (inbox && isPlannotatorCommand(inbox.command) && sameArgs(stringArgs(inbox.args), ["inbox", "mcp"])) {
    // Ours: only the path moves; `enabled` and the rest stay the person's.
    if (inbox.command !== binary) changed = true;
    inbox.command = binary;
  } else {
    notes.push(`${path} already has a plannotator-inbox MCP server; left it as it is.`);
  }

  if (Object.keys(events).length > 0) hooks.events = events;
  if (Object.keys(hooks).length > 0) config.hooks = hooks;
  if (Object.keys(servers).length > 0) mcp.servers = servers;
  if (Object.keys(mcp).length > 0) config.mcp = mcp;

  if (changed) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
  }
  return { notes, changed };
}

/** A path as one shell word: single quotes, with a literal ' written as '\''. */
function shellQuote(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command files name `plannotator` for the plugin (marketplace installs
 * need it on PATH). The installer knows the binary's absolute path, so the
 * copies it writes use that instead: ZCode Desktop is a GUI process whose
 * Bash tool may not see the shell's PATH.
 */
function withBinaryPath(markdown: string, binary: string): string {
  const quoted = shellQuote(binary);
  return markdown.replace(/^plannotator(?= (?:--origin zcode|inbox) )/gm, () => quoted);
}

function installCommands(source: string, destination: string, binary: string): number {
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    console.error(`zcode-install: commands source not found: ${source}`);
    return 0;
  }
  mkdirSync(destination, { recursive: true });
  let copied = 0;
  for (const name of readdirSync(source)) {
    if (!/^plannotator-.*\.md$/.test(name)) continue;
    const from = join(source, name);
    if (!statSync(from).isFile()) continue;
    const to = join(destination, name);
    if (existsSync(to) && !readFileSync(to, "utf8").includes(MANAGED_MARKER)) {
      console.log(`zcode-install: ${to} exists without the Plannotator marker; left it unchanged.`);
      continue;
    }
    writeFileSync(to, withBinaryPath(readFileSync(from, "utf8"), binary));
    copied += 1;
  }
  console.log(`Installed ZCode commands to ${destination} (${copied}).`);
  return copied;
}

function installPlugin(source: string, destination: string): void {
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    console.error(`zcode-install: plugin source not found: ${source}`);
    return;
  }
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true });
  console.log(`Copied the ZCode plugin source to ${destination}.`);
}

const USAGE = [
  "Usage:",
  "  plannotator zcode-install --config <path> --binary <path>",
  "    [--commands-source <dir> --commands-dest <dir>]",
  "    [--plugin-source <dir> --plugin-dest <dir>]",
].join("\n");

/** Runs the command; returns the process exit code. */
export function runZcodeInstall(argv: string[]): number {
  // Also the installers' capability probe: a release that predates this
  // subcommand exits non-zero at the unknown-command guard, so the installers
  // never call it and never block on an old binary's hook stdin.
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const options = parseOptions(argv);
  if (typeof options === "string") {
    console.error(`zcode-install: ${options}`);
    return 1;
  }

  try {
    const { notes, changed } = mergeConfig(options.config, options.binary);
    if (changed) console.log(`Configured ZCode hooks and the plannotator-inbox MCP server in ${options.config}.`);
    for (const note of notes) console.log(note);
    if (options.commandsSource && options.commandsDest) {
      installCommands(options.commandsSource, options.commandsDest, options.binary);
    }
    if (options.pluginSource && options.pluginDest) {
      installPlugin(options.pluginSource, options.pluginDest);
    }
    console.log("To remove them later: plannotator uninstall");
    return 0;
  } catch (error) {
    console.error(`zcode-install: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
