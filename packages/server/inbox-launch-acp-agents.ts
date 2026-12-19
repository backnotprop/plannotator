/**
 * Kiro CLI, GitHub Copilot CLI, Devin (the Devin CLI) and Factory Droid as `LaunchHost`s (inbox-launch-host.ts), one
 * row each: "New <name> session" in compose's To wherever the agent's command is on the PATH (macOS and Linux). On by
 * default, no switch, as Grok Build (inbox-launch-grok.ts), whose shape each row has on the shared ACP host
 * (inbox-launch-acp.ts): one ACP process per launched session, in its folder, with the person's own login env through
 * the launch filter; `initialize`, `session/new { cwd, mcpServers: [the Inbox's own MCP server] }`; the root and every
 * reply go in as `session/prompt` through the wake (inbox-vibe-wake.ts, the host's claim folder); Stop is
 * `session/cancel`, then stdin closes; a reply after it ended (or after an Inbox restart) starts a new process that
 * `session/load`s it, only when `initialize` advertises `loadSession`: otherwise that reply fails with the row's
 * `cannotLoad` words on the run line. A session the person started has no marker: it is not woken.
 *
 * Read from the makers' docs on 2026-12-19 (docs/agent-guides/inbox-launch.md, "Kiro, Copilot CLI, Devin CLI and Droid",
 * lists the pages), never from a real run. Each thing a real run must settle is marked ASSUMPTION below.
 */

import { isAbsolute, resolve } from "node:path";
import { findCli } from "@plannotator/shared/cli-lookup";
import {
  INBOX_ACP_TABLE_AGENTS,
  INBOX_GROK_LAUNCH_SESSION_ENV,
  INBOX_MUSE_LAUNCH_SESSION_ENV,
  INBOX_MUSE_SESSION_ENV,
  INBOX_QWEN_SESSION_ENV,
  INBOX_T3_THREAD_ENV,
  type InboxAcpTableAgent,
} from "@plannotator/core/inbox-types";
import { envPathOf, pathFoldersOf } from "./env-path";
import { INBOX_MCP_SERVER_NAME } from "./inbox-agents";
import { createAcpLaunchHost, type AcpAgentSpec, type AcpRpc } from "./inbox-launch-acp";
import { ANTIGRAVITY_PERMISSION_TERMS, antigravityDecision, antigravityPermissionEvent } from "./inbox-launch-antigravity-permission";
import { shellQuote, versionAtLeast } from "./inbox-launch-claude";
import { launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { launchTurnErrorNote, type LaunchAvailability, type LaunchHost, type LaunchHostContext } from "./inbox-launch-host";
import { createVibePermissions } from "./inbox-launch-vibe-permission";

type Meta = (typeof INBOX_ACP_TABLE_AGENTS)[number];

interface AcpTableRow {
  /** After the program's path. ASSUMPTION each: the documented ACP command answers on stdio with no other flag. */
  args: readonly string[];
  /** How to sign in, in the signed-out words. */
  signIn: string;
  /** ASSUMPTION: an older CLI without this ACP command names one of these words in its unknown-command line and exits. */
  commandWords: RegExp;
  /** A floor the maker's docs name, read from `initialize`'s `agentInfo.version` when it names one. */
  minVersion?: string;
  /** ASSUMPTION: the id ACP answers is the one the CLI's own resume takes. */
  resume: (ref: string) => string[];
  fresh: readonly string[];
}

/**
 * - Kiro: `kiro-cli acp` (kiro.dev/docs/cli/acp, updated 2026-12-17); resume `kiro-cli chat --resume-id <ID>`
 *   (kiro.dev/docs/reference/cli-commands). `--trust-all-tools` is V2 only: full permissions are answered by the host.
 * - Copilot CLI: `copilot --acp --stdio` (docs.github.com/en/copilot/reference/acp-server, public preview); resume
 *   `copilot --resume=<id>` (cli-command-reference).
 * - Devin: `devin acp`, resume `devin --resume <id>` (docs.devin.ai/cli/reference/commands). MCP servers passed in
 *   `session/new` work from v3000.11.1 (docs.devin.ai/cli/changelog/stable): older is too old.
 * - Droid: `droid exec --output-format acp` (docs.factory.com/ide-integrations; the CLI reference lists no `acp`
 *   format); resume `droid --resume <id>` (docs.factory.com/reference/cli-reference).
 */
const ROWS: Record<InboxAcpTableAgent, AcpTableRow> = {
  kiro: { args: ["acp"], signIn: "Run kiro-cli login in Terminal", commandWords: /\bacp\b/i, resume: (ref) => ["chat", "--resume-id", ref], fresh: ["chat"] },
  copilot: { args: ["--acp", "--stdio"], signIn: "Run copilot login in Terminal", commandWords: /\bacp\b|--stdio/i, resume: (ref) => [`--resume=${ref}`], fresh: [] },
  devin: { args: ["acp"], signIn: "Run devin auth login in Terminal", commandWords: /\bacp\b/i, minVersion: "3000.11.1", resume: (ref) => ["--resume", ref], fresh: [] },
  droid: { args: ["exec", "--output-format", "acp"], signIn: "Run droid in Terminal and sign in with /login", commandWords: /\bacp\b|output-format/i, resume: (ref) => ["--resume", ref], fresh: [] },
};

export const acpTableWords = (name: string, signIn: string) => ({
  signedOut: `${name} isn't signed in. ${signIn}, then try again.`,
  tooOld: `${name} is too old to start from the Inbox. Update ${name}, then try again.`,
  cannotLoad: `${name} can't continue this session from the Inbox. Copy attach command to continue it in Terminal.`,
  declined: `${name} asked for an approval the Inbox can't show yet; declined.`,
});

export const acpTableWordsOf = (agent: InboxAcpTableAgent) => acpTableWords(metaOf(agent).name, ROWS[agent].signIn);

const metaOf = (agent: InboxAcpTableAgent): Meta => INBOX_ACP_TABLE_AGENTS.find((a) => a.host === agent)!;

/** ASSUMPTION (as Grok Build's): a signed-out agent answers `session/new` with -32000 and words about signing in. */
export function acpTableSignedOut(code: number | null, message: string): boolean {
  return code === -32000 && /auth|credential|sign.?in|log.?in|api.?key|token/i.test(message);
}

/** The agent's command on `env`'s PATH (never in `folder`); null on Windows (not offered there). */
export function findAcpTableCli(agent: InboxAcpTableAgent, platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, folder?: string): string | null {
  if (platform === "win32") return null;
  const project = folder && isAbsolute(folder) ? resolve(folder) : null;
  const pathValue = pathFoldersOf(envPathOf(env, platform), platform)
    .filter((entry) => !project || !isAbsolute(entry) || resolve(entry) !== project)
    .join(":");
  return findCli(metaOf(agent).bin, { platform, pathValue, loginFolders: [], folders: [] })?.file ?? null;
}

const DROPPED_MARKERS = [INBOX_T3_THREAD_ENV, INBOX_QWEN_SESSION_ENV, INBOX_MUSE_SESSION_ENV, INBOX_MUSE_LAUNCH_SESSION_ENV, INBOX_GROK_LAUNCH_SESSION_ENV, ...INBOX_ACP_TABLE_AGENTS.map((a) => a.sessionEnv)];

const commandLine = (bin: string, words: readonly string[]): string => [bin, ...words.map((word) => (/^[A-Za-z0-9._=-]+$/.test(word) ? word : shellQuote(word)))].join(" ");

export function acpTableAttachCommand(agent: InboxAcpTableAgent, folder: string, ref: string): string {
  return `cd ${shellQuote(folder)} && ${commandLine(metaOf(agent).bin, ROWS[agent].resume(ref))}`;
}

/** One row as the ACP host's spec. */
export function acpTableSpec(agent: InboxAcpTableAgent): AcpAgentSpec {
  const meta = metaOf(agent);
  const row = ROWS[agent];
  const { name, bin, sessionEnv } = meta;
  const words = acpTableWords(name, row.signIn);
  const resume = (ref: string) => commandLine(bin, row.resume(ref));
  return {
    agent,
    name,
    program: [bin, ...row.args].join(" "),
    notePrefix: agent,
    shellNames: [],
    find: (platform, env, folder) => findAcpTableCli(agent, platform, env, folder),
    // ASSUMPTION: full permissions are answered `allow_once` by the host, as Grok Build's: no row documents a flag for its ACP server.
    argv: (path) => [path, ...row.args],
    exitedEarly: (stderr) => (stderr.split(/\r?\n/).some((line) => row.commandWords.test(line) && /unknown|unrecognized|unexpected|no such|invalid|not a valid/i.test(line)) ? words.tooOld : null),
    spawnEnv: (login: Readonly<LaunchEnv>, _model, identity) => {
      const env = launchSpawnEnv(login);
      for (const marker of DROPPED_MARKERS) delete env[marker];
      return { ...env, [sessionEnv]: identity.session, PLANNOTATOR_DATA_DIR: identity.dataDir };
    },
    mcpServer: (selfCommand, session, dataDir) => {
      const [command = "plannotator", ...args] = selfCommand;
      return {
        name: INBOX_MCP_SERVER_NAME,
        command,
        args: [...args, "inbox", "mcp"],
        env: [
          { name: sessionEnv, value: session },
          { name: "PLANNOTATOR_DATA_DIR", value: dataDir },
        ],
      };
    },
    ...(row.minVersion ? { initialized: (result: AcpRpc) => (tooOld(result, row.minVersion!) ? words.tooOld : null) } : {}),
    cannotLoad: words.cannotLoad,
    startFailure: (code, message) => (acpTableSignedOut(code, message) ? words.signedOut : null),
    // ASSUMPTION: no row documents `session/close`; Stop closes stdin.
    closeSession: false,
    stopNote: (stopReason) => {
      if (stopReason === "refusal") return launchTurnErrorNote(name, "the model refused to answer");
      if (stopReason === "max_tokens") return launchTurnErrorNote(name, "it reached its token limit");
      if (stopReason === "max_turn_requests") return launchTurnErrorNote(name, "it reached its turn limit");
      return null;
    },
    attachCommand: (folder, ref) => acpTableAttachCommand(agent, folder, ref),
    handoffCommand: (folder, ref, pid) => `/bin/sh -c ${shellQuote(`cd ${shellQuote(folder)} || exit 1; while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; ${resume(ref)}`)}`,
    freshCommand: (folder) => `cd ${shellQuote(folder)} && ${commandLine(bin, row.fresh)}`,
    stopped: {
      itself: (code) => `${name} ended on its own (exit ${code ?? "unknown"}). Your reply continues it.`,
      handoff: `It was opened in Terminal. Your reply continues it here once ${name} there has quit.`,
      restarted: "The Inbox restarted, which ended it. Your reply continues it.",
    },
    // Muse Code's and Grok Build's approvals. ASSUMPTION: how each names an MCP call is not documented, so the Inbox's
    // own tools are matched only by Vibe's `_meta.tool_name`; otherwise they ask on the card like any other tool.
    permissions: (context) =>
      createVibePermissions(context, { host: agent, name, event: antigravityPermissionEvent, decision: antigravityDecision, declinedNote: words.declined, keyPrefix: agent, terms: ANTIGRAVITY_PERMISSION_TERMS, inboxTools: "vibe" }),
  };
}

function tooOld(initialized: AcpRpc, min: string): boolean {
  const version = typeof initialized.agentInfo?.version === "string" ? /\d+\.\d+(?:\.\d+)?/.exec(initialized.agentInfo.version)?.[0] : undefined;
  return !!version && !versionAtLeast(version, min);
}

/** Every row as a `LaunchHost`; `close` ends every process it owns. The options are for tests. */
export function createAcpTableLaunchHosts(ctx: LaunchHostContext, options: { readyMs?: number; requestMs?: number; interruptMs?: number } = {}): (LaunchHost & { readonly agent: InboxAcpTableAgent })[] {
  return INBOX_ACP_TABLE_AGENTS.map(({ host: agent, name, bin }) => {
    const host = createAcpLaunchHost(ctx, acpTableSpec(agent), options);
    return {
      ...host,
      /** The command on the plain env's PATH, on macOS or Linux: nothing is run to list it. Sign-in is read at start. */
      async available(): Promise<LaunchAvailability> {
        if (ctx.platform === "win32") return { ok: false, missing: true, reason: `${name} starts from the Inbox on macOS and Linux only`, code: "missing" };
        const e = await ctx.environment();
        if (!findAcpTableCli(agent, e.platform, e.env)) return { ok: false, missing: true, reason: `${bin} is not on the Inbox's PATH`, code: "missing" };
        return { ok: true, version: "" };
      },
      agent,
    } satisfies LaunchHost;
  });
}
