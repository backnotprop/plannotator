/**
 * Mistral Vibe as a `LaunchHost` (inbox-launch-host.ts): "New Vibe session" in compose's To.
 *
 * Codex's pattern (inbox-launch-codex.ts): the Inbox owns the process. One `vibe-acp` per launched session, in its
 * folder, speaking the Agent Client Protocol (JSON-RPC 2.0, one message per line) over stdio. It runs with the
 * person's own Vibe: their login env through the launch filter, so their `VIBE_HOME`, `config.toml`, API keys, agents,
 * tools and approval mode. **A launched Vibe session runs only while the Inbox runs**: Stop, Delete and an Inbox exit
 * end the process (Vibe saves the session as it goes), and a reply starts a new `vibe-acp` that `session/load`s it
 * before the reply goes in.
 *
 * - Start: `initialize`, `session/new { cwd, mcpServers }`. No first turn: the engine moves the root to the session,
 *   and the Vibe wake (inbox-vibe-wake.ts) hands it over.
 * - Identity: Vibe names no session to the MCP servers it starts, and gives them a near-empty env. So every
 *   `session/new` and `session/load` passes Plannotator's own Inbox MCP server (named as the person's
 *   `plannotator-inbox` entry, which it replaces for this session) with `PLANNOTATOR_VIBE_SESSION` in its env: the
 *   Inbox's id for the session (`session`, a UUID), while Vibe's own id is the launch's `session_ref`.
 * - Model: the pick goes in as `VIBE_ACTIVE_MODEL` on the process. `session/set_config_option` would write the
 *   person's `config.toml`, so it is never called.
 * - Turns: the wake's text goes in as `session/prompt`, which answers when the turn ends. Vibe takes one prompt at a
 *   time, so a delivery during a turn waits for it to end before it counts as delivered: a Stop, a hand-off or an
 *   exit meanwhile leaves the item waiting in the Inbox, never recorded as delivered and dropped.
 * - Stop: `session/cancel` while a turn runs (its open approvals answered cancelled, 5 s at most), `session/close`,
 *   then stdin closes (SIGTERM after 5 s).
 * - Approvals come to the thread's permission card (inbox-launch-vibe-permission.ts). Vibe's other requests (file
 *   and terminal access, which this client never offers) are refused.
 * - A turn that fails (an error answer to `session/prompt`, a refusal or a token limit) answers nothing through the
 *   Inbox, so the host posts Vibe's own words as one note in the thread.
 * - Trust: an untrusted folder only means Vibe skips the project's own `.vibe` config. The Inbox never writes Vibe's
 *   `trusted_folders.toml`.
 */

import { closeChildInput, writeToChild, type ChildInput } from "./child-input";
import { INBOX_VIBE_HOST, INBOX_VIBE_LAUNCH_MIN_VERSION, INBOX_VIBE_NAME, INBOX_VIBE_SESSION_ENV, parseVibeModels, parseVibeVersion, vibeModelEnv } from "@plannotator/core/inbox-types";
import { agentVersionRun, INBOX_MCP_SERVER_NAME, type AgentEnvironment } from "./inbox-agents";
import { acpCause, ACP_INITIALIZE, createAcpLaunchHost, type AcpAgentSpec, type AcpRpc } from "./inbox-launch-acp";
import { launchChoiceCache, type LaunchChoiceLists } from "./inbox-launch-choice";
import { shellQuote, versionAtLeast } from "./inbox-launch-claude";
import { findLaunchCli } from "./inbox-launch-cli-lookup";
import { launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { launchTurnErrorNote, type LaunchAvailability, type LaunchHost, type LaunchHostContext } from "./inbox-launch-host";
import { createVibePermissions } from "./inbox-launch-vibe-permission";
import { powerShellAgentCommand } from "./inbox-launch-windows";
import { killLaunchChild, launchCliArgv } from "./inbox-launch-windows-cli";

/** The run line's cause when Vibe has no API key for its provider (`session/new` answers -32000). */
export const VIBE_SIGNED_OUT = "Vibe isn't signed in. Run vibe --setup in Terminal, then try again.";
/** The run line's cause when another Vibe holds the session (Vibe's one-process-per-session lock). */
export const VIBE_HELD_ELSEWHERE = "This Vibe session is open in another Vibe. Quit it there, then try again.";
/** The stopped line's words (`stoppedNote`) when this Inbox never ran the session's process (it was restarted). */
export const VIBE_STOPPED_NOTE = "The Inbox restarted, which ended it. Your reply continues it.";

/** Vibe's error code for a missing API key (`session/new`, `session/load`). */
const VIBE_AUTH_REQUIRED = -32000;
/** How long the throwaway `vibe-acp` that reads the model list may run (it starts the person's MCP servers too). */
const CHOICES_RUN_MS = 15_000;

const INITIALIZE = ACP_INITIALIZE;

// ── Pure helpers (unit-tested) ──

/** A cause as the line shows it after "Vibe didn't start.": one line, ending in a period. */
export const vibeCause = acpCause;

/**
 * `vibe-acp`'s absolute path on `env`'s PATH, through the shared lookup (packages/shared/cli-lookup.ts): an empty or
 * relative PATH entry (`.`), the Inbox's own working folder, `folder` (the launch's project folder) and a world-writable
 * folder or file never count, so no file in a project can be the program the Inbox starts. Only the PATH given is
 * searched, as before.
 */
export function findVibeAcp(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, folder?: string): string | null {
  return findLaunchCli("vibe-acp", platform, env, folder);
}

/** `findVibeAcp` over an agent environment (its platform, env and lookup). */
const vibeAcpIn = (e: AgentEnvironment, folder?: string): string | null => findVibeAcp(e.platform, e.env, folder);

/**
 * Whether a start step's error is Vibe's "no API key" (-32000, "Missing API key for … provider."). Both the code and
 * words about a key or sign-in are needed: -32000 is JSON-RPC's generic server error, so any other error with it (or
 * a later Vibe that words it differently) fails the start with Vibe's own words, never a wrong "isn't signed in".
 */
export function vibeSignedOut(code: number | null, message: string): boolean {
  return code === VIBE_AUTH_REQUIRED && /api.?key|auth|credential|sign.?in|log.?in/i.test(message);
}

/** The process env: the login env through the launch filter, and the picked model. */
export function vibeSpawnEnv(login: Readonly<LaunchEnv>, model: string | undefined): LaunchEnv {
  return { ...launchSpawnEnv(login), ...vibeModelEnv(model) };
}

/**
 * The Inbox MCP server a launched session runs (ACP `McpServerStdio`), named for `session`. The data dir always goes
 * with it: Vibe passes a stdio server no `XDG_DATA_HOME` or `PLANNOTATOR_DATA_DIR`, so the shim could not find an
 * Inbox outside `~/.plannotator` alone.
 */
export function vibeInboxMcpServer(selfCommand: readonly string[], session: string, dataDir: string) {
  const [command = "plannotator", ...args] = selfCommand;
  return {
    name: INBOX_MCP_SERVER_NAME,
    command,
    args: [...args, "inbox", "mcp"],
    env: [
      { name: INBOX_VIBE_SESSION_ENV, value: session },
      { name: "PLANNOTATOR_DATA_DIR", value: dataDir },
    ],
  };
}

/** What Copy attach command copies: the session, opened in Vibe's own terminal UI in its folder. */
export function vibeAttachCommand(folder: string, ref: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return powerShellAgentCommand(folder, ["vibe", "--resume", ref]);
  return `cd ${shellQuote(folder)} && vibe --resume ${shellQuote(ref)}`;
}

/** Open in Terminal while the Inbox's `vibe-acp` `pid` runs: it waits for that process to end, so one Vibe holds the session. */
export function vibeHandoffCommand(folder: string, ref: string, pid: number, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return powerShellAgentCommand(folder, ["vibe", "--resume", ref], pid);
  return `/bin/sh -c ${shellQuote(`cd ${shellQuote(folder)} || exit 1; while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; vibe --resume ${shellQuote(ref)}`)}`;
}

/** The thread note for a turn that failed: Vibe's own words, one line. */
export const vibeTurnErrorNote = (error: string): string => launchTurnErrorNote(INBOX_VIBE_NAME, error);

/** A turn's stop reason the person should hear about (a cancel or a normal end says nothing). */
export function vibeStopNote(stopReason: unknown): string | null {
  if (stopReason === "refusal") return vibeTurnErrorNote("the model refused to answer");
  if (stopReason === "max_tokens") return vibeTurnErrorNote("it reached its token limit");
  if (stopReason === "max_turn_requests") return vibeTurnErrorNote("it reached its turn limit");
  return null;
}

// ── The process (inbox-launch-acp.ts, shared with Antigravity) ──

type Rpc = AcpRpc;

export async function listVibeModels(vibeAcp: string, env: Readonly<Record<string, string>>, cwd: string, ms: number): Promise<LaunchChoiceLists | null> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(launchCliArgv([vibeAcp], process.platform, (command) => findLaunchCli(command, process.platform, env)), { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true });
  } catch {
    return null;
  }
  const stdin = proc.stdin as ChildInput;
  // A Vibe gone before it answers ends its stdout, and the listing answers null.
  const send = (message: Rpc) => void writeToChild(stdin, `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const kill = () => {
    if (proc.exitCode === null && proc.signalCode === null) killLaunchChild(proc, process.platform, "SIGKILL");
  };
  const timer = setTimeout(kill, ms);
  try {
    send({ id: 1, method: "initialize", params: INITIALIZE });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        let message: Rpc;
        try {
          message = JSON.parse(line) as Rpc;
        } catch {
          continue;
        }
        if (typeof message.method === "string") continue;
        if (message.id === 1) {
          if (message.error) return null;
          // Nothing is saved for a session until its first prompt: this one leaves no trace.
          send({ id: 2, method: "session/new", params: { cwd, mcpServers: [] } });
        } else if (message.id === 2) {
          const lists = message.error ? null : parseVibeModels(message.result?.configOptions);
          if (typeof message.result?.sessionId === "string") send({ id: 3, method: "session/close", params: { sessionId: message.result.sessionId } });
          return lists;
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    closeChildInput(stdin);
    setTimeout(kill, 2_000).unref?.();
  }
}

/** Vibe's `AcpAgentSpec` (inbox-launch-acp.ts): the program, its env, its MCP entry, its words and its approvals. */
export const VIBE_ACP: AcpAgentSpec = {
  agent: INBOX_VIBE_HOST,
  name: INBOX_VIBE_NAME,
  program: "vibe-acp",
  notePrefix: "vibe",
  // Of a login-shell read: where Vibe keeps its config, keys and sessions.
  shellNames: ["VIBE_HOME"],
  find: findVibeAcp,
  // No flag for full permissions: with them, the approvals are answered allow once (inbox-launch-vibe-permission.ts).
  argv: (path) => [path],
  spawnEnv: vibeSpawnEnv,
  mcpServer: vibeInboxMcpServer,
  startFailure: (code, message) => (vibeSignedOut(code, message) ? VIBE_SIGNED_OUT : /already open|another vibe process/i.test(message) ? VIBE_HELD_ELSEWHERE : null),
  // Vibe's lock on the session goes with it, so a Terminal can open the session at once.
  closeSession: true,
  stopNote: vibeStopNote,
  attachCommand: vibeAttachCommand,
  handoffCommand: vibeHandoffCommand,
  freshCommand: (folder, platform) => (platform === "win32" ? powerShellAgentCommand(folder, ["vibe"]) : `cd ${shellQuote(folder)} && vibe`),
  stopped: {
    itself: (code) => `Vibe ended on its own (exit ${code ?? "unknown"}). Your reply continues it.`,
    handoff: "It was opened in Terminal. Your reply continues it here once Vibe there has quit.",
    restarted: VIBE_STOPPED_NOTE,
  },
  permissions: (context) => createVibePermissions(context),
};

/** Mistral Vibe as a `LaunchHost`; `close` ends every process it owns. The options are for tests. */
export function createVibeLaunchHost(ctx: LaunchHostContext, options: { readyMs?: number; requestMs?: number; interruptMs?: number } = {}) {
  const host = createAcpLaunchHost(ctx, VIBE_ACP, options);
  let choiceKey: string | null = null;
  const choiceLists = launchChoiceCache(async () => {
    const e = await ctx.environment();
    const path = vibeAcpIn(e);
    if (!path) return null;
    return listVibeModels(path, vibeSpawnEnv(e.env as LaunchEnv, undefined), ctx.homeDir, CHOICES_RUN_MS);
  });

  return {
    ...host,

    /** `vibe-acp` on the plain env's PATH, new enough. Its own MCP entry needs no setup: each session gets the Inbox's. */
    async available(): Promise<LaunchAvailability> {
      const e = await ctx.environment();
      const path = vibeAcpIn(e);
      if (!path) return { ok: false, missing: true, reason: "vibe-acp is not on the Inbox's PATH", code: "missing" };
      const version = parseVibeVersion((await agentVersionRun(e, path, { timeoutMs: 10_000 })).stdout);
      if (!version || !versionAtLeast(version, INBOX_VIBE_LAUNCH_MIN_VERSION)) return { ok: false, missing: false, reason: `Vibe ${version ?? "?"} is older than ${INBOX_VIBE_LAUNCH_MIN_VERSION}`, code: "too_old" };
      choiceKey = `${path}@${version}`;
      return { ok: true, version };
    },

    choices: () => choiceLists(choiceKey),
  } satisfies LaunchHost;
}
