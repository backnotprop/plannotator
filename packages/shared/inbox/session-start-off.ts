import { INBOX_START_ENV, inboxStartsOff } from "./connection";

interface StartOff {
  read: boolean;
  off: boolean;
  on: Set<string>;
  listeners: Set<() => void>;
}

const KEY = Symbol.for("plannotator.inbox.startOff");

function startOff(): StartOff {
  const holder = globalThis as Record<symbol, unknown>;
  const known = holder[KEY] as StartOff | undefined;
  if (known && typeof known === "object" && known.on instanceof Set && known.listeners instanceof Set) return known;
  const fresh: StartOff = { read: false, off: false, on: new Set<string>(), listeners: new Set<() => void>() };
  holder[KEY] = fresh;
  return fresh;
}

export function readInboxStartOff(env: Record<string, string | undefined> = process.env): boolean {
  const state = startOff();
  if (!state.read) {
    state.read = true;
    state.off = inboxStartsOff(env[INBOX_START_ENV]);
  }
  return state.off;
}

export function inboxStartedOff(sessionId: string): boolean {
  const state = startOff();
  return state.off && !!sessionId && !state.on.has(sessionId);
}

export function anyInboxStartedOff(): boolean {
  return startOff().off;
}

export function markInboxSessionOn(sessionId: string): void {
  const state = startOff();
  if (!state.off || !sessionId || state.on.has(sessionId)) return;
  state.on.add(sessionId);
  for (const listener of [...state.listeners]) listener();
}

export function endInboxStartOff(): void {
  const state = startOff();
  if (!state.off) return;
  state.off = false;
  state.on.clear();
  for (const listener of [...state.listeners]) listener();
}

export function onInboxStartOffChange(listener: () => void): () => void {
  const state = startOff();
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}
