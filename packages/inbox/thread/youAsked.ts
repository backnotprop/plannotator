import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { withoutInboxActionsSection } from '@plannotator/core/inbox-actions';
import { splitInboxReplyBody } from '@plannotator/core/inbox-questions';
import { inboxBeforeSendSections } from '@plannotator/core/inbox-last-sent';
import { withoutInboxSkillsBlock } from '@plannotator/core/skill-reference-block';

/**
 * What a question card's "You asked" quotes (ui `QuestionGoal`): the thread's first message, only when the person
 * wrote it, as their own words: what shared `personWords` (packages/shared/inbox/person-words.ts) reads, without the
 * sections a Send appends. Built from the same core pieces here, as the window does not resolve that shared module.
 * Null when an agent started the thread or the message has no words. The card cuts it to one line and shows it only on
 * a question that is not small.
 */
export function youAskedOf(messages: readonly Pick<InboxMessageWire, 'author' | 'body'>[]): string | null {
  const first = messages[0];
  if (!first || first.author.kind !== 'person') return null;
  const body = first.body ?? '';
  return inboxBeforeSendSections(splitInboxReplyBody(withoutInboxActionsSection(withoutInboxSkillsBlock(body))).words).trim() || null;
}
