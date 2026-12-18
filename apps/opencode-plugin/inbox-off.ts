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
  const chain: string[] = [];
  let current: string | undefined = sessionID;
  while (current && chain.length < 16 && !chain.includes(current)) {
    if (isInboxSessionTurnedOff(current)) return inboxStartedOff(current) ? "started" : "turned";
    chain.push(current);
    const parent = await parentOf(current).catch(() => undefined);
    current = typeof parent === "string" && parent ? parent : undefined;
  }
  if (chain.every((id) => inboxStartedOff(id))) return "started";
  markInboxSessionOn(sessionID);
  return null;
}

export async function openCodeRootInboxOff(sessionID: string | undefined, parentOf: ParentOf): Promise<boolean> {
  return (await openCodeRootOff(sessionID, parentOf)) !== null;
}

export async function openCode1ReminderLine(sessionID: string | undefined, parentOf: ParentOf, reminder: () => string): Promise<string | null> {
  const off = await openCodeRootOff(sessionID, parentOf);
  return off === "started" ? null : off === "turned" ? INBOX_OFF_AGENT_TEXT : reminder();
}
