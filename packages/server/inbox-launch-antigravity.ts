/**
 * Google Antigravity as a `LaunchHost` (inbox-launch-host.ts): "New Antigravity session" in compose's To.
 *
 * The ACP host Vibe uses (inbox-launch-acp.ts), with Antigravity's terms: one `agy acp` per launched session, in its
 * folder, with the person's own login env through the launch filter (their own agy sign-in, settings and MCP
 * servers). `initialize`, `session/new { cwd, mcpServers: [the Inbox's own MCP server] }`; the root and every reply
 * go in as `session/prompt` through the wake (inbox-vibe-wake.ts); Stop is `session/cancel`, then stdin closes; a
 * reply after it ended (or after an Inbox restart) starts a new `agy acp` that `session/load`s it.
 *
 * Identity: the real agy (1.5.26) runs BOTH the person's own `plannotator-inbox` entry from its own config and the
 * MCP server passed in `session/new`; it names the second `plannotator-inbox_<suffix>` (its form for a second server of
 * the same name). The person's own entry is passed nothing, so the session's identity goes in the `agy acp` process's
 * own env (`antigravitySpawnEnv`: the Inbox's id for the session and the Inbox's data dir), which the MCP servers agy
 * starts inherit, that entry included; the passed server carries the same two, so either one's calls are filed the same.
 *
 * A session the Inbox did NOT start (the App, the IDE, an agy the person ran) keeps the existing way in: the
 * agentapi wake and its hand-over (inbox-antigravity-wake.ts). The two never meet: a started session's MCP server
 * carries INBOX_ANTIGRAVITY_SESSION_ENV, and the shim drops Antigravity's `_meta` conversation keys from its calls.
 *
 * macOS and Linux only for now: To never offers it on Windows.
 *
 * What is not known without a real install is kept in one small function each, below: (a) the conversation id a
 * session's id names, (b) a refused `mcpServers`, (e) the signed-out error, (f) the oldest agy, (g) the model and
 * thinking lists and how a pick is set, and the title update.
 * (c), a prompt during a turn, goes into that turn (agy 1.5.30, seen: inbox-launch-acp.ts, Send now). (d) is in
 * inbox-launch-antigravity-permission.ts.
 */

import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { inboxLaunchTokenOk } from "@plannotator/core/inbox-launch-choice";
import { readEffortSelect, readModelSelect } from "@plannotator/acp-client/client";
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import { probeAcpReviewChoices, type AcpReviewChoices } from "./acp-review";
import { findCli } from "@plannotator/shared/cli-lookup";
import { INBOX_ANTIGRAVITY_HOST, INBOX_ANTIGRAVITY_LAUNCH_MIN_VERSION, INBOX_ANTIGRAVITY_NAME, INBOX_ANTIGRAVITY_SESSION_ENV, INBOX_MUSE_SESSION_ENV, INBOX_QWEN_SESSION_ENV, INBOX_T3_THREAD_ENV } from "@plannotator/core/inbox-types";
import { envPathOf, pathFoldersOf } from "./env-path";
import { agentVersionRun, createAgentEnvironmentFor, INBOX_MCP_SERVER_NAME, runUntilExit } from "./inbox-agents";
import { ANTIGRAVITY_USAGE_ARGV, ANTIGRAVITY_USAGE_ENV, ANTIGRAVITY_USAGE_MIN_VERSION } from "./inbox-antigravity-usage";
import { runFolder } from "./inbox-claude-usage";
import { createAcpLaunchHost, type AcpAgentSpec, type AcpRpc } from "./inbox-launch-acp";
import { ANTIGRAVITY_PERMISSION_AGENT } from "./inbox-launch-antigravity-permission";
import { shellQuote, versionAtLeast } from "./inbox-launch-claude";
import { launchChoiceCache, type LaunchChoiceLists } from "./inbox-launch-choice";
import { launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { launchTurnErrorNote, type LaunchAvailability, type LaunchHost, type LaunchHostContext } from "./inbox-launch-host";
import { createVibePermissions } from "./inbox-launch-vibe-permission";

/**
 * The off switch (docs/agent-guides/environment.md): a new start may name Antigravity unless the Inbox server runs with
 * this set to an off value (`0`, `false`, `off`, `disabled`, any case, spaces ignored). Unset or anything else: on
 * (`offered`). No setting in the UI.
 */
export const INBOX_ANTIGRAVITY_LAUNCH_ENV = "PLANNOTATOR_ANTIGRAVITY_LAUNCH";
const ANTIGRAVITY_LAUNCH_OFF = new Set(["0", "false", "off", "disabled"]);
export const antigravityLaunchOn = (env: Readonly<Record<string, string | undefined>> = process.env): boolean => !ANTIGRAVITY_LAUNCH_OFF.has(env[INBOX_ANTIGRAVITY_LAUNCH_ENV]?.trim().toLowerCase() ?? "");

/** The run line's cause when agy has no sign-in (Vibe's VIBE_SIGNED_OUT, the agent and its command changed). */
export const ANTIGRAVITY_SIGNED_OUT = "Antigravity isn't signed in. Run agy in Terminal, then try again.";
/** The run line's cause when agy is too old for a start from the Inbox (the not-ready line's words, inbox-launch-ready.ts). */
export const ANTIGRAVITY_TOO_OLD = "Antigravity is too old to start from the Inbox. Update Antigravity, then try again.";
/** The stopped line's words (`stoppedNote`) when this Inbox never ran the session's process (Vibe's, the name changed). */
export const ANTIGRAVITY_STOPPED_NOTE = "The Inbox restarted, which ended it. Your reply continues it.";

// ── The unknowns, one function each ──

/**
 * UNKNOWN (e): agy's error for no credentials. Its ACP page: requests fail with "Authentication required" (code
 * -32000). Both the code and words about sign-in are needed: -32000 is JSON-RPC's generic server error.
 */
export function antigravitySignedOut(code: number | null, message: string): boolean {
  return code === -32000 && /auth|credential|sign.?in|log.?in/i.test(message);
}

/**
 * UNKNOWN (b): whether `session/new` takes `mcpServers`. ASSUMPTION: an agy that refuses the parameter answers
 * "invalid params" (-32602) naming `mcpServers`: "too old", as the Inbox's tools would not be there, and no
 * per-workspace `.agents/mcp_config.json` is written instead. Any other error, one of the person's own MCP servers
 * failing included, is the engine's own words on the "didn't start" line.
 */
export function antigravityRefusedStart(code: number | null, message: string): boolean {
  return code === -32602 && /mcp_?servers/i.test(message);
}

/**
 * UNKNOWN (f): the oldest agy. ASSUMPTION: `initialize` may name its version (`agentInfo.version`, as ACP defines
 * it); older than INBOX_ANTIGRAVITY_LAUNCH_MIN_VERSION is too old. No version named: taken (never `agy --version`).
 */
export function antigravityTooOld(initialized: AcpRpc): boolean {
  const version = typeof initialized.agentInfo?.version === "string" ? /\d+\.\d+(?:\.\d+)?/.exec(initialized.agentInfo.version)?.[0] : undefined;
  return !!version && !versionAtLeast(version, INBOX_ANTIGRAVITY_LAUNCH_MIN_VERSION);
}

/**
 * UNKNOWN (a): the conversation id an ACP session id names, for `agy --conversation`. ASSUMPTION: the same id. The
 * Inbox's own identity does not hang on it: a started session's calls are filed under the Inbox's id
 * (INBOX_ANTIGRAVITY_SESSION_ENV), whatever conversation id their `_meta` names.
 */
export function antigravityConversationOf(sessionId: string): string {
  return sessionId;
}

/**
 * The session's own title, from an ACP `session_info_update` (Antigravity: "Conversation titles update automatically
 * as the session progresses"), or null. ASSUMPTION: agy sends ACP's update with `title`.
 */
export function antigravityTitleOf(update: AcpRpc): string | null {
  if (update.sessionUpdate !== "session_info_update") return null;
  const title = typeof update.title === "string" ? update.title.replace(/\s+/g, " ").trim() : "";
  return title ? title.slice(0, 200) : null;
}

/**
 * UNKNOWN (g): agy's model and thinking lists. ASSUMPTION: ACP's session config options, the shape the code review's
 * read was checked against on a real agy (2026-12-07) and T3 Code reads (its AntigravityProvider): a `model` select and
 * a thinking select (`thought_level`), read from a session that is made and never prompted. The thinking levels are
 * the session's current model's.
 */
export function antigravityChoicesOf(read: AcpReviewChoices | null): LaunchChoiceLists | null {
  const ids = (list: { id: string }[]) => [...new Set(list.map((o) => o.id).filter(inboxLaunchTokenOk))];
  const models = ids(read?.models ?? []);
  const efforts = ids(read?.efforts ?? []);
  return models.length > 0 || efforts.length > 0 ? { models, efforts, effort_word: "Thinking" } : null;
}

/**
 * UNKNOWN (g), the pick: set on the session with `session/set_config_option`, the model first (its answer's options
 * then hold that model's levels), then the effort. Asked on every `session/new` and `session/load` whose answer lists
 * the select, and only when its current value differs, so a resume keeps the launch's pick. A value the session does
 * not offer, or a refused set, leaves agy's own: the start goes on and the start log says so.
 */
export async function antigravityChoose(answer: AcpRpc, choice: { model?: string; effort?: string }, set: (configId: string, value: string) => Promise<AcpRpc>): Promise<string | null> {
  let options = Array.isArray(answer.configOptions) ? (answer.configOptions as SessionConfigOption[]) : [];
  const said: string[] = [];
  for (const [what, value, read] of [["model", choice.model, readModelSelect], ["thinking", choice.effort, readEffortSelect]] as const) {
    if (!value) continue;
    const select = read(options);
    if (!select?.options.some((o) => o.value === value)) {
      said.push(`${what} ${value} not offered: agy's own`);
      continue;
    }
    if (select.current === value) continue;
    try {
      const next = (await set(select.configId, value))?.configOptions;
      if (Array.isArray(next)) options = next as SessionConfigOption[];
      said.push(`${what} ${value} set`);
    } catch (error) {
      said.push(`${what} ${value} refused (${error instanceof Error ? error.message : String(error)}): agy's own`);
    }
  }
  return said.length > 0 ? said.join("; ") : null;
}

/** How long the throwaway `agy acp` that reads the lists may run (it starts the person's MCP servers too). */
const CHOICES_RUN_MS = 15_000;

/** The list cache's key: agy's real file and its size and modification time, so an update reads them again (nothing is run for it). */
function agyKey(path: string): string | null {
  try {
    const real = realpathSync(path);
    const stat = statSync(real);
    return `${real}@${stat.size}:${stat.mtimeMs}`;
  } catch {
    return null;
  }
}

/**
 * agy's own switch for no approvals (`agy acp --help`: "Auto-approve all tool permission requests"): on argv when the
 * launch has full permissions, at start and on every resume.
 */
export const ANTIGRAVITY_SKIP_PERMISSIONS_FLAG = "--dangerously-skip-permissions";

/** `agy acp`, with the skip-permissions flag when `full`. */
export const antigravityArgv = (path: string, full: boolean): string[] => (full ? [path, "acp", ANTIGRAVITY_SKIP_PERMISSIONS_FLAG] : [path, "acp"]);

/** The words a command-line parser uses to refuse a flag (Cobra, Go's `flag`, clap, commander, yargs, optparse). */
const FLAG_REFUSAL = /unknown (?:flag|option|argument)|unexpected argument|unrecognized|flag provided but not defined|no such option/i;
const FLAG_NAME = ANTIGRAVITY_SKIP_PERMISSIONS_FLAG.replace(/^-+/, "");

/**
 * ASSUMPTION: an agy older than the flag ends before `initialize` with a usage error that refuses it on one line
 * (Cobra's `unknown flag: --dangerously-skip-permissions`, clap's `unexpected argument '--dangerously-skip-permissions'`,
 * Go's `flag provided but not defined: -dangerously-skip-permissions`). Both the flag's name and a refusal on the same
 * line: usage text that only lists the flag under another startup error (signed out, a config error) is no refusal.
 */
export function antigravityRefusedFullFlag(stderr: string): boolean {
  return stderr.split(/\r?\n/).some((line) => line.toLowerCase().includes(FLAG_NAME) && FLAG_REFUSAL.test(line));
}

// ── Pure helpers ──

/** `agy`'s absolute path on `env`'s PATH (never in `folder`), as Vibe's lookup; null on Windows (not offered there). */
export function findAgy(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, folder?: string): string | null {
  if (platform === "win32") return null;
  const project = folder && isAbsolute(folder) ? resolve(folder) : null;
  const pathValue = pathFoldersOf(envPathOf(env, platform), platform)
    .filter((entry) => !project || !isAbsolute(entry) || resolve(entry) !== project)
    .join(":");
  return findCli("agy", { platform, pathValue, loginFolders: [], folders: [] })?.file ?? null;
}

/** The Inbox MCP server a started session runs (ACP `McpServerStdio`), named for `session`, with the data dir. */
export function antigravityInboxMcpServer(selfCommand: readonly string[], session: string, dataDir: string) {
  const [command = "plannotator", ...args] = selfCommand;
  return {
    name: INBOX_MCP_SERVER_NAME,
    command,
    args: [...args, "inbox", "mcp"],
    env: [
      { name: INBOX_ANTIGRAVITY_SESSION_ENV, value: session },
      { name: "PLANNOTATOR_DATA_DIR", value: dataDir },
    ],
  };
}

/**
 * The `agy acp` process env: the login env through the launch filter (which drops every `PLANNOTATOR_*` name), then
 * the session's identity (INBOX_ANTIGRAVITY_SESSION_ENV) and the Inbox's data dir, so the MCP servers agy starts from
 * the person's own config (it ignores the one passed in `session/new`) inherit them. Set on every process, a resume's
 * `session/load` included. The other hosts' markers the shim reads before this one (`inboxHostSessionFromEnv`: T3
 * Code's, Qwen Code's, Muse's) go, so an Inbox started from such a session's shell never files agy's calls as that
 * session. Only here: the launch filter keeps them for the other agents.
 */
export function antigravitySpawnEnv(login: Readonly<LaunchEnv>, _model: string | undefined, identity: { session: string; dataDir: string }): LaunchEnv {
  const env = launchSpawnEnv(login);
  for (const name of OUTRANKING_MARKERS) delete env[name];
  return { ...env, [INBOX_ANTIGRAVITY_SESSION_ENV]: identity.session, PLANNOTATOR_DATA_DIR: identity.dataDir };
}
const OUTRANKING_MARKERS = [INBOX_T3_THREAD_ENV, INBOX_QWEN_SESSION_ENV, INBOX_MUSE_SESSION_ENV] as const;

/** How long `agy --version` may take, for the usage read. */
const VERSION_MS = 10_000;

/** What Copy attach command copies: the conversation, in agy, in its folder. */
export function antigravityAttachCommand(folder: string, ref: string): string {
  return `cd ${shellQuote(folder)} && agy --conversation ${shellQuote(antigravityConversationOf(ref))}`;
}

/** Open in Terminal while the Inbox's `agy acp` `pid` runs: it waits for that process to end. */
export function antigravityHandoffCommand(folder: string, ref: string, pid: number): string {
  return `/bin/sh -c ${shellQuote(`cd ${shellQuote(folder)} || exit 1; while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; agy --conversation ${shellQuote(antigravityConversationOf(ref))}`)}`;
}

/** A turn's stop reason the person should hear about (Vibe's words, the name changed). */
export function antigravityStopNote(stopReason: unknown): string | null {
  if (stopReason === "refusal") return launchTurnErrorNote(INBOX_ANTIGRAVITY_NAME, "the model refused to answer");
  if (stopReason === "max_tokens") return launchTurnErrorNote(INBOX_ANTIGRAVITY_NAME, "it reached its token limit");
  if (stopReason === "max_turn_requests") return launchTurnErrorNote(INBOX_ANTIGRAVITY_NAME, "it reached its turn limit");
  return null;
}

/** Antigravity as a `LaunchHost`; `close` ends every process it owns. The options are for tests. */
export function createAntigravityLaunchHost(ctx: LaunchHostContext & { sessionTitle?: (session: string, title: string) => void }, options: { readyMs?: number; requestMs?: number; interruptMs?: number } = {}) {
  const spec: AcpAgentSpec = {
    agent: INBOX_ANTIGRAVITY_HOST,
    name: INBOX_ANTIGRAVITY_NAME,
    program: "agy acp",
    notePrefix: "antigravity",
    shellNames: [],
    find: findAgy,
    argv: antigravityArgv,
    fullFlagRefused: antigravityRefusedFullFlag,
    spawnEnv: antigravitySpawnEnv,
    choose: antigravityChoose,
    mcpServer: antigravityInboxMcpServer,
    initialized: (result) => (antigravityTooOld(result) ? ANTIGRAVITY_TOO_OLD : null),
    startFailure: (code, message) => (antigravitySignedOut(code, message) ? ANTIGRAVITY_SIGNED_OUT : antigravityRefusedStart(code, message) ? ANTIGRAVITY_TOO_OLD : null),
    steers: true,
    closeSession: false,
    stopNote: antigravityStopNote,
    onUpdate: (p, update) => {
      const title = antigravityTitleOf(update);
      if (title) ctx.sessionTitle?.(p.session, title);
    },
    attachCommand: antigravityAttachCommand,
    handoffCommand: antigravityHandoffCommand,
    freshCommand: (folder) => `cd ${shellQuote(folder)} && agy`,
    stopped: {
      itself: (code) => `Antigravity ended on its own (exit ${code ?? "unknown"}). Your reply continues it.`,
      handoff: "It was opened in Terminal. Your reply continues it here once Antigravity there has quit.",
      restarted: ANTIGRAVITY_STOPPED_NOTE,
    },
    permissions: (context) => createVibePermissions(context, ANTIGRAVITY_PERMISSION_AGENT),
  };
  const host = createAcpLaunchHost(ctx, spec, options);
  let choiceKey: string | null = null;
  const choiceLists = launchChoiceCache(async () => {
    const e = await ctx.environment();
    const path = findAgy(e.platform, e.env);
    if (!path) return null;
    const env = launchSpawnEnv(e.env as LaunchEnv);
    for (const name of OUTRANKING_MARKERS) delete env[name];
    return antigravityChoicesOf(await probeAcpReviewChoices(antigravityArgv(path, false), ctx.homeDir, env, CHOICES_RUN_MS));
  });
  return {
    ...host,
    /** Named by a new start unless the off switch is set (`antigravityLaunchOn`, the server's own env). */
    offered: () => antigravityLaunchOn(),
    /**
     * `agy` on the plain env's PATH, on macOS or Linux; whatever the switch says, so a session started before it was
     * turned off reads as before. Its version is read at start (`initialize`), never by running it here.
     */
    async available(): Promise<LaunchAvailability> {
      if (ctx.platform === "win32") return { ok: false, missing: true, reason: "Antigravity starts from the Inbox on macOS and Linux only", code: "missing" };
      const e = await ctx.environment();
      const path = findAgy(e.platform, e.env);
      if (!path) return { ok: false, missing: true, reason: "agy is not on the Inbox's PATH", code: "missing" };
      choiceKey = agyKey(path);
      return { ok: true, version: "" };
    },
    /** agy's own model and thinking lists (`antigravityChoicesOf`), read once per agy file. */
    choices: () => choiceLists(choiceKey),
    /**
     * Its usage read, `agy usage` (inbox-antigravity-usage.ts), in the home folder; never killed before `hardLimitMs`,
     * since `agy` may be renewing its sign-in. Its version is asked first: an older `agy` has no such command.
     */
    async usageRun(hardLimitMs: number) {
      const plain = await ctx.environment();
      const path = findAgy(plain.platform, plain.env);
      if (!path) return null;
      const env = { ...plain.env, ...ANTIGRAVITY_USAGE_ENV };
      const e = createAgentEnvironmentFor({ platform: plain.platform, homeDir: plain.homeDir, env });
      const cwd = runFolder(e);
      const version = /\d+\.\d+\.\d+/.exec((await agentVersionRun(e, path, { timeoutMs: VERSION_MS, cwd })).stdout)?.[0];
      if (!version) return { exitCode: 1, timedOut: false, stdout: "", stderr: "" };
      if (!versionAtLeast(version, ANTIGRAVITY_USAGE_MIN_VERSION)) return "old" as const;
      return runUntilExit(ANTIGRAVITY_USAGE_ARGV(path), env, hardLimitMs, { cwd });
    },
  } satisfies LaunchHost;
}
