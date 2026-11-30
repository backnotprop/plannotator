/**
 * The Inbox side of the one-time "Update Claude Code to use the Inbox" dialog (packages/shared/inbox/old-claude-code.ts
 * holds the rules). The signal is the one Settings → Agents shows: Claude Code's reach "not_connected" because the
 * `claude` New message would start is too old for Plannotator's mod (inbox-claude-code-floor.ts). A Claude Code
 * connected by hand through MCP reaches the Inbox anyway, so it is no signal.
 */
import { inboxAgentReach, type ConnectOptions } from "./inbox-agents";
import { oldClaudeCodeClaim, oldClaudeCodeDue, type OldClaudeCodeSaved } from "@plannotator/shared/inbox/old-claude-code";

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
}

/** `GET /api/inbox/agents` `old_claude_code`, from a read that already has Claude Code's reach. */
export function oldClaudeCodeField(read: Pick<FloorRead, "claudeCodeTooOld">, reachState: string | undefined, saved: OldClaudeCodeSaved | undefined): { version: string } | null {
  return oldClaudeCodeDue({ tooOld: oldClaudeCodeFromRead(read, reachState), saved });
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
  const claim = oldClaudeCodeClaim({ tooOld: oldClaudeCodeFromRead(read, reach?.state), saved: store.load() }, key, at);
  if (!claim.save) return claim.show;
  store.save(claim.save);
  const written = store.load();
  return written?.shownAt === at && written.key === claim.save.key;
}
