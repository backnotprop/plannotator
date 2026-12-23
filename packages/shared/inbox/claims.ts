import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { inboxClaimName } from "./connection";

const MOD_SESSION = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/**
 * The Claude Code mod's claim folder for a reply to `session`. The mod keeps a session's Inbox files under the
 * session's id with every character a file name cannot hold read `_` (`inboxSessionDirName` in
 * apps/hook/hooks/mod/inbox.ts): a T3 Code thread made by an agent has `:` in its id.
 */
export function inboxModClaimDir(inboxDir: string, replyId: string, session: string): string | null {
  const name = session.replace(/[^A-Za-z0-9._-]/g, "_");
  return MOD_SESSION.test(name) ? join(inboxDir, "..", "claude-code-mod", name, "inbox", "claims", replyId) : null;
}

export function inboxClaimDirs(inboxDir: string, replyId: string, session: string): string[] {
  const mod = inboxModClaimDir(inboxDir, replyId, session);
  return [...(mod ? [mod] : []), join(inboxDir, "claims", inboxClaimName(replyId, session)), join(inboxDir, "claims", replyId)];
}

/** The folders the Inbox's own wakes claim a reply in before they send it (each Vibe-style wake's `claimDir` ends in `-deliver`). */
const WAKE_CLAIMS = /^(?:codex-queue|qwen-wake|antigravity-wake|t3-send|t3-send-codex|[a-z0-9-]+-deliver)$/;

/** T3's claims hash the session: its ids are long and hold characters a file name cannot. */
export function inboxT3ClaimName(replyId: string, session: string): string {
  return `${replyId}.${createHash("sha256").update(session).digest("hex").slice(0, 32)}`;
}

/** Whether one of the Inbox's own wakes sent this reply to `session`, or may have. */
export function inboxWakeClaimed(inboxDir: string, replyId: string, session: string): boolean {
  let folders: string[];
  try {
    folders = readdirSync(inboxDir).filter((name) => WAKE_CLAIMS.test(name));
  } catch {
    return false;
  }
  const names = [`${replyId}.${session}`, inboxT3ClaimName(replyId, session)];
  return folders.some((folder) => names.some((name) => existsSync(join(inboxDir, folder, name))));
}
