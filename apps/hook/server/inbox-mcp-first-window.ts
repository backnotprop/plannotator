/**
 * A chat app (the Claude app, an editor) that starts the Inbox through `plannotator inbox mcp` starts it with no
 * window, so the person never sees "Get a desktop notice when an agent needs you". The first time ever on this
 * computer that such a start finds no window open, the window opens once; the mark in the Inbox's own folder
 * (INBOX_MCP_WINDOW_OPENED_FILE) keeps it from opening again. Only a known chat app gets it (`inboxMcpChatApp` in
 * inbox-mcp-shim.ts); terminal agents open the window their own way.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inboxStatus } from "@plannotator/shared/inbox/registry";
import { inboxDir } from "@plannotator/shared/inbox/schema";

export const INBOX_MCP_WINDOW_OPENED_FILE = "mcp-window-opened";

/** A tab left open from the Inbox's last run reconnects within this (its event stream retries after 2 s): then the person has the window. */
const RECONNECT_WAIT_MS = 3_000;

/** Opens the Inbox window at `url` the first time ever no window is open after such a start. True when it opened. */
export async function openInboxWindowOnce(deps: { dataDir: string; url: string; open: (url: string) => unknown; windows?: () => Promise<number | null>; waitMs?: number }): Promise<boolean> {
  const mark = join(inboxDir(deps.dataDir), INBOX_MCP_WINDOW_OPENED_FILE);
  if (existsSync(mark)) return false;
  await new Promise((done) => setTimeout(done, deps.waitMs ?? RECONNECT_WAIT_MS));
  const windows = deps.windows ?? (async () => {
    const status = await inboxStatus(deps.dataDir);
    return status.state === "running" ? (status.health.notify_reach?.windows ?? null) : null;
  });
  if ((await windows()) !== 0) return false;
  try {
    // `wx`: two shims starting at once open one window; a folder that cannot keep the mark opens none.
    writeFileSync(mark, `${new Date().toISOString()}\n`, { flag: "wx", mode: 0o600 });
  } catch {
    return false;
  }
  await deps.open(deps.url);
  return true;
}
