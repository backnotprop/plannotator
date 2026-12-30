import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';

/**
 * What the person hid in this coordinator's panel (threads by id, goals by key). Their view only: a hidden thread is
 * left out of the panel's sections and counts, and everything else about it goes on as before.
 */
export function hiddenRows(hidden: InboxCoordinator['hidden']): { threads: ReadonlySet<string>; asks: ReadonlySet<string> } {
  const of = (kind: 'thread' | 'ask') => new Set(Array.isArray(hidden) ? hidden.filter((h) => h.kind === kind).map((h) => h.id) : []);
  return { threads: of('thread'), asks: of('ask') };
}

/** The lines the panel still shows; the same array when none of them is hidden. */
export function shownLines<T extends { id: string }>(lines: readonly T[], hidden: InboxCoordinator['hidden']): readonly T[] {
  const { threads } = hiddenRows(hidden);
  return threads.size && lines.some((line) => threads.has(line.id)) ? lines.filter((line) => !threads.has(line.id)) : lines;
}
