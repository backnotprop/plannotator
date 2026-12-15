/**
 * Oh My Pi as a `LaunchHost`: "New Oh My Pi session" in compose's To (#3443). Oh My Pi (`omp`) is built on Pi and
 * loads Plannotator's Pi extension through its Pi compatibility layer, so it is the Pi launcher (inbox-launch-pi.ts)
 * with its own flavor: the same process the Inbox owns (`omp --mode rpc`, stdin held open; RPC mode ends when stdin
 * closes), the same RPC (`get_state`, `abort`, the extension's dialogs answered Cancel), Stop, one writer per session
 * and Open in Terminal's hand-off. Its sessions poll this Inbox as host `pi` (`plugin.host: "oh-my-pi"`), so the
 * root's `to.host` is `pi` (`sessionHost`) and the window names them Oh My Pi from the launch and the runtime.
 *
 * What differs:
 * - The session id is Oh My Pi's own (a UUIDv7; it takes none on argv): read from `get_state` once it is up, and the
 *   thread's name is set over RPC (`set_session_name`; it has no `--name`). A reply to a stopped session starts
 *   `omp --mode rpc --resume <id>`, which reopens its session file with the whole conversation. Oh My Pi writes that
 *   file from its first answer on, so a session stopped before it ever answered has nothing to continue: the
 *   restart says so instead of starting an empty one under another id, and so does the stopped line.
 * - A new start must be a new session: with its Auto Resume setting on, Oh My Pi reopens the newest session in the
 *   folder instead (in RPC mode too). Then the Inbox asks it for a new one (RPC `new_session`) and refuses, with
 *   nothing sent, when it still is not new.
 * - `--resume <id>` may answer as a newer copy of the conversation (another id): the thread moves to it when its
 *   header leads back to the thread's session, and is refused once, for good, when it does not.
 * - The extension is read from Oh My Pi's plugin record (`omp plugin install` writes it): the plugins folder's
 *   `package.json` lists the package in `dependencies`, or `omp plugin link` linked a checkout (a lock entry and a
 *   link in `node_modules`), and `omp-plugins.lock.json` does not turn it off. A `settings.json` `extensions` entry in
 *   its agent dir counts too.
 * - `--allow-home`: Oh My Pi moves a session started in the home folder to a temp folder; the Inbox starts it where
 *   the person picked.
 * - Its model and thinking menus come from its help's `--thinking=<value>` and `omp models --json` (it has no
 *   `--list-models`), each model with its own levels (`parseOmpChoices`). No Rex tab yet; it starts in the background only.
 * - It asks before it acts (its approval mode), and the Inbox answers its other dialogs Cancel: so it starts with
 *   `--config <launch dir>/omp.yml` allowing its own Inbox tool, and with `--approval-mode yolo` when the launch has
 *   full permissions (`ompLaunchArgs`). An Oh My Pi that ends at once with them is started again without them.
 *   What it still asks (the person's own `tools.approval` rules, restricted folders; everything, when it was started
 *   without the flags) comes as an approval `select` (`ompApprovalAnswer`): the Inbox approves that one call when it
 *   is for the Inbox's own tool, and every such call of a launch recorded with full permissions. Any other approval,
 *   on a launch without them, is a card in the thread the person answers (inbox-launch-omp-permission.ts).
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseOmpChoices } from "@plannotator/core/inbox-launch-choice";
import { INBOX_OMP_EXTENSION_INSTALL } from "@plannotator/core/inbox-launch-ready";
import type { InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { INBOX_TOOL_NAME } from "@plannotator/shared/inbox/connection";
import { INBOX_MCP_SERVER_NAME } from "./inbox-agents";
import { INBOX_MCP_TOOLS } from "./inbox-mcp-tool-names";
import { INBOX_HELP_TOOL } from "./inbox-mcp-help";
import { createOmpApprovalCards } from "./inbox-launch-omp-permission";
import { createPiLaunchHost, piExtensionListed, piStoppedNote, type PiLaunchFlavor } from "./inbox-launch-pi";
import type { LaunchHost, LaunchHostContext } from "./inbox-launch-host";

export const OMP = "oh-my-pi" as const;
export const OMP_NAME = "Oh My Pi";
/** The Oh My Pi this was built and checked against (its RPC `get_state`, `set_session_name`, `--resume <id>`). */
export const OMP_LAUNCH_MIN_VERSION = "19.2.1";
/** The extension's package, as Oh My Pi's plugin record names it. */
const EXTENSION = "@plannotator/pi-extension";
/**
 * Why it can't start here, as this computer's refusal puts it ("Oh My Pi can't be started here: <this>. Nothing was
 * sent."): the same fix a linked machine's line gives (`inboxLaunchNotReadyWords`, `plugin_off`).
 */
export const OMP_NOT_INSTALLED = `Plannotator's Pi extension isn't installed for it. Run \`${INBOX_OMP_EXTENSION_INSTALL}\` on this computer, then try again`;
/** How much of `omp models --json` is kept (UTF-16 code units), as OpenCode's list (`OPENCODE_LIST_OUTPUT_CAP`). */
export const OMP_MODELS_OUTPUT_CAP = 16 * 1024 * 1024;
/** How long `omp models --json` may take, as OpenCode's list read (`OPENCODE_LIST_RUN_MS`): a timeout is no lists, asked again later. */
export const OMP_MODELS_RUN_MS = 30_000;
/** The stopped line after an Inbox restart. */
export const OMP_STOPPED_NOTE = piStoppedNote(OMP_NAME);

type Env = (name: string) => string | undefined;

/**
 * A profile name as Oh My Pi takes it (utils dirs.ts `normalizeProfileName`): trimmed; "" and "default" are the
 * default profile; one it would refuse counts as the default too, as its startup reads it (`readProfileFromEnvSafe`).
 */
function ompProfileName(value: string | undefined): string | undefined {
  const name = value?.trim();
  if (!name || name === "default" || name.endsWith(".") || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) return undefined;
  return /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name) ? undefined : name;
}

/** The profile in use: `OMP_PROFILE` when it is set at all (even empty: the default), else `PI_PROFILE` (dirs.ts `resolveProfileEnv`). */
function ompProfile(env: Env): string | undefined {
  const omp = env("OMP_PROFILE");
  return ompProfileName(omp !== undefined ? omp : env("PI_PROFILE"));
}

/** `~/<PI_CONFIG_DIR or .omp>`, and `/profiles/<name>` under it for a profile: Oh My Pi's config root. */
function ompConfigRoot(env: Env, home: string, profile = ompProfile(env)): string {
  const root = join(home, env("PI_CONFIG_DIR") || ".omp");
  return profile ? join(root, "profiles", profile) : root;
}

/**
 * Oh My Pi's agent dir: `<config root>/agent`, or in the default profile `PI_CODING_AGENT_DIR` unless that is the agent dir
 * `PI_PROFILE` derives (a parent's profile, passed down: dirs.ts `resolvePreProfileAgentDir`).
 */
export function ompAgentDir(env: Env, home: string): string {
  const profile = ompProfile(env);
  if (profile) return join(ompConfigRoot(env, home, profile), "agent");
  const override = env("PI_CODING_AGENT_DIR");
  const piProfile = ompProfileName(env("PI_PROFILE"));
  if (override && !(piProfile && override === join(ompConfigRoot(env, home, piProfile), "agent"))) return resolve(override);
  return join(ompConfigRoot(env, home), "agent");
}

/**
 * Oh My Pi's XDG data root (dirs.ts `DirResolver`), or null: on macOS and Linux, with its agent dir the default one,
 * `$XDG_DATA_HOME/omp` (a profile's `$XDG_DATA_HOME/omp/profiles/<name>`) once that folder exists.
 */
function ompXdgData(env: Env, home: string, platform: NodeJS.Platform): string | null {
  const xdg = env("XDG_DATA_HOME");
  if (!xdg || (platform !== "darwin" && platform !== "linux")) return null;
  const profile = ompProfile(env);
  if (ompAgentDir(env, home) !== join(ompConfigRoot(env, home, profile), "agent")) return null;
  const root = profile ? join(xdg, "omp", "profiles", profile) : join(xdg, "omp");
  return existsSync(root) ? root : null;
}

/** Where `omp plugin install` keeps its record (dirs.ts `getPluginsDir`): `<XDG data root>/plugins`, else `<config root>/plugins`. */
export function ompPluginsDirs(env: Env, home: string, platform: NodeJS.Platform = process.platform): string[] {
  const xdg = ompXdgData(env, home, platform);
  return [...(xdg ? [join(xdg, "plugins")] : []), join(ompConfigRoot(env, home), "plugins")];
}

/** Oh My Pi's sessions root (dirs.ts `getSessionsDir`): `<XDG data root>/sessions` (XDG drops the `agent/`), else `<agent dir>/sessions`. */
export function ompSessionsRoot(env: Env, home: string, platform: NodeJS.Platform = process.platform): string {
  const xdg = ompXdgData(env, home, platform);
  return xdg ? join(xdg, "sessions") : join(ompAgentDir(env, home), "sessions");
}

const readJson = (file: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/**
 * Whether Oh My Pi's plugin record in `dir` has Plannotator's Pi extension, as its loader decides (coding-agent
 * extensibility/plugins/loader.ts `collectPluginsAtRoot`): `package.json` lists it in `dependencies` (`bun install
 * <spec>` there, as `omp plugin install` runs it), or `omp-plugins.lock.json` names it (`omp plugin link` links a
 * checkout into `node_modules` and adds no dependency; with a `package.json` there the entry must be that link); either
 * way its own `node_modules/<name>/package.json` must be readable (an install cut short leaves the dependency with no
 * package, and a link to nothing does not count); and the lock does not turn it off: a lock entry whose `enabled` is not
 * truthy is off (`!runtimeState.enabled`; `omp plugin disable` writes `false`).
 */
export function ompPluginInstalled(dir: string): boolean {
  const manifest = join(dir, "package.json");
  const deps = readJson(manifest)?.dependencies;
  const lock = readJson(join(dir, "omp-plugins.lock.json"))?.plugins;
  const listed = !!deps && typeof deps === "object" && Object.hasOwn(deps, EXTENSION);
  const locked = !!lock && typeof lock === "object" && Object.hasOwn(lock, EXTENSION);
  if (!listed && !locked) return false;
  const entry = join(dir, "node_modules", ...EXTENSION.split("/"));
  if (!listed && existsSync(manifest) && !isSymlink(entry)) return false;
  if (readJson(join(entry, "package.json")) === null) return false;
  const state = locked ? (lock as Record<string, unknown>)[EXTENSION] : undefined;
  return !(state && !(state as { enabled?: unknown }).enabled);
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Oh My Pi's default sessions folder for `cwd` (its `computeDefaultSessionDir`): under the temp root `-tmp-<relative>`,
 * under home `-<relative>`, anywhere else `--<absolute>--`, each separator a `-`.
 */
export function ompSessionDirOf(agentDir: string, cwd: string, home: string, temp: string = tmpdir()): string {
  return ompSessionDirIn(join(agentDir, "sessions"), cwd, home, temp);
}

/** The same folder under a sessions root (`ompSessionsRoot`). */
export function ompSessionDirIn(sessionsRoot: string, cwd: string, home: string, temp: string = tmpdir()): string {
  const at = resolve(cwd);
  // Oh My Pi compares canonical paths (links resolved), so the roots are taken as they really are.
  const real = (dir: string) => {
    try {
      return realpathSync(dir);
    } catch {
      return resolve(dir);
    }
  };
  const within = (root: string) => {
    const rel = relative(real(root), at);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)) ? rel : null;
  };
  const encode = (prefix: string, rel: string) => {
    const encoded = rel.replace(/[/\\:]/g, "-");
    return encoded ? (prefix.endsWith("-") ? `${prefix}${encoded}` : `${prefix}-${encoded}`) : prefix;
  };
  const inTemp = within(temp);
  const inHome = within(home);
  const name = inTemp !== null ? encode("-tmp", inTemp) : inHome !== null ? encode("-", inHome) : `--${at.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(resolve(sessionsRoot), name);
}

export const OMP_FLAVOR: PiLaunchFlavor = {
  agent: OMP,
  name: OMP_NAME,
  bin: "omp",
  minVersion: OMP_LAUNCH_MIN_VERSION,
  shellNames: ["PI_CODING_AGENT_DIR", "PI_CONFIG_DIR", "OMP_PROFILE", "PI_PROFILE", "XDG_DATA_HOME", "TMPDIR"],
  ids: "agent",
  // The launch's model and thinking (`choice`) on a resume too, as Pi's: a reply continues on what the thread started with.
  argv: (path, session, _name, choice) => [path, "--mode", "rpc", "--allow-home", ...(session ? ["--resume", session] : []), ...choice],
  // `--session` and `-r` are its other names for `--resume`.
  sessionFlag: "--resume|--session|-r",
  terminalArgs: (session) => ["omp", "--resume", session],
  agentDir: ompAgentDir,
  extension: (env, home, agentDir) => {
    if (ompPluginsDirs(env, home).some(ompPluginInstalled)) return { ok: true };
    let settings: string | null = null;
    try {
      settings = readFileSync(join(agentDir, "settings.json"), "utf8");
    } catch {}
    return piExtensionListed(settings) ? { ok: true } : { ok: false, reason: OMP_NOT_INSTALLED, code: "plugin_off" };
  },
  // Its temp root is the one its process sees: the login's TMPDIR, else /tmp (the folder's header decides what goes).
  // Under its sessions root, which XDG may move (`ompSessionsRoot`).
  sessionDirs: (_agentDir, cwd, home, env) => {
    const root = ompSessionsRoot(env, home);
    return [...new Set([env("TMPDIR"), tmpdir(), "/tmp"].filter((t): t is string => !!t).map((temp) => ompSessionDirIn(root, cwd, home, temp)))];
  },
  choices: true,
  // The models of every provider the person is signed in to, each with all of `toModelJson`'s fields: a big catalog is
  // past the 64 Ki default. A cold cache loads extensions and asks providers, so it gets more time than a help read.
  lists: { help: /--thinking=<value>/, models: ["models", "--json"], runMs: OMP_MODELS_RUN_MS, outputCap: OMP_MODELS_OUTPUT_CAP, parse: parseOmpChoices },
  launchArgs: ompLaunchArgs,
  approval: ompApprovalAnswer,
  cards: (context, respond, steer) => createOmpApprovalCards({ ...context, agent: OMP, name: OMP_NAME, respond, steer }),
};

/**
 * Oh My Pi's approval prompt in RPC mode (its tools/approval.ts `requestApproval`, through rpc-mode.ts
 * `requestRpcSelect`): a `select` whose title's first line is `Allow tool: <tool name>` and whose options end with the
 * approve-this-call-only choice ("Approve Once" beside choices that remember more, else "Approve"), any "for this
 * session" choice, and "Deny".
 */
const OMP_APPROVAL_TITLE = /^Allow tool: (\S+)$/;
/** The approve-this-call-only choices, the first one offered wins: "Approve" is a remembering choice when "Approve Once" is there. */
const OMP_ONCE = ["Approve Once", "Approve"] as const;
/**
 * An MCP tool's name as Oh My Pi gives it (mcp/tool-bridge.ts `createMCPToolName`): `mcp__<server>_<tool>`, each half
 * lowercased with every run of other characters than `a-z0-9_` one `_` (trimmed), and the server's name dropped from
 * the tool's front when it starts with it. Every name here is short of its 64-character cap.
 */
export function ompMcpToolName(server: string, tool: string): string {
  const part = (value: string) => value.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  const s = part(server);
  const t = part(tool);
  return `mcp__${s}_${t.startsWith(`${s}_`) ? t.slice(s.length + 1) : t}`;
}

let inboxMcpNames: Set<string> | null = null;

/**
 * The Inbox MCP server's tools as Oh My Pi names them: each tool it can serve (`INBOX_MCP_TOOLS`, and `inbox_help`)
 * under its server name (`INBOX_MCP_SERVER_NAME`). Made when first asked.
 */
function ompInboxMcpNames(): Set<string> {
  inboxMcpNames ??= new Set([...INBOX_MCP_TOOLS, INBOX_HELP_TOOL].map((tool) => ompMcpToolName(INBOX_MCP_SERVER_NAME, tool)));
  return inboxMcpNames;
}

/**
 * Whether Oh My Pi's tool `name` is the Inbox's own: its extension's tool, or exactly one of the Inbox MCP server's
 * tools (another server whose name merely starts the same is not).
 *
 * Oh My Pi's names can still collide: its prompt gives only the joined name, so a server the person added named
 * `plannotator` with a tool `inbox_send_message`, or `plannotator_inbox_send` with a tool `message`, is
 * `mcp__plannotator_inbox_send_message` exactly as the Inbox's own `send_message`, and is approved as it is. Nothing in
 * the prompt tells them apart (as OpenCode's `plannotator-inbox_*` names, docs/agent-guides/inbox-launch.md).
 */
export function ompInboxTool(name: string): boolean {
  return name === INBOX_TOOL_NAME || ompInboxMcpNames().has(name);
}

/**
 * The answer to an Oh My Pi dialog that is its approval prompt (`OMP_APPROVAL_TITLE`), for a launch recorded `full` or
 * not: its approve-this-call-only choice when the call is the Inbox's own tool, or any tool on a full launch; null for
 * every other dialog (answered Cancel, as before), and when the prompt offers no such choice.
 */
export function ompApprovalAnswer(event: Record<string, unknown>, full: boolean): string | null {
  if (event.method !== "select" || typeof event.title !== "string" || !Array.isArray(event.options)) return null;
  const tool = OMP_APPROVAL_TITLE.exec(event.title.split("\n", 1)[0]!.trim())?.[1];
  if (!tool || (!full && !ompInboxTool(tool))) return null;
  const options = event.options;
  return OMP_ONCE.find((choice) => options.includes(choice)) ?? null;
}

/** The config overlay a launched Oh My Pi gets (`--config`): its own Inbox tool runs without asking. Only that key. */
export const OMP_LAUNCH_CONFIG = `tools:\n  approval:\n    ${INBOX_TOOL_NAME}: allow\n`;

/**
 * Oh My Pi's argv for a launch, after its own: `--config <launch dir>/omp.yml` (`OMP_LAUNCH_CONFIG`; left out when it
 * can't be written), and `--approval-mode yolo` when the launch has full permissions (on a resume too).
 */
export function ompLaunchArgs(launch: Pick<InboxLaunchRecord, "full_permissions">, launchDir: string): string[] {
  const file = join(launchDir, "omp.yml");
  let config: string[] = [];
  try {
    // A Delete while it starts removes the launch's folder after the start (inbox-launch.ts `run`).
    mkdirSync(launchDir, { recursive: true });
    writeFileSync(file, OMP_LAUNCH_CONFIG, { mode: 0o600 });
    config = ["--config", file];
  } catch {
    // Without it the Inbox tool asks as the person's own settings say; never a failed start.
  }
  return [...config, ...(launch.full_permissions === true ? ["--approval-mode", "yolo"] : [])];
}

/** Oh My Pi's host: the Pi launcher with its flavor, its sessions as host `pi`, and no Rex start (not yet). */
export function createOhMyPiLaunchHost(ctx: LaunchHostContext, options: Parameters<typeof createPiLaunchHost>[1] = {}) {
  const { rexCommand: _rex, runsSession: _runs, sessionPids: _pids, ...host } = createPiLaunchHost(ctx, options, OMP_FLAVOR);
  return { ...host, sessionHost: "pi" } satisfies LaunchHost;
}
