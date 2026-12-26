/**
 * `plannotator inbox`: the Plannotator Inbox subcommand.
 *
 *   plannotator inbox               start the Inbox here and open it in the
 *                                   browser, or open the one already running
 *   plannotator inbox --background  start it detached (no browser), print the
 *                                   URL, exit 0; what agents and the shim run
 *   plannotator inbox --no-open     run here without opening a browser
 *   plannotator inbox --no-connect  with any of the person's runs: connect no
 *                                   agent (Plannotator Desktop's start)
 *   plannotator inbox --open        open it in the browser, starting it
 *                                   detached first when it is not running;
 *                                   print the URL, exit 0 (never blocks: what
 *                                   the /plannotator-inbox commands run)
 *   plannotator inbox --open <thread>
 *                                   show that thread in the Inbox window open
 *                                   on this computer (the one used last), or
 *                                   open one at it; print its URL, exit 0
 *   plannotator inbox --review      open it on Reviews, Code review on; where the Inbox
 *                                   was never on, the Inbox for code review only
 *                                   (inbox-review-command.ts)
 *   plannotator inbox --tailscale   also publish it over the tailnet for this
 *                                   run (with any of the above; a running
 *                                   Inbox is asked to publish), for the
 *                                   Tailscale login that owns this machine
 *   plannotator inbox mcp           the stdio MCP entry for any agent
 *   plannotator inbox status        whether it runs, where, which pid and
 *                                   version (--json too); exit 0 running
 *   plannotator inbox stop          stop it: asked first, then signalled,
 *                                   only once the pid is proven to be it
 *   plannotator inbox restart       stop it, then start it detached; print
 *                                   the URL
 *   plannotator inbox link …        link this Inbox with another machine's,
 *   plannotator inbox unlink …      or remove the link (inbox-link-command.ts)
 *   plannotator inbox projects …    list, show, rename, archive, combine, delete … (inbox-projects-command.ts)
 *   plannotator inbox icon set …    hand an animated icon back ("Animate it"; inbox-icon-command.ts)
 *
 * The status, stop and restart commands follow rmohta's port
 * (rmohta/plannotator, branch feat/plan-library), rebuilt on today's stop
 * and start paths.
 *
 * On demand never pops a tab mid-work: only a person running `plannotator
 * inbox` opens one. The Inbox never registers in `sessions/` (it would hold
 * auto-update back forever); its own registry is `inbox/inbox.json`.
 */

import { runInboxRowsCommand } from "./inbox-rows-command";
import { runInboxIconCommand } from "./inbox-icon-command";
import { INBOX_HELP_TOPIC_NAMES, inboxHelpText } from "./inbox-help-text";
import { ANNOTATION_HIGHLIGHT_CSS, BRIDGE_SCRIPT, LIVE_BRIDGE_BOOTSTRAP } from "@plannotator/ui/components/html-viewer/bridge-script";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, rmSync, statSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { isAskAiChild } from "@plannotator/shared/child-env";
import { isNewerStableVersion } from "@plannotator/shared/update-check";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { INBOX_OFF_LINE, INBOX_START_ENV, inboxOffArgument, inboxStartsOff } from "@plannotator/shared/inbox/connection";
import { isInboxTurnedOn, markInboxTurnedOn } from "@plannotator/shared/inbox/turned-on";
import {
  acquireInboxStartLock,
  inboxStartLockStale,
  inboxReturnRunning,
  joinInboxStartLock,
  INBOX_START_LOCK,
  INBOX_START_LOCK_STALE_MS,
  inboxRegistryPath,
  holdsInboxStartLock,
  isPidAlive,
  inboxOutOfReach,
  inboxStatus,
  InboxUnreachableError,
  inboxPortMovedLine,
  readInboxRegistry,
  stopInbox,
  waitForInbox,
  type InboxRegistryEntry,
  type InboxStatus,
  type InboxStopResult,
} from "@plannotator/shared/inbox/registry";
import { handleInboxServerReady, startInboxServer } from "@plannotator/server/inbox";
import { INBOX_DB_FILE, InboxReturnError, inboxReturnFailedWords } from "@plannotator/shared/inbox/store-log/sqlite-return/return";
import { exposureWarning, type InboxTailscaleState } from "@plannotator/server/inbox-tailscale";
import { describeCfAccessRecord, runCfAccessCommand } from "./inbox-cf-access-command";
import { openBrowser, openBrowserDetached } from "@plannotator/server/browser";
import { isRemoteSession } from "@plannotator/server/remote";
import { assertTestHome } from "@plannotator/server/test-home-guard";
import { agentSpec, createAgentEnvironment, formatConnectReport, inboxConnectDisabled } from "@plannotator/server/inbox-agents";
import { withoutRexPane } from "@plannotator/server/inbox-launch-env";
import { LOGIN_START_ENV, loginStartEnv, loginStartOf, retryLoginStart, type LoginStart } from "@plannotator/server/inbox-login-start";
import { INBOX_REX_SERVER_ENV, inboxRexServerSocket } from "@plannotator/server/inbox-rex-where";
import { addInboxNote, inboxNoteBodyWith, inboxNotesDisabled, markNotesAsked, noteRulesConfig, sharedNoteRules } from "@plannotator/server/inbox-agent-notes";
import { INBOX_AGENT_LABELS, INBOX_AUTO_SEND_AFTER_MS, INBOX_NOTE_AGENT_IDS, INBOX_T3_THREAD_ENV, isT3ThreadId, type InboxConnectReport, type InboxNoteAgentId } from "@plannotator/core/inbox-types";
import { t3UsableCommandOf } from "@plannotator/server/inbox-t3-local";
import { withoutLinkTail } from "@plannotator/core";
import { writeUrlQr } from "@plannotator/server/qr";
import { shellLine } from "@plannotator/inbox/harnesses";
import { getCliVersion, hasHelpFlag } from "./cli";
import { agyPrintRunAbove } from "./inbox-antigravity-command";
import { inboxAntigravityStarted, inboxClaudeMcpSessionFromEnv, inboxHostSessionFromEnv, inboxPiParentReader, inboxQwenShimContext, inboxSessionProjectFromEnv, inboxT3EntryIdle, runInboxMcpShim } from "./inbox-mcp-shim";
import { openInboxWindowOnce } from "./inbox-mcp-first-window";
import { runPermissionHook } from "./inbox-permission-hook";
import { runWaitingHook } from "./inbox-waiting-hook";
import { runInboxLinkCommand } from "./inbox-link-command";
import { INBOX_CONNECTION_USAGE, runInboxConnectionCommand, stdinLines } from "./inbox-connection-command";
import { runInboxTableCommand } from "./inbox-projects-command";
import { writeWholeToStdout } from "./write-whole-stdout";
import { inboxStartTrace } from "./inbox-start-trace";
import { inboxPairedRouteFetch } from "./inbox-call-command";
import { commandCallerOf } from "./inbox-cli/caller";
import { loadEmbeddedSemDiff } from "./sem-diff";
import { runInboxReviewCommand } from "./inbox-review-command";
import { detachedInboxArgv } from "./inbox-own-scope";
import { emptyOwnTrashLater, settleUnfinishedRestore, StartLockLost } from "./update-channel-data";
import { keepServingThroughStrayRejections } from "./inbox-stray-rejection";
import { loadConfig, saveConfig } from "@plannotator/shared/config";

export const INBOX_LOG_FILE = "inbox.log";
/** Set by a starter that holds the start lock for the detached Inbox it spawns. */
const LOCK_HELD_ENV = "PLANNOTATOR_INBOX_LOCK_HELD";
/**
 * Set on an Inbox started detached (`--background`, a connection or the shim
 * starting a stopped one, the window's Restart): such a start never connects
 * agents, which only a person's `plannotator inbox` does. Scrubbed at start.
 * LOCK_HELD_ENV alone means the same (an older Inbox's spawn, which predates
 * this marker; see runInboxCommand).
 */
const DETACHED_ENV = "PLANNOTATOR_INBOX_DETACHED";
/** Set where this start, and so every Restart of it, is one at login (inbox-login-start.ts). Scrubbed: what the Inbox opens is not. */
let loginStart: LoginStart | null = null;
/** How long a starter waits for a detached Inbox to answer its health check. */
const START_TIMEOUT_MS = 20_000;
const RETURN_WAIT_MAX_MS = 5 * 60_000;

/**
 * The argv that runs this same CLI: the compiled binary alone, or bun plus the
 * entry script. Exported for `plannotator inbox --help`, whose agent guide
 * names it, as the window's connect snippets do (`mcp_command`).
 */
export function selfCommand(): string[] {
  const script = process.argv[1];
  if (script && /\.(?:[cm]?[jt]s)$/.test(script) && existsSync(script)) return [process.execPath, script];
  return [process.execPath];
}

/**
 * Spawn `plannotator inbox --no-open` in its own session (on Linux outside a
 * login session, its own systemd scope too: inbox-own-scope.ts), output to
 * inbox/inbox.log. Answers the pid it spawned.
 */
function spawnDetachedInbox(dataDir: string, tailscale: boolean, self: string[] = selfCommand(), env: Readonly<Record<string, string | undefined>> = process.env): number | undefined {
  const dir = inboxDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = openSync(join(dir, INBOX_LOG_FILE), "a", 0o600);
  const [command, ...args] = detachedInboxArgv([...self, "inbox", "--no-open", ...(tailscale ? ["--tailscale"] : [])], dir);
  const child = spawn(command!, args, {
    detached: true,
    // Never the starter's folder: a long-lived process would hold the agent's
    // project as its working directory (on Windows that blocks deleting or
    // renaming it). Everything the Inbox reads is an absolute path.
    cwd: dir,
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: detachedInboxEnv(env, dataDir),
  });
  child.unref();
  closeSync(log);
  return child.pid;
}

/**
 * The detached Inbox's env. Started from inside an agent Ask AI started
 * (`isAskAiChild`: a shell that agent ran), it drops that agent's switches:
 * the marker and the `PLANNOTATOR_INBOX_TOOL=0` / `PLANNOTATOR_AGENT_TOOL=0`
 * that came with it. The Inbox outlives the agent, and its restarts, "Open
 * in" terminals and Codex wakes would otherwise hand them to the person's
 * real sessions. Without the marker, both switches pass through as before.
 *
 * Never the address for agents' links (`PLANNOTATOR_INBOX_PUBLIC_URL`): an
 * agent's command can start this Inbox, and its environment (a project's
 * agent settings) must not choose the host every agent then hands the person.
 * config.json `inboxPublicUrl`, or the variable of an Inbox the person runs in
 * the foreground, sets it.
 */
export function detachedInboxEnv(env: Readonly<Record<string, string | undefined>>, dataDir: string): Record<string, string | undefined> {
  // Not the Rex pane it was started from (`withoutRexPane`): the Inbox outlives it, and its agents are not in it.
  const out: Record<string, string | undefined> = { ...withoutRexPane(env), PLANNOTATOR_DATA_DIR: dataDir, [LOCK_HELD_ENV]: "1", [DETACHED_ENV]: "1" };
  // Which Rex server is this computer's stays known (the person's `REX_SERVER`, or the one Rex's terminal named), under
  // the Inbox's own name: only a socket on this computer, and never the pane's ids.
  const rexServer = inboxRexServerSocket(env.REX_SERVER);
  if (rexServer && !out[INBOX_REX_SERVER_ENV]) out[INBOX_REX_SERVER_ENV] = rexServer;
  delete out.PLANNOTATOR_INBOX_PUBLIC_URL;
  if (isAskAiChild(env)) {
    delete out.PLANNOTATOR_ASK_AI_CHILD;
    delete out.PLANNOTATOR_INBOX_TOOL;
    delete out.PLANNOTATOR_AGENT_TOOL;
  }
  return out;
}

function waitUntilRunning(dataDir: string): Promise<InboxRegistryEntry | null> {
  const started = Date.now();
  const timeout = startTimeoutMs();
  let returnSeenAt = 0;
  const returning = () => {
    if (Date.now() - started >= RETURN_WAIT_MAX_MS) return false;
    if (inboxReturnRunning(dataDir)) returnSeenAt = Date.now();
    return returnSeenAt > 0 && Date.now() - returnSeenAt < timeout;
  };
  return waitForInbox(
    async () => {
      const next = await inboxStatus(dataDir, 1000);
      return next.state === "running" ? next.entry : null;
    },
    timeout,
    100,
    returning,
  );
}

export function startTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PLANNOTATOR_TEST_SANDBOX ? env.PLANNOTATOR_INBOX_START_TIMEOUT_MS?.trim() : undefined;
  const ms = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : START_TIMEOUT_MS;
}

/**
 * A busy Inbox (live pid, port taking the request, no answer yet) is waited
 * for, never replaced: a second process would be a second writer on the store.
 */
async function waitForBusyInbox(dataDir: string, pid: number): Promise<InboxRegistryEntry> {
  const running = await waitUntilRunning(dataDir);
  if (!running) {
    throw new Error(`The Plannotator Inbox (pid ${pid}) is running but not answering; quit it and try again.`);
  }
  return running;
}

/**
 * The running Inbox's registry entry, starting a stopped one detached when
 * needed. Never opens a browser. Throws when it cannot be started. `before`: awaited with the start lock held.
 */
export async function ensureInboxRunning(dataDir: string, options: { tailscale?: boolean; before?: () => Promise<void> } = {}): Promise<InboxRegistryEntry> {
  // Until the person turns the Inbox on here (turned-on.ts), nothing reaches or starts it.
  if (!isInboxTurnedOn(dataDir)) throw new Error(INBOX_OFF_LINE);
  const trace = inboxStartTrace(dataDir, "starter");
  const status = await inboxStatus(dataDir);
  if (status.state === "running") return status.entry;
  if (status.state === "busy") {
    trace.step("busy_wait", { inbox: status.entry.pid });
    return waitForBusyInbox(dataDir, status.entry.pid);
  }
  const unreachable = await outOfReach(status);
  if (unreachable) {
    trace.step("out_of_reach", { inbox: unreachable.pid });
    throw unreachable.error;
  }
  const release = acquireInboxStartLock(dataDir);
  await options.before?.();
  return startDetachedInbox(dataDir, release, options.tailscale === true);
}

/** The running Inbox this process cannot reach (`inboxOutOfReach`): its pid and the error a start gives. Null when there is none. */
async function outOfReach(status: InboxStatus): Promise<{ pid: number; error: InboxUnreachableError } | null> {
  if (status.state !== "stopped" || status.reason !== "no_answer") return null;
  const detail = await inboxOutOfReach(status.entry);
  return detail === null ? null : { pid: status.entry.pid, error: new InboxUnreachableError(detail) };
}

/**
 * The one detached start: with the start lock (`release`, which this
 * releases) start the Inbox and wait for it; without it (another starter
 * holds it) only wait for what that starter starts. A detached child of this
 * process.
 */
async function startDetachedInbox(dataDir: string, release: (() => void) | null, tailscale: boolean, own: { command?: string[]; stopIfNotUp?: boolean } = {}): Promise<InboxRegistryEntry> {
  const trace = inboxStartTrace(dataDir, "starter");
  trace.step(release ? "lock_taken" : "lock_wait");
  let child: number | undefined;
  if (release) {
    try {
      const env = loginStart ? await loginStartEnv(process.env, loginStart) : process.env;
      const pid = (child = spawnDetachedInbox(dataDir, tailscale, own.command, env));
      trace.step("spawned", pid !== undefined ? { child: pid } : {});
    } catch (error) {
      release();
      throw error;
    }
  }
  try {
    const running = await waitUntilRunning(dataDir);
    if (!running) {
      // A switch puts the old binary and data back next: an Inbox still booting must not come up on them.
      if (own.stopIfNotUp && child !== undefined) await stopPid(child);
      const words = existsSync(join(inboxDir(dataDir), INBOX_DB_FILE)) ? `${inboxReturnFailedWords(dataDir)} Details: ` : "The Plannotator Inbox did not start; see ";
      throw new Error(`${words}${join(inboxDir(dataDir), INBOX_LOG_FILE)}.`);
    }
    return running;
  } finally {
    release?.();
  }
}

/** SIGTERM, then SIGKILL after 5 s: the process is gone when this answers. */
async function stopPid(pid: number): Promise<void> {
  for (const [signal, waitMs] of [["SIGTERM", 5_000], ["SIGKILL", 5_000]] as const) {
    try {
      process.kill(pid, signal);
    } catch {
      return;
    }
    for (const until = Date.now() + waitMs; Date.now() < until && isPidAlive(pid); ) await new Promise((resolve) => setTimeout(resolve, 100));
    if (!isPidAlive(pid)) return;
  }
}

/** `--open` over SSH: no browser opened on the remote host, so say how to reach the Inbox. */
export function inboxRemoteOpenHint(port: number): string {
  return `No browser opened: this is a remote session. Forward the port (ssh -L ${port}:127.0.0.1:${port} <this host>) and open the URL, or run plannotator inbox --tailscale.`;
}

/** Where the Inbox is on the tailnet, or why it is not there; the Inbox runs locally either way. Stderr only. */
function reportTailnet(state: Partial<InboxTailscaleState> & { url: string | null; error: string | null } | undefined, requested: boolean): void {
  if (!state) {
    if (requested) process.stderr.write("Over your tailnet: not published.\n");
    return;
  }
  if (state.exposed?.length) process.stderr.write(`Warning: ${exposureWarning(state.exposed)} Open Settings > Over your tailnet to replace it.\n`);
  if (requested && state.on === false && state.source === "env") {
    process.stderr.write("Not published over your tailnet: PLANNOTATOR_INBOX_TAILSCALE turns it off in the Inbox's environment.\n");
    return;
  }
  if (state.url) {
    const who = state.allowed?.length ? ` (only ${state.allowed.join(", ")})` : "";
    process.stderr.write(`Over your tailnet: ${state.url}${who}\n`);
    writeUrlQr(state.url);
    return;
  }
  if (state.error) process.stderr.write(`Not published over your tailnet: ${state.error} The Inbox runs on this computer as usual.\n`);
}

/** `--tailscale` is for this run; say how to keep it. */
function reportFlagScope(): void {
  process.stderr.write(
    'Published for this run. To publish at every start, turn on "Over your tailnet" in the Inbox\'s Settings (or set PLANNOTATOR_INBOX_TAILSCALE=1).\n',
  );
}

/**
 * `--tailscale` with an Inbox already running: ask it to publish for this
 * run, through its token-guarded connection route. An Inbox that predates
 * the route answers 404.
 */
async function publishRunningInbox(entry: InboxRegistryEntry): Promise<void> {
  try {
    const response = await fetch(`http://127.0.0.1:${entry.port}/api/inbox/control/tailscale`, {
      method: "POST",
      headers: { Authorization: `Bearer ${entry.token}`, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404) {
      process.stderr.write("The running Inbox is an older version without --tailscale; quit it and run plannotator inbox --tailscale again.\n");
      return;
    }
    if (!response.ok) {
      process.stderr.write(`The running Inbox did not publish over your tailnet (HTTP ${response.status}).\n`);
      return;
    }
    const body = (await response.json()) as { tailscale?: InboxTailscaleState };
    reportTailnet(body.tailscale, true);
    if (body.tailscale?.url && body.tailscale.source === "flag") reportFlagScope();
  } catch (error) {
    process.stderr.write(`Could not reach the running Inbox: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

const INBOX_OPEN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The thread `--open` names: a thread or message id (`msg_…`), or a link
 * with `#thread=` (the Inbox's own, or the one the agent tools hand out).
 * Null when it is none of these.
 */
export function inboxThreadRef(arg: string): string | null {
  const value = arg.trim();
  const hash = value.indexOf("#");
  const id = hash === -1 ? value : new URLSearchParams(value.slice(hash + 1)).get("thread");
  // A link copied with the punctuation of the sentence it sat in (`…#thread=msg_…).`): no id ends with it.
  const kept = id ? withoutLinkTail(id, INBOX_OPEN_ID) : null;
  return kept && INBOX_OPEN_ID.test(kept) ? kept : null;
}

/**
 * `--open <thread>`: ask the running Inbox to show the thread in the window
 * the person used last on this computer, through its token-guarded
 * connection route. `shown: false`: no window is open (or the Inbox predates
 * the route), and the caller opens one at the thread. `unknown`: no such
 * thread, in words for stderr.
 */
async function showInRunningInbox(entry: InboxRegistryEntry, thread: string): Promise<{ shown: boolean; thread: string | null; unknown: string | null }> {
  try {
    const response = await fetch(`http://127.0.0.1:${entry.port}/api/inbox/control/show`, {
      method: "POST",
      headers: { Authorization: `Bearer ${entry.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ thread }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await response.json().catch(() => ({}))) as { shown?: unknown; thread?: unknown; code?: unknown; error?: unknown };
    if (body.code === "thread_unknown") return { shown: false, thread: null, unknown: typeof body.error === "string" ? body.error : `No thread ${thread} in this Inbox.` };
    if (!response.ok) return { shown: false, thread: null, unknown: null };
    return { shown: body.shown === true, thread: typeof body.thread === "string" ? body.thread : null, unknown: null };
  } catch {
    return { shown: false, thread: null, unknown: null };
  }
}

/** What connecting the agents did, on stderr (stdout is unchanged). Nothing when nothing changed. */
function reportConnect(report: InboxConnectReport | undefined): void {
  if (!report) return;
  for (const line of formatConnectReport(report)) process.stderr.write(`${line}\n`);
}

/**
 * `plannotator inbox` with an Inbox already running (an agent may have
 * started it with --background): ask it to connect the agents on this
 * computer, through its token-guarded connection route. An Inbox that
 * predates the route answers 404, and connects nothing.
 */
/** `--open` returns within this, the connect included (its callers wait 30 s). */
const OPEN_DONE_WITHIN_MS = 25_000;

async function connectRunningInbox(entry: InboxRegistryEntry, timeoutMs = 40_000): Promise<void> {
  try {
    const response = await fetch(`http://127.0.0.1:${entry.port}/api/inbox/control/connect`, {
      method: "POST",
      headers: { Authorization: `Bearer ${entry.token}`, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return;
    const body = (await response.json()) as { connect?: InboxConnectReport };
    reportConnect(body.connect);
  } catch {
    // The agents are connected at the next run.
  }
}

/** The debug log is decided at start, so the variable cannot reach an Inbox that is already up: say so, on stderr. */
async function reportDebugNeedsStart(dataDir: string): Promise<void> {
  if (process.env.PLANNOTATOR_INBOX_DEBUG !== "1") return;
  const status = await inboxStatus(dataDir);
  if (status.state !== "running" && status.state !== "busy") return;
  process.stderr.write("PLANNOTATOR_INBOX_DEBUG is read at start, so it does nothing for the Inbox already running. Run plannotator inbox stop first, or set inboxDebug: true in config.json and Restart.\n");
}

/** Run the Inbox server in this process until a signal or the stop route ends it. */
async function serveInbox(dataDir: string, open: boolean, htmlContent: string | undefined, tailscale: boolean, connect: boolean): Promise<never> {
  // A detached Inbox runs under its starter's lock; anyone else takes it, so
  // two people (or a person and an agent) never start two writers on one store.
  const lockHeldByStarter = process.env[LOCK_HELD_ENV] === "1";
  delete process.env[LOCK_HELD_ENV];
  const trace = inboxStartTrace(dataDir, lockHeldByStarter ? "detached" : "direct");
  // Held for this start now too: a starter that exits early never makes it look abandoned.
  if (lockHeldByStarter) joinInboxStartLock(dataDir);
  const release = lockHeldByStarter ? null : acquireInboxStartLock(dataDir);
  trace.step(lockHeldByStarter ? "lock_joined" : release ? "lock_taken" : "lock_wait");
  if (!lockHeldByStarter && !release) {
    const running = await waitUntilRunning(dataDir);
    if (!running) {
      process.stderr.write("Another Plannotator Inbox is starting and did not come up; try again.\n");
      process.exit(1);
    }
    process.stderr.write(`Plannotator Inbox: ${running.url}\n`);
    if (tailscale) await publishRunningInbox(running);
    if (open) await openBrowser(running.url);
    if (connect) await connectRunningInbox(running);
    process.exit(0);
  }
  let inbox: Awaited<ReturnType<typeof startInboxServer>>;
  try {
    const status = await inboxStatus(dataDir);
    if (status.state === "running" || status.state === "busy") {
      trace.step(status.state === "running" ? "already_running" : "busy_wait", { inbox: status.entry.pid });
      const entry = status.state === "running" ? status.entry : await waitForBusyInbox(dataDir, status.entry.pid);
      process.stderr.write(`Plannotator Inbox: ${entry.url}\n`);
      if (tailscale) await publishRunningInbox(entry);
      if (open) await openBrowser(entry.url);
      if (connect) await connectRunningInbox(entry);
      process.exit(0);
    }
    // A detached Inbox's starter has decided already (the window's Restart runs inside the Inbox it replaces).
    const unreachable = lockHeldByStarter ? null : await outOfReach(status);
    if (unreachable) {
      trace.step("out_of_reach", { inbox: unreachable.pid });
      release?.();
      process.stderr.write(`${unreachable.error.message}\n`);
      process.exit(1);
    }
    // A restore killed partway is undone first, so this Inbox never opens half old, half restored data.
    try {
      const settled = settleUnfinishedRestore(dataDir);
      if (settled) process.stderr.write(`${settled}\n`);
    } catch (error) {
      release?.();
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
    if (loginStart && !loginStart.read) {
      process.stderr.write("Inbox: your login shell did not answer in time; no ping and no sharing until it is read.\n");
      void retryLoginStart(process.env, loginStart).then((next) => {
        loginStart = next;
        process.stderr.write("Inbox: your login shell is read; its settings are in force.\n");
      });
    }
    inbox = await startInboxServer({
      dataDir,
      version: getCliVersion() ?? "dev",
      htmlContent,
      // Live sites (packages/server/inbox-live.ts): the live bridge's sources, as annotate's live sessions get them.
      liveBridge: { bridgeScript: BRIDGE_SCRIPT, bridgeBootstrap: LIVE_BRIDGE_BOOTSTRAP, annotationCss: ANNOTATION_HIGHLIGHT_CSS },
      semDiff: loadEmbeddedSemDiff,
      selfCommand: selfCommand(),
      // The MCP `inbox_help` tool: what `plannotator inbox --help` prints, from the same function (inbox-help-text.ts).
      inboxHelp: { text: (topic) => inboxHelpText(selfCommand(), topic, { quiet: true }), topics: INBOX_HELP_TOPIC_NAMES },
      publishTailnet: tailscale,
      // Testing knob: how long a reply waits on a busy agent before it goes in by itself (default 5 minutes).
      ...autoSendAfterMsFromEnv(),
      // The stop route (uninstall --purge) ends the process.
      onStopRequested: () => void inbox.settled().finally(() => process.exit(0)),
      // Its data folder (or inbox.json) is gone or another Inbox's: nothing
      // can reach this one and it has no store, so it ends (the server has
      // stopped and said why on stderr) instead of running on headless.
      onDataGone: () => process.exit(0),
      // The window's Restart: this server has stopped listening, so the
      // registry reads stopped; start the binary on disk detached (its own
      // start lock, the last port first) and end this process. A run
      // published only by --tailscale passes it on.
      onRestartRequested: () => {
        trace.step("restart");
        ensureInboxRunning(dataDir, { tailscale: inbox.tailscale.runOnly(), before: inbox.settled })
          .catch((error) => process.stderr.write(`Restart failed: ${error instanceof Error ? error.message : String(error)}\n`))
          .finally(() => process.exit(0));
      },
    });
  } catch (error) {
    if (!(error instanceof InboxReturnError)) throw error;
    release?.();
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  } finally {
    release?.();
  }
  // Serving now: a stray unhandled rejection goes to inbox.log and the Inbox keeps running (inbox-stray-rejection.ts).
  keepServingThroughStrayRejections(join(inboxDir(dataDir), INBOX_LOG_FILE));
  trace.step("serving", { port: inbox.port });
  // What the settle above moved to the trash goes now, the start lock released, without holding the server up.
  void emptyOwnTrashLater(dataDir);
  const shutdown = (code: number) => {
    inbox.stop();
    process.exit(code);
  };
  process.once("SIGINT", () => shutdown(130));
  process.once("SIGTERM", () => shutdown(143));
  await handleInboxServerReady(inbox, { open });
  // Off the request path: the window is already open, and its note dialog shows
  // what this did once it is done (GET /api/inbox/agents).
  if (connect) void inbox.connectAgents().then(reportConnect, () => {});
  const tailnet = inbox.tailscale.state();
  if (tailnet.on || tailscale) {
    // This process's stderr already carries the server's own exposure warning.
    reportTailnet({ ...tailnet, exposed: [] }, tailscale);
    if (tailnet.url && tailnet.source === "flag") reportFlagScope();
  }
  return new Promise<never>(() => {});
}

/**
 * `plannotator inbox --notes codex,gemini`: add the Inbox note to these
 * agents' instructions files (inbox-agent-notes.ts), for the install prompt
 * once the person agreed in chat, and mark the window's one-time question as
 * answered. Starts nothing. Exit 0 when every note is there, 1 otherwise.
 */
async function writeNotes(dataDir: string, list: string): Promise<number> {
  const ids = [...new Set(list.split(",").map((id) => id.trim()).filter(Boolean))];
  const unknown = ids.filter((id) => !(INBOX_NOTE_AGENT_IDS as readonly string[]).includes(id));
  if (ids.length === 0 || unknown.length > 0) {
    process.stderr.write(`Unknown agent${unknown.length === 1 ? "" : "s"} for --notes: ${unknown.join(", ") || "(none)"}. Use any of: ${INBOX_NOTE_AGENT_IDS.join(", ")}.\n`);
    return 1;
  }
  const environment = createAgentEnvironment();
  if (inboxNotesDisabled(environment.env)) {
    process.stderr.write("PLANNOTATOR_INBOX_NOTES=0 is set: notes are off, nothing was written.\n");
    return 1;
  }
  let ok = true;
  const added: InboxNoteAgentId[] = [];
  for (const id of ids as InboxNoteAgentId[]) {
    const label = INBOX_AGENT_LABELS[id];
    // Never a note, written or to copy, for an agent that is not on this computer.
    if (!agentSpec(id).detect(environment)) {
      ok = false;
      process.stderr.write(`${label}: not added (${label} was not found on this computer).\n`);
      continue;
    }
    if (id === "cursor") {
      // Cursor keeps its rules in the app: nothing is written; the note (without the markers) goes to stdout to copy.
      // With the person's rules for all agents after it, as the other notes carry them (a copy: changed rules need a new copy).
      process.stdout.write(`${inboxNoteBodyWith(sharedNoteRules(noteRulesConfig(dataDir, loadConfig())))}\n\n`);
      process.stderr.write("Cursor: nothing written. Cursor keeps its rules in the app: copy the note above into Customize → Rules in Cursor. Plannotator can't see, update or remove that copy.\n");
      added.push(id);
      continue;
    }
    const change = addInboxNote(id, dataDir, environment);
    if (!change.ok) {
      ok = false;
      process.stderr.write(`${label}: not added (${change.reason}).\n`);
      continue;
    }
    added.push(id);
    const said = {
      added: `Added a marked section to ${change.path}`,
      created: `Created ${change.path}`,
      updated: `Updated the note in ${change.path}`,
      unchanged: `${change.path} already has the note`,
      "kept-edited": `${change.path} has the note as you edited it; left as it is`,
      shared: `${change.path} already has the note (a file another agent reads too)`,
      "kept-shared": "",
      removed: "",
      deleted: "",
    }[change.action];
    process.stderr.write(`${label}: ${said}.\n`);
  }
  // The window never asks about an agent whose note is there now; the others are still asked, once each.
  await markNotesAsked(added, { dataDir, selfCommand: selfCommand(), environment });
  if (ok && added.some((id) => id !== "cursor")) process.stderr.write("Each agent reads it from its next session. Remove it in the Inbox's Settings or with plannotator uninstall.\n");
  return ok ? 0 : 1;
}

/**
 * `plannotator inbox status [--json]`. Exit 0: running. 1: not running (it
 * never ran with this data dir, or the process its record names is gone).
 * 2: not answering (a live process holds its port but does not answer).
 */
async function statusCommand(dataDir: string, asJson: boolean): Promise<number> {
  const status = await inboxStatus(dataDir);
  const entry = status.state === "missing" ? null : status.entry;
  const cliVersion = getCliVersion() ?? "dev";
  const code = status.state === "running" ? 0 : status.state === "busy" ? 2 : 1;
  if (asJson) {
    const report = {
      state: status.state === "busy" ? "not_answering" : status.state === "missing" ? "never_started" : status.state,
      running: status.state === "running",
      // Why a record names no running Inbox: the process exited, another Inbox has the port, or the pid is another program's.
      reason: status.state === "stopped" ? status.reason : null,
      url: entry?.url ?? null,
      port: entry?.port ?? null,
      pid: entry?.pid ?? null,
      version: status.state === "running" ? status.health.version : (entry?.version ?? null),
      started_at: entry?.startedAt ?? null,
      tailnet_url: status.state === "running" ? (entry?.tailscale?.url ?? null) : null,
      ...(status.state === "running" && entry?.cloudflare_access ? { cloudflare_access: entry.cloudflare_access } : {}),
      data_dir: dataDir,
      record: inboxRegistryPath(dataDir),
      cli_version: cliVersion,
    };
    await writeWholeToStdout(`${JSON.stringify(report, null, 2)}\n`);
    return code;
  }
  let lines = "";
  const out = (line: string) => void (lines += `${line}\n`);
  if (status.state === "missing") {
    out("Plannotator Inbox: not running (it has never run with this data dir)");
  } else if (status.state === "stopped") {
    const why = { dead_pid: "that process has exited", other_session: "its port answers for another Inbox now", no_answer: `nothing answers on its port; pid ${status.entry.pid} may be another program now` }[status.reason];
    out("Plannotator Inbox: not running");
    out(`  last ran: pid ${status.entry.pid} on port ${status.entry.port}, version ${status.entry.version}, started ${status.entry.startedAt} (${why})`);
  } else {
    const live = status.entry;
    out(status.state === "running" ? "Plannotator Inbox: running" : `Plannotator Inbox: not answering (pid ${live.pid} holds port ${live.port} but did not answer)`);
    out(`  URL:      ${live.url}`);
    if (status.state === "running" && live.tailscale?.url) out(`  tailnet:  ${live.tailscale.url}`);
    if (status.state === "running" && live.cloudflare_access) out(`  cloudflare: ${describeCfAccessRecord(live.cloudflare_access)}`);
    out(`  pid:      ${live.pid}`);
    out(`  version:  ${status.state === "running" ? status.health.version : live.version}`);
    out(`  started:  ${live.startedAt}`);
  }
  out(`  data dir: ${dataDir}`);
  if (status.state === "running" && status.health.version !== cliVersion) {
    // Restart runs this binary, so it is advised only when that is an update, never a downgrade.
    out(
      isNewerStableVersion(cliVersion, status.health.version)
        ? `This plannotator is ${cliVersion}; plannotator inbox restart starts it in the Inbox's place.`
        : `This plannotator is ${cliVersion}; the Inbox runs ${status.health.version}.`,
    );
  }
  await writeWholeToStdout(lines);
  return code;
}

/**
 * A start lock another starter holds: wait for its start to finish (it
 * releases the lock), so what it starts is the Inbox this command then
 * stops. A stale one (its holders gone, or older than the stale age) is removed.
 * Answers whether a stale one was removed.
 */
async function waitOutStartLock(dataDir: string): Promise<boolean> {
  const lock = join(inboxDir(dataDir), INBOX_START_LOCK);
  // A lock kept fresh this long (a restart refreshes its own) is left to its holder; the stop goes on.
  const deadline = Date.now() + 2 * INBOX_START_LOCK_STALE_MS;
  for (;;) {
    let stale: boolean;
    try {
      stale = inboxStartLockStale(dataDir);
    } catch {
      return false;
    }
    if (stale) {
      rmSync(lock, { recursive: true, force: true });
      return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** The start lock for `restart`, waiting out a starter that holds it; null when it cannot be had. */
async function takeStartLock(dataDir: string): Promise<(() => void) | null> {
  const deadline = Date.now() + INBOX_START_LOCK_STALE_MS + 1_000;
  for (;;) {
    const release = acquireInboxStartLock(dataDir);
    if (release || Date.now() >= deadline) return release;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** One line for what `stopInbox` did, and whether nothing of this data dir's runs now. */
function stopReport(result: InboxStopResult, hadRecord: boolean): { ok: boolean; line: string } {
  if (result.state === "stopped") {
    const how = {
      stop_route: "",
      SIGTERM: ": it did not stop when asked, so it was sent SIGTERM",
      SIGKILL: ": it outlived SIGTERM, so it was killed (SIGKILL)",
    }[result.by];
    return { ok: true, line: `Stopped the Plannotator Inbox (pid ${result.pid})${how}.` };
  }
  if (result.state === "not_running") {
    if (!result.stale) return { ok: true, line: hadRecord ? "No Plannotator Inbox is running." : "No Plannotator Inbox is running (it has never run with this data dir)." };
    const { pid, reason } = result.stale;
    const why = {
      dead_pid: `its record named pid ${pid}, which has already exited`,
      other_session: `its port answers for another Inbox now, which was left alone`,
      no_answer: `its record names pid ${pid}, which is another program now (pids are reused); it was left alone`,
      not_ours: `its record names the Inbox of another data dir (pid ${pid}; this data dir looks copied from that one), which was left alone`,
    }[reason];
    return { ok: true, line: `No Plannotator Inbox is running: ${why}.` };
  }
  const why = {
    busy: `is not answering, and pid ${result.pid} could not be proven to be the Inbox, so nothing was sent to it`,
    unproven: `did not stop when asked, and pid ${result.pid} could not be proven to be the Inbox, so nothing was sent to it`,
    survived: "is still running after SIGTERM and SIGKILL",
  }[result.reason];
  const end = process.platform === "win32" ? "end it in Task Manager" : `end it yourself (kill ${result.pid})`;
  return { ok: false, line: `The Plannotator Inbox (pid ${result.pid}) ${why}. If it is the Inbox, ${end} and run this again.` };
}

/** `plannotator inbox stop`. Exit 0 when no Inbox of this data dir runs afterwards, 1 when one still does. */
async function stopCommand(dataDir: string): Promise<number> {
  if (await waitOutStartLock(dataDir)) process.stderr.write("Removed a stale start lock (a start that never finished).\n");
  const hadRecord = readInboxRegistry(dataDir) !== null;
  const report = stopReport(await stopInbox(dataDir, { escalate: true }), hadRecord);
  if (!report.ok) {
    process.stderr.write(`${report.line}\n`);
    return 1;
  }
  process.stdout.write(`${report.line}\n`);
  return 0;
}

/**
 * `plannotator inbox restart [--tailscale]`: stop the Inbox (as `stop`
 * does), then start it detached through the one detached start, never a
 * browser tab, and print its URL on stdout. A run published only by
 * `--tailscale` is published again. The start lock is held from before the
 * stop until the new Inbox answers, so an agent that finds the Inbox stopped
 * in between waits for this start instead of racing it.
 */
async function restartCommand(dataDir: string, tailscale: boolean): Promise<number> {
  if (!isInboxTurnedOn(dataDir)) {
    process.stderr.write(`${INBOX_OFF_LINE}\n`);
    return 1;
  }
  const unreachable = await outOfReach(await inboxStatus(dataDir));
  if (unreachable) {
    process.stderr.write(`${unreachable.error.message}\n`);
    return 1;
  }
  const release = await takeStartLock(dataDir);
  if (!release) {
    process.stderr.write("Another Plannotator Inbox start holds the start lock and did not finish; try again.\n");
    return 1;
  }
  let handedOver = false;
  try {
    const hadRecord = readInboxRegistry(dataDir) !== null;
    const stopped = await stopInbox(dataDir, { escalate: true });
    const report = stopReport(stopped, hadRecord);
    process.stderr.write(`${report.line}\n`);
    if (!report.ok) return 1;
    if (stopped.state === "not_running" && stopped.stale?.reason === "not_ours") {
      // A start would find that Inbox through this record and start nothing: say so instead of naming it as restarted.
      process.stderr.write("Nothing was restarted: while that Inbox runs, this data dir's record names it.\n");
      return 1;
    }
    // The stop can take a while; the lock's age starts again, so no starter takes it as stale meanwhile.
    try {
      const now = new Date();
      utimesSync(join(inboxDir(dataDir), INBOX_START_LOCK), now, now);
    } catch {
      // Best effort.
    }
    handedOver = true;
    const entry = await startDetachedInbox(dataDir, release, tailscale || (stopped.state === "stopped" && stopped.tailscaleRunOnly));
    process.stderr.write(`Started the Plannotator Inbox (pid ${entry.pid}, version ${entry.version}).\n`);
    reportTailnet(readInboxRegistry(dataDir)?.tailscale ?? entry.tailscale, tailscale);
    process.stdout.write(`${entry.url}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    if (!handedOver) release();
  }
}

/** What `whileInboxStopped` did: refused (the Inbox could not be stopped for sure), or ran `work` and started the Inbox again when asked. */
export type InboxStoppedRun<T> =
  | { ok: false; line: string }
  | { ok: true; value: T; wasRunning: boolean; tailscale: boolean; started: InboxRegistryEntry | null; startError: string | null };

/**
 * `plannotator update --candidate/--release/--restore`: stop this data dir's Inbox as `restart` does (the start
 * lock held from before the stop, so an agent that finds it stopped waits for this start instead of starting one),
 * run `work` only once nothing of this data dir runs, then start it as `restart` does (a run published only by
 * `--tailscale` is published again) when it was running or `options.start` says so. The lock is kept fresh while
 * `work` runs. `work` must not throw; it answers what it did.
 */
export async function whileInboxStopped<T>(
  dataDir: string,
  work: (keepFresh: (beforeRename?: boolean) => void) => Promise<T> | T,
  options: { start?: boolean; tailscale?: boolean; startIf?: (value: T) => boolean; command?: string[] } = {},
): Promise<InboxStoppedRun<T>> {
  const unreachable = await outOfReach(await inboxStatus(dataDir));
  if (unreachable) return { ok: false, line: unreachable.error.message };
  const taken = await takeStartLock(dataDir);
  if (!taken) return { ok: false, line: `Another Plannotator Inbox start holds the start lock (${join(inboxDir(dataDir), INBOX_START_LOCK)}) and did not finish; nothing was changed. Try again in a minute.` };
  const owned = () => holdsInboxStartLock(dataDir);
  // Never another start's lock: one that took it over (it went stale) releases its own.
  const release = () => {
    if (owned()) taken();
  };
  const lock = join(inboxDir(dataDir), INBOX_START_LOCK);
  let touched = 0;
  const touch = () => {
    touched = Date.now();
    try {
      const now = new Date();
      utimesSync(lock, now, now);
    } catch {
      // Best effort.
    }
  };
  // Called by the timer while this waits, and by `work` itself (every file it copies, and before every rename,
  // when it also checks this process still holds the lock), which runs without yielding.
  const keepFresh = (beforeRename = false) => {
    if (beforeRename && !owned()) throw new StartLockLost(`another Inbox start took over the start lock (${lock}), so this stopped and changed nothing more`);
    if (Date.now() - touched >= 2_000) touch();
  };
  const fresh = setInterval(touch, 5_000);
  let handedOver = false;
  try {
    const hadRecord = readInboxRegistry(dataDir) !== null;
    const stopped = await stopInbox(dataDir, { escalate: true });
    const report = stopReport(stopped, hadRecord);
    if (!report.ok) return { ok: false, line: report.line };
    if (stopped.state === "not_running" && stopped.stale?.reason === "not_ours") return { ok: false, line: `${report.line} Nothing was changed.` };
    const wasRunning = stopped.state === "stopped";
    const tailscale = options.tailscale ?? (stopped.state === "stopped" && stopped.tailscaleRunOnly);
    const value = await work(keepFresh);
    clearInterval(fresh);
    // Lost: the start that took the lock over settles the data and starts the Inbox; this starts nothing.
    if (!owned()) return { ok: true, value, wasRunning, tailscale, started: null, startError: "another Inbox start took over the start lock and starts the Inbox" };
    const start = (options.start ?? wasRunning) && (options.startIf ? options.startIf(value) : true) && isInboxTurnedOn(dataDir);
    if (!start) return { ok: true, value, wasRunning, tailscale, started: null, startError: null };
    touch();
    handedOver = true;
    try {
      const started = await startDetachedInbox(dataDir, release, tailscale, { command: options.command, stopIfNotUp: true });
      return { ok: true, value, wasRunning, tailscale, started, startError: null };
    } catch (error) {
      return { ok: true, value, wasRunning, tailscale, started: null, startError: error instanceof Error ? error.message : String(error) };
    }
  } finally {
    clearInterval(fresh);
    if (!handedOver) release();
  }
}

function usageError(message: string): never {
  process.stderr.write(`${message}\nRun 'plannotator inbox --help' for usage.\n`);
  process.exit(1);
}

export interface InboxCommandAssets {
  /**
   * Reads the built window (`apps/hook/dist/inbox.html`), embedded by the binary. A function because
   * only serving needs the page, and every agent session keeps an `inbox mcp` process running.
   */
  htmlContent?: () => string;
  /** The global `--json` flag (index.ts takes it out of the arguments first); `status` reads it, `stop` and `restart` refuse it. */
  json?: boolean;
}

const OPEN_FLAGS = new Set(["--background", "--no-open", "--no-connect", "--tailscale", "--notes"]);

export function inboxOpenTarget(words: readonly string[]): { off: "off" | "on" } | { thread: string } | null {
  const first = words.join(" ").trim().split(/\s+/)[0] ?? "";
  const off = inboxOffArgument(first);
  if (off) return { off };
  const thread = first ? inboxThreadRef(first) : null;
  return thread?.startsWith("msg_") ? { thread } : null;
}

export async function runInboxCommand(args: readonly string[], assets: InboxCommandAssets = {}): Promise<never> {
  const dataDir = getPlannotatorDataDir();
  // A launched Claude Code session's PermissionRequest hook (inbox-permission-hook.ts): never starts or connects anything.
  if (args[0] === "permission-hook") {
    if (args.length > 1) usageError(`Unknown inbox permission-hook option: ${args[1]}`);
    return runPermissionHook(dataDir);
  }
  // Its Stop hook (inbox-waiting-hook.ts), the same way.
  if (args[0] === "waiting-hook") {
    if (args.length > 1) usageError(`Unknown inbox waiting-hook option: ${args[1]}`);
    return runWaitingHook(dataDir);
  }
  // Only a person's `plannotator inbox` connects agents, never a detached start.
  // An Inbox older than DETACHED_ENV (0.28.17 and before) spawns its detached
  // starts (its Restart into an updated binary, --background, a connection)
  // with only LOCK_HELD_ENV, which every detached start has carried since the
  // first Inbox and a person's run never does; so it counts as detached too.
  const detached = process.env[DETACHED_ENV] === "1" || process.env[LOCK_HELD_ENV] === "1";
  delete process.env[DETACHED_ENV];
  loginStart = loginStartOf(process.env[LOGIN_START_ENV]);
  delete process.env[LOGIN_START_ENV];
  // PLANNOTATOR_INBOX_CONNECT=0 in this shell skips it, also on an Inbox an agent started; --no-connect skips it
  // for this run only (Plannotator Desktop: agents connect one at a time, when the person asks).
  const connect = !detached && !args.includes("--no-connect") && !inboxConnectDisabled(process.env);

  if (args[0] === "mcp") {
    // `--t3`: the entry the T3 Code setup adds (`plannotator t3 --help`). It lists its tools only inside a T3 thread.
    const unknown = args.slice(1).find((arg) => arg !== "--t3");
    if (unknown !== undefined) usageError(`Unknown inbox mcp option: ${unknown}`);
    assertTestHome();
    const hostSession = inboxHostSessionFromEnv(process.env);
    await runInboxMcpShim({
      dataDir,
      cwd: process.env.PLANNOTATOR_CWD || process.cwd(),
      ensureRunning: () => ensureInboxRunning(dataDir),
      hostSession,
      antigravityStarted: inboxAntigravityStarted(hostSession, process.env),
      claude: inboxClaudeMcpSessionFromEnv(process.env),
      sessionProject: inboxSessionProjectFromEnv(process.env),
      qwen: inboxQwenShimContext(process.env, homedir(), process.cwd(), process.ppid),
      piParent: inboxPiParentReader(dataDir),
      askAiChild: isAskAiChild(process.env),
      t3EntryIdle: inboxT3EntryIdle(args.includes("--t3"), process.env),
      // Only inside a T3 thread: files and PATH, nothing run.
      t3Here: isT3ThreadId(process.env[INBOX_T3_THREAD_ENV]) ? t3UsableCommandOf(createAgentEnvironment()) !== null : true,
      startOff: inboxStartsOff(process.env[INBOX_START_ENV]),
      agyPrint: () => agyPrintRunAbove(process.ppid),
      chatAppStarted: (entry) => openInboxWindowOnce({ dataDir, url: entry.url, open: (url) => openBrowserDetached(url, { isRemote: isRemoteSession() }) }),
    });
    process.exit(0);
  }

  if (args[0] === "connection") {
    if (hasHelpFlag([...args.slice(1)])) {
      await writeWholeToStdout(`${INBOX_CONNECTION_USAGE}\n`);
      process.exit(0);
    }
    assertTestHome();
    process.exit(await runInboxConnectionCommand(args.slice(1), { dataDir, env: process.env, lines: stdinLines(), write: (line) => void process.stdout.write(line) }));
  }

  if (args[0] === "status") {
    if (args.length > 1) usageError(`Unknown inbox status option: ${args[1]} (status takes only --json)`);
    process.exit(await statusCommand(dataDir, assets.json === true));
  }

  // index.ts takes the global --json out of the arguments; only status prints JSON.
  if ((args[0] === "stop" || args[0] === "restart") && assets.json === true) {
    usageError(`inbox ${args[0]} has no --json output; plannotator inbox status --json reports the Inbox as JSON.`);
  }

  if (args[0] === "stop") {
    if (args.length > 1) usageError(`Unknown inbox stop option: ${args[1]}`);
    process.exit(await stopCommand(dataDir));
  }

  if (args[0] === "restart") {
    const rest = args.slice(1);
    const unknown = rest.find((arg) => arg !== "--tailscale");
    if (unknown) usageError(`Unknown inbox restart option: ${unknown} (restart takes only --tailscale)`);
    process.exit(await restartCommand(dataDir, rest.includes("--tailscale")));
  }

  // A paired cloud agent's machine (PLANNOTATOR_PAIRING) has no Inbox of its own: these reach the person's Inbox
  // through the agent door instead, and work as they do on that computer (inbox-call-command.ts `inboxPairedRouteFetch`).
  const pairedRoute = (args[0] === "projects" || args[0] === "threads" || args[0] === "rows" || args[0] === "icon") && process.env.PLANNOTATOR_PAIRING && !isInboxTurnedOn(dataDir) ? inboxPairedRouteFetch({ env: process.env }) : null;
  if (pairedRoute && "code" in pairedRoute) {
    process.stderr.write(`${pairedRoute.code}: ${pairedRoute.message}\n`);
    process.exit(1);
  }
  const fetchRoute = pairedRoute ? { fetchRoute: pairedRoute } : {};

  if (args[0] === "projects" || args[0] === "threads" || args[0] === "questions" || args[0] === "plans" || args[0] === "agents" || args[0] === "subagents" || args[0] === "pulls" || args[0] === "cards" || args[0] === "rules" || args[0] === "settings" || args[0] === "files" || args[0] === "machines" || args[0] === "computers" || args[0] === "phones" || args[0] === "tags" || args[0] === "messages" || args[0] === "artifacts" || args[0] === "storage" || args[0] === "decided" || args[0] === "initiatives" || args[0] === "routines" || args[0] === "cloud-agents") {
    // Who made a change (inbox-cli/caller.ts): an agent by its session or its shell's mark, the person at a terminal,
    // else "from the command line". Through the door, the pairing's agent, named by the Inbox.
    const caller = (session: string | null) => (pairedRoute ? { ok: true as const, by: null } : commandCallerOf(session, process.env));
    process.exit(await runInboxTableCommand(args[0] === "computers" ? "machines" : args[0], args.slice(1), { json: assets.json === true, self: shellLine(selfCommand()), caller, ensureRunning: () => ensureInboxRunning(dataDir), ...fetchRoute }));
  }

  if (args[0] === "rows") {
    // Through the door the change is the pairing's agent's, named by the Inbox.
    const session = pairedRoute ? null : inboxHostSessionFromEnv(process.env);
    process.exit(await runInboxRowsCommand(args.slice(1), { json: assets.json === true, by: session ? { host: session.host, session: session.session } : null, ensureRunning: () => ensureInboxRunning(dataDir), ...fetchRoute }));
  }

  if (args[0] === "icon") {
    process.exit(await runInboxIconCommand(args.slice(1), { json: assets.json === true, ensureRunning: () => ensureInboxRunning(dataDir), ...fetchRoute }));
  }

  if (args[0] === "cloudflare-access") {
    process.exit(await runCfAccessCommand(args.slice(1), { dataDir, json: assets.json === true, ensureRunning: () => ensureInboxRunning(dataDir) }));
  }

  if (args[0] === "link" || args[0] === "unlink") {
    process.exit(await runInboxLinkCommand(args, () => ensureInboxRunning(dataDir)));
  }

  if (args[0] === "--notes") {
    if (args.length !== 2) usageError("--notes takes one list of agents, e.g. --notes codex,gemini, and no other option.");
    process.exit(await writeNotes(dataDir, args[1]!));
  }

  // `--review`: the Inbox for code review (inbox-review-command.ts). Alone: it starts detached and opens Reviews itself.
  if (args[0] === "--review") {
    if (args.length > 1) usageError("--review takes no other option: plannotator inbox --review");
    process.exit(
      await runInboxReviewCommand({
        firstRun: !isInboxTurnedOn(dataDir),
        markOn: () => markInboxTurnedOn(dataDir),
        load: () => loadConfig({ quiet: true }),
        save: (patch) => saveConfig(patch),
        runningInbox: async () => {
          const status = await inboxStatus(dataDir);
          return status.state === "running" ? status.entry : null;
        },
        ensureInbox: () => ensureInboxRunning(dataDir),
        openUrl: (url) => openBrowserDetached(url, { isRemote: isRemoteSession() }),
        remoteHint: inboxRemoteOpenHint,
        ...(connect ? { connect: (entry: InboxRegistryEntry) => connectRunningInbox(entry, OPEN_DONE_WITHIN_MS) } : {}),
      }),
    );
  }

  let background = false;
  let noOpen = false;
  let open = false;
  /** `--open <thread>`: the thread to show (a thread or message id, or a `#thread=` link). */
  let thread: string | null = null;
  let tailscale = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--background") background = true;
    else if (arg === "--no-open") noOpen = true;
    else if (arg === "--open") {
      open = true;
      const words: string[] = [];
      if (args[i + 1] !== undefined && !args[i + 1]!.startsWith("--")) {
        while (args[i + 1] !== undefined && !OPEN_FLAGS.has(args[i + 1]!)) words.push(args[++i]!);
      }
      const target = inboxOpenTarget(words);
      if (target && "off" in target) {
        const { inboxOffDeps, runInboxOffCommand } = await import("./inbox-off-command");
        process.exit(await runInboxOffCommand(target.off, [], inboxOffDeps()));
      }
      if (target) thread = target.thread;
    }
    else if (arg === "--tailscale") tailscale = true;
    else if (arg === "--no-connect") continue;
    else if (arg === "--notes") usageError("--notes goes first and alone: plannotator inbox --notes codex,gemini");
    else usageError(`Unknown inbox option: ${arg}`);
  }

  if (open && (background || noOpen)) {
    usageError(`--open does not go with ${background ? "--background" : "--no-open"}: it starts the Inbox in the background itself and opens it.`);
  }

  // A person's run (bare, --no-open, --open) turns the Inbox on here; Plannotator's own
  // starts (--background, a detached start) never do, and start nothing until the person
  // has (turned-on.ts). Where it is on already (every existing install) a run does what it
  // did before the mark.
  const personRun = !detached && !background;
  const turnsOnNow = !isInboxTurnedOn(dataDir);
  if (turnsOnNow && !personRun) {
    process.stderr.write(`${INBOX_OFF_LINE}\n`);
    process.exit(1);
  }
  if (turnsOnNow) markInboxTurnedOn(dataDir);

  await reportDebugNeedsStart(dataDir);

  if (background || open) {
    const startedAt = Date.now();
    try {
      const before = await inboxStatus(dataDir);
      const entry = await ensureInboxRunning(dataDir, { tailscale });
      // Stdout stays the local URL alone (agents read it); the tailnet goes to stderr.
      if (tailscale && (before.state === "running" || before.state === "busy")) await publishRunningInbox(entry);
      else reportTailnet(readInboxRegistry(dataDir)?.tailscale ?? entry.tailscale, tailscale);
      const moved = inboxPortMovedLine(entry);
      if (moved) process.stderr.write(`${moved}\n`);
      // --open <thread>: the window open on this computer shows the thread; with none open, a new one opens at it.
      let url = entry.url;
      let opened = false;
      if (open && thread) {
        const shown = await showInRunningInbox(entry, thread);
        if (shown.unknown) {
          process.stderr.write(`${shown.unknown}\n`);
          process.exit(1);
        }
        url = `${entry.url}#thread=${encodeURIComponent(shown.thread ?? thread)}`;
        opened = shown.shown;
      }
      // --open: the person asked for the window (the /plannotator-inbox
      // commands). The opener is never waited for: a browser it starts may
      // hold its output open for as long as it runs.
      if (open && !opened && (await openBrowserDetached(url, { isRemote: isRemoteSession() })) === "remote") {
        process.stderr.write(`${inboxRemoteOpenHint(entry.port)}\n`);
      }
      process.stdout.write(`${url}\n`);
      // --open is the setup's one step: the run that turns the Inbox on connects the agents it finds after the URL
      // is out, as the person's bare run does, within the wait of the callers that run it (the mod's
      // /plannotator-inbox and Droid give the whole command 30 s). The Inbox finishes a connect cut short; only this
      // report of it is lost. Where the Inbox was on already, --open connects nothing and returns at once.
      if (open && connect && turnsOnNow) await connectRunningInbox(entry, Math.max(1_000, OPEN_DONE_WITHIN_MS - (Date.now() - startedAt)));
      process.exit(0);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  }

  const status = await inboxStatus(dataDir);
  if (status.state === "running" || status.state === "busy") {
    let entry: InboxRegistryEntry;
    try {
      entry = status.state === "running" ? status.entry : await waitForBusyInbox(dataDir, status.entry.pid);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
    process.stderr.write(`Plannotator Inbox: ${entry.url}\n`);
    if (tailscale) await publishRunningInbox(entry);
    if (!noOpen) await openBrowser(entry.url);
    if (connect) await connectRunningInbox(entry);
    process.exit(0);
  }
  return serveInbox(dataDir, !noOpen, assets.htmlContent?.(), tailscale, connect);
}

/**
 * `PLANNOTATOR_INBOX_AUTO_SEND_MS`: a testing knob for the end-to-end proof
 * on the compiled binary (approval "inbox-busy-agent-reply"): how long a
 * reply waits on a busy agent before the Inbox puts it into the running turn
 * by itself. A whole number of milliseconds from 1,000 up to the default; it
 * can only make the wait shorter, and only in a build that is not a release
 * (`version` not X.Y.Z, e.g. `0.0.0-dev` or a source run) or under the test
 * sandbox (`PLANNOTATOR_TEST_SANDBOX`). A release ignores it, so an agent that
 * starts the Inbox cannot make replies jump into turns. Anything else is
 * ignored (the default, `INBOX_AUTO_SEND_AFTER_MS`, 5 minutes).
 */
export function autoSendAfterMsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  version: string | undefined = getCliVersion(),
): { autoSendAfterMs?: number } {
  const release = typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version);
  if (release && !env.PLANNOTATOR_TEST_SANDBOX) return {};
  const raw = env.PLANNOTATOR_INBOX_AUTO_SEND_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return {};
  const ms = Number(raw);
  return Number.isSafeInteger(ms) && ms >= 1_000 && ms <= INBOX_AUTO_SEND_AFTER_MS ? { autoSendAfterMs: ms } : {};
}
