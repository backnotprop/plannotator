import { inboxSlashOf } from '@plannotator/core/inbox-slash';
import type { InboxDelivery, InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import { withoutInboxSkillsBlock } from '@plannotator/core/skill-reference-block';
import { hasMachineMark } from '../inboxUrl';

const said = new WeakMap<InboxThread, InboxThread>();

/**
 * A thread on a linked computer too old to run a `/name` (no mark `slash-commands`): it says nothing of one, so the
 * line here says it did not run. One object per read.
 */
export function withSlashNotRun(thread: InboxThread, machine: { id: string; marks?: readonly string[] } | null | undefined, on: boolean | undefined): InboxThread {
  if (!on || !machine || hasMachineMark(machine, 'slash-commands')) return thread;
  const kept = said.get(thread);
  if (kept) return kept;
  const next = { ...thread, messages: thread.messages.map(notRun) };
  said.set(thread, next);
  return next;
}

function notRun(message: InboxMessageWire): InboxMessageWire {
  const slash = message.author.kind === 'person' ? inboxSlashOf(withoutInboxSkillsBlock(message.body)) : null;
  if (!slash) return message;
  const told = <D extends InboxDelivery | null | undefined>(delivery: D): D => (delivery?.host === 'claude-code' ? { ...delivery, slash: { name: slash.name, ran: false } } : delivery);
  return { ...message, delivery: told(message.delivery), ...(message.tags ? { tags: message.tags.map((tag) => ({ ...tag, delivery: told(tag.delivery) })) } : {}) };
}
