import { anyInboxStartedOff, endInboxStartOff, inboxStartedOff, markInboxSessionOn } from "./session-start-off";

const KEY = Symbol.for("plannotator.inbox.sessionsOff");

function sessionsOff(): Set<string> {
  const holder = globalThis as Record<symbol, unknown>;
  const known = holder[KEY];
  if (known instanceof Set) return known as Set<string>;
  const fresh = new Set<string>();
  holder[KEY] = fresh;
  return fresh;
}

export function isInboxSessionOff(sessionId: string): boolean {
  return !!sessionId && (sessionsOff().has(sessionId) || inboxStartedOff(sessionId));
}

export function isInboxSessionTurnedOff(sessionId: string): boolean {
  return !!sessionId && sessionsOff().has(sessionId);
}

export function setInboxSessionOff(sessionId: string, off: boolean): void {
  if (!sessionId) return;
  if (off) sessionsOff().add(sessionId);
  else {
    sessionsOff().delete(sessionId);
    markInboxSessionOn(sessionId);
  }
}

export function anyInboxSessionOff(): boolean {
  return sessionsOff().size > 0 || anyInboxStartedOff();
}

export function clearInboxSessionsOff(): void {
  sessionsOff().clear();
  endInboxStartOff();
}
