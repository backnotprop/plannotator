/**
 * How the Inbox server decides, for one read of its agents, whether Claude Code
 * is too old for Plannotator's mod (CLAUDE_CODE_MOD_MIN_VERSION; Settings →
 * Agents, the first-run screen, the automatic note). The rule: not connected
 * only when the plugin is enabled and the mod on, no Claude Code session has
 * polled this Inbox since it started, and the `claude` New message would start
 * answers `--version` with a Claude Code version below the floor. Anything
 * unknown keeps it connected.
 */
import { claudeCodeModOn, claudeCodeModRefused, type AgentEnvironment, type ConnectOptions } from "./inbox-agents";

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
  const asked = { ...base, claudeCodeSeen: sources.polled("claude-code"), claudeCodeVersionEnvironment: () => sources.versionEnvironment() };
  // Options that already carry an answer keep it (`claudeCodeModRefused` returns it).
  return { ...asked, claudeCodeTooOld: await claudeCodeModRefused(asked) };
}

/**
 * Claude Code has no Inbox tool whatever inboxTool says (the row's `tool.mod_off`): its mod is off, or this read
 * found it too old for the mod.
 */
export function claudeCodeToolGone(options: Pick<ConnectOptions, "environment" | "claudeCodeTooOld">): boolean {
  return !claudeCodeModOn(options.environment) || (options.claudeCodeTooOld ?? null) !== null;
}
