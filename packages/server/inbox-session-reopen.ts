/**
 * How a person gets back to a thread's sessions (⋯ Details; docs/agent-guides/inbox-messages.md): for each, whether it
 * is open now and, when it is not, the command that opens it again in its folder. Asked for by a window as its Details
 * opens (`GET threads/:id/sessions?reopen=`), of the computer the thread lives on. The commands are each agent's own
 * (the launch hosts' attach commands, Claude Code's restart command); a host not in `resumeCommand` has none.
 */
import { existsSync } from "node:fs";
import { open } from "node:fs/promises";
import { inboxLaunchedSession } from "@plannotator/core/inbox-run-line";
import { inboxSessionIsAgents, type InboxSessionReopen } from "@plannotator/core/inbox-session-reopen";
import {
  INBOX_ACP_TABLE_HOSTS,
  INBOX_ANTIGRAVITY_HOST,
  INBOX_CODEX_HOST,
  INBOX_GROK_HOST,
  INBOX_MUSE_HOST,
  INBOX_OH_MY_PI_RUNTIME,
  INBOX_QWEN_HOST,
  INBOX_VIBE_HOST,
  type InboxAcpTableAgent,
  type InboxAgentRuntime,
  type InboxMessage,
  type InboxRunsIn,
} from "@plannotator/core/inbox-types";
import { claudeSessions } from "./inbox-agent-close";
import { claudeConfigDir, codexHome, openCodeGeneration, type AgentEnvironment } from "./inbox-agents";
import { claudeTranscriptFile, firstCwd } from "./inbox-cloud-move";
import { codexRolloutFiles } from "./inbox-codex-wake";
import { acpTableAttachCommand } from "./inbox-launch-acp-agents";
import type { InboxLaunchedSession } from "./inbox-launch";
import { antigravityAttachCommand } from "./inbox-launch-antigravity";
import { shellQuote } from "./inbox-launch-claude";
import { codexAttachCommand } from "./inbox-launch-codex";
import { grokAttachCommand } from "./inbox-launch-grok";
import { museAttachCommand } from "./inbox-launch-muse";
import { OMP_FLAVOR } from "./inbox-launch-omp";
import { openCodeAttachCommand } from "./inbox-launch-opencode";
import { PI_FLAVOR, piAttachCommand, piSessionFileOfId } from "./inbox-launch-pi";
import { vibeAttachCommand } from "./inbox-launch-vibe";
import { claudeRestartCommand } from "./inbox-restart";

/** A transcript's first lines, where it names its folder (Codex's first line carries its whole instructions after it). */
const HEAD_BYTES = 256 * 1024;

export interface InboxSessionReopenDeps {
  environment: AgentEnvironment;
  /** This Inbox's data dir for a command that names it; null when it is the default. */
  dataDir: () => string | null;
  /** The folder as the window shows it (`~`). */
  displayFolder: (path: string) => string;
  /** The session its conversation goes on under and whether its connection polls now. `settling`: this Inbox just started, so silence says nothing yet. */
  polls: (session: string) => { session: string; open: boolean; settling: boolean };
  /** A session with no connection that polls, known to run now all the same (a Qwen Code record, an agy hand-over, a Codex turn). */
  runs: (session: string, host: string) => boolean;
  runtimeOf: (session: string) => InboxAgentRuntime | undefined;
  /** Where the session started or works, as its connection last said. */
  folderOf: (session: string) => string | null;
  runsIn: (session: string, host: string) => InboxRunsIn | null;
  /** It belongs to another linked computer: its command would run there, not where this thread lives. */
  elsewhere: (session: string) => boolean;
  launched: (session: string) => InboxLaunchedSession | null;
  /** Claude Code's folders, whose `sessions/<pid>.json` name each running session. */
  claudeDirs: () => readonly string[];
}

async function headOf(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const { bytesRead, buffer } = await file.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

const pidRuns = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
};

export function createInboxSessionReopen(deps: InboxSessionReopenDeps) {
  const e = deps.environment;
  const env = (name: string) => e.env[name];

  /** The folder a session's own file says it started in; null when this computer has no such file. */
  const startedIn = async (host: string, session: string, folders: readonly string[]): Promise<string | null> => {
    const file = host === INBOX_CODEX_HOST ? (await codexRolloutFiles(codexHome(e), session).next()).value : await claudeTranscriptFile(claudeConfigDir(e), session, folders[0] ?? null);
    return file ? firstCwd(await headOf(file)) : null;
  };

  /** `folders`: where the session may have started, the surest first. */
  const resumeCommand = async (host: string, session: string, folders: readonly string[]): Promise<string | null> => {
    if (host === "claude-code" || host === INBOX_CODEX_HOST) {
      // Claude Code finds a session only from the folder it started in, so its own file decides.
      const folder = (await startedIn(host, session, folders)) ?? deps.folderOf(session);
      if (!folder || !existsSync(folder)) return null;
      return host === INBOX_CODEX_HOST ? codexAttachCommand(folder, session) : claudeRestartCommand(deps.displayFolder(folder), session);
    }
    const there = folders.filter((folder) => existsSync(folder));
    if (host === "pi") {
      const flavor = deps.runtimeOf(session) === INBOX_OH_MY_PI_RUNTIME ? OMP_FLAVOR : PI_FLAVOR;
      // Pi starts an empty session under an id it does not find.
      const folder = there.find((cwd) => piSessionFileOfId(session, flavor.sessionDirs(flavor.agentDir(env, e.homeDir), cwd, e.homeDir, env)));
      return folder ? piAttachCommand(folder, session, deps.dataDir(), flavor) : null;
    }
    const folder = there[0];
    if (!folder) return null;
    if (host === "opencode") {
      if (openCodeGeneration(e) !== "2") return `cd ${shellQuote(folder)} && opencode --session ${shellQuote(session)}`;
      return openCodeAttachCommand(e.which("opencode2") ? "opencode2" : "opencode", folder, session, deps.dataDir());
    }
    if (host === INBOX_QWEN_HOST) return `cd ${shellQuote(folder)} && qwen --resume ${shellQuote(session)}`;
    if (host === INBOX_GROK_HOST) return grokAttachCommand(folder, session);
    if (host === INBOX_MUSE_HOST) return museAttachCommand(folder, session);
    if (host === INBOX_VIBE_HOST) return vibeAttachCommand(folder, session);
    if (host === INBOX_ANTIGRAVITY_HOST) return antigravityAttachCommand(folder, session);
    if ((INBOX_ACP_TABLE_HOSTS as readonly string[]).includes(host)) return acpTableAttachCommand(host as InboxAcpTableAgent, folder, session);
    return null;
  };

  /** Each of `asked` that is a session of the thread, by the id asked with. */
  return async (messages: readonly InboxMessage[], projectRoot: string, asked: readonly string[]): Promise<Record<string, InboxSessionReopen>> => {
    const known = new Map<string, { host: string; root: string | null }>();
    const add = (host: string | null | undefined, session: string | null | undefined, root: string | null = null) => {
      if (host && session && asked.includes(session) && inboxSessionIsAgents(host, session)) known.set(session, { host, root: root ?? known.get(session)?.root ?? null });
    };
    for (const m of messages) {
      if (m.author.kind === "agent") add(m.author.host, m.author.session, m.from_project?.root);
      if (m.to) add(m.to.host, m.to.session);
      for (const tag of m.tags ?? []) add(tag.host, tag.session);
    }
    if (known.size === 0) return {};
    const claudeOpen = [...known.values()].some((k) => k.host === "claude-code") ? new Set([...(await claudeSessions(deps.claudeDirs()))].filter(([pid]) => pidRuns(pid)).map(([, session]) => session)) : new Set<string>();
    const launchedHere = new Set(messages.map((m) => inboxLaunchedSession(m)));
    const one = async (id: string, { host, root }: { host: string; root: string | null }): Promise<InboxSessionReopen> => {
      const now = deps.polls(id);
      const session = now.session;
      const isOpen = now.open || claudeOpen.has(session) || deps.runs(session, host);
      if (isOpen) {
        const runs = deps.runsIn(session, host);
        return { session, command: null, open: true, ...(runs ? { runs_in: runs } : {}) };
      }
      // An agent the Inbox started has its own way in: Copy attach command, or the app that holds it.
      const started = launchedHere.has(session) || deps.launched(session) !== null;
      // Claude Code's own files say what runs, so only the others wait for a poll after this Inbox started.
      const unsure = now.settling && (host === "pi" || host === "opencode");
      if (unsure || started || deps.elsewhere(session)) return { session, command: null, open: false };
      const folders = [deps.folderOf(session), root, projectRoot].filter((folder): folder is string => !!folder);
      return { session, command: await resumeCommand(host, session, [...new Set(folders)]).catch(() => null), open: false };
    };
    return Object.fromEntries(await Promise.all([...known].map(async ([id, who]) => [id, await one(id, who)] as const)));
  };
}
