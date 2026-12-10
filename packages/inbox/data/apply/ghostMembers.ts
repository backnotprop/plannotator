import type { InboxMessageWire } from '@plannotator/core/inbox-types';

/**
 * Whether a record may change who the thread's agents are, and so its `ghost` (the read works it out:
 * packages/shared/inbox/ghost-thread.ts `scanAgents`): the root's Remove list changed, or a new message names an agent
 * the thread has not had (as a writer, for an agent's own), hands one away, sends an asker's reply on to another
 * session, or brings back one that was away. Such a record is read again rather than applied, so the Ghost button
 * comes and goes with the agents.
 */
export function recordMovesGhost(messages: readonly InboxMessageWire[], record: InboxMessageWire, before: InboxMessageWire | undefined, rootId: string): boolean {
  if (record.id === rootId && before && JSON.stringify(record.removed ?? []) !== JSON.stringify(before.removed ?? [])) return true;
  if (before) return false;
  const writers = new Set<string>();
  const named = new Set<string>();
  const away = new Set<string>();
  const byId = new Map(messages.map((m) => [m.id, m] as const));
  const askerOf = (m: InboxMessageWire): string | null => {
    const asked = m.author.kind === 'person' && m.to && m.reply_to ? byId.get(m.reply_to) : undefined;
    return asked && asked.author.kind === 'agent' && asked.author.session !== m.to!.session ? asked.author.session : null;
  };
  for (const m of messages) {
    const writer = writerOf(m);
    if (writer) writers.add(writer);
    for (const session of namedBy(m)) named.add(session);
    for (const tag of m.tags ?? []) if (tag.handed_away && tag.session) away.add(tag.session);
    const asker = askerOf(m);
    if (asker) away.add(asker);
  }
  const writer = writerOf(record);
  if (record.author.kind === 'agent') return !!writer && (!writers.has(writer) || away.has(writer));
  if ((record.tags ?? []).some((tag) => tag.handed_away) || askerOf(record)) return true;
  return namedBy(record).some((session) => !named.has(session) || away.has(session));
}

const writerOf = (m: InboxMessageWire): string | null => (m.author.kind === 'agent' ? m.author.session : null);

const namedBy = (m: InboxMessageWire): string[] =>
  [writerOf(m), m.to?.session, ...(m.tags ?? []).filter((tag) => !tag.handed_away).map((tag) => tag.session)].filter((session): session is string => !!session);
