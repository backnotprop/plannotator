import { INBOX_OFF_AGENT_TEXT } from "@plannotator/shared/inbox/connection";
import { anyInboxSessionOff, isInboxSessionOff, isInboxSessionTurnedOff } from "@plannotator/shared/inbox/session-off";
import { inboxStartedOff, markInboxSessionOn } from "@plannotator/shared/inbox/session-start-off";

export function openCodeInboxOff(sessionID: string | undefined): boolean {
  return !!sessionID && isInboxSessionOff(sessionID);
}

export function openCodeInboxSilent(sessionID: string | undefined): boolean {
  return !!sessionID && inboxStartedOff(sessionID);
}

export type ParentOf = (sessionID: string) => Promise<unknown>;

async function openCodeRootOff(sessionID: string | undefined, parentOf: ParentOf): Promise<"turned" | "started" | null> {
  if (!sessionID || !anyInboxSessionOff()) return null;
  const seen = new Set<string>();
  let current = sessionID;
  for (let depth = 0; depth < 16 && !seen.has(current); depth++) {
    if (isInboxSessionTurnedOff(current)) return inboxStartedOff(current) ? "started" : "turned";
    seen.add(current);
    const parent = await parentOf(current).catch(() => undefined);
    if (typeof parent !== "string" || !parent) {
      if (inboxStartedOff(current)) return "started";
      markInboxSessionOn(sessionID);
      return null;
    }
    current = parent;
  }
  return null;
}

export async function openCodeRootInboxOff(sessionID: string | undefined, parentOf: ParentOf): Promise<boolean> {
  return (await openCodeRootOff(sessionID, parentOf)) !== null;
}

export async function openCode1ReminderLine(sessionID: string | undefined, parentOf: ParentOf, reminder: () => string): Promise<string | null> {
  const off = await openCodeRootOff(sessionID, parentOf);
  return off === "started" ? null : off === "turned" ? INBOX_OFF_AGENT_TEXT : reminder();
}
