import { isPersonAuthor } from '@plannotator/core/inbox-types';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { isInboxPermissionSession } from '@plannotator/core/inbox-permission';

/**
 * Whether a record may change the thread's `ghost` (the read works it out: packages/shared/inbox/ghost-thread.ts
 * `scanAgents`): the root's Remove list changed, or a new message changes the thread's present agents (those that wrote
 * or the person addressed, less those handed away or whose reply went on to another session) while the thread has, or
 * comes to have, two or more of them. A thread's first agent, or another message from or to an agent already there,
 * moves nothing: a thread with fewer than two agents has no ghost thread. Such a record is read again rather than
 * applied, so the Ghost button comes and goes with the agents.
 */
export function recordMovesGhost(messages: readonly InboxMessageWire[], record: InboxMessageWire, before: InboxMessageWire | undefined, rootId: string): boolean {
  if (record.id === rootId && before && JSON.stringify(record.removed ?? []) !== JSON.stringify(before.removed ?? [])) return true;
  if (before) return false;
  const byId = new Map(messages.map((m) => [m.id, m] as const));
  const present = new Set<string>();
  for (const m of messages) visit(present, m, byId);
  const after = new Set(present);
  visit(after, record, byId);
  if (Math.max(present.size, after.size) < 2) return false;
  return after.size !== present.size || [...after].some((session) => !present.has(session));
}

/** One message's effect on the present agents, as the read's scan has it. */
function visit(present: Set<string>, m: InboxMessageWire, byId: ReadonlyMap<string, InboxMessageWire>): void {
  for (const tag of m.tags ?? []) if (tag.handed_away && tag.session) present.delete(tag.session);
  const asked = isPersonAuthor(m.author) && m.to && m.reply_to ? byId.get(m.reply_to) : undefined;
  if (asked && asked.author.kind === 'agent' && asked.author.session && asked.author.session !== m.to!.session) present.delete(asked.author.session);
  const named: (string | null | undefined)[] = m.author.kind === 'agent' ? [m.author.session] : [m.to?.session, ...(m.tags ?? []).filter((tag) => !tag.handed_away).map((tag) => tag.session)];
  for (const session of named) if (session && !isInboxPermissionSession(session)) present.add(session);
}
