import { standingReplyDraftTags } from '@plannotator/core/inbox-reply-draft';
import type { InboxAnnotationRecord, InboxMessageWire, InboxRecipientTag } from '@plannotator/core/inbox-types';
import { survivingMentions } from '@plannotator/ui/utils/mentions';
import { useRef } from 'react';
import type { TagMode } from '../api';
import { recipientTag, sendTagsByTarget, type TagOption } from '../tags';
import { commentTags } from './helpers';

interface SendPart {
  key: string;
  target: { message: InboxMessageWire };
  own: readonly InboxAnnotationRecord[];
  wordsTo?: { session: string } | null;
}

/** `typed`: the picks that stand in the open box's words; `draft`: the tags a closed box's draft keeps, with its words; `seen`: `useSeenTags`. */
interface PickedInWords {
  typed: readonly string[];
  draft: unknown;
  words: string;
  seen: ReadonlyMap<string, TagOption>;
  /** The names the thread's agents have or had (`MentionSource.fullNames`). */
  fullNames?: ReadonlySet<string>;
}

/** Every agent the `@` list held while the pane is open, as last seen: one picked keeps its name when it leaves the list. */
export function useSeenTags(options: readonly TagOption[]): ReadonlyMap<string, TagOption> {
  const seen = useRef(new Map<string, TagOption>());
  for (const option of options) seen.current.set(option.id, option);
  return seen.current;
}

/** Whom each reply of a Send tags, and `ownTag`, the last one's own agent when it was picked too. */
export function replySendTags(
  parts: readonly SendPart[],
  tags: readonly string[],
  picked: PickedInWords,
  options: readonly TagOption[] | null,
  mode: TagMode,
  added: Parameters<typeof sendTagsByTarget>[5],
): { sendTags: ReturnType<typeof sendTagsByTarget>; ownTag: { recipient_tag?: InboxRecipientTag } } {
  const targets = parts.map(({ key, target: { message }, wordsTo }) => ({ id: key, owner: wordsTo ? wordsTo.session : message.author.kind === 'agent' ? (message.author.session ?? null) : null }));
  const inComments = new Map(parts.map((p) => [p.key, p.own.flatMap((r) => commentTags(r))]));
  const says = (label: string) => survivingMentions(picked.words, [{ id: '', kind: 'agent', label, detail: null, canOpen: true }], picked.fullNames).length > 0;
  const drafted = options ? standingReplyDraftTags(picked.words, picked.draft).filter((tag) => says(tag.label)) : [];
  const kept = drafted.find((tag) => tag.session === targets.at(-1)?.owner);
  const known = options && [...options, ...picked.seen.values()];
  const sendTags = sendTagsByTarget(targets, tags, inComments, known, mode, added);
  for (const [target, list] of sendTags) sendTags.set(target, list.map((tag) => ({ ...drafted.find(({ session }) => session === tag.session), ...tag })));
  return {
    sendTags,
    ownTag: kept ? { recipient_tag: { host: null, ...kept } } : recipientTag(targets, picked.typed, inComments, known),
  };
}
