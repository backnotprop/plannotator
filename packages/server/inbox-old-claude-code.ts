/**
 * The Inbox side of the one-time "Update Claude Code to use the Inbox" dialog (packages/shared/inbox/old-claude-code.ts
 * holds the rules). The signal is the one Settings → Agents shows: Claude Code's reach "not_connected" because the
 * `claude` New message would start is too old for Plannotator's mod (inbox-claude-code-floor.ts). A Claude Code
 * connected by hand through MCP reaches the Inbox anyway, so it is no signal.
 */
import { inboxAgentReach, type ConnectOptions } from "./inbox-agents";
import { oldClaudeCodeClaim, oldClaudeCodeDue, oldClaudeCodeDueInMs, type OldClaudeCodeSaved } from "@plannotator/shared/inbox/old-claude-code";

type FloorRead = ConnectOptions & { claudeCodeTooOld: string | null };

/** The too-old version when Claude Code's reach says not connected for it in this read; else null. */
export function oldClaudeCodeFromRead(read: Pick<FloorRead, "claudeCodeTooOld">, reachState: string | undefined): string | null {
  return read.claudeCodeTooOld && reachState === "not_connected" ? read.claudeCodeTooOld : null;
}

export interface OldClaudeCodeStore {
  /** One read of the agents' options with Claude Code's floor asked (the server's `agentReadOptions`). */
  read(): Promise<FloorRead>;
  load(): OldClaudeCodeSaved | undefined;
  save(saved: OldClaudeCodeSaved): void;
  /** How long this Inbox has been running (ms). */
  upMs(): number;
}

/**
 * `GET /api/inbox/agents` `old_claude_code` and `old_claude_code_in_ms`, from a read that already has Claude Code's
 * reach: the version once due; while only the start grace holds it back, how long until it ends.
 */
export function oldClaudeCodeFields(
  read: Pick<FloorRead, "claudeCodeTooOld">,
  reachState: string | undefined,
  saved: OldClaudeCodeSaved | undefined,
  upMs: number,
): { old_claude_code: { version: string } | null; old_claude_code_in_ms: number | null } {
  const state = { tooOld: oldClaudeCodeFromRead(read, reachState), saved, upMs };
  return { old_claude_code: oldClaudeCodeDue(state), old_claude_code_in_ms: oldClaudeCodeDueInMs(state) };
}

/**
 * An agents answer for `here` (this computer's own window) as it is; for a window on another device (the tailnet, a
 * phone's door) without the dialog's fields: it is about this computer's `claude` and names no computer.
 */
export function oldClaudeCodeHere<T extends { old_claude_code?: { version: string } | null; old_claude_code_in_ms?: number | null }>(model: T, here: boolean): T {
  if (here || !("old_claude_code" in model)) return model;
  return { ...model, old_claude_code: null, old_claude_code_in_ms: null };
}

/**
 * `POST /api/inbox/reveal` `id: "old_claude_code"`: shown only while the signal holds now and it was never shown (or
 * this page's own retry). Not written (a read-only data dir): not shown, or it would show on every load.
 */
export async function claimOldClaudeCode(store: OldClaudeCodeStore, key: string | null): Promise<boolean> {
  const saved = store.load();
  // This page's retry after a lost answer: shown again, with no need to ask `claude` again.
  if (key && saved?.shownAt && saved.key === key) return true;
  if (saved?.shownAt) return false;
  const read = await store.read();
  const reach = read.claudeCodeTooOld ? await inboxAgentReach("claude-code", read) : null;
  const at = new Date().toISOString();
  // Read again after the wait: another window's claim may have landed meanwhile (from here on nothing awaits, so no
  // two claims can both pass).
  const claim = oldClaudeCodeClaim({ tooOld: oldClaudeCodeFromRead(read, reach?.state), saved: store.load(), upMs: store.upMs() }, key, at);
  if (!claim.save) return claim.show;
  store.save(claim.save);
  const written = store.load();
  return written?.shownAt === at && written.key === claim.save.key;
}
