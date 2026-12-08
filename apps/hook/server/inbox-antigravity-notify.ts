/**
 * After `plannotator inbox antigravity` writes a hand-over, it tells the Inbox running on this computer to look at it
 * now (`POST /api/inbox/control/antigravity-link`, the control routes' guard: loopback, no browser, the Inbox token),
 * so the conversation is listed at once. Only the conversation id goes: the Inbox reads the file itself, and the
 * agy token never leaves it. Best effort and bounded: no Inbox, an older one, or any failure says nothing, and the
 * Inbox's own look at the links folder (packages/server/inbox-antigravity-handovers.ts) finds it within seconds.
 */

import { INBOX_ANTIGRAVITY_LINK_ROUTE } from "@plannotator/shared/inbox/antigravity-links";
import { inboxStatus } from "@plannotator/shared/inbox/registry";

export async function notifyInboxOfAntigravityLink(
  dataDir: string,
  conversation: string,
  options: { fetch?: typeof fetch; running?: () => Promise<{ port: number; token: string } | null> } = {},
): Promise<boolean> {
  try {
    const running =
      options.running ??
      (async () => {
        const status = await inboxStatus(dataDir, 1000);
        return status.state === "running" ? status.entry : null;
      });
    const entry = await running();
    if (!entry) return false;
    const response = await (options.fetch ?? fetch)(`http://127.0.0.1:${entry.port}${INBOX_ANTIGRAVITY_LINK_ROUTE}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${entry.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ conversation }),
      signal: AbortSignal.timeout(2_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
