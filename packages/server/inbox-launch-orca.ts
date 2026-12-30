/**
 * Start an agent in Orca (Settings → Agents' "Start new agents in" Orca, as T3 Code is; issues #3869 and #3635 asked
 * for it). The person picks Claude Code, Codex, OpenCode, Pi or Oh My Pi in New message as always; the Inbox starts it
 * as a new Orca chat in exactly the project's folder, with a fixed first prompt. The chat is Orca's from then on:
 * its prompts wait in Orca's window and it has no Stop from here. When Orca isn't open or says no, the agent's own host
 * starts it in the background instead and the run line says why. This is not a host To offers: the engine runs it for
 * a launch that asked for Orca (`InboxLaunchRecord.orca`).
 *
 * Only Orca's documented command line, as Orca 1.4.281 declares it (src/cli/specs/agent-launch.ts and
 * docs/site/content/docs/cli/reference.mdx in github.com/stablyai/orca), never Orca's internal modules:
 *
 *   orca status --json                          { ok, result: { runtime: { reachable } } }: Orca is open
 *   orca repo list --json                       { ok, result: { repos: [{ id, path }] } }
 *   orca repo add --path <folder> [--kind folder] --json      only for a folder Orca has no project for
 *   orca worktree list --repo id:<repo> --json  the project's workspaces, only when the person opens "Starts in"'s list
 *   orca agent launch --agent claude|codex|opencode2|opencode|pi|omp --worktree path:<folder>|id:<picked workspace> --prompt <first prompt> [--model <m> [--effort <e>]]
 *     --surface chat --retry-launch <id> --json { ok, result: { outcome: { kind: "structured", sessionId }, prompt:
 *                                                 { outcome }, warning? } }
 *   orca agent show orca_session_id:<chat> --json   { ok, result: { places: [{ state }] } }: whether its turn runs
 *
 * A refusal with `--json` is `{ ok: false, error: { code, message, data } }` (src/cli/output/cli-error.ts); the code
 * `runtime_unavailable` is Orca not running. The command is `orca` on a Mac and `orca-ide` on Linux, where `orca` is
 * GNOME's screen reader (src/shared/cli/orca-cli-command-name.ts). On Windows it is the `orca.exe` beside `orca.cmd`,
 * never `orca.cmd`: cmd.exe would read the arguments again.
 *
 * Never the person's words on a command line: `--prompt` (Orca's CLI takes a launch prompt no other way) is only a
 * fixed line. The message stays in the Inbox. For Claude Code the line is ORCA_FIRST_PROMPT, and the message reaches
 * the chat's Claude as it reaches a background start: the mod in the chat polls as its own Claude Code session and
 * names the chat (`orca_chat`); the engine then moves the root to that session (`orcaChat` in inbox-launch.ts), and
 * the mod puts it in as the next turn (while Orca has the chat asleep, after the Orca wake's doorbell woke it). Codex
 * has no mod in the chat to name it, so its line (`orcaReadPrompt`) names the message by its id, and the chat's Codex
 * reads it with its Inbox tools as its own Codex thread, as a Codex started in the background answers; once that
 * thread wrote in the message's thread, the engine moves the root to it (`orcaWrote` in inbox-launch.ts) and the
 * Codex wake takes the replies. OpenCode 2, Pi and Oh My Pi go the Codex way with Plannotator's own Inbox tool
 * (`plannotator_inbox`, the plugin's or the extension's), only while the person's switch has it on
 * (`orcaChatToolOn`): Orca's CLI can't turn it on for a chat, as the background start does for its own process. Their
 * plugin or extension in the chat then takes the replies, as for one the person started there.
 *
 * One chat per launch, however often it is started: the launch's own operation id (`--retry-launch`, minted before the
 * first call and kept in the launch's folder across restarts) makes Orca run it at most once and give its recorded
 * answer to every later call (src/cli/agents/agent-launch-request.ts, agent-launch-recovery.ts). An answer that may
 * follow an effect (no answer in time, no JSON, `agent_session_operation_unknown` with `launchOutcome: "unknown"`)
 * starts nothing else: the line offers Try again, which asks Orca again with the same id. Every other refusal comes
 * before Orca made anything (agent-launch-recovery.ts turns any other failure of the call into that code), so the
 * agent starts in the background instead; so does the unknown answer that carries its host's refusal of the request's
 * form (`orcaSchemaRefusalIn`). A chat Orca ran in a terminal instead is running: nothing else starts, and the line
 * sends the person to Orca (`ORCA_STARTED_IN_TERMINAL`).
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, win32 } from "node:path";
import { INBOX_ORCA_AGENTS, INBOX_ORCA_HOST, INBOX_ORCA_IN_TERMINAL, INBOX_ORCA_NAME, INBOX_ORCA_TOOL_AGENTS, INBOX_ORCA_TOO_OLD } from "@plannotator/core/inbox-launch-choice";
import { inboxLaunchTokenOk } from "@plannotator/core/inbox-launch-choice";
import { inboxHostName, type InboxLaunchInner, type InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { resolveInboxTool, resolvePiInboxTool, type PlannotatorConfig } from "@plannotator/shared/config";
import { INBOX_LAUNCHED_LINE, INBOX_ORCA_DOORBELL_BODY, INBOX_ORCA_DOORBELL_FROM, INBOX_ORCA_DOORBELL_SUBJECT, INBOX_TOOL_NAME } from "@plannotator/shared/inbox/connection";
import { writeAgentFileAtomic } from "./agent-files";
import { agentHomeAllowed, type AgentEnvironment } from "./inbox-agents";
import { shellQuote } from "./inbox-launch-claude";
import { powerShellLiteral } from "./inbox-launch-windows";
import { appCliOf } from "./inbox-windows-app-cli";
import type { LaunchEnv } from "./inbox-launch-env";
import { noteOrcaOld, noteOrcaVersion, orcaKnownOld, orcaStatusVersion, orcaUnknownCommandAnswer, orcaVersionTooOld } from "./inbox-orca-version";
import type { LaunchAvailability, LaunchHost, LaunchHostContext, LaunchHostResult, LaunchLive, LaunchStartAway } from "./inbox-launch-host";

/** How long the run line waits for the chat's agent to reach the Inbox before it says it isn't connected (T3 Code's). */
export const ORCA_CONNECT_WAIT_MS = 10 * 60_000;
/** `orca status`, `repo list` and `repo add` may take this long; `agent launch` (it opens the chat) `ORCA_START_TIMEOUT_MS`. */
const ORCA_READ_TIMEOUT_MS = 10_000;
/**
 * What is kept of `orca repo list --json` and `orca worktree list --json`. Orca prints its answer indented, and each
 * project carries its settings and its icon (an uploaded icon is a data: URL): 35 projects with a few uploaded icons
 * made 900 KB on one machine, and still 68 KB with the icons shrunk, past the 64 Ki every other call keeps. The cut
 * JSON read as "Orca didn't list its projects", so every Orca start went to the background.
 */
export const ORCA_LIST_OUTPUT_CAP = 32 * 1024 * 1024;
export const ORCA_START_TIMEOUT_MS = 30_000;
/** The longest Settings → Agents waits for `orca status` (as long as a read of files would take, in effect). */
export const ORCA_SETTINGS_WAIT_MS = 1_500;
/** Where Orca's Mac installer puts the command (src/main/cli/installation/cli-install-constants.ts). */
const ORCA_MAC_COMMAND = "/usr/local/bin/orca";

export const ORCA_LAUNCH_MISSING = "Orca's command is not on this computer";

/**
 * The chat's first prompt, the same for every launch: no words of the person's, no thread. Its Claude ends that turn,
 * and the person's message comes as the next one (the mod delivers to an idle session).
 */
export const ORCA_FIRST_PROMPT = "The person's Plannotator Inbox message comes as your next turn. End this turn now.";

/**
 * The first prompt of a chat whose agent has no mod to hand it the message (Codex, OpenCode, Pi, Oh My Pi): the
 * message's id and how to read it, never its words or title (a New message's id is its thread's too). A background
 * start's launched line goes with it, as in its first wake. `tool`: how the agent lists the Inbox's tools. Codex's
 * MCP server lists them on their own (`codexWakeText`: `send_message`); Plannotator's plugin and extension under one
 * tool (`plannotator_inbox send_message`, as `inboxWakeText` names it).
 */
export const orcaReadPrompt = (message: string, tool: string = ""): string =>
  `Plannotator Inbox: a message (${message})\n${INBOX_LAUNCHED_LINE}\nIts words are in the Inbox, not here: read it with ${tool}read_thread (message_id ${message}), do what it asks, and answer in it: ${tool}send_message with reply_to ${message}.`;

/** The chat's first prompt for a launch of `agent`: Claude Code's fixed line, else the read line for `message`; null when there is no message id to name. */
export function orcaFirstPromptOf(agent: string, message: string | undefined): string | null {
  if (agent === "claude-code") return ORCA_FIRST_PROMPT;
  if (!inboxLaunchTokenOk(message)) return null;
  return orcaReadPrompt(message, INBOX_ORCA_TOOL_AGENTS.includes(agent) ? `${INBOX_TOOL_NAME} ` : "");
}

/**
 * Whether an Orca chat of `agent` will have the Inbox's tools to read its message and take the replies, as the
 * person's own switch says (the same read as the plugin's or the extension's at its start: PLANNOTATOR_INBOX_TOOL,
 * then config.json `inboxTool`, then the host's default; Oh My Pi reads Pi's key with its own default, on). Claude
 * Code and Codex: their own checks decide, so true. Read when a Send asks for Orca: with it off the agent starts in
 * the background, as before; it is never turned on for the person.
 */
export function orcaChatToolOn(agent: string, config: PlannotatorConfig, env: NodeJS.ProcessEnv): boolean {
  if (agent === "opencode") return resolveInboxTool(config, env, "opencode");
  if (agent === "pi" || agent === "oh-my-pi") return resolvePiInboxTool(config, env, agent);
  return true;
}

/**
 * The id `orca agent launch --agent` takes for a launch of `agent`; null for one Orca doesn't run for the Inbox.
 * OpenCode: `opencode2` when that alias is on the PATH, else `opencode` (the Inbox's own OpenCode host takes OpenCode
 * 2 by the same rule: `opencode2`, else an `opencode` that is OpenCode 2).
 */
export function orcaAgentIdOf(agent: string, which: (command: string) => string | null): string | null {
  if (!Object.hasOwn(INBOX_ORCA_AGENTS, agent)) return null;
  if (agent === "opencode" && !which("opencode2")) return "opencode";
  return INBOX_ORCA_AGENTS[agent]!;
}

/** The run line's cause for a start that may have made the chat (its Try again asks Orca again: never a second chat). */
export const ORCA_START_UNCONFIRMED = "Orca didn't confirm the chat. Look at Orca: it may have started the chat.";
/** The run line's cause for a start Orca ran in a terminal, not a chat (its words: INBOX_ORCA_IN_TERMINAL). */
export const ORCA_STARTED_IN_TERMINAL = INBOX_ORCA_IN_TERMINAL;
/** The run line's cause for a start the Inbox closed during (T3 Code's words with Orca's). */
export const ORCA_LAUNCH_INTERRUPTED = "The Inbox closed while Orca was starting. Try again: if Orca made the chat, the Inbox picks it up.";

/** A launch's operation id as Orca makes one (structured-agent-session-mutation.ts): 13-digit ms, `-`, 32 lowercase hex. */
export const ORCA_OPERATION_ID = /^\d{13}-[0-9a-f]{32}$/;
export const orcaOperationId = (now: number = Date.now()): string => `${Math.trunc(now)}-${randomUUID().replaceAll("-", "").toLowerCase()}`;

/** `agent show`'s answer: false while a place runs a turn or waits on the person, true when every place is done; null when it can't say. */
export function orcaTurnEndedOf(result: unknown): boolean | null {
  const places = (result as { places?: unknown } | null)?.places;
  if (!Array.isArray(places) || places.length === 0) return null;
  return !places.some((place: { state?: unknown } | null) => place?.state === "working" || place?.state === "blocked" || place?.state === "waiting");
}

/**
 * What `agent launch` answered, for the launch: `made` (the chat), `away` (nothing made: background), or `unsure` (it
 * may have made one: no answer, no JSON, or Orca's own "outcome unknown").
 */
export function orcaLaunchAnswerOf(result: { timedOut: boolean; stdout: string }): { made: { session: string; chat: boolean }; prompt: string | null; warning: string | null } | { away: "absent" | "refused"; code: string } | { unsure: true } {
  if (result.timedOut) return { unsure: true };
  const answer = orcaAnswerOf(result.stdout);
  if (!answer) return { unsure: true };
  if (answer.ok) {
    const made = orcaLaunchedOf(answer.result);
    if (!made) return { unsure: true };
    const said = answer.result as { prompt?: { outcome?: unknown }; warning?: unknown } | null;
    return { made, prompt: typeof said?.prompt?.outcome === "string" ? said.prompt.outcome : null, warning: typeof said?.warning === "string" ? said.warning : null };
  }
  if (answer.code === "runtime_unavailable") return { away: "absent", code: answer.code };
  // Orca's lost-reply code (agent-launch-recovery.ts) carries `launchOutcome: "unknown"`; the same code without it is a
  // host that can't replay, refusing before it is asked to launch (agent-launch.ts, agent-launch-request.ts).
  if (answer.code === "agent_session_operation_unknown" && (answer.data as { launchOutcome?: unknown } | null)?.launchOutcome === "unknown") {
    // Every call carries `--retry-launch`, so Orca reads it as a replay and turns its host's schema refusal
    // (`invalid_argument`, agent-launch-replay-refusal.ts: "precedes ledger reads") into this unknown, with the
    // refusal's own words after its sentence (agent-launch-recovery.ts). The request is the same on every call of the
    // launch, so no call of it ever got past that check: nothing started, and it starts in the background.
    return orcaSchemaRefusalIn(answer.message) ? { away: "refused", code: "invalid_argument" } : { unsure: true };
  }
  return { away: "refused", code: answer.code };
}

/** The sentence Orca's unknown launch answer opens with (agent-launch-recovery.ts, Orca 1.4.281). */
export const ORCA_LAUNCH_UNKNOWN_MESSAGE = "Orca could not confirm the launch outcome; the agent may already be running and the prompt may already be submitted.";

/** Whether an unknown answer is Orca's host refusing the request's form: its words follow Orca's sentence. */
export function orcaSchemaRefusalIn(message: string): boolean {
  return message.startsWith(`${ORCA_LAUNCH_UNKNOWN_MESSAGE} `) && message.slice(ORCA_LAUNCH_UNKNOWN_MESSAGE.length).trim().length > 0;
}

/**
 * The Mac app's own command (Orca.app/Contents/Resources/bin/orca, the file Orca's installer links from
 * /usr/local/bin): found when the person never set up Orca's shell command. /Applications never under the test
 * sandbox; ~/Applications is in the scratch home there.
 */
export function orcaAppCommands(e: Pick<AgentEnvironment, "homeDir" | "env">): string[] {
  const bundled = ["Orca.app", "Contents", "Resources", "bin", "orca"];
  const sandboxed = !!(e.env.PLANNOTATOR_TEST_SANDBOX || process.env.PLANNOTATOR_TEST_SANDBOX);
  return [...(sandboxed ? [] : [join("/Applications", ...bundled)]), join(e.homeDir, "Applications", ...bundled)];
}

/**
 * The `orca` to run, or null: the one on PATH, else Orca's installer's, else the Mac app's own. A test run
 * (PLANNOTATOR_TEST_SANDBOX) takes only one in its scratch home's temp folder.
 */
export function orcaFor(e: AgentEnvironment, platform: NodeJS.Platform): string | null {
  if (!agentHomeAllowed(e)) return null;
  // The first one there that this Inbox may run (a test run's Inbox passes over the machine's own, /usr/local/bin's).
  const allowed = (file: string) => agentHomeAllowed({ homeDir: file, env: e.env });
  const onPath = platform === "linux" ? e.which("orca-ide") : e.which("orca");
  if (platform === "win32") {
    const direct = onPath ? appCliOf(onPath, platform, e.which)?.argv : null;
    const local = Object.entries(e.env).find(([key]) => key.toUpperCase() === "LOCALAPPDATA")?.[1] ?? win32.join(e.homeDir, "AppData", "Local");
    const installed = win32.join(local, "Programs", "Orca", "resources", "bin", "orca.exe");
    return [direct?.length === 1 ? direct[0]! : null, installed].find((file) => file !== null && existsSync(file) && allowed(file)) ?? null;
  }
  if (onPath) return allowed(onPath) ? onPath : null;
  if (platform !== "darwin") return null;
  return [ORCA_MAC_COMMAND, ...orcaAppCommands(e)].find((file) => existsSync(file) && allowed(file)) ?? null;
}

/**
 * The env an `orca` call gets: the environment's, less every `ORCA_` variable but the app's data folder. An Inbox
 * started from inside an Orca chat inherits that chat's identity (`ORCA_AGENT_SESSION_ID`, `ORCA_TERMINAL_HANDLE`,
 * …), and Orca's CLI would then act as that chat.
 */
export function orcaChildEnv(e: AgentEnvironment): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(e.env)) {
    if (value === undefined || (key.startsWith("ORCA_") && key !== "ORCA_USER_DATA_PATH")) continue;
    env[key] = value;
  }
  return env;
}

/** What `orca … --json` printed: `{ ok: true, result }` or `{ ok: false, error: { code, message, data } }`; null when neither. */
export function orcaAnswerOf(stdout: string): { ok: true; result: unknown } | { ok: false; code: string; message: string; data: unknown } | null {
  const text = stdout.trim();
  for (const candidate of [text, text.slice(text.indexOf("{"))]) {
    try {
      const said = JSON.parse(candidate) as { ok?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } } | null;
      if (said?.ok === true) return { ok: true, result: said.result };
      if (said?.ok === false) return { ok: false, code: typeof said.error?.code === "string" ? said.error.code : "", message: typeof said.error?.message === "string" ? said.error.message : "", data: said.error?.data ?? null };
    } catch {
      // The next.
    }
  }
  return null;
}

/** The chat `agent launch` made: Orca's session id for a chat (`structured`), else the terminal's handle; null when none. */
export function orcaLaunchedOf(result: unknown): { session: string; chat: boolean } | null {
  const outcome = (result as { outcome?: { kind?: unknown; sessionId?: unknown; handle?: unknown } } | null)?.outcome;
  if (outcome?.kind === "structured" && typeof outcome.sessionId === "string" && /^[\w.:-]{1,200}$/.test(outcome.sessionId)) return { session: outcome.sessionId, chat: true };
  if (outcome?.kind === "terminal" && typeof outcome.handle === "string" && /^[\w.:-]{1,200}$/.test(outcome.handle)) return { session: outcome.handle, chat: false };
  return null;
}

const real = (folder: string) => {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
};

/**
 * The path of `repo list`'s project at exactly `folder`, as Orca keeps it (Orca stores a folder as it was given, so
 * `/tmp/shop` and `/private/tmp/shop` are one folder but only Orca's own form selects it); null when none. The same
 * form, exactly, before one that is the same folder by another name.
 */
export function orcaRepoPathOf(result: unknown, folder: string, resolvable: (path: string) => boolean = () => true): string | null {
  const repos = (result as { repos?: unknown } | null)?.repos;
  if (!Array.isArray(repos)) return null;
  const paths = repos.map((repo: { path?: unknown } | null) => repo?.path).filter((path): path is string => typeof path === "string");
  if (paths.includes(folder)) return folder;
  const want = real(folder);
  // `resolvable`: a path that may not be resolved here (outside home, on a drive that may not answer) is compared as written.
  return paths.find((path) => path === want || (resolvable(path) && real(path) === want)) ?? null;
}

/** `repo list`'s project id for the project at `folder` (Orca's own form of it, as `orcaRepoPathOf` finds it); null when none. */
export function orcaRepoIdOf(result: unknown, folder: string, resolvable?: (path: string) => boolean): string | null {
  const path = orcaRepoPathOf(result, folder, resolvable);
  const repos = (result as { repos?: { id?: unknown; path?: unknown }[] } | null)?.repos ?? [];
  const id = path === null ? null : repos.find((repo) => repo?.path === path)?.id;
  return inboxLaunchTokenOk(id) ? id : null;
}

/** An Orca workspace "Starts in" lists (approval "starts-in-places"): its id (the launch's `--worktree id:` selector), its name, its folder, its branch. */
export type OrcaWorkspace = { id: string; name: string; path: string | null; branch: string | null };

/**
 * `orca worktree list --repo id:<repo> --json`'s workspaces (Orca's CLI reference documents the call; the fields of
 * its answer are not in this repo, so each is read only when it is there, as Orca's other lists name them): those
 * with an id the launch can select by. Null for an answer with no list in it.
 */
export function orcaWorkspacesOf(result: unknown): OrcaWorkspace[] | null {
  const list = (result as { worktrees?: unknown } | null)?.worktrees;
  if (!Array.isArray(list)) return null;
  const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return list.flatMap((one: Record<string, unknown> | null) => {
    const id = one?.id;
    if (!inboxLaunchTokenOk(id)) return [];
    const path = str(one!.path);
    const branch = str(one!.branch)?.replace(/^refs\/heads\//, "") ?? null;
    const name = str(one!.displayName) ?? str(one!.name) ?? branch ?? (path ? path.split("/").filter(Boolean).pop()! : id);
    return [{ id, name: name.slice(0, 120), path, branch }];
  });
}

/** Whether `repo list`'s answer has a project at exactly `folder`. */
export function orcaHasRepo(result: unknown, folder: string): boolean {
  return orcaRepoPathOf(result, folder) !== null;
}

/**
 * The `orca agent launch` arguments for a launch: the folder, the fixed first prompt (`orcaFirstPromptOf`), the
 * person's model and effort (an effort only with a model, as Orca requires) and the launch's operation id. The same on
 * every call of one launch, as Orca's replay requires (it refuses a changed request under one id).
 */
export function orcaLaunchArgs(launch: Pick<InboxLaunchRecord, "folder" | "model" | "effort" | "orca">, agent: string, retry: string, orcaPath: string = launch.folder, prompt: string = ORCA_FIRST_PROMPT): string[] {
  const model = inboxLaunchTokenOk(launch.model) ? launch.model : null;
  const effort = model && inboxLaunchTokenOk(launch.effort) ? launch.effort : null;
  // `orcaPath`: the folder as Orca keeps its project (orcaRepoPathOf), so the selector names what Orca has. A workspace
  // the person picked for this message ("Starts in"): that one, by its id.
  const workspace = inboxLaunchTokenOk(launch.orca?.workspace) ? launch.orca.workspace : null;
  return ["agent", "launch", "--agent", agent, "--worktree", workspace ? `id:${workspace}` : `path:${orcaPath}`, "--prompt", prompt, ...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : []), "--surface", "chat", "--retry-launch", retry, "--json"];
}

/** A command as start.log shows it: quoted where a shell would need it. */
const shown = (argv: readonly string[]) => ["orca", ...argv].map((arg) => (/^[\w./:@=<> -]+$/.test(arg) && !arg.includes(" ") ? arg : shellQuote(arg))).join(" ");

/** `startTimeoutMs`: how long `orca agent launch` may take (30 s; a test makes it short). */
export function createOrcaLaunchHost(ctx: LaunchHostContext, options: { startTimeoutMs?: number } = {}) {
  const startTimeoutMs = options.startTimeoutMs ?? ORCA_START_TIMEOUT_MS;
  const nothing = (text: string): LaunchHostResult => ({ exitCode: 0, text });
  type Found = { e: AgentEnvironment; orca: string };
  const command = async (): Promise<Found | null> => {
    const e = await ctx.environment();
    const orca = orcaFor(e, ctx.platform);
    return orca ? { e, orca } : null;
  };
  const runOrca = (found: Found, args: string[], opts: { cwd?: string; timeoutMs?: number; login?: LaunchEnv; stdin?: string; outputCap?: number } = {}) =>
    found.e.run([found.orca, ...args], { timeoutMs: opts.timeoutMs ?? ORCA_READ_TIMEOUT_MS, ...(opts.cwd ? { cwd: opts.cwd } : {}), ...(opts.outputCap ? { outputCap: opts.outputCap } : {}), env: { ...orcaChildEnv(found.e), ...(opts.login?.PATH ? { PATH: opts.login.PATH } : {}) }, cleanEnv: true, ...(opts.stdin === undefined ? {} : { stdin: opts.stdin }) });
  const said = (result: { stdout: string; stderr: string }) => `${result.stdout}\n${result.stderr}`.trim().slice(-2000);
  /** Orca is open now: `orca status --json` reaches its runtime. A version it reports says whether Orca is too old. */
  const open = async (found: Found): Promise<boolean> => {
    const ask = async () => {
      const status = await runOrca(found, ["status", "--json"]).catch(() => null);
      return !status || status.timedOut ? null : orcaAnswerOf(status.stdout);
    };
    const until = Date.now() + ORCA_READ_TIMEOUT_MS;
    let answer = await ask();
    while (ctx.platform === "win32" && answer?.ok === false && answer.code === "runtime_timeout" && Date.now() < until) {
      await Bun.sleep(300);
      answer = await ask();
    }
    const tooOld = answer?.ok === true ? orcaVersionTooOld(orcaStatusVersion(answer.result)) : null;
    if (tooOld !== null) noteOrcaVersion(found.orca, tooOld);
    return answer?.ok === true && (answer.result as { runtime?: { reachable?: unknown } } | null)?.runtime?.reachable === true;
  };
  /** What a call of a newer command (`agent show`, `orchestration send --body-file`) said of Orca's age. */
  const noteAnswer = (found: Found, answer: ReturnType<typeof orcaAnswerOf>): void => {
    if (answer?.ok === true) noteOrcaOld(found.orca, false);
    else if (orcaUnknownCommandAnswer(answer)) noteOrcaOld(found.orca, true);
  };
  const away = (why: LaunchStartAway, text: string) => ({ ok: false as const, code: "failed" as const, text, away: why });

  // Each launch's operation id, kept in its own folder from before its first `agent launch` (so a restarted Inbox asks
  // Orca with the same one), and whether Orca has answered it for good (`answered`: made the chat, or made nothing).
  // `agent`: the `--agent` its first call named (OpenCode's depends on the PATH), so every call of it asks the same.
  type Attempt = { retry: string; answered?: "made" | "away"; agent?: string };
  const attemptFile = (id: string) => join(ctx.launchDir(id), "orca-start.json");
  const attempts = new Map<string, Attempt>();
  const readAttempt = (id: string): Attempt | null => {
    const kept = attempts.get(id);
    if (kept) return kept;
    try {
      const said = JSON.parse(readFileSync(attemptFile(id), "utf8")) as { retry?: unknown; answered?: unknown; agent?: unknown };
      if (typeof said.retry !== "string" || !ORCA_OPERATION_ID.test(said.retry)) return null;
      const agent = typeof said.agent === "string" && (said.agent === "opencode" || Object.values(INBOX_ORCA_AGENTS).includes(said.agent)) ? said.agent : null;
      const attempt: Attempt = { retry: said.retry, ...(said.answered === "made" || said.answered === "away" ? { answered: said.answered } : {}), ...(agent ? { agent } : {}) };
      attempts.set(id, attempt);
      return attempt;
    } catch {
      return null;
    }
  };
  const writeAttempt = (id: string, attempt: Attempt): void => {
    attempts.set(id, attempt);
    try {
      mkdirSync(ctx.launchDir(id), { recursive: true, mode: 0o700 });
      // A temp file and a rename: a write cut short never leaves a file that reads as no id (a second chat on Try again).
      writeAgentFileAtomic(attemptFile(id), `${JSON.stringify(attempt)}\n`, 0o600, false);
    } catch {
      // Kept in memory: Try again in this Inbox still asks with the same id.
    }
  };

  // Settings → Agents' read of whether Orca is open: one `orca status` at a time, waited on at most ORCA_SETTINGS_WAIT_MS.
  let lastOpen: boolean | null = null;
  let reading: Promise<boolean> | null = null;

  return {
    agent: INBOX_ORCA_HOST,
    name: INBOX_ORCA_NAME,
    shellNames: [],
    connectWaitMs: ORCA_CONNECT_WAIT_MS,
    interruptedStart: ORCA_LAUNCH_INTERRUPTED,

    async available(): Promise<LaunchAvailability> {
      if (!(await command())) return { ok: false, missing: true, reason: ORCA_LAUNCH_MISSING, code: "missing" };
      return { ok: true, version: "" };
    },

    /**
     * Settings → Agents: Orca's command is on this computer (`installed`), and Orca is open now (`orca status`). The
     * page never waits longer than `waitMs` for it: a slow answer reads as the last one (null before any), and lands
     * for the next read.
     */
    async here(waitMs: number = ORCA_SETTINGS_WAIT_MS): Promise<{ installed: boolean; open: boolean | null; old?: true }> {
      const found = await command();
      // No `orca` here: whether Orca is open isn't known, so Settings says nothing of it.
      if (!found) return { installed: false, open: null };
      const asked = (reading ??= open(found)
        .then((value) => (lastOpen = value))
        .finally(() => {
          reading = null;
        }));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs);
        (timer as { unref?: () => void }).unref?.();
      });
      const value = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
      // `old`: this Orca is too old for the commands a reply to its chat needs (the row says to update it).
      return { installed: true, open: value ?? lastOpen, ...(orcaKnownOld(found.orca) ? { old: true as const } : {}) };
    },

    /**
     * "Starts in"'s list of Orca workspaces for the project at `folder` (approval "starts-in-places"), asked only when
     * the person opens that list: `repo list`, then `worktree list` of that project, each within `timeoutMs`. Neither
     * brings Orca forward. Null when Orca's command isn't here, Orca isn't open or didn't answer; empty when Orca has
     * no project at the folder yet. `resolvable`: which of Orca's other project paths may be resolved here.
     */
    async workspaces(folder: string, timeoutMs: number = ORCA_READ_TIMEOUT_MS, resolvable?: (path: string) => boolean): Promise<OrcaWorkspace[] | null> {
      const found = await command();
      if (!found) return null;
      const listed = await runOrca(found, ["repo", "list", "--json"], { cwd: folder, timeoutMs, outputCap: ORCA_LIST_OUTPUT_CAP }).catch(() => null);
      const repos = !listed || listed.timedOut ? null : orcaAnswerOf(listed.stdout);
      if (repos?.ok !== true) return null;
      const repo = orcaRepoIdOf(repos.result, folder, resolvable);
      if (!repo) return [];
      const read = await runOrca(found, ["worktree", "list", "--repo", `id:${repo}`, "--json"], { cwd: folder, timeoutMs, outputCap: ORCA_LIST_OUTPUT_CAP }).catch(() => null);
      const answer = !read || read.timedOut ? null : orcaAnswerOf(read.stdout);
      return answer?.ok === true ? orcaWorkspacesOf(answer.result) : null;
    },

    /** `orca agent show`: whether the chat's turn is over (every place `done`); null when Orca can't say. */
    async turnEnded(ref: string): Promise<boolean | null> {
      const found = await command();
      if (!found || !/^[\w.:-]{1,200}$/.test(ref)) return null;
      const result = await runOrca(found, ["agent", "show", `orca_session_id:${ref}`, "--json"]).catch(() => null);
      const answer = !result || result.timedOut ? null : orcaAnswerOf(result.stdout);
      noteAnswer(found, answer);
      return answer?.ok === true ? orcaTurnEndedOf(answer.result) : null;
    },

    /**
     * The `orca` a start runs and the env it runs with (the launch's: the person's login PATH too), for the Orca wake,
     * so a reply reaches a chat through the same command its start used; null when there is none.
     */
    async call(): Promise<{ command: string; env: Record<string, string> } | null> {
      const found = await command();
      return found ? { command: found.orca, env: orcaChildEnv(found.e) } : null;
    },

    /** A start the Inbox closed during whose `agent launch` Orca may have run: asking again with its id is safe. */
    replayable(launchId: string): boolean {
      const attempt = readAttempt(launchId);
      return !!attempt && !attempt.answered;
    },

    startOf: () => ({ full: false, ownMode: false, bypass: false }),
    trusts: () => true,

    /**
     * Start `launch.agent` as an Orca chat in exactly `launch.folder`; `message`: the launched message's id, which the
     * first prompt of a chat with no mod in it names (`orcaFirstPromptOf`). `away`: nothing started there, so the engine
     * starts it in the background (`absent`: Orca isn't open here; `missing`: its command is not here; `refused`:
     * Orca said no before making anything). A start that may have made the chat fails with no `away`, so no second agent runs on
     * the message; its Try again asks Orca again under the same id, which gives back the chat it made.
     */
    async start(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv; message?: string }) {
      const found = await command();
      // No `orca` here: Orca was never asked, and "isn't open" would not be true (the line says Orca isn't on this computer).
      if (!found) return away("missing", `${ORCA_LAUNCH_MISSING}.`);
      const agent = orcaAgentIdOf(launch.agent, (command) => found.e.which(command));
      const prompt = orcaFirstPromptOf(launch.agent, input.message);
      if (!agent || !prompt) return away("refused", `Orca doesn't run ${launch.agent} for the Inbox.`);
      if (!(await open(found))) return away("absent", "Orca isn't open on this computer.");

      // A folder Orca has no project for is added first, as a git project when it is a repository's top, else as a
      // folder. One Orca already has is left as it is.
      const listed = await runOrca(found, ["repo", "list", "--json"], { cwd: launch.folder, outputCap: ORCA_LIST_OUTPUT_CAP });
      const repos = listed.timedOut ? null : orcaAnswerOf(listed.stdout);
      // An answer that does not read says how much came back, so a cut or garbled list is not taken for Orca's refusal.
      const unread = !listed.timedOut && !repos ? `\n${Buffer.byteLength(listed.stdout, "utf8")} bytes of stdout that are not Orca's JSON answer` : "";
      ctx.startLog(launch.id, `${shown(["repo", "list", "--json"])}\nexit ${listed.timedOut ? "timed out" : listed.exitCode}${unread}`);
      if (repos?.ok !== true) return repos?.code === "runtime_unavailable" ? away("absent", "Orca isn't open on this computer.") : away("refused", "Orca didn't list its projects.");
      // The folder as Orca keeps it: its project's own path, or the folder as it is added now (Orca keeps it as given).
      const orcaPath = orcaRepoPathOf(repos.result, launch.folder) ?? launch.folder;
      if (!orcaHasRepo(repos.result, launch.folder)) {
        const addArgs = ["repo", "add", "--path", launch.folder, ...(existsSync(join(launch.folder, ".git")) ? [] : ["--kind", "folder"]), "--json"];
        const added = await runOrca(found, addArgs, { cwd: launch.folder });
        ctx.startLog(launch.id, `${shown(addArgs)}\nexit ${added.timedOut ? "timed out" : added.exitCode}\n${said(added)}`);
        const answer = added.timedOut ? null : orcaAnswerOf(added.stdout);
        if (answer?.ok !== true) return answer?.code === "runtime_unavailable" ? away("absent", "Orca isn't open on this computer.") : away("refused", "Orca didn't add the folder as a project.");
      }

      // The launch's id, written down before Orca is asked: every later call (Try again, a restarted Inbox) uses it.
      const attempt = readAttempt(launch.id) ?? { retry: orcaOperationId(), agent };
      if (!attempt.answered) writeAttempt(launch.id, attempt);
      const args = orcaLaunchArgs(launch, attempt.agent ?? agent, attempt.retry, orcaPath, prompt);
      const result = await runOrca(found, args, { cwd: launch.folder, timeoutMs: startTimeoutMs, login: input.login });
      // Only the command (its prompt is the fixed one) and what Orca said: none of it is the person's.
      ctx.startLog(launch.id, `${shown(args)} (in ${launch.folder})\nexit ${result.timedOut ? "timed out" : result.exitCode}\n${said(result)}`);
      const answer = orcaLaunchAnswerOf(result);
      if ("unsure" in answer) return { ok: false as const, code: "failed" as const, text: result.timedOut ? `Orca didn't answer within ${Math.round(startTimeoutMs / 1000)} seconds. Look at Orca: it may have started the chat.` : ORCA_START_UNCONFIRMED };
      if ("away" in answer) {
        writeAttempt(launch.id, { ...attempt, answered: "away" });
        return away(answer.away, answer.away === "absent" ? "Orca isn't open on this computer." : `Orca didn't start a chat (${answer.code || "no code"}).`);
      }
      writeAttempt(launch.id, { ...attempt, answered: "made" });
      const { made } = answer;
      if (answer.warning) ctx.startLog(launch.id, `Orca: ${answer.warning}`);
      // Orca ran it in a terminal instead (`receipt.reason`: no chat runtime here, …; agent-launch-intent.ts
      // `isAgentLaunchChatFallback`). That Claude is running, but its mod never names a chat, so the Inbox can't tell
      // which session it is: nothing else starts (never a second agent), and the line sends the person to Orca.
      if (!made.chat) {
        ctx.startLog(launch.id, `Orca terminal ${made.session}: not a chat, so the Inbox can't reach it`);
        return { ok: false as const, code: "failed" as const, text: ORCA_STARTED_IN_TERMINAL };
      }
      // Orca kept the first prompt (`not-delivered`, agent-launch-intent.ts: "the caller still owns the text"): the chat
      // gets the Inbox's doorbell mail instead (INBOX_ORCA_DOORBELL_*, as the Orca wake sends it), on stdin, so its
      // Claude starts a turn, reaches the Inbox, and the mod hands over the message. A chat with no mod to hand it over
      // (Codex, OpenCode, Pi, Oh My Pi) gets its read line as the mail. `unconfirmed` is never sent again. The person's
      // message is no part of either: it stays in the Inbox for the chat's session.
      if (made.chat && answer.prompt === "not-delivered") {
        const body = prompt === ORCA_FIRST_PROMPT ? INBOX_ORCA_DOORBELL_BODY : prompt;
        const sent = await runOrca(found, ["orchestration", "send", "--from", INBOX_ORCA_DOORBELL_FROM, "--to", `orca_session_id:${made.session}`, "--type", "status", "--subject", INBOX_ORCA_DOORBELL_SUBJECT, "--body-file", "-", "--json"], { timeoutMs: ORCA_READ_TIMEOUT_MS, stdin: body }).catch(() => null);
        ctx.startLog(launch.id, `Orca didn't put the first prompt in; sent it as mail: ${sent ? `exit ${sent.timedOut ? "timed out" : sent.exitCode}\n${said(sent)}` : "not run"}`);
        const mailed = !sent || sent.timedOut ? null : orcaAnswerOf(sent.stdout);
        noteAnswer(found, mailed);
        // An Orca too old for the mail: the chat is there with no first turn, so its agent never reaches the Inbox.
        // Nothing else starts (the chat is made); the line says to update Orca, and Try again asks Orca again for the
        // same chat and sends the mail then.
        if (orcaUnknownCommandAnswer(mailed)) return { ok: false as const, code: "failed" as const, text: INBOX_ORCA_TOO_OLD };
      } else if (answer.prompt === "unconfirmed") ctx.startLog(launch.id, "Orca didn't confirm the first prompt went in; it is not sent again.");
      const inner: InboxLaunchInner | undefined = inboxLaunchTokenOk(launch.model) ? { provider: attempt.agent ?? agent, model: launch.model, agent: inboxHostName(launch.agent) } : undefined;
      ctx.startLog(launch.id, `Orca ${made.chat ? "chat" : "terminal"} ${made.session}`);
      return { ok: true as const, session: made.session, ref: made.session, ...(inner ? { inner } : {}) };
    },

    // Orca keeps the chat: there is nothing to list, stop or start again from here (no public command for either).
    sessions: async () => null,
    live(session: string): LaunchLive | null {
      return ctx.bridge.runStateOf(session) ?? { busy: null, busySince: null, polls: 0 };
    },
    resume: async (): Promise<LaunchHostResult & { failure: null }> => ({ ...nothing("Orca keeps its chats"), failure: null }),
    stop: async (): Promise<LaunchHostResult> => nothing("Orca has no public command to stop a chat: it runs in Orca"),
    remove: async (): Promise<LaunchHostResult> => nothing("Orca keeps its chats"),
    purge: async (): Promise<LaunchHostResult & { skipped?: string }> => ({ exitCode: 0, text: "", skipped: "Orca keeps its chats in its own state" }),
    attach: (): string | null => null,
    terminal: (launch: InboxLaunchRecord): string => (ctx.platform === "win32" ? `Set-Location -LiteralPath ${powerShellLiteral(launch.folder)}` : `cd ${shellQuote(launch.folder)}`),
    // Its prompts wait in Orca's own window.
    permissions: () => ({ sweep() {}, withdrawAll() {} }),
  } satisfies LaunchHost & { here(waitMs?: number): Promise<{ installed: boolean; open: boolean | null; old?: true }>; workspaces(folder: string, timeoutMs?: number, resolvable?: (path: string) => boolean): Promise<OrcaWorkspace[] | null>; replayable(launchId: string): boolean; call(): Promise<{ command: string; env: Record<string, string> } | null> };
}
