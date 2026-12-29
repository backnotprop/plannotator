/**
 * Meta's Muse Code as a `LaunchHost` (inbox-launch-host.ts): "New Muse Code session" in compose's To, wherever `muse`
 * is on the PATH. On by default (the owner, 2026-12-10: "definitely need Muse").
 *
 * The ACP host Vibe and Antigravity use (inbox-launch-acp.ts), with Muse's terms: one `muse acp` per launched session,
 * in its folder, with the person's own login env through the launch filter (their own Muse sign-in, settings and MCP
 * servers). `initialize`, `session/new { cwd, mcpServers: [the Inbox's own MCP server] }`; the root and every reply go
 * in as `session/prompt` through the wake (inbox-vibe-wake.ts, Muse's claim folder); Stop is `session/cancel`, then
 * stdin closes; a reply after it ended (or after an Inbox restart) starts a new `muse acp` that `session/load`s it.
 * `muse serve` is Meta's own protocol (MSP), not ACP: never used.
 *
 * Identity: Muse clears an MCP server's env but for the entry's own `env`, so the session's identity goes in the
 * passed entry's env (INBOX_MUSE_LAUNCH_SESSION_ENV, the Inbox's id for the session, and the data dir). The shim reads
 * it before MUSE_SESSION_ID (Muse's own id, which it may also set there). The same two go in the `muse acp` process's
 * env, for a `plannotator` command the agent runs in its shell (where Muse sets MUSE_SESSION_ID too).
 *
 * Folder trust is Muse's own: the Inbox never writes it. A start Muse refuses for an untrusted folder reads as one plain
 * line that says how to trust it (`MUSE_UNTRUSTED`).
 *
 * Read from Meta's public docs (dev.meta.ai/docs/muse-code, the Muse Code SDK 1.4 pages, 2026-12-10), never from a real
 * `muse acp` run. Each thing a real run must settle is one named function or constant below, marked ASSUMPTION, and
 * listed in docs/agent-guides/inbox-launch.md ("Muse Code").
 *
 */

import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { INBOX_MUSE_BIN, INBOX_MUSE_HOST, INBOX_MUSE_LAUNCH_SESSION_ENV, INBOX_MUSE_NAME, INBOX_MUSE_SESSION_ENV, INBOX_QWEN_SESSION_ENV, INBOX_T3_THREAD_ENV } from "@plannotator/core/inbox-types";
import { INBOX_MCP_SERVER_NAME } from "./inbox-agents";
import { createAcpLaunchHost, type AcpAgentSpec, type AcpRpc } from "./inbox-launch-acp";
import type { AcpInboxToolNames } from "./inbox-launch-acp-inbox-tool";
import { ANTIGRAVITY_PERMISSION_TERMS, antigravityDecision, antigravityPermissionEvent } from "./inbox-launch-antigravity-permission";
import { shellQuote, versionAtLeast } from "./inbox-launch-claude";
import { findLaunchCli } from "./inbox-launch-cli-lookup";
import { launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { launchTurnErrorNote, type LaunchAvailability, type LaunchHost, type LaunchHostContext } from "./inbox-launch-host";
import { createVibePermissions, type AcpPermissionAgent } from "./inbox-launch-vibe-permission";
import { powerShellAgentCommand } from "./inbox-launch-windows";

/** The run line's cause when Muse has no sign-in (Antigravity's words, the agent and its command changed). */
export const MUSE_SIGNED_OUT = "Muse Code isn't signed in. Run muse in Terminal, then try again.";
/** The run line's cause when Muse is too old for a start from the Inbox (Antigravity's words, the name changed). */
export const MUSE_TOO_OLD = "Muse Code is too old to start from the Inbox. Update Muse Code, then try again.";
/** The run line's cause when Muse's ACP is switched off (by its env switch or a policy). */
export const MUSE_ACP_OFF = "Muse Code's ACP is turned off on this computer, so the Inbox can't start it. Turn it on in Muse Code, then try again.";
/** The run line's cause for a folder Muse does not trust (the run line's own how-to, RunLine.tsx, with the agent named). */
export const MUSE_UNTRUSTED = "Muse Code doesn't trust this folder. To trust it, run muse here in a terminal on the Inbox's computer, then try again.";
/** The stopped line's words (`stoppedNote`) when this Inbox never ran the session's process (Antigravity's). */
export const MUSE_STOPPED_NOTE = "The Inbox restarted, which ended it. Your reply continues it.";

// ── The assumptions, one name each ──

/**
 * ASSUMPTION: the oldest Muse New message starts. Meta's ACP page names no first release with `muse acp`; the Muse
 * Code SDK pages read were 1.4's, and 1.4.15 is the Muse the Inbox's MCP connection was checked against.
 */
export const MUSE_LAUNCH_MIN_VERSION = "1.4.0";

/**
 * ASSUMPTION: `initialize` may name Muse's version (`agentInfo.version`, as ACP defines it); older than
 * MUSE_LAUNCH_MIN_VERSION is too old. No version named: taken (never `muse --version`).
 */
export function museTooOld(initialized: AcpRpc): boolean {
  const version = typeof initialized.agentInfo?.version === "string" ? /\d+\.\d+(?:\.\d+)?/.exec(initialized.agentInfo.version)?.[0] : undefined;
  return !!version && !versionAtLeast(version, MUSE_LAUNCH_MIN_VERSION);
}

/**
 * ASSUMPTION: Muse with no sign-in answers `session/new` (or `session/load`) with ACP's "auth required" (-32000) and
 * words about signing in or its key. Both are needed: -32000 is JSON-RPC's generic server error.
 */
export function museSignedOut(code: number | null, message: string): boolean {
  return code === -32000 && /auth|credential|sign.?in|log.?in|api.?key/i.test(message);
}

/** ASSUMPTION: Muse refuses a session in a folder it does not trust with an error that names trust and the folder. */
export function museUntrustedFolder(_code: number | null, message: string): boolean {
  return /trust/i.test(message) && /folder|workspace|director|project/i.test(message);
}

/**
 * ASSUMPTION: what `muse acp` writes on stderr before it exits when it can't serve ACP: its ACP switched off
 * (`MUSE_EXPERIMENTAL_ACP` / `MUSE_EXPERIMENTAL_SDK_ENABLED=off`, or a policy) names ACP and "disabled" or "off"; a Muse
 * with no `acp` says the command is unknown. Anything else is Muse's own last line.
 */
export function museExitedEarly(stderr: string): string | null {
  if (stderr.split(/\r?\n/).some((line) => /\bacp\b|experimental/i.test(line) && /disabled|turned off|\boff\b|not enabled|policy/i.test(line))) return MUSE_ACP_OFF;
  if (stderr.split(/\r?\n/).some((line) => /\bacp\b/i.test(line) && /unknown|unrecognized|no such|invalid (?:sub)?command/i.test(line))) return MUSE_TOO_OLD;
  return null;
}

/**
 * ASSUMPTION: Muse's documented env switches for its ACP (`MUSE_EXPERIMENTAL_ACP`, `MUSE_EXPERIMENTAL_SDK_ENABLED`)
 * turn it off with `off` (Meta's docs), and with the usual other false words. Read from the env the list reads, never
 * by running `muse`; a policy that turns it off is seen only at start (`museExitedEarly`).
 */
export const MUSE_ACP_SWITCHES = ["MUSE_EXPERIMENTAL_ACP", "MUSE_EXPERIMENTAL_SDK_ENABLED"] as const;
export function museAcpOffInEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return MUSE_ACP_SWITCHES.some((name) => /^(off|0|false|no|disabled?)$/i.test((env[name] ?? "").trim()));
}

/**
 * ASSUMPTION: the session id Muse's ACP answers is the Muse session's own id, the one its terminal resume takes
 * (`muse resume --session-id <uuid>`, by the headless `--session-id` flag's name; the docs show `muse resume` only as an
 * interactive picker). The Inbox's own identity does not hang on it.
 */
export function museResumeArgs(sessionId: string): string[] {
  return ["resume", "--session-id", sessionId];
}

/**
 * ASSUMPTION: how Muse names an MCP tool in `session/request_permission`. Taken as Vibe's `_meta.tool_name`
 * (`plannotator-inbox_<action>`); if Muse names it otherwise, the Inbox's own tools come to the card like any other
 * tool (never allowed by a guess).
 */
export const MUSE_INBOX_TOOL_NAMES: AcpInboxToolNames = "vibe";

/**
 * ASSUMPTION: `muse acp` has no flag for "never ask" (`--approval-mode never` is documented for `muse exec`), so a
 * launch with full permissions is answered `allow_once` by the host, as Vibe's. And a server passed in `session/new`
 * under the name of one in the person's settings (`plannotator-inbox`) replaces it for that session, as Vibe's does.
 */
export const museArgv = (path: string, _full: boolean): string[] => [...museProgram(path), "acp"];

const MUSE_WINDOWS_LAUNCHER = ".muse-launcher.ps1";

/** On Windows Meta's installer puts `muse.cmd` on PATH, one PowerShell line that runs the script beside it: that line without cmd.exe. */
function museProgram(path: string): string[] {
  const launcher = /\.cmd$/i.test(path) ? win32.join(win32.dirname(path), MUSE_WINDOWS_LAUNCHER) : null;
  if (!launcher || !existsSync(launcher)) return [path];
  const powershell = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return [powershell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", launcher];
}

/** ASSUMPTION: Muse's ACP has no `session/close` (it is not in what Meta lists); Stop closes stdin. */
export const MUSE_CLOSE_SESSION = false;

// ── Pure helpers ──

/** `muse`'s absolute path on `env`'s PATH (never in `folder`), as Antigravity's lookup. */
export function findMuse(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, folder?: string): string | null {
  return findLaunchCli(INBOX_MUSE_BIN, platform, env, folder);
}

/** The Inbox MCP server a started session runs (ACP `McpServerStdio`), with the session's identity in its own env. */
export function museInboxMcpServer(selfCommand: readonly string[], session: string, dataDir: string) {
  const [command = "plannotator", ...args] = selfCommand;
  return {
    name: INBOX_MCP_SERVER_NAME,
    command,
    args: [...args, "inbox", "mcp"],
    env: [
      { name: INBOX_MUSE_LAUNCH_SESSION_ENV, value: session },
      { name: "PLANNOTATOR_DATA_DIR", value: dataDir },
    ],
  };
}

/**
 * The `muse acp` process env: the login env through the launch filter, without the markers the shim reads before
 * Muse's launch marker (T3 Code's, Qwen Code's) or another Muse session's own id, then the session's identity and the
 * Inbox's data dir. Only here: the launch filter keeps those markers for the other agents.
 */
export function museSpawnEnv(login: Readonly<LaunchEnv>, _model: string | undefined, identity: { session: string; dataDir: string }): LaunchEnv {
  const env = launchSpawnEnv(login);
  for (const name of DROPPED_MARKERS) delete env[name];
  return { ...env, [INBOX_MUSE_LAUNCH_SESSION_ENV]: identity.session, PLANNOTATOR_DATA_DIR: identity.dataDir };
}
const DROPPED_MARKERS = [INBOX_T3_THREAD_ENV, INBOX_QWEN_SESSION_ENV, INBOX_MUSE_SESSION_ENV] as const;

/** `muse` and its resume arguments, each quoted unless it is plain letters, digits, `.`, `_` and `-`. */
const museResume = (ref: string): string => ["muse", ...museResumeArgs(ref).map((word) => (/^[A-Za-z0-9._-]+$/.test(word) ? word : shellQuote(word)))].join(" ");

/** What Copy attach command copies: the session, in Muse, in its folder. */
export function museAttachCommand(folder: string, ref: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return powerShellAgentCommand(folder, ["muse", ...museResumeArgs(ref)]);
  return `cd ${shellQuote(folder)} && ${museResume(ref)}`;
}

/** Open in Terminal while the Inbox's `muse acp` `pid` runs: it waits for that process to end (Muse opens a session in one process at a time). */
export function museHandoffCommand(folder: string, ref: string, pid: number, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return powerShellAgentCommand(folder, ["muse", ...museResumeArgs(ref)], pid);
  return `/bin/sh -c ${shellQuote(`cd ${shellQuote(folder)} || exit 1; while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; ${museResume(ref)}`)}`;
}

/** A turn's stop reason the person should hear about (Antigravity's words, the name changed). */
export function museStopNote(stopReason: unknown): string | null {
  if (stopReason === "refusal") return launchTurnErrorNote(INBOX_MUSE_NAME, "the model refused to answer");
  if (stopReason === "max_tokens") return launchTurnErrorNote(INBOX_MUSE_NAME, "it reached its token limit");
  if (stopReason === "max_turn_requests") return launchTurnErrorNote(INBOX_MUSE_NAME, "it reached its turn limit");
  return null;
}

/** The thread note for a request the card cannot show, declined at once (Antigravity's words, the name changed). */
export const MUSE_DECLINED_NOTE = "Muse Code asked for an approval the Inbox can't show yet; declined.";

/** Muse's approvals on the card: Antigravity's reading of ACP's own fields (kind, title, input), Allow once and Deny. */
export const MUSE_PERMISSION_AGENT: AcpPermissionAgent = {
  host: INBOX_MUSE_HOST,
  name: INBOX_MUSE_NAME,
  event: antigravityPermissionEvent,
  decision: antigravityDecision,
  declinedNote: MUSE_DECLINED_NOTE,
  keyPrefix: "muse",
  terms: ANTIGRAVITY_PERMISSION_TERMS,
  inboxTools: MUSE_INBOX_TOOL_NAMES,
};

/** Muse Code as a `LaunchHost`; `close` ends every process it owns. The options are for tests. */
export function createMuseLaunchHost(ctx: LaunchHostContext, options: { readyMs?: number; requestMs?: number; interruptMs?: number } = {}) {
  const spec: AcpAgentSpec = {
    agent: INBOX_MUSE_HOST,
    name: INBOX_MUSE_NAME,
    program: "muse acp",
    notePrefix: "muse",
    shellNames: [],
    find: findMuse,
    argv: museArgv,
    exitedEarly: museExitedEarly,
    spawnEnv: museSpawnEnv,
    mcpServer: museInboxMcpServer,
    initialized: (result) => (museTooOld(result) ? MUSE_TOO_OLD : null),
    startFailure: (code, message) => (museSignedOut(code, message) ? MUSE_SIGNED_OUT : museUntrustedFolder(code, message) ? MUSE_UNTRUSTED : null),
    closeSession: MUSE_CLOSE_SESSION,
    stopNote: museStopNote,
    attachCommand: museAttachCommand,
    handoffCommand: museHandoffCommand,
    freshCommand: (folder, platform) => (platform === "win32" ? powerShellAgentCommand(folder, ["muse"]) : `cd ${shellQuote(folder)} && muse`),
    stopped: {
      itself: (code) => `Muse Code ended on its own (exit ${code ?? "unknown"}). Your reply continues it.`,
      handoff: "It was opened in Terminal. Your reply continues it here once Muse Code there has quit.",
      restarted: MUSE_STOPPED_NOTE,
    },
    permissions: (context) => createVibePermissions(context, MUSE_PERMISSION_AGENT),
  };
  const host = createAcpLaunchHost(ctx, spec, options);
  return {
    ...host,
    /**
     * `muse` on the plain env's PATH, as Antigravity's `agy`: nothing is run to list it. Its version
     * and whether its ACP is on are read at start (`initialize`, or its stderr), never here; a start that can't go fails
     * soft, with one plain line on that thread.
     */
    async available(): Promise<LaunchAvailability> {
      const e = await ctx.environment();
      const path = findMuse(e.platform, e.env);
      if (!path) return { ok: false, missing: true, reason: "muse is not on the Inbox's PATH", code: "missing" };
      if (museAcpOffInEnv(e.env)) return { ok: false, missing: false, reason: "Muse Code's ACP is turned off in the Inbox's environment", code: "unknown" };
      return { ok: true, version: "" };
    },
  } satisfies LaunchHost;
}
