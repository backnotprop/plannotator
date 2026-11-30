/**
 * Every word the recipient chip and its list say, as `words?: Partial<RecipientWords>`. The box's own recipient words
 * come from the contract's `ReplyBoxWords`; the list's start rows, its Remove and the joiners of a list of names are
 * here until the contract carries them. The defaults are the Inbox's, character for character, so the Inbox passes
 * none. A host may pass its whole `Partial<ReplyBoxWords>`: the keys here are read, the others ignored.
 */
import type { ReplyBoxWords } from '../types';
import { REPLY_BOX_WORDS } from '../words';
import type { NamesJoiners } from './agentNames';

/** The list's words the contract's `ReplyBoxWords` does not carry yet. */
export interface RecipientListWords extends NamesJoiners {
  /** A start row's folder: "in ledger". */
  startIn: (project: string) => string;
  /** A start row's accessible name: "New Claude Code session in ledger". */
  startLabel: (label: string, project: string) => string;
  /** A start row whose computer is away. */
  startAsleep: string;
  /** A row's Remove button. */
  remove: string;
}

export type RecipientWords = Pick<
  ReplyBoxWords,
  'recipientTo' | 'recipientState' | 'recipientCount' | 'recipientChange' | 'recipientList' | 'recipientRemove' | 'recipientAlso' | 'recipientTagAnother'
> &
  RecipientListWords;

export const RECIPIENT_WORDS: RecipientWords = {
  recipientTo: REPLY_BOX_WORDS.recipientTo,
  recipientState: REPLY_BOX_WORDS.recipientState,
  recipientCount: REPLY_BOX_WORDS.recipientCount,
  recipientChange: REPLY_BOX_WORDS.recipientChange,
  recipientList: REPLY_BOX_WORDS.recipientList,
  recipientRemove: REPLY_BOX_WORDS.recipientRemove,
  recipientAlso: REPLY_BOX_WORDS.recipientAlso,
  recipientTagAnother: REPLY_BOX_WORDS.recipientTagAnother,
  // components/ReplyRecipient.tsx (the list) and tags.ts `namesList`.
  startIn: (project) => `in ${project}`,
  startLabel: (label, project) => `${label} in ${project}`,
  startAsleep: "starts when it's back",
  remove: 'Remove',
  namesComma: ', ',
  namesAnd: ' and ',
};

/** The defaults with a host's words over them; the same object while the host passes none. */
export function recipientWords(words: Partial<RecipientWords> | undefined): RecipientWords {
  return words ? { ...RECIPIENT_WORDS, ...words } : RECIPIENT_WORDS;
}
