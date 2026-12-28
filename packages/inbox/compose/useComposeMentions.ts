/**
 * The threads New message's words mention, kept under the draft's id as a reply's are under its thread's
 * (threadMentions.ts): a reopened draft brings its own, they move with the words, every save carries them, and a Send
 * writes them into the words the agent reads. A New message answers no thread, so who reads the words comes from To.
 */
import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import type { InboxReplyMention, InboxUnsentWords } from '@plannotator/core/inbox-types';
import type { FieldMentionReader } from '@plannotator/ui/components/inbox-thread/reply';
import { mentionsKey } from './model';
import { addReplyMentions, clearReplyMentions, mentionAt, mentionLabel, mentionsFor, noteDraftMentions, replyMentionsVersion, replyWordsWithMentions, subscribeReplyMentions, withMentionsAt, type MentionReader, type MentionRef } from '../threadMentions';

export interface ComposeMentions {
  /** The mentions standing in the words now, as a draft keeps them. */
  standing: readonly InboxReplyMention[];
  key: string;
  /** What the field takes to hold them: the message answers no thread, so it says who reads it. */
  field: { mentionThread: string; mentionReader: FieldMentionReader };
  /** Another window's draft taken over: its mentions, not the ones this box had. */
  adopt(draft: Pick<InboxUnsentWords, 'body' | 'mentions'>): void;
  /** The words the agent reads: each mention its reference, then the list of the threads. */
  words(body: string, reader?: MentionReader): string;
}

/** The words a message starts with when it is opened to mention `refs`, for `project` (the one the person is looking at). */
export function mentionSeed(refs: readonly MentionRef[] | undefined, project: string | null): { text: string; mentions: InboxReplyMention[] } {
  if (!refs?.length) return { text: '', mentions: [] };
  const labels = refs.map((ref) => mentionLabel(ref, project));
  const { text, starts } = withMentionsAt('', 0, labels);
  return { text, mentions: refs.map((ref, i) => mentionAt(ref, labels[i]!, starts[i]!)) };
}

/** `seed`: the message was opened to mention threads. */
export function useComposeMentions(id: string, draft: Pick<InboxUnsentWords, 'body' | 'mentions'> | null, body: string, reader: FieldMentionReader, seed: ReturnType<typeof mentionSeed>): ComposeMentions {
  // Before paint: a reopened draft's mentions stand from its first frame.
  useLayoutEffect(() => noteDraftMentions(id, draft), [id, draft]);
  useLayoutEffect(() => {
    if (seed.mentions.length > 0) addReplyMentions(id, seed.text, seed.mentions);
    // The dialog gone, nothing of it stays here: the draft has its mentions.
    return () => clearReplyMentions(id, { draft: true });
  }, [id, seed]);
  const version = useSyncExternalStore(subscribeReplyMentions, replyMentionsVersion, replyMentionsVersion);
  // `version`: read again when the store changes.
  const standing = useMemo(() => mentionsFor(id, body), [id, body, version]);
  const adopt = (other: Pick<InboxUnsentWords, 'body' | 'mentions'>) => (clearReplyMentions(id, { draft: true }), noteDraftMentions(id, other));
  const { machine } = reader;
  const words = useCallback((text: string, other?: MentionReader) => replyWordsWithMentions(id, text, other ?? { machine }), [id, machine]);
  return { standing, key: mentionsKey(standing), field: { mentionThread: id, mentionReader: reader }, adopt, words };
}
