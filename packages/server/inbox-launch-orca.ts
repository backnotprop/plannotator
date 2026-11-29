/**
 * Start an agent in Orca (Settings → Agents' "Start new agents in" Orca, as T3 Code is; issues #3869 and #3635 asked
 * for it). The person picks Claude Code in New message as always; the Inbox starts it as a new Orca chat in exactly
 * the project's folder, with the Inbox's first turn for the message as its prompt. The chat is Orca's from then on:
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
 *   orca agent launch --agent claude --worktree path:<folder> --prompt <text> [--model <m> [--effort <e>]]
 *     --surface chat --json                     { ok, result: { outcome: { kind: "structured", sessionId } } }
 *
 * A refusal with `--json` is `{ ok: false, error: { code, message } }` (src/cli/output/cli-error.ts); the code
 * `runtime_unavailable` is Orca not running. The command is `orca` on a Mac and `orca-ide` on Linux, where `orca` is
 * GNOME's screen reader (src/shared/cli/orca-cli-command-name.ts); never on Windows (`orca.cmd` goes through cmd.exe,
 * which the Inbox doesn't trust with a message, as for T3 Code).
 *
 * The message is on the command line (`--prompt`): Orca's CLI takes a launch prompt no other way.
 */

import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { INBOX_ORCA_AGENTS, INBOX_ORCA_HOST, INBOX_ORCA_NAME } from "@plannotator/core/inbox-orca";
import { inboxLaunchTokenOk } from "@plannotator/core/inbox-launch-choice";
import type { InboxLaunchInner, InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { agentHomeAllowed, type AgentEnvironment } from "./inbox-agents";
import { shellQuote } from "./inbox-launch-claude";
import type { LaunchEnv } from "./inbox-launch-env";
import type { LaunchAvailability, LaunchHost, LaunchHostContext, LaunchHostResult, LaunchLive, LaunchStartAway } from "./inbox-launch-host";

/** How long the run line waits for the chat's agent to reach the Inbox before it says it isn't connected (T3 Code's). */
export const ORCA_CONNECT_WAIT_MS = 10 * 60_000;
/** `orca status`, `repo list` and `repo add` may take this long; `agent launch` (it opens the chat) `ORCA_START_TIMEOUT_MS`. */
const ORCA_READ_TIMEOUT_MS = 10_000;
export const ORCA_START_TIMEOUT_MS = 30_000;
/** Where Orca's Mac installer puts the command (src/main/cli/installation/cli-install-constants.ts). */
const ORCA_MAC_COMMAND = "/usr/local/bin/orca";

export const ORCA_LAUNCH_MISSING = "Orca's command is not on this computer";

/** The `orca` to run, or null. A test run (PLANNOTATOR_TEST_SANDBOX) takes only one in its scratch home's temp folder. */
export function orcaFor(e: AgentEnvironment, platform: NodeJS.Platform): string | null {
  if (platform === "win32") return null;
  const command = platform === "linux" ? e.which("orca-ide") : (e.which("orca") ?? (platform === "darwin" && existsSync(ORCA_MAC_COMMAND) ? ORCA_MAC_COMMAND : null));
  if (!command || !agentHomeAllowed(e)) return null;
  return agentHomeAllowed({ homeDir: command, env: e.env }) ? command : null;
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

/** What `orca … --json` printed: `{ ok: true, result }` or `{ ok: false, error: { code, message } }`; null when neither. */
export function orcaAnswerOf(stdout: string): { ok: true; result: unknown } | { ok: false; code: string; message: string } | null {
  const text = stdout.trim();
  for (const candidate of [text, text.slice(text.indexOf("{"))]) {
    try {
      const said = JSON.parse(candidate) as { ok?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } } | null;
      if (said?.ok === true) return { ok: true, result: said.result };
      if (said?.ok === false) return { ok: false, code: typeof said.error?.code === "string" ? said.error.code : "", message: typeof said.error?.message === "string" ? said.error.message : "" };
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

/** Whether `repo list`'s answer has a project at exactly `folder`. */
export function orcaHasRepo(result: unknown, folder: string): boolean {
  const repos = (result as { repos?: unknown } | null)?.repos;
  if (!Array.isArray(repos)) return false;
  const want = real(folder);
  return repos.some((repo: { path?: unknown }) => typeof repo?.path === "string" && (repo.path === folder || real(repo.path) === want));
}

/** The `orca agent launch` arguments for a launch: the folder, the prompt, and the person's model and effort (an effort only with a model, as Orca requires). */
export function orcaLaunchArgs(launch: Pick<InboxLaunchRecord, "folder" | "model" | "effort">, agent: string, prompt: string): string[] {
  const model = inboxLaunchTokenOk(launch.model) ? launch.model : null;
  const effort = model && inboxLaunchTokenOk(launch.effort) ? launch.effort : null;
  return ["agent", "launch", "--agent", agent, "--worktree", `path:${launch.folder}`, "--prompt", prompt, ...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : []), "--surface", "chat", "--json"];
}

/** A command as start.log shows it: quoted where a shell would need it, and never the message. */
const shown = (argv: readonly string[]) => ["orca", ...argv.map((arg, i) => (argv[i - 1] === "--prompt" ? "<the message>" : arg))].map((arg) => (/^[\w./:@=<> -]+$/.test(arg) && !arg.includes(" ") ? arg : shellQuote(arg))).join(" ");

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
  const runOrca = (found: Found, args: string[], opts: { cwd?: string; timeoutMs?: number; login?: LaunchEnv } = {}) =>
    found.e.run([found.orca, ...args], { timeoutMs: opts.timeoutMs ?? ORCA_READ_TIMEOUT_MS, ...(opts.cwd ? { cwd: opts.cwd } : {}), env: { ...orcaChildEnv(found.e), ...(opts.login?.PATH ? { PATH: opts.login.PATH } : {}) }, cleanEnv: true });
  const said = (result: { stdout: string; stderr: string }) => `${result.stdout}\n${result.stderr}`.trim().slice(-2000);
  /** Orca is open now: `orca status --json` reaches its runtime. */
  const open = async (found: Found): Promise<boolean> => {
    const status = await runOrca(found, ["status", "--json"]);
    const answer = status.timedOut ? null : orcaAnswerOf(status.stdout);
    return answer?.ok === true && (answer.result as { runtime?: { reachable?: unknown } } | null)?.runtime?.reachable === true;
  };
  const away = (why: LaunchStartAway, text: string) => ({ ok: false as const, code: "failed" as const, text, away: why });

  return {
    agent: INBOX_ORCA_HOST,
    name: INBOX_ORCA_NAME,
    shellNames: [],
    startsWithTurn: true,
    connectWaitMs: ORCA_CONNECT_WAIT_MS,

    async available(): Promise<LaunchAvailability> {
      if (!(await command())) return { ok: false, missing: true, reason: ORCA_LAUNCH_MISSING, code: "missing" };
      return { ok: true, version: "" };
    },

    /** Settings → Agents: Orca's command is on this computer (`installed`), and Orca is open now (`orca status`). */
    async here(): Promise<{ installed: boolean; open: boolean }> {
      const found = await command();
      return { installed: !!found, open: !!found && (await open(found)) };
    },

    startOf: () => ({ full: false, ownMode: false, bypass: false }),
    trusts: () => true,

    /**
     * Start `launch.agent` as an Orca chat in exactly `launch.folder`. `away`: nothing started there, so the engine
     * starts it in the background (`absent`: Orca isn't open here; `refused`: Orca said no). A start that may have made
     * the chat (no answer in time) fails with no `away`, so no second agent runs on the message.
     */
    async start(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv; firstTurn?: string }) {
      const found = await command();
      if (!found) return away("absent", `${ORCA_LAUNCH_MISSING}.`);
      const agent = INBOX_ORCA_AGENTS[launch.agent];
      if (!agent) return away("refused", `Orca doesn't run ${launch.agent} for the Inbox.`);
      const message = input.firstTurn ?? "";
      if (!message.trim()) return { ok: false as const, code: "failed" as const, text: "The message is empty." };
      if (!(await open(found))) return away("absent", "Orca isn't open on this computer.");

      // A folder Orca has no project for is added first, as a git project when it is a repository's top, else as a
      // folder. One Orca already has is left as it is.
      const listed = await runOrca(found, ["repo", "list", "--json"], { cwd: launch.folder });
      const repos = listed.timedOut ? null : orcaAnswerOf(listed.stdout);
      ctx.startLog(launch.id, `${shown(["repo", "list", "--json"])}\nexit ${listed.timedOut ? "timed out" : listed.exitCode}`);
      if (repos?.ok !== true) return repos?.code === "runtime_unavailable" ? away("absent", "Orca isn't open on this computer.") : away("refused", "Orca didn't list its projects.");
      if (!orcaHasRepo(repos.result, launch.folder)) {
        const addArgs = ["repo", "add", "--path", launch.folder, ...(existsSync(join(launch.folder, ".git")) ? [] : ["--kind", "folder"]), "--json"];
        const added = await runOrca(found, addArgs, { cwd: launch.folder });
        ctx.startLog(launch.id, `${shown(addArgs)}\nexit ${added.timedOut ? "timed out" : added.exitCode}\n${said(added)}`);
        const answer = added.timedOut ? null : orcaAnswerOf(added.stdout);
        if (answer?.ok !== true) return answer?.code === "runtime_unavailable" ? away("absent", "Orca isn't open on this computer.") : away("refused", "Orca didn't add the folder as a project.");
      }

      const args = orcaLaunchArgs(launch, agent, message);
      const result = await runOrca(found, args, { cwd: launch.folder, timeoutMs: startTimeoutMs, login: input.login });
      // The message is never written down here: only the command and what Orca said.
      ctx.startLog(launch.id, `${shown(args)} (in ${launch.folder})\nexit ${result.timedOut ? "timed out" : result.exitCode}\n${said(result)}`);
      if (result.timedOut) return { ok: false as const, code: "failed" as const, text: `Orca didn't answer within ${Math.round(startTimeoutMs / 1000)} seconds. Look at Orca: it may have started the chat.` };
      const answer = orcaAnswerOf(result.stdout);
      if (answer?.ok === true) {
        const made = orcaLaunchedOf(answer.result);
        if (!made) return { ok: false as const, code: "failed" as const, text: "Orca started it but didn't say where. Look at Orca." };
        const inner: InboxLaunchInner | undefined = inboxLaunchTokenOk(launch.model) ? { provider: agent, model: launch.model, agent: "Claude Code" } : undefined;
        ctx.startLog(launch.id, `Orca ${made.chat ? "chat" : "terminal"} ${made.session}`);
        return { ok: true as const, session: made.session, ref: made.session, ...(inner ? { inner } : {}) };
      }
      if (answer?.code === "runtime_unavailable") return away("absent", "Orca isn't open on this computer.");
      return away("refused", "Orca didn't start a chat.");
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
    terminal: (launch: InboxLaunchRecord): string => `cd ${shellQuote(launch.folder)}`,
    // Its prompts wait in Orca's own window.
    permissions: () => ({ sweep() {}, withdrawAll() {} }),
  } satisfies LaunchHost & { here(): Promise<{ installed: boolean; open: boolean }> };
}
