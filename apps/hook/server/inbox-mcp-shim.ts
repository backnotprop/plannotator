/**
 * `plannotator inbox mcp`: the stdio MCP entry for any agent.
 *
 * A thin JSON-RPC proxy, not a second MCP server: each newline-delimited
 * message on stdin is POSTed to the running Inbox's `/mcp` and every message
 * it answers with goes to stdout, so the tool list and its rules live once, in
 * the server. On every message the shim re-reads `inbox/inbox.json` (never
 * caching the port) and, when the Inbox is stopped, starts it detached with
 * `plannotator inbox --background` semantics: no browser tab (a chat app's
 * first start ever opens the window once: inbox-mcp-first-window.ts).
 *
 * Two arguments are filled on the Inbox's own tools when the agent left them
 * out: `project_path` (this shim's working folder, the agent's project) and
 * `agent_session`, so `asked_by: "me"` means this agent session. The session
 * is the agent host's own when the shim runs
 * inside one (`inboxHostSessionFromEnv`: a Claude Code session's
 * `PLANNOTATOR_SESSION_TAG`, a Pi bash call's `PI_SESSION_ID`), so a script or
 * command the session runs sends as that session, exactly as its
 * `plannotator_inbox` tool does: the same author, the same threads, and
 * the person's reply wakes it. Claude Code's own MCP client is the session
 * that started the shim (`inboxClaudeMcpSessionFromEnv`: the
 * `CLAUDE_CODE_SESSION_ID` Claude Code gives its MCP servers), whether or not
 * the mod's tag reached the shim. A Codex session is its thread: Codex names it
 * on every tool call (`params._meta.threadId`, from the `codex-mcp-client`)
 * and in the commands its shell runs (`CODEX_THREAD_ID`), and the shim sends
 * as `agent_host: "codex"` with that id, so the Inbox can queue the person's
 * reply into that thread (packages/server/inbox-codex-wake.ts). A Qwen Code
 * session is read at every call (`inboxCallHostSession`): Qwen's registry
 * record for the shim's parent process, since `/clear` and `/resume` change
 * the id the shim was started with. A Pi or Oh My Pi session that started
 * the shim as its MCP server is read the same way, from the claim the Pi
 * extension writes for its process (`inboxPiParentSession`), so a send over
 * MCP is that session's and its reply wakes it through the extension. A T3 Code thread is its thread id
 * (`T3CODE_THREAD_ID`, which T3 sets for every agent it runs: Claude through
 * the Agent SDK, Codex's MCP servers, Pi and ACP agents; a Codex call stays its
 * Codex thread's while `t3Here`), sent as `agent_host: "t3"`, so the Inbox can put the person's reply
 * into that thread (packages/server/inbox-t3-wake.ts). An Antigravity
 * conversation names itself on every tool call
 * (`_meta["antigravity.google/conversation_id"]`), sent as
 * `agent_host: "antigravity"` (packages/server/inbox-antigravity-wake.ts).
 * Otherwise it is one
 * `ses_` id per shim process, and an MCP client that wants its threads across
 * restarts passes `agent_session` itself.
 *
 * Inside an agent Plannotator's Ask AI started (`PLANNOTATOR_ASK_AI_CHILD=1`,
 * `isAskAiChild`), the shim is an MCP server with no tools and never starts
 * or reaches the Inbox (`toolessReply`). So is an entry added with `--t3`
 * (`plannotator inbox mcp --t3`, the T3 Code setup's) anywhere but inside a
 * T3 Code thread (`inboxT3EntryIdle`): the person's interactive Claude Code
 * loads the same user-scope entry, and there the mod's tool is the Inbox.
 *
 * stdout carries JSON-RPC only; anything else goes to stderr.
 */

import {
  INBOX_ANTIGRAVITY_HOST,
  INBOX_ANTIGRAVITY_NAME,
  INBOX_ANTIGRAVITY_PRINT_META_KEY,
  INBOX_ANTIGRAVITY_SESSION_ENV,
  antigravityConversationOfCall,
  isAntigravityConversationId,
  INBOX_CODEX_HOST,
  INBOX_CODEX_NAME,
  INBOX_HOST_NAMES,
  INBOX_MUSE_HOST,
  INBOX_MUSE_NAME,
  INBOX_MUSE_SESSION_ENV,
  INBOX_MUSE_LAUNCH_SESSION_ENV,
  INBOX_GROK_HOST,
  INBOX_GROK_NAME,
  INBOX_GROK_LAUNCH_SESSION_ENV,
  INBOX_ACP_TABLE_AGENTS,
  INBOX_QWEN_HOST,
  INBOX_QWEN_NAME,
  INBOX_QWEN_SESSION_ENV,
  INBOX_T3_HOST,
  INBOX_T3_NAME,
  INBOX_T3_THREAD_ENV,
  INBOX_VIBE_HOST,
  INBOX_VIBE_NAME,
  INBOX_VIBE_SESSION_ENV,
  INBOX_WAKING_HOSTS,
  codexThreadOfCall,
  inboxId,
  isCodexThreadId,
  isInboxSessionId,
  isQwenMcpClient,
  isQwenSessionId,
  isT3ThreadId,
  qwenSessionOfCall,
} from "@plannotator/core/inbox-types";
import { inboxMcpClientInfoOf, inboxMcpEnvelopeHeaders } from "@plannotator/shared/inbox/mcp-envelope";
import { inboxEnsureFailedWords, inboxStatus, type InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { isInboxTurnedOn } from "@plannotator/shared/inbox/turned-on";
import { qwenHome, qwenSessionOfProcess } from "@plannotator/shared/inbox/qwen-sessions";
import { piSessionClaimFileOfPid, piSessionClaimOfPid } from "@plannotator/shared/inbox/pi-session-claim";
import { INBOX_CALL_TIMEOUT_MS, INBOX_MAX_REQUEST_BYTES, INBOX_MCP_CLIENT_HEADER, INBOX_OFF_LINE, INBOX_OFF_TOOL_TEXT, inboxKeyedCall, inboxMcpClientHeaderValue, inboxNoAnswerText, inboxOffRefuses, inboxRequestTooLargeMessage } from "@plannotator/shared/inbox/connection";
import { isInboxSessionOffOnFile } from "@plannotator/shared/inbox/session-off-file";
import { AUTHOR_TOOLS } from "@plannotator/shared/inbox/author-tools";
import { INBOX_SPACE_TOOLS } from "@plannotator/shared/inbox/spaces/tools";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";

// Local spaces' tools (inbox-mcp-spaces.ts) take who is calling and no project: served only while experimental.spaces is on.
const FILLED_TOOLS = new Set(["send_message", "read_thread", "submit_guide", "card", "steps", "thread_pulls", "routine", "resolve_message", "rename_thread", "add_rule", ...INBOX_SPACE_TOOLS]);
/**
 * The filled tools that take no project: thread steps name their thread, resolve_message its message, and
 * rename_thread its thread (their schemas are strict, so no `project_path`). resolve_message takes the session (whose
 * Done it is, and `moved_to`'s check) and no author;
 * rename_thread takes the session (a new name routes for that session) and no author (its schema has no `agent_name`).
 */
const NO_PROJECT_TOOLS = new Set(["steps", "resolve_message", "rename_thread", "add_rule", ...INBOX_SPACE_TOOLS]);
/** The tools that take the project but no session: search (its schema is strict, so no `agent_session`). */
const PROJECT_ONLY_TOOLS = new Set(["search"]);
export { AUTHOR_TOOLS };

/**
 * The hosts whose sessions a reply wakes, with the name each one's
 * `plannotator_inbox` tool sends (`INBOX_AGENT_NAME` in the Claude Code mod,
 * `PI_INBOX_AGENT_NAME`, `OPENCODE_INBOX_AGENT_NAME`), and Codex and Qwen
 * Code, which the Inbox wakes itself (`codex queue`, Qwen's cross-session
 * messaging), and T3 Code, whose thread the Inbox sends into through T3's MCP API.
 */
export const INBOX_SESSION_HOST_NAMES: Readonly<Record<string, string>> = Object.fromEntries(INBOX_WAKING_HOSTS.map((host) => [host, INBOX_HOST_NAMES[host]!]));

/** The agent host session a shim process runs inside. */
export interface InboxHostSession {
  host: string;
  session: string;
  name: string;
}

/**
 * The agent session this process belongs to, from the environment it
 * inherited, or null. `PLANNOTATOR_SESSION_TAG` (`<host>:<session id>`, set by
 * the Claude Code mod in every process its session starts) comes first; then
 * `T3CODE_THREAD_ID`, which T3 Code sets for the Claude it runs (a UUID, or
 * the id T3 derives for a launched, scheduled, delegated or provider thread:
 * `isT3ThreadId`); then
 * `PI_SESSION_ID`, which Pi sets on each bash tool call; then
 * `CODEX_THREAD_ID`, which Codex sets in the commands its shell runs; Qwen's;
 * `PLANNOTATOR_MUSE_SESSION`, which the Inbox puts in the env of a Muse Code
 * session it launched (inbox-launch-muse.ts), before Muse's own
 * `MUSE_SESSION_ID`; `PLANNOTATOR_GROK_SESSION`, the same for a Grok Build session it launched
 * (inbox-launch-grok.ts), and each `sessionEnv` of INBOX_ACP_TABLE_AGENTS for Kiro, Copilot CLI, Devin CLI and Droid; `PLANNOTATOR_VIBE_SESSION`, which the Inbox puts only in the env of the MCP
 * server of a Mistral Vibe session it launched (inbox-launch-vibe.ts);
 * last `DSH_SESSION_ID`, DeepSeek Harness's, only beside `DSH_SHELL=1` (its
 * MCP client strips every `DSH_*` variable, so this is a DSH model shell's
 * `plannotator inbox call`). Anything
 * malformed or naming another host is ignored, never guessed at (a Codex
 * session is a thread id, a UUID; a T3 one any id T3 gives a thread).
 *
 * In a T3 thread's own Claude and its MCP servers (`CLAUDE_CODE_ENTRYPOINT`
 * `t3-code` beside a thread id, no `CLAUDE_CODE_CHILD_SESSION`), a tag of
 * another host is the one T3 inherited from the shell it was started in, so
 * the thread wins over it. Claude's Bash commands carry
 * `CLAUDE_CODE_CHILD_SESSION`, and there the tag still comes first.
 */
export function inboxHostSessionFromEnv(env: Record<string, string | undefined>): InboxHostSession | null {
  const tag = env.PLANNOTATOR_SESSION_TAG;
  const t3Own = env.CLAUDE_CODE_ENTRYPOINT === "t3-code" && isT3ThreadId(env[INBOX_T3_THREAD_ENV]) && !env.CLAUDE_CODE_CHILD_SESSION;
  if (typeof tag === "string" && !(t3Own && !tag.startsWith(`${INBOX_T3_HOST}:`))) {
    const colon = tag.indexOf(":");
    const host = colon > 0 ? tag.slice(0, colon) : "";
    const session = tag.slice(colon + 1);
    if (
      Object.hasOwn(INBOX_SESSION_HOST_NAMES, host) &&
      (host === INBOX_T3_HOST ? isT3ThreadId(session) : isInboxSessionId(session)) &&
      (host !== INBOX_CODEX_HOST || isCodexThreadId(session)) &&
      (host !== INBOX_QWEN_HOST || isQwenSessionId(session)) &&
      (host !== INBOX_ANTIGRAVITY_HOST || isAntigravityConversationId(session))
    ) {
      return { host, session, name: INBOX_SESSION_HOST_NAMES[host]! };
    }
  }
  const t3 = env[INBOX_T3_THREAD_ENV];
  if (isT3ThreadId(t3)) return { host: INBOX_T3_HOST, session: t3, name: INBOX_T3_NAME };
  const pi = env.PI_SESSION_ID;
  if (isInboxSessionId(pi)) return { host: "pi", session: pi, name: INBOX_SESSION_HOST_NAMES.pi! };
  const codex = env.CODEX_THREAD_ID;
  if (isCodexThreadId(codex)) return { host: INBOX_CODEX_HOST, session: codex, name: INBOX_CODEX_NAME };
  const qwen = env[INBOX_QWEN_SESSION_ENV];
  if (isQwenSessionId(qwen)) return { host: INBOX_QWEN_HOST, session: qwen, name: INBOX_QWEN_NAME };
  // A Muse Code session the Inbox started (inbox-launch-muse.ts): the Inbox's own id for it, before Muse's own id.
  const museStarted = env[INBOX_MUSE_LAUNCH_SESSION_ENV];
  if (isInboxSessionId(museStarted)) return { host: INBOX_MUSE_HOST, session: museStarted, name: INBOX_MUSE_NAME };
  const muse = env[INBOX_MUSE_SESSION_ENV];
  if (isInboxSessionId(muse)) return { host: INBOX_MUSE_HOST, session: muse, name: INBOX_MUSE_NAME };
  // A Grok Build session the Inbox started (inbox-launch-grok.ts). One the person started sets nothing read here.
  const grok = env[INBOX_GROK_LAUNCH_SESSION_ENV];
  if (isInboxSessionId(grok)) return { host: INBOX_GROK_HOST, session: grok, name: INBOX_GROK_NAME };
  // Kiro, Copilot CLI, Devin CLI or Droid sessions the Inbox started (inbox-launch-acp-agents.ts), the same way.
  for (const agent of INBOX_ACP_TABLE_AGENTS) if (isInboxSessionId(env[agent.sessionEnv])) return { host: agent.host, session: env[agent.sessionEnv]!, name: agent.name };
  const vibe = env[INBOX_VIBE_SESSION_ENV];
  if (isInboxSessionId(vibe)) return { host: INBOX_VIBE_HOST, session: vibe, name: INBOX_VIBE_NAME };
  const agy = env[INBOX_ANTIGRAVITY_SESSION_ENV];
  if (isInboxSessionId(agy)) return { host: INBOX_ANTIGRAVITY_HOST, session: agy, name: INBOX_ANTIGRAVITY_NAME };
  // DeepSeek Harness sets DSH_SESSION_ID with DSH_SHELL=1 in every model shell. Only there: the person's own
  // terminal in DSH Web gets DSH_SESSION_ID without DSH_SHELL, and whatever runs in it is not that session.
  // Last, and only when no other agent's marker is there: every process started from a DSH shell inherits
  // both, another agent included. Plannotator's DSH plugin adds the top-level session the shell works for
  // (a subagent's parent, as the plugin's tool signs), which wins over the subagent's own.
  if (env.DSH_SHELL === "1" && !INBOX_NON_DSH_MARKERS.some((key) => !!env[key])) {
    // The plugin's root counts only for the shell it was set for: a DSH started inside a DSH model shell gives its
    // own shells a new DSH_SESSION_ID, and an inherited root would name the outer session.
    const rootHere = isInboxSessionId(env[INBOX_DSH_ROOT_SESSION_ENV]) && env[INBOX_DSH_ROOT_FOR_ENV] === env.DSH_SESSION_ID;
    const dsh = rootHere ? env[INBOX_DSH_ROOT_SESSION_ENV] : env.DSH_SESSION_ID;
    if (isInboxSessionId(dsh)) return { host: INBOX_DSH_HOST, session: dsh, name: INBOX_SESSION_HOST_NAMES[INBOX_DSH_HOST]! };
  }
  return null;
}

/**
 * The session a command run in an agent's shell belongs to: `inboxHostSessionFromEnv`, else the Antigravity
 * conversation agy names in every command its agent runs (`ANTIGRAVITY_CONVERSATION_ID`), unless another agent's
 * marker is there: one started from that shell inherits the id. Only for commands, never for the MCP shim: agy gives
 * its MCP servers no such variable, so one there was inherited by another agent.
 *
 * Without the mod Claude Code's shells carry no tag: theirs is the `CLAUDE_CODE_SESSION_ID` its MCP server sends as
 * (`inboxClaudeMcpSessionFromEnv`), by the same rule.
 */
export function inboxShellSessionFromEnv(env: Record<string, string | undefined>): InboxHostSession | null {
  const named = inboxHostSessionFromEnv(env);
  if (named) return named;
  const claude = env.CLAUDE_CODE_CHILD_SESSION ? inboxClaudeMcpSessionFromEnv({ ...env, CLAUDE_CODE_CHILD_SESSION: undefined }) : null;
  const others = [...INBOX_NON_DSH_MARKERS, "ANTIGRAVITY_CONVERSATION_ID", "DSH_SHELL", "VIBE_SESSION", "VIBE_CLI"].filter((key) => !key.startsWith("CLAUDE"));
  if (claude && !others.some((key) => !!env[key])) return claude;
  const conversation = env.ANTIGRAVITY_CONVERSATION_ID;
  if (!isAntigravityConversationId(conversation) || [...INBOX_NON_DSH_MARKERS, "DSH_SHELL", "VIBE_SESSION", "VIBE_CLI"].some((key) => !!env[key])) return null;
  return { host: INBOX_ANTIGRAVITY_HOST, session: conversation, name: INBOX_ANTIGRAVITY_NAME };
}

export const INBOX_DSH_HOST = "dsh";

/** Set by Plannotator's DSH plugin in each model shell (DSH's `shellEnv`): the top-level session the shell works for. */
export const INBOX_DSH_ROOT_SESSION_ENV = "DSH_PLANNOTATOR_SESSION_ID";

/** Set beside it: the shell's own session (DSH_SESSION_ID) the root was worked out for. */
export const INBOX_DSH_ROOT_FOR_ENV = "DSH_PLANNOTATOR_SESSION_FOR";

/**
 * The markers other agents set in the shells and MCP servers they start. Any
 * of them beside DSH_SESSION_ID means that agent, started from a DSH shell,
 * is calling, not the DSH session (detect-origin.ts's rule for DSH_SHELL).
 */
const INBOX_NON_DSH_MARKERS = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CURSOR_AGENT", "OPENCODE", "GEMINI_CLI", "COPILOT_CLI", "OMPCODE", "QWEN_CODE"] as const;

/**
 * The variable an agent host sets beside its session (the Claude Code mod
 * beside `PLANNOTATOR_SESSION_TAG`, the Pi extension beside `PI_SESSION_ID`):
 * `<host>:<session id>:<folder>`, the folder that session files under in the
 * Inbox (its `plannotator_inbox` tool's `project_path`). A command the
 * session runs (`plannotator inbox call`, `plannotator card`) files there too
 * when the agent names no project, wherever the shell has `cd`'d to, so one
 * session is one project for every tool.
 */
export const INBOX_SESSION_PROJECT_ENV = "PLANNOTATOR_SESSION_PROJECT";

/** A session's project folder, as its host exported it (`INBOX_SESSION_PROJECT_ENV`). */
export interface InboxSessionProject {
  host: string;
  session: string;
  folder: string;
}

/** `PLANNOTATOR_SESSION_PROJECT`, or null when it is absent or malformed (a known host, a session id, an absolute folder). */
export function inboxSessionProjectFromEnv(env: Record<string, string | undefined>): InboxSessionProject | null {
  const value = env[INBOX_SESSION_PROJECT_ENV];
  if (typeof value !== "string") return null;
  const first = value.indexOf(":");
  const second = first > 0 ? value.indexOf(":", first + 1) : -1;
  if (second < 0) return null;
  const host = value.slice(0, first);
  const session = value.slice(first + 1, second);
  const folder = value.slice(second + 1);
  if (!Object.hasOwn(INBOX_SESSION_HOST_NAMES, host) || !isInboxSessionId(session) || !isAbsolute(folder)) return null;
  return { host, session, folder };
}

/**
 * The folder a call files under when the agent named no project: the
 * session's own project folder when the call is filed as that very session
 * (its id, and its host when the caller names one: `inbox call --session <id>`
 * names none) and the folder still exists, else `cwd`. A variable inherited
 * from another session (a nested agent, a stale shell) never applies.
 */
export function inboxProjectFolderFor(sessionProject: InboxSessionProject | null, caller: { host?: string | null; session: string } | null | undefined, cwd: string): string {
  if (!sessionProject || !caller || caller.session !== sessionProject.session) return cwd;
  if (caller.host != null && caller.host !== sessionProject.host) return cwd;
  try {
    return statSync(sessionProject.folder).isDirectory() ? sessionProject.folder : cwd;
  } catch {
    return cwd;
  }
}

/**
 * Where the shim looks for the Qwen Code session it runs in: Qwen's home
 * (`$QWEN_HOME`, else `~/.qwen`), the shim's parent process (the Qwen process
 * that started it as an MCP server), and the session id Qwen set when it
 * started the shim (`QWEN_CODE_SESSION_ID`; stale after `/clear` or `/resume`).
 */
export interface InboxQwenShimContext {
  home: string;
  parentPid: number;
  envSession: string | null;
}

export function inboxQwenShimContext(env: Record<string, string | undefined>, homeDir: string, cwd: string, parentPid: number): InboxQwenShimContext {
  const session = env[INBOX_QWEN_SESSION_ENV];
  return { home: qwenHome(env, homeDir, cwd), parentPid, envSession: isQwenSessionId(session) ? session : null };
}

const qwenHostSession = (session: string): InboxHostSession => ({ host: INBOX_QWEN_HOST, session, name: INBOX_QWEN_NAME });

/**
 * The host session a tool call belongs to, with Qwen Code's read at the call:
 *
 *  - a daemon-run Qwen session names itself on the call
 *    (`_meta["qwen-code/invocation"].sessionId`);
 *  - otherwise, when the caller is Qwen (its MCP client name, or Qwen's
 *    session variable in this process's environment), the session is the one
 *    Qwen's registry has now for the parent process
 *    (`$QWEN_HOME/sessions/<parent pid>.json`, read on every call, so `/clear`
 *    and `/resume` move the shim to the new session), else that variable;
 *  - a variable another MCP client's process inherited (the client named
 *    itself, and the registry has no record for the parent) is not Qwen's.
 *
 * Qwen wins over another host's variable only when Qwen's client or registry
 * says so; on the variable alone, the environment's own order holds
 * (`inboxHostSessionFromEnv`).
 */
export function inboxCallHostSession(
  hostSession: InboxHostSession | null,
  qwen: InboxQwenShimContext | null | undefined,
  meta: unknown,
  clientName: string | null,
): InboxHostSession | null {
  // In a T3 Code thread (T3 sets T3CODE_THREAD_ID for every agent it runs, ACP ones included, and in every shell of
  // its terminal), a Qwen session T3 runs over ACP is the thread: its parent hosts several sessions (a shared record)
  // and takes no Qwen messages. A daemon (`qwen serve`: its calls name their session, its records say `serve`) or a
  // Qwen Code terminal session (a `<pid>.json` record) started in T3's terminal or by an agent's shell only inherited
  // the id: T3 did not start it, so it stays its own session and a reply never goes into the thread.
  const inT3 = hostSession?.host === INBOX_T3_HOST;
  const named = qwenSessionOfCall(meta);
  if (named) return qwenHostSession(named);
  const fromEnv = qwen?.envSession ?? null;
  const qwenClient = isQwenMcpClient(clientName);
  const other = hostSession && hostSession.host !== INBOX_QWEN_HOST ? hostSession : null;
  if (!qwen || (!qwenClient && fromEnv === null)) return hostSession;
  const record = qwenSessionOfProcess(qwen.home, qwen.parentPid);
  if (inT3 && record?.shared && record.kind !== "serve") return hostSession;
  if (qwenClient || record) {
    const session = record?.sessionId ?? fromEnv;
    return session ? qwenHostSession(session) : other;
  }
  // The variable alone: another client that named itself is not Qwen; with no name, the environment's order.
  if (clientName !== null) return other;
  return other ?? qwenHostSession(fromEnv!);
}

/**
 * The Pi or Oh My Pi session whose process started this shim as its MCP
 * server, read at each call, or null. Plannotator's Pi extension says which
 * session its process runs (`inbox/pi-sessions/<session>.<pid>.json`,
 * pi-session-claim.ts) and says it again on `/new`, `/resume` and an OMP
 * session switch. Oh My Pi starts the MCP servers it finds (its own and other
 * agents' configs) beside the extension and gives them no session variable,
 * so before this the shim sent as a fresh `ses_` id: the person's reply could
 * never wake that session, though the extension polls for it.
 *
 * `parentStartedMs`: when the parent process started (`processStartedAtMs`),
 * so a claim a killed Pi left under a pid the parent now reuses is not taken
 * for it. Null (Windows, or unreadable): any claim for the pid counts.
 */
export function inboxPiParentSession(dataDir: string, parentPid: number, parentStartedMs: number | null = null): InboxHostSession | null {
  const session = piSessionClaimOfPid(dataDir, parentPid, parentStartedMs);
  return session && isInboxSessionId(session) ? { host: "pi", session, name: INBOX_SESSION_HOST_NAMES.pi! } : null;
}

/**
 * The shim's `piParent`: the session its parent process claims, read at each
 * call. The parent's start time is read once per parent (it never changes),
 * and only once a claim file names it: an agent that is not Pi or Oh My Pi
 * writes none, so its tool calls never run `ps`.
 */
export function inboxPiParentReader(
  dataDir: string,
  parentPid: () => number = () => process.ppid,
  startedAt: (pid: number) => number | null = processStartedAtMs,
): () => InboxHostSession | null {
  let started: { pid: number; at: number | null } | null = null;
  return () => {
    const pid = parentPid();
    if (!piSessionClaimFileOfPid(dataDir, pid)) return null;
    if (started?.pid !== pid) started = { pid, at: startedAt(pid) };
    return inboxPiParentSession(dataDir, pid, started.at);
  };
}

/**
 * When process `pid` started, in ms since the epoch, or null when it cannot be
 * read. Linux: `/proc/<pid>/stat` (start in clock ticks since boot, USER_HZ
 * 100) plus `/proc/stat`'s boot time; macOS and other Unix: `ps -o lstart=`
 * under the C locale. Both are a little early, never late (whole seconds), the
 * side that accepts a live claim. Windows: null.
 */
export function processStartedAtMs(pid: number, platform: NodeJS.Platform = process.platform): number | null {
  if (!Number.isInteger(pid) || pid <= 1 || platform === "win32") return null;
  try {
    if (platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // The command name (field 2) may hold spaces and parentheses: the fields after it start past the last ")".
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ticks = Number(fields[19]);
      const boot = /^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"));
      if (!Number.isFinite(ticks) || !boot) return null;
      return Number(boot[1]) * 1000 + Math.floor((ticks / 100) * 1000);
    }
    // In UTC, read as UTC: never the two sides' own time zones, which differ when TZ changed in this process
    // (Bun keeps a TZ set at run time out of the environment a child gets, but parses dates in it).
    const ran = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 2000, windowsHide: true, env: { ...process.env, LC_ALL: "C", LANG: "C", TZ: "UTC" } });
    const text = (ran.stdout ?? "").trim();
    const at = text ? Date.parse(`${text} GMT`) : NaN;
    return ran.status === 0 && Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/**
 * The host session a tool call is filed as. An identity a client confirms
 * comes first: Claude Code's own MCP session, Qwen Code's registry, a T3 Code
 * thread (`confirmed`, the old rule's answer). Only when none did, the Pi or
 * OMP session the parent process claims, over a variable the shim merely
 * inherited (an OMP started from a Claude Code shell carries that session's
 * tag; one started from a Qwen Code shell carries Qwen's, which the Qwen read
 * then drops as not its client's); then the inherited identity, as before.
 */
export function inboxShimCallSession(hostSession: InboxHostSession | null, confirmed: InboxHostSession | null, piParent: (() => InboxHostSession | null) | undefined): InboxHostSession | null {
  // A client confirms an identity only by naming one: an inherited variable it dropped (null) is not its word.
  const clientSaid = (confirmed !== null && confirmed !== hostSession) || hostSession?.host === INBOX_T3_HOST;
  if (clientSaid) return confirmed;
  return piParent?.() ?? confirmed;
}

/** The MCP client name Claude Code gives (`clientInfo.name`). */
export const INBOX_CLAUDE_MCP_CLIENT = "claude-code";

/** A Claude Code session id: a UUID. */
const CLAUDE_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The Claude Code session that started this process as one of its stdio MCP
 * servers, or null. Claude Code puts `CLAUDECODE=1` and
 * `CLAUDE_CODE_SESSION_ID` (its session at that moment) in every MCP server's
 * environment, and takes `CLAUDE_CODE_CHILD_SESSION` out of it; its Bash
 * commands and hooks get `CLAUDE_CODE_CHILD_SESSION=1` (read in the 2.1.323
 * binary). So a process with that variable, an agent started from a Claude
 * Code shell included, is never this. The mod's `PLANNOTATOR_SESSION_TAG` is
 * not reliably there: Claude Code starts its MCP servers as it starts, beside
 * or before the mod's `session.start` (#3309). The id
 * is not moved by `/clear` or an in-process `/resume`, which keep the server
 * running.
 */
export function inboxClaudeMcpSessionFromEnv(env: Record<string, string | undefined>): InboxHostSession | null {
  if (env.CLAUDECODE !== "1" || env.CLAUDE_CODE_CHILD_SESSION) return null;
  const session = env.CLAUDE_CODE_SESSION_ID;
  if (typeof session !== "string" || !CLAUDE_SESSION_ID.test(session)) return null;
  return { host: "claude-code", session, name: INBOX_SESSION_HOST_NAMES["claude-code"]! };
}

/**
 * The host session a tool call is filed as once the client said who it is:
 * Claude Code's own session (`inboxClaudeMcpSessionFromEnv`) when the client
 * is Claude Code, over a variable the shim inherited from whatever started
 * that Claude Code (another session's tag, Pi's, Qwen's). A T3 Code thread
 * stays the thread: T3 runs Claude through the Agent SDK.
 */
export function inboxClaudeCallSession(hostSession: InboxHostSession | null, claude: InboxHostSession | null | undefined, clientName: string | null): InboxHostSession | null {
  if (!claude || clientName !== INBOX_CLAUDE_MCP_CLIENT || hostSession?.host === INBOX_T3_HOST) return hostSession;
  return claude;
}

/** The MCP clients known to be chat apps, by their `initialize` clientInfo name: the Claude app ("claude-ai"). */
export const INBOX_CHAT_APP_CLIENTS: ReadonlySet<string> = new Set(["claude-ai"]);

/**
 * Whether the shim serves a chat app: a client named in INBOX_CHAT_APP_CLIENTS, with no agent session the shim knows
 * of. Every other client (a terminal agent, a script, an unknown one) opens the Inbox window its own way or not at all.
 */
export function inboxMcpChatApp(hostSession: InboxHostSession | null, claude: InboxHostSession | null | undefined, clientName: string | null, piParent: InboxHostSession | null): boolean {
  return hostSession === null && !claude && piParent === null && INBOX_CHAT_APP_CLIENTS.has(clientName?.trim().toLowerCase() ?? "");
}

export interface InboxMcpShimOptions {
  dataDir: string;
  cwd: string;
  ensureRunning: () => Promise<InboxRegistryEntry>;
  /** Tests: shorter than INBOX_CALL_TIMEOUT_MS. */
  callTimeoutMs?: number;
  /** The agent host session the shim runs inside (`inboxHostSessionFromEnv`); absent: one `ses_` id per process. */
  hostSession?: InboxHostSession | null;
  /** The shim serves an Antigravity session New message started (INBOX_ANTIGRAVITY_SESSION_ENV): `dropStartedAntigravityMeta`. */
  antigravityStarted?: boolean;
  /** The Claude Code session that started the shim as its MCP server (`inboxClaudeMcpSessionFromEnv`); used while the client is Claude Code. */
  claude?: InboxHostSession | null;
  /** Where a Qwen Code session is read at each call (`inboxQwenShimContext`); absent: Qwen only through `hostSession`. */
  qwen?: InboxQwenShimContext | null;
  /** The Pi or Oh My Pi session of the process that started the shim, read at each call (`inboxPiParentSession`); absent: none. */
  piParent?: () => InboxHostSession | null;
  /** The host session's own project folder (`inboxSessionProjectFromEnv`): a call filed as that session files there, not in `cwd`. */
  sessionProject?: InboxSessionProject | null;
  /**
   * The shim runs in an agent Plannotator's Ask AI started (`isAskAiChild`):
   * it answers on its own with no tools (`toolessReply`), and never starts
   * or reaches the Inbox.
   */
  askAiChild?: boolean;
  /**
   * The entry was added with `--t3` and runs outside a T3 Code thread
   * (`inboxT3EntryIdle`): it answers on its own with no tools, and never
   * starts or reaches the Inbox.
   */
  t3EntryIdle?: boolean;
  startOff?: boolean;
  /**
   * Whether the Inbox can run T3 Code's own `t3` command on this machine (`t3UsableCommandOf`): a Codex call in a T3
   * thread stays the Codex thread's then, and is the T3 thread's when not (`fillInboxToolArguments`). Absent: true.
   */
  t3Here?: boolean;
  /**
   * Whether an agy print run (`agy -p`) is above this process (`agyPrintRunAbove`), asked once, at the first call
   * from an Antigravity CLI conversation (`markAgyPrintRun`). Absent: never.
   */
  agyPrint?: () => boolean;
  /** A chat app (`inboxMcpChatApp`) started the Inbox (inbox-mcp-first-window.ts). Absent: nothing opens. */
  chatAppStarted?: (entry: InboxRegistryEntry) => Promise<unknown>;
  /** Default: process stdin / stdout. */
  input?: ReadableStream<Uint8Array>;
  write?: (line: string) => void;
}

type JsonRpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> };

function rpcError(id: string | number | null | undefined, message: string, code = -32603): string {
  return JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

/**
 * Fill `project_path` and `agent_session` on the Inbox's tools when absent.
 * `own` is the shim's own `ses_` id (null: `plannotator inbox call`, which
 * outlives one call and so has none); `hostSession` the agent host session the
 * shim runs inside, if any. The host session is adopted only when the agent
 * named no host or that same host (an agent that says it is another host is
 * not that session, and a reply to it must not wake the session), and then its
 * host and name, where it has them, are filled too on the tools that record an
 * author.
 *
 * A call from Codex (`clientName` is `codex-mcp-client`, or the call carries
 * Codex's turn metadata) that names its thread (`params._meta.threadId`) is
 * that thread's: the host session is the thread, whatever the environment says.
 * In a T3 Code thread (T3 gives Codex's MCP servers T3CODE_THREAD_ID) that
 * holds while `t3Here`: the Codex wake puts the reply into the T3 thread with
 * T3's own command. Where the Inbox cannot run that command (`t3Here` false:
 * Windows, or no `t3` on this machine) the call is the T3 thread's instead, so
 * the T3 wake puts the reply in through a saved T3 sign-in.
 * A call whose `_meta` names an Antigravity conversation is that conversation's
 * (a subagent's call, whose conversation is not its root, is not).
 *
 * `project_path` is `cwd`, unless the call is filed as the session
 * `sessionProject` names (its host's `PLANNOTATOR_SESSION_PROJECT`): then
 * that session's own project folder (`inboxProjectFolderFor`), as its
 * `plannotator_inbox` tool would send.
 */
export function fillInboxToolArguments(
  message: JsonRpc,
  cwd: string,
  own: string | null,
  hostSession?: (Pick<InboxHostSession, "session"> & Partial<InboxHostSession>) | null,
  clientName?: string | null,
  sessionProject?: InboxSessionProject | null,
  t3Here = true,
): JsonRpc {
  if (message.method !== "tools/call" || !message.params) return message;
  const codexCall = codexThreadOfCall(message.params._meta, clientName);
  const codexThread = codexCall && (t3Here || hostSession?.host !== INBOX_T3_HOST) ? codexCall : null;
  if (codexThread) hostSession = { host: INBOX_CODEX_HOST, session: codexThread, name: INBOX_CODEX_NAME };
  const antigravity = codexCall ? null : antigravityConversationOfCall(message.params._meta);
  if (antigravity) hostSession = { host: INBOX_ANTIGRAVITY_HOST, session: antigravity.conversation, name: INBOX_ANTIGRAVITY_NAME };
  const name = message.params.name;
  if (typeof name !== "string") return message;
  if (PROJECT_ONLY_TOOLS.has(name)) {
    const args = { ...((message.params.arguments as Record<string, unknown> | undefined) ?? {}) };
    if (args.project_path === undefined && args.all_projects !== true) args.project_path = inboxProjectFolderFor(sessionProject ?? null, hostSession, cwd);
    return { ...message, params: { ...message.params, arguments: args } };
  }
  if (!FILLED_TOOLS.has(name)) return message;
  const args = { ...((message.params.arguments as Record<string, unknown> | undefined) ?? {}) };
  if (!NO_PROJECT_TOOLS.has(name) && args.project_path === undefined && args.reply_to === undefined) {
    // The session the call is filed as: the agent's own, else the host session it adopts below.
    const adopts = hostSession && args.agent_session === undefined && adoptsHostSession(hostSession, args.agent_host, codexCall !== null);
    const caller = adopts ? hostSession : typeof args.agent_session === "string" ? { host: typeof args.agent_host === "string" ? args.agent_host : null, session: args.agent_session } : null;
    args.project_path = inboxProjectFolderFor(sessionProject ?? null, caller, cwd);
  }
  if (args.agent_session === undefined) {
    if (hostSession && adoptsHostSession(hostSession, args.agent_host, codexCall !== null)) {
      args.agent_session = hostSession.session;
      if (AUTHOR_TOOLS.has(name)) {
        if (hostSession.host) args.agent_host = hostSession.host;
        if (args.agent_name === undefined && hostSession.name) args.agent_name = hostSession.name;
      }
    } else if (own !== null) {
      args.agent_session = own;
    }
  }
  return { ...message, params: { ...message.params, arguments: args } };
}

/** The hosts an agent T3 Code runs with `T3CODE_THREAD_ID` may name itself as, and still be that T3 thread. */
const T3_AGENT_HOSTS = new Set(["claude-code", "pi"]);

/**
 * Whether a call that names `agentHost` (or none) is filed as the host
 * session: when it names no host or that same host. In a T3 Code thread the
 * agent may be Claude or Pi naming itself so (T3 sets T3CODE_THREAD_ID for
 * every agent it runs), or Codex on a call Codex's own metadata marks as its
 * (`codexCall`): that is still the thread. Any other host it names is not
 * this session, and a reply to it must not wake the thread.
 */
function adoptsHostSession(hostSession: Partial<InboxHostSession>, agentHost: unknown, codexCall = false): boolean {
  if (agentHost === undefined || agentHost === hostSession.host) return true;
  if (hostSession.host !== INBOX_T3_HOST || typeof agentHost !== "string") return false;
  return T3_AGENT_HOSTS.has(agentHost) || (codexCall && agentHost === INBOX_CODEX_HOST);
}

/**
 * A `tools/call` from an Antigravity CLI conversation inside an agy print run carries INBOX_ANTIGRAVITY_PRINT_META_KEY:
 * that run ends after its turn, so the Inbox never tells it to hand over and never says the person must link it.
 * `printRun` is read only for such a call.
 */
export function markAgyPrintRun(message: JsonRpc, printRun: (() => boolean) | undefined): JsonRpc {
  if (message.method !== "tools/call" || !message.params || !printRun) return message;
  const meta = message.params._meta;
  if (antigravityConversationOfCall(meta)?.product !== "cli" || !printRun()) return message;
  return { ...message, params: { ...message.params, _meta: { ...(meta as Record<string, unknown>), [INBOX_ANTIGRAVITY_PRINT_META_KEY]: true } } };
}

/**
 * A `tools/call` from an Antigravity session New message started (`startedHere`): Antigravity's own `_meta`
 * conversation keys go, so the call is filed under the Inbox's id for the session (INBOX_ANTIGRAVITY_SESSION_ENV)
 * whether or not agy's conversation id is its ACP session id, and the agentapi wake never takes it for a conversation
 * of its own. Any other call is as it came.
 */
export function dropStartedAntigravityMeta(message: JsonRpc, startedHere: boolean): JsonRpc {
  if (!startedHere || message.method !== "tools/call" || !message.params) return message;
  const meta = message.params._meta;
  if (!meta || typeof meta !== "object") return message;
  const kept = Object.fromEntries(Object.entries(meta as Record<string, unknown>).filter(([key]) => !key.startsWith("antigravity.google/")));
  return { ...message, params: { ...message.params, _meta: kept } };
}

/**
 * Whether the shim serves an Antigravity session New message started (`dropStartedAntigravityMeta`'s `startedHere`):
 * INBOX_ANTIGRAVITY_SESSION_ENV is the session its calls are filed under, not merely set beside another host's
 * marker that outranks it (a Claude Code or Codex the started agy ran).
 */
export function inboxAntigravityStarted(hostSession: InboxHostSession | null, env: Record<string, string | undefined>): boolean {
  const marker = env[INBOX_ANTIGRAVITY_SESSION_ENV];
  return hostSession?.host === INBOX_ANTIGRAVITY_HOST && isInboxSessionId(marker) && hostSession.session === marker;
}

/** What a request other than initialize, tools/list and ping gets from a shim with no tools. */
export const INBOX_ASK_AI_CHILD_REFUSAL = "The Plannotator Inbox is off in an agent that Plannotator's Ask AI started.";
export const INBOX_T3_ENTRY_REFUSAL = "This plannotator-inbox entry (plannotator inbox mcp --t3) lists its tools only inside a T3 Code thread.";
const METHOD_NOT_FOUND = "Method not found";

/**
 * An entry added with `--t3` that runs outside a T3 Code thread: no
 * T3CODE_THREAD_ID holding a T3 thread id. It reads nothing else (no settings, no
 * Claude Code version), so an entry without the flag never changes.
 */
export function inboxT3EntryIdle(t3Flag: boolean, env: Record<string, string | undefined>): boolean {
  return t3Flag && !isT3ThreadId(env[INBOX_T3_THREAD_ENV]);
}

/**
 * The shim's own answer where it serves no tools (inside an agent Ask AI
 * started; a `--t3` entry outside a T3 Code thread): an MCP server with no
 * tools. `initialize`, an empty `tools/list` and `ping` are answered; any
 * other request is refused with `refusal`, and notifications get nothing.
 * Clients built on gemini-cli (Qwen Code) still report a server with no
 * tools, prompts or resources as an error and mark it disconnected. That is
 * harmless: they go on without it.
 */
export function toolessReply(message: JsonRpc, refusal: string = INBOX_ASK_AI_CHILD_REFUSAL): string | null {
  if (!message || typeof message !== "object" || !("id" in message) || typeof message.method !== "string") return null;
  const result = (value: Record<string, unknown>) => JSON.stringify({ jsonrpc: "2.0", id: message.id ?? null, result: value });
  switch (message.method) {
    case "initialize": {
      const requested = message.params?.protocolVersion;
      return result({
        protocolVersion: typeof requested === "string" ? requested : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "plannotator-inbox", version: "1.0.0" },
      });
    }
    case "tools/list":
      return result({ tools: [] });
    case "ping":
      return result({});
    default:
      return rpcError(message.id, refusal, -32601);
  }
}

/** The JSON-RPC messages in an SSE body (`data:` lines, joined per event). */
function sseMessages(text: string): string[] {
  const out: string[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data.trim()) out.push(data);
  }
  return out;
}

export async function runInboxMcpShim(options: InboxMcpShimOptions): Promise<void> {
  const own = inboxId("ses");
  const hostSession = options.hostSession ?? null;
  const write = options.write ?? ((line: string) => void process.stdout.write(`${line}\n`));
  let negotiatedVersion: string | null = null;
  /** The MCP client's name (`inboxMcpClientInfoOf`; Codex: `codex-mcp-client`). */
  let clientName: string | null = null;
  let clientVersion: string | null = null;
  // Asked once: the processes above the shim do not change while it runs.
  let printRun: boolean | null = null;
  const agyPrint = options.agyPrint ? () => (printRun ??= options.agyPrint!()) : undefined;

  const entry = async (): Promise<InboxRegistryEntry> => {
    const status = await inboxStatus(options.dataDir, 1500);
    if (status.state === "running") return status.entry;
    const started = await options.ensureRunning();
    if (options.chatAppStarted && inboxMcpChatApp(hostSession, options.claude, clientName, options.piParent?.() ?? null)) void options.chatAppStarted(started).catch(() => {});
    return started;
  };

  const forward = async (raw: string): Promise<void> => {
    let message: JsonRpc;
    try {
      message = JSON.parse(raw) as JsonRpc;
    } catch {
      write(rpcError(null, "Parse error", -32700));
      return;
    }
    if (options.startOff) {
      const reply = toolessReply(message, METHOD_NOT_FOUND);
      if (reply) write(reply);
      return;
    }
    // Until the person turns the Inbox on here (turned-on.ts): no tools, and a call gets the one line.
    const off = !options.askAiChild && !options.t3EntryIdle && !isInboxTurnedOn(options.dataDir);
    if (options.askAiChild || options.t3EntryIdle || off) {
      const reply = toolessReply(message, off ? INBOX_OFF_LINE : options.askAiChild ? INBOX_ASK_AI_CHILD_REFUSAL : INBOX_T3_ENTRY_REFUSAL);
      if (reply) write(reply);
      return;
    }
    const isRequest = message && typeof message === "object" && "id" in message && typeof message.method === "string";
    // A stream that stays open: answers go back here only once they are whole, so it would never have one. The Inbox
    // sends no updates (inbox-mcp.ts says so; one still running from before this did not).
    if (isRequest && message.method === "subscriptions/listen") return write(rpcError(message.id, METHOD_NOT_FOUND, -32601));
    const client = inboxMcpClientInfoOf(message);
    if (client) ({ name: clientName, version: clientVersion } = client);
    // Qwen's session and a Pi parent's are read again for each call: /clear, /new and /resume change them under the same process.
    const callHost =
      message?.method === "tools/call"
        ? inboxShimCallSession(hostSession, inboxClaudeCallSession(inboxCallHostSession(hostSession, options.qwen, message.params?._meta, clientName), options.claude, clientName), options.piParent)
        : hostSession;
    if (message?.method === "tools/call" && callHost && inboxOffRefuses({ action: message.params?.name }) && isInboxSessionOffOnFile(options.dataDir, callHost.session)) {
      if (isRequest) write(JSON.stringify({ jsonrpc: "2.0", id: message.id ?? null, result: { content: [{ type: "text", text: INBOX_OFF_TOOL_TEXT }], isError: true } }));
      return;
    }
    const incoming = dropStartedAntigravityMeta(message, options.antigravityStarted === true);
    let outgoing = markAgyPrintRun(
      fillInboxToolArguments(incoming, options.cwd, own, callHost, clientName, options.sessionProject, options.t3Here ?? true),
      agyPrint,
    );
    const tool = outgoing.method === "tools/call" ? outgoing.params?.name : undefined;
    const keyed = typeof tool === "string" ? inboxKeyedCall(tool, (outgoing.params?.arguments as Record<string, unknown> | undefined) ?? {}, crypto.randomUUID()) : null;
    if (keyed?.key) outgoing = { ...outgoing, params: { ...outgoing.params, arguments: keyed.args } };
    let target: InboxRegistryEntry;
    try {
      target = await entry();
    } catch (error) {
      if (isRequest) write(rpcError(message.id, inboxEnsureFailedWords(error)));
      return;
    }
    // Refused before anything is sent: the Inbox would answer 413 to it anyway.
    const body = JSON.stringify(outgoing);
    const bytes = Buffer.byteLength(body);
    if (bytes > INBOX_MAX_REQUEST_BYTES) {
      if (isRequest) write(rpcError(message.id, inboxRequestTooLargeMessage(bytes), -32600));
      return;
    }
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    const envelope = inboxMcpEnvelopeHeaders(outgoing);
    if (envelope) Object.assign(headers, envelope);
    else if (negotiatedVersion && outgoing.method !== "initialize") headers["MCP-Protocol-Version"] = negotiatedVersion;
    if (clientName !== null && outgoing.method !== "initialize") headers[INBOX_MCP_CLIENT_HEADER] = inboxMcpClientHeaderValue(clientName, clientVersion);

    let response: Response;
    let text: string;
    try {
      response = await fetch(`http://127.0.0.1:${target.port}/mcp`, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(options.callTimeoutMs ?? INBOX_CALL_TIMEOUT_MS),
      });
      if (response.status === 202) return;
      // An Inbox that closes after its headers breaks off here.
      text = await response.text();
    } catch {
      if (isRequest) write(rpcError(message.id, inboxNoAnswerText(keyed?.key ?? null)));
      return;
    }
    const type = response.headers.get("content-type") ?? "";
    const bodies = type.includes("text/event-stream") ? sseMessages(text) : text.trim() ? [text] : [];
    let wrote = false;
    for (const body of bodies) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        continue;
      }
      for (const raw of Array.isArray(parsed) ? parsed : [parsed]) {
        // An HTTP-level refusal (413, 400, 406, ...) is a JSON-RPC error the
        // server could not tie to a request, so it carries `id: null`, which
        // a client never matches: it would wait for its request until its own
        // timeout. The error answers this request, so it gets this id.
        const item =
          isRequest && !response.ok && raw && typeof raw === "object" && (raw as { id?: unknown }).id == null && "error" in raw
            ? { ...(raw as object), id: message.id }
            : raw;
        const reply = item as JsonRpc;
        if (outgoing.method === "initialize" && typeof reply?.result?.protocolVersion === "string") {
          negotiatedVersion = reply.result.protocolVersion as string;
        }
        write(JSON.stringify(item));
        wrote = true;
      }
    }
    if (!wrote && isRequest) {
      write(
        response.status === 413
          ? rpcError(message.id, inboxRequestTooLargeMessage(bytes), -32600)
          : rpcError(message.id, response.ok ? inboxNoAnswerText(keyed?.key ?? null) : `HTTP ${response.status}. ${inboxNoAnswerText(keyed?.key ?? null)}`),
      );
    }
  };

  const input = options.input ?? (Bun.stdin.stream() as ReadableStream<Uint8Array>);
  const inFlight = new Set<Promise<void>>();
  const dispatch = (line: string) => {
    if (!line.trim()) return;
    const task = forward(line).catch((error) => {
      process.stderr.write(`[plannotator inbox mcp] ${error instanceof Error ? error.message : String(error)}\n`);
    });
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  };
  // Lines are split on bytes and decoded once each, so a line's cost is linear
  // in its length however many chunks it arrives in (a 4 MiB message is ~64
  // pipe reads; re-scanning the whole pending text on every read was quadratic).
  const decoder = new TextDecoder();
  let pending: Uint8Array[] = [];
  const takeLine = (tail: Uint8Array) => {
    pending.push(tail);
    const line = pending.length === 1 ? pending[0]! : Buffer.concat(pending);
    pending = [];
    dispatch(decoder.decode(line));
  };
  for await (const chunk of input) {
    let start = 0;
    let newline: number;
    while ((newline = chunk.indexOf(0x0a, start)) !== -1) {
      takeLine(chunk.subarray(start, newline));
      start = newline + 1;
    }
    // A copy: a stream may reuse its chunk buffer.
    if (start < chunk.length) pending.push(chunk.slice(start));
  }
  if (pending.length > 0) takeLine(new Uint8Array(0));
  await Promise.all([...inFlight]);
}
