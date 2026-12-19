/**
 * xAI's Grok Build (the `grok` CLI, which Cursor's CLI became) as a `LaunchHost` (inbox-launch-host.ts): "New Grok
 * Build session" in compose's To, wherever `grok` is on the PATH (macOS and Linux). On by default, as Muse Code.
 *
 * Muse Code's shape (inbox-launch-muse.ts) on the shared ACP host (inbox-launch-acp.ts): one `grok agent stdio` per
 * launched session, in its folder, with the person's own login env through the launch filter (their own sign-in,
 * settings and MCP servers). `initialize`, `authenticate` (as xAI's ACP example does), `session/new { cwd, mcpServers:
 * [the Inbox's own MCP server] }`; the root and every reply go in as `session/prompt` through the wake
 * (inbox-vibe-wake.ts, Grok's claim folder); Stop is `session/cancel`, `session/close` when `initialize` advertises
 * it, then stdin closes; a reply after it ended (or after an Inbox restart) starts a new `grok agent stdio` that
 * `session/load`s it, when `initialize` advertises `loadSession` (2.0.25 does): otherwise GROK_CANNOT_LOAD.
 *
 * Identity: the session's identity goes in the passed entry's env (INBOX_GROK_LAUNCH_SESSION_ENV and the data dir)
 * and in the process env, as Muse's. A Grok Build session the person started has no marker: it is not woken.
 *
 * From xAI's docs (docs.grok.com/build, 2026-12-19) and a real `grok agent stdio` 2.0.25 run signed out (command,
 * `initialize`, the signed-out refusal). What only a signed-in run can settle is marked ASSUMPTION below and listed in
 * docs/agent-guides/inbox-launch.md ("Grok Build").
 */

import { isAbsolute, resolve } from "node:path";
import { findCli } from "@plannotator/shared/cli-lookup";
import { INBOX_GROK_BIN, INBOX_GROK_HOST, INBOX_GROK_LAUNCH_SESSION_ENV, INBOX_GROK_NAME, INBOX_MUSE_SESSION_ENV, INBOX_QWEN_SESSION_ENV, INBOX_T3_THREAD_ENV } from "@plannotator/core/inbox-types";
import { envPathOf, pathFoldersOf } from "./env-path";
import { INBOX_MCP_SERVER_NAME } from "./inbox-agents";
import { createAcpLaunchHost, type AcpAgentSpec, type AcpRpc } from "./inbox-launch-acp";
import type { AcpInboxToolNames } from "./inbox-launch-acp-inbox-tool";
import { ANTIGRAVITY_PERMISSION_TERMS, antigravityDecision, antigravityPermissionEvent } from "./inbox-launch-antigravity-permission";
import { shellQuote } from "./inbox-launch-claude";
import { launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { launchTurnErrorNote, type LaunchAvailability, type LaunchHost, type LaunchHostContext } from "./inbox-launch-host";
import { createVibePermissions, type AcpPermissionAgent } from "./inbox-launch-vibe-permission";

export const GROK_SIGNED_OUT = "Grok Build isn't signed in. Run grok login in Terminal, then try again.";
export const GROK_TOO_OLD = "Grok Build is too old to start from the Inbox. Update Grok Build, then try again.";
export const GROK_CANNOT_LOAD = "Grok Build can't continue this session from the Inbox. Copy attach command to continue it in Terminal.";
export const GROK_STOPPED_NOTE = "The Inbox restarted, which ended it. Your reply continues it.";

// ── The assumptions, one name each ──

/** Grok's browser sign-in: never sent, it would open a browser. */
const GROK_BROWSER_SIGN_IN = "grok.com";

/**
 * ASSUMPTION (signed in): `initialize`'s `_meta.defaultAuthMethodId` (null signed out); else xAI's ACP example:
 * `xai.api_key` when XAI_API_KEY is set and offered, else `cached_token` when offered. Only whether XAI_API_KEY is set
 * is read, never its value. None of them: skipped, so a signed-out Grok refuses `session/new` (GROK_SIGNED_OUT).
 */
export function grokAuthenticate(initialized: AcpRpc, env: Readonly<LaunchEnv>): Record<string, unknown> | null {
  const preferred = initialized._meta?.defaultAuthMethodId;
  if (typeof preferred === "string" && preferred && preferred !== GROK_BROWSER_SIGN_IN) return { methodId: preferred, _meta: { headless: true } };
  const offered = Array.isArray(initialized.authMethods) ? initialized.authMethods.map((m: AcpRpc) => m?.id).filter((id: unknown) => typeof id === "string") : [];
  if (env.XAI_API_KEY && offered.includes("xai.api_key")) return { methodId: "xai.api_key", _meta: { headless: true } };
  if (offered.includes("cached_token")) return { methodId: "cached_token", _meta: { headless: true } };
  return null;
}

/** Signed out, 2.0.25 answers `session/new` -32000 "Authentication required" (data "no auth method id provided"). */
export function grokSignedOut(code: number | null, message: string): boolean {
  return code === -32000 && /auth|credential|sign.?in|log.?in|api.?key|token/i.test(message);
}

/**
 * Ended before `initialize`: Grok takes words it does not know as a prompt, so a `grok` that does not know
 * `agent stdio` runs it as one, and signed out says "Error: Not signed in." and exits 1. Another CLI named grok may
 * say the command is unknown.
 */
export function grokExitedEarly(stderr: string): string | null {
  if (/\bNot signed in\b/i.test(stderr)) return GROK_SIGNED_OUT;
  return stderr.split(/\r?\n/).some((line) => /\b(?:agent|stdio)\b/i.test(line) && /unknown|unrecognized|unexpected|no such|invalid (?:sub)?command/i.test(line)) ? GROK_TOO_OLD : null;
}

/** A start step's error: signed out; or no answer to `initialize` in time, a `grok` running `agent stdio` as a prompt. */
export function grokStartFailure(code: number | null, message: string): string | null {
  if (grokSignedOut(code, message)) return GROK_SIGNED_OUT;
  return code === null && /did not answer initialize within/.test(message) ? GROK_TOO_OLD : null;
}

/** ASSUMPTION: the id ACP answers is the one `grok --resume <id>` takes ("Sessions work the same … over ACP"). */
export function grokResumeArgs(sessionId: string): string[] {
  return ["--resume", sessionId];
}

/** ASSUMPTION: Grok titles an MCP call `<server>__<tool>`, kind `other` (seen live by the removed runner with 1.0.x). */
export const GROK_INBOX_TOOL_NAMES: AcpInboxToolNames = "grok";

/**
 * Full permissions are answered `allow_once` by the host, as Muse's and Vibe's (2.0.25 also takes
 * `grok agent --always-approve stdio`). A passed `plannotator-inbox` entry replaces the person's own for the session.
 */
export const grokArgv = (path: string, _full: boolean): string[] => [path, "agent", "stdio"];

/** Stop sends `session/close` when `initialize` advertises `sessionCapabilities.close` (2.0.25 does). */
export const grokClosesSession = (initialized: AcpRpc): boolean => !!initialized.agentCapabilities?.sessionCapabilities?.close;

// ── Pure helpers ──

/** `grok`'s absolute path on `env`'s PATH (never in `folder`); null on Windows (not offered there). */
export function findGrok(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, folder?: string): string | null {
  if (platform === "win32") return null;
  const project = folder && isAbsolute(folder) ? resolve(folder) : null;
  const pathValue = pathFoldersOf(envPathOf(env, platform), platform)
    .filter((entry) => !project || !isAbsolute(entry) || resolve(entry) !== project)
    .join(":");
  return findCli(INBOX_GROK_BIN, { platform, pathValue, loginFolders: [], folders: [] })?.file ?? null;
}

/** The Inbox MCP server a started session runs (ACP `McpServerStdio`), with the session's identity in its own env. */
export function grokInboxMcpServer(selfCommand: readonly string[], session: string, dataDir: string) {
  const [command = "plannotator", ...args] = selfCommand;
  return {
    name: INBOX_MCP_SERVER_NAME,
    command,
    args: [...args, "inbox", "mcp"],
    env: [
      { name: INBOX_GROK_LAUNCH_SESSION_ENV, value: session },
      { name: "PLANNOTATOR_DATA_DIR", value: dataDir },
    ],
  };
}

/** The `grok agent stdio` env: the launch filter's, without the markers the shim reads before Grok's, then the identity. */
export function grokSpawnEnv(login: Readonly<LaunchEnv>, _model: string | undefined, identity: { session: string; dataDir: string }): LaunchEnv {
  const env = launchSpawnEnv(login);
  for (const name of DROPPED_MARKERS) delete env[name];
  return { ...env, [INBOX_GROK_LAUNCH_SESSION_ENV]: identity.session, PLANNOTATOR_DATA_DIR: identity.dataDir };
}
const DROPPED_MARKERS = [INBOX_T3_THREAD_ENV, INBOX_QWEN_SESSION_ENV, INBOX_MUSE_SESSION_ENV] as const;

const grokResume = (ref: string): string => ["grok", ...grokResumeArgs(ref).map((word) => (/^[A-Za-z0-9._-]+$/.test(word) ? word : shellQuote(word)))].join(" ");

export function grokAttachCommand(folder: string, ref: string): string {
  return `cd ${shellQuote(folder)} && ${grokResume(ref)}`;
}

/** Open in Terminal while the Inbox's `grok agent stdio` `pid` runs: it waits for that process to end first. */
export function grokHandoffCommand(folder: string, ref: string, pid: number): string {
  return `/bin/sh -c ${shellQuote(`cd ${shellQuote(folder)} || exit 1; while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; ${grokResume(ref)}`)}`;
}

export function grokStopNote(stopReason: unknown): string | null {
  if (stopReason === "refusal") return launchTurnErrorNote(INBOX_GROK_NAME, "the model refused to answer");
  if (stopReason === "max_tokens") return launchTurnErrorNote(INBOX_GROK_NAME, "it reached its token limit");
  if (stopReason === "max_turn_requests") return launchTurnErrorNote(INBOX_GROK_NAME, "it reached its turn limit");
  return null;
}

export const GROK_DECLINED_NOTE = "Grok Build asked for an approval the Inbox can't show yet; declined.";

export const GROK_PERMISSION_AGENT: AcpPermissionAgent = {
  host: INBOX_GROK_HOST,
  name: INBOX_GROK_NAME,
  event: antigravityPermissionEvent,
  decision: antigravityDecision,
  declinedNote: GROK_DECLINED_NOTE,
  keyPrefix: "grok",
  terms: ANTIGRAVITY_PERMISSION_TERMS,
  inboxTools: GROK_INBOX_TOOL_NAMES,
};

/** Grok Build as a `LaunchHost`; `close` ends every process it owns. The options are for tests. */
export function createGrokLaunchHost(ctx: LaunchHostContext, options: { readyMs?: number; requestMs?: number; interruptMs?: number } = {}) {
  const spec: AcpAgentSpec = {
    agent: INBOX_GROK_HOST,
    name: INBOX_GROK_NAME,
    program: "grok agent stdio",
    notePrefix: "grok",
    shellNames: [],
    find: findGrok,
    argv: grokArgv,
    exitedEarly: grokExitedEarly,
    spawnEnv: grokSpawnEnv,
    mcpServer: grokInboxMcpServer,
    authenticate: grokAuthenticate,
    cannotLoad: GROK_CANNOT_LOAD,
    startFailure: grokStartFailure,
    closeSession: grokClosesSession,
    stopNote: grokStopNote,
    attachCommand: grokAttachCommand,
    handoffCommand: grokHandoffCommand,
    freshCommand: (folder) => `cd ${shellQuote(folder)} && grok`,
    stopped: {
      itself: (code) => `Grok Build ended on its own (exit ${code ?? "unknown"}). Your reply continues it.`,
      handoff: "It was opened in Terminal. Your reply continues it here once Grok Build there has quit.",
      restarted: GROK_STOPPED_NOTE,
    },
    permissions: (context) => createVibePermissions(context, GROK_PERMISSION_AGENT),
  };
  const host = createAcpLaunchHost(ctx, spec, options);
  return {
    ...host,
    /** `grok` on the plain env's PATH, on macOS or Linux: nothing is run to list it. Sign-in is read at start. */
    async available(): Promise<LaunchAvailability> {
      if (ctx.platform === "win32") return { ok: false, missing: true, reason: "Grok Build starts from the Inbox on macOS and Linux only", code: "missing" };
      const e = await ctx.environment();
      if (!findGrok(e.platform, e.env)) return { ok: false, missing: true, reason: "grok is not on the Inbox's PATH", code: "missing" };
      return { ok: true, version: "" };
    },
  } satisfies LaunchHost;
}
