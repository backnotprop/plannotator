import { INBOX_OFF_AGENT_TEXT } from "@plannotator/shared/inbox/connection";
import { anyInboxSessionOff, isInboxSessionOff } from "@plannotator/shared/inbox/session-off";

export function openCodeInboxOff(sessionID: string | undefined): boolean {
  return !!sessionID && isInboxSessionOff(sessionID);
}

export type ParentOf = (sessionID: string) => Promise<unknown>;

export async function openCodeRootInboxOff(sessionID: string | undefined, parentOf: ParentOf): Promise<boolean> {
  if (!sessionID || !anyInboxSessionOff()) return false;
  const seen = new Set<string>();
  let current = sessionID;
  for (let depth = 0; depth < 16 && !seen.has(current); depth++) {
    if (isInboxSessionOff(current)) return true;
    seen.add(current);
    const parent = await parentOf(current).catch(() => undefined);
    if (typeof parent !== "string" || !parent) return false;
    current = parent;
  }
  return false;
}

export async function openCode1ReminderLine(sessionID: string | undefined, parentOf: ParentOf, reminder: () => string): Promise<string> {
  return (await openCodeRootInboxOff(sessionID, parentOf)) ? INBOX_OFF_AGENT_TEXT : reminder();
}
