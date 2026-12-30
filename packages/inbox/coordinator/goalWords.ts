import { withoutInboxActionsSection } from '@plannotator/core/inbox-actions';
import { replyWords } from '@plannotator/core/inbox-folding';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

/** The person's own words in a message, without what the Inbox wrote around them. */
export const goalWords = (message: Pick<InboxMessageWire, 'own_words' | 'body'>) => (message.own_words ?? replyWords(withoutInboxActionsSection(message.body))).trim();
