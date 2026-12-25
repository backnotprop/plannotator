import { useEffect, useSyncExternalStore } from 'react';
import type { OutboxView } from './api';

/**
 * The window's outbox (App's, every entry by key), for a held write made where no thread pane gives its scope
 * (HeldScopeContext): a list row's PRs card, a plan's or a PR's attachment. Without it such a write stayed
 * "Sending…" until its place closed. The thread panes publish it (ThreadPanes); undefined before the first read.
 */
let current: ReadonlyMap<string, OutboxView> | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function publishWindowOutbox(next: ReadonlyMap<string, OutboxView> | undefined): void {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

/** Publish `outbox` as the window's while mounted; once the publisher goes (another page), the window has none, not a stale one. */
export function usePublishWindowOutbox(outbox: ReadonlyMap<string, OutboxView> | undefined): void {
  useEffect(() => publishWindowOutbox(outbox), [outbox]);
  useEffect(() => () => publishWindowOutbox(undefined), []);
}

export const windowOutbox = () => current;

export function useWindowOutbox(): ReadonlyMap<string, OutboxView> | undefined {
  return useSyncExternalStore(subscribe, () => current, () => undefined);
}
