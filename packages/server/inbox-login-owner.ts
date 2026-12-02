/**
 * Whether an Inbox runs or is starting for a data dir, for the login item's owner rule (inbox-scheduled-login.ts):
 * another data dir's plist is taken only when no Inbox runs there. Told as `plannotator inbox` tells it: the registry's
 * Inbox answers (or is busy), or a start lock whose holders are alive. A dead pid, a reused one with nothing answering,
 * or a stale lock is none.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { INBOX_START_LOCK, inboxStartLockStale, inboxStatus } from "@plannotator/shared/inbox/registry";
import { inboxDir } from "@plannotator/shared/inbox/schema";

export async function inboxRunsFor(dataDir: string): Promise<boolean> {
  const status = await inboxStatus(dataDir, 1000);
  if (status.state === "running" || status.state === "busy") return true;
  if (!existsSync(join(inboxDir(dataDir), INBOX_START_LOCK))) return false;
  try {
    return !inboxStartLockStale(dataDir);
  } catch {
    return false;
  }
}
