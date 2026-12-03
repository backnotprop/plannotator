/**
 * `plannotator zcode-install` (internal): the one place that writes ZCode's
 * user-scope commands, hooks and MCP server.
 *
 * The installers run it after downloading the binary; install.cmd delegates
 * here instead of carrying a PowerShell JSON merge of its own. The merge keeps
 * every unrelated key, removes only entries this command wrote (identified by
 * the plannotator binary plus the zcode origin), and is idempotent.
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

function isManagedHook(hook: unknown): boolean {
  const record = asObject(hook);
  if (!record) return false;
  const command = typeof record.command === "string" ? record.command : "";
  const name = basename(command.replace(/\\/g, "/")).toLowerCase().replace(/\.exe$/, "");
  if (name !== "plannotator") return false;
  const args = Array.isArray(record.args) ? record.args.filter((value): value is string => typeof value === "string") : [];
  return args.includes("zcode");
}

function processHook(binary: string, args: string[], timeoutMs: number): Record<string, unknown> {
  return { type: "process", command: binary, args, timeoutMs };
}

function mergeConfig(path: string, binary: string): Record<string, unknown> {
  let config: Record<string, unknown> = {};
  if (existsSync(path)) {
    const contents = readFileSync(path, "utf8");
    // A file ZCode created but never wrote (0 bytes) is not corrupt input:
    // read it as no settings.
    const parsed: unknown = contents.trim() === "" ? {} : JSON.parse(contents);
    const record = asObject(parsed);
    if (!record) throw new Error(`${path} is not a JSON object`);
    config = record;
  }

  const hooks = objectSection(config.hooks, path, "hooks");
  config.hooks = hooks;
  hooks.enabled = true;
  const events = objectSection(hooks.events, path, "hooks.events");
  hooks.events = events;

  for (const [eventName, value] of Object.entries(events)) {
    // A value of another type is not ours to rewrite (the uninstaller leaves
    // it alone too); leave it exactly as it was.
    if (!Array.isArray(value)) continue;
    const kept: unknown[] = [];
    for (const group of value) {
      const record = asObject(group);
      if (!record || !Array.isArray(record.hooks)) {
        kept.push(group);
        continue;
      }
      const remaining = record.hooks.filter((hook) => !isManagedHook(hook));
      if (remaining.length === record.hooks.length) {
        kept.push(group);
        continue;
      }
      const extraKeys = Object.keys(record).filter((key) => key !== "matcher" && key !== "hooks");
      if (remaining.length === 0 && extraKeys.length === 0) continue;
      kept.push({ ...record, hooks: remaining });
    }
    if (kept.length === 0) delete events[eventName];
    else events[eventName] = kept;
  }

  const groups: Record<string, Record<string, unknown>> = {
    PreToolUse: { matcher: "EnterPlanMode", hooks: [processHook(binary, ["--origin", "zcode", "improve-context"], CACHE_TIMEOUT_MS)] },
    PermissionRequest: { matcher: "ExitPlanMode", hooks: [processHook(binary, ["--origin", "zcode"], HOOK_TIMEOUT_MS)] },
    SessionStart: { matcher: "compact", hooks: [processHook(binary, ["--origin", "zcode", "zcode-session-start"], CACHE_TIMEOUT_MS)] },
    Stop: { hooks: [processHook(binary, ["--origin", "zcode", "zcode-stop-cache"], CACHE_TIMEOUT_MS)] },
  };
  for (const [eventName, group] of Object.entries(groups)) {
    const existing = events[eventName];
    // The four events this command owns must be arrays: rewriting another
    // type would destroy what the person (or another tool) put there.
    if (existing !== undefined && !Array.isArray(existing)) {
      throw new Error(`${path}: hooks.events.${eventName} is not an array; left the file unchanged`);
    }
    events[eventName] = [...(existing ?? []), group];
  }

  const mcp = objectSection(config.mcp, path, "mcp");
  config.mcp = mcp;
  const servers = objectSection(mcp.servers, path, "mcp.servers");
  mcp.servers = servers;
  servers["plannotator-inbox"] = {
    type: "stdio",
    command: binary,
    args: ["inbox", "mcp"],
    enabled: true,
    timeoutMs: 60000,
  };

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
  return config;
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
    mergeConfig(options.config, options.binary);
    console.log(`Configured ZCode hooks and the plannotator-inbox MCP server in ${options.config}.`);
    if (options.commandsSource && options.commandsDest) {
      installCommands(options.commandsSource, options.commandsDest, options.binary);
    }
    if (options.pluginSource && options.pluginDest) {
      installPlugin(options.pluginSource, options.pluginDest);
    }
    console.log("ZCode configuration hooks are enabled; the plan review runs inline and the Stop hook only caches the reply.");
    console.log("To remove them later: plannotator uninstall");
    return 0;
  } catch (error) {
    console.error(`zcode-install: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
