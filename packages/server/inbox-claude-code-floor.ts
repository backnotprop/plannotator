/**
 * How the Inbox server decides, for one read of its agents, whether Claude Code
 * is too old for Plannotator's mod (CLAUDE_CODE_MOD_MIN_VERSION; Settings →
 * Agents, the first-run screen, the automatic note). The rule: not connected
 * only when the plugin is enabled and the mod on, no Claude Code session has
 * polled this Inbox since it started, and the `claude` New message would start
 * answers `--version` with a Claude Code version below the floor. Anything
 * unknown keeps it connected.
 */
import { agentHomeAllowed, claudeCodeModOn, claudeCodeModRefused, claudeCodePluginEnabled, type AgentEnvironment, type ConnectOptions } from "./inbox-agents";
import { ensureRunCompanion, runCompanionOptions } from "./claude-run-companion";
import { inboxNotesDisabled } from "./inbox-agent-notes";

/** What the server knows: its sessions table and where launch looks for `claude`. */
export interface ClaudeCodeFloorSources {
  /** A session of this host has polled this Inbox since it started, live or not (`hostPolled` of the sessions table). */
  polled(host: string): boolean;
  /** Where `claude` is looked for and asked (launch's plain env for the Inbox's own environment). */
  versionEnvironment(): AgentEnvironment | Promise<AgentEnvironment>;
}

/**
 * `base` with Claude Code's floor asked once (`claudeCodeTooOld`), so every reach and note step of the read uses the
 * same answer and runs `claude --version` at most once.
 */
export async function claudeCodeFloorRead<T extends ConnectOptions>(
  base: T,
  sources: ClaudeCodeFloorSources,
): Promise<T & { claudeCodeSeen: boolean; claudeCodeTooOld: string | null }> {
  // Claude Code's companion plugin, added by itself at most once a day, never awaited (claude-run-companion.ts).
  if (claudeCodePluginEnabled(base.environment)) {
    void ensureRunCompanion(runCompanionOptions(base.dataDir, () => sources.versionEnvironment())).catch(() => undefined);
  }
  const asked = { ...base, claudeCodeSeen: sources.polled("claude-code"), claudeCodeVersionEnvironment: () => sources.versionEnvironment() };
  // Options that already carry an answer keep it (`claudeCodeModRefused` returns it).
  return { ...asked, claudeCodeTooOld: await claudeCodeModRefused(asked) };
}

/**
 * The automatic note pass's options (autoAddInboxNotes, at every start): the floor asked only when that pass can
 * write a note. With notes off (PLANNOTATOR_INBOX_NOTES=0) or an agents' home a test may not touch, it returns
 * before reading any agent, so `base` goes as it is and the start runs no `claude --version`.
 */
export async function claudeCodeNotesRead<T extends ConnectOptions>(base: T, sources: ClaudeCodeFloorSources): Promise<T> {
  const e = base.environment;
  if (!agentHomeAllowed(e) || inboxNotesDisabled(e.env)) return base;
  return claudeCodeFloorRead(base, sources);
}

/**
 * Claude Code has no Inbox tool whatever inboxTool says (the row's `tool.mod_off`): its mod is off, or this read
 * found it too old for the mod.
 */
export function claudeCodeToolGone(options: Pick<ConnectOptions, "environment" | "claudeCodeTooOld">): boolean {
  return !claudeCodeModOn(options.environment) || (options.claudeCodeTooOld ?? null) !== null;
}
