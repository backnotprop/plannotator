/**
 * The Inbox's own pieces of the composer field (ui inbox-thread/field/ComposerFieldBase.tsx `parts`): the `@` agent
 * picker and its notes (TagPicker, tags.ts), thread mentions (replyMentions.tsx) and the Plannotator mark on a
 * built-in skill's row. One object for the window's life: the mentions part is a hook the field calls on every render.
 * No voice code here: voice comes with its own parts (VoiceMic.tsx `fieldVoiceParts`).
 */
import { useMemo } from 'react';
import type { FieldParts } from '@plannotator/ui/components/inbox-thread/reply';
import { TAG_UPDATE_WORDS, tagPeople, tagPickedWords } from '../tags';
import { useReplyMentions } from '../replyMentions';
import type { ThreadMentions } from '../threadMentions';
import { builtinSkillIcon } from './BuiltinSkillIcon';
import { TagNotes, TagPicker } from './TagPicker';

export type InboxFieldParts = FieldParts<ThreadMentions>;

export const INBOX_FIELD_PARTS: InboxFieldParts = {
  tags: { people: tagPeople, pickedWords: tagPickedWords, updateWords: TAG_UPDATE_WORDS, Picker: TagPicker, Notes: TagNotes },
  useThreadMentions: useReplyMentions,
  skillRowIcon: builtinSkillIcon,
};

/**
 * The parts an Inbox field gets: each one a caller passes, the Inbox's own for the rest (passing one never drops the
 * others). None passed: `INBOX_FIELD_PARTS` itself. The result keeps its identity while the members do.
 */
export function useInboxFieldParts(parts: InboxFieldParts | undefined): InboxFieldParts {
  const tags = parts?.tags;
  const useThreadMentions = parts?.useThreadMentions;
  const skillRowIcon = parts?.skillRowIcon;
  return useMemo(
    () =>
      !tags && !useThreadMentions && !skillRowIcon
        ? INBOX_FIELD_PARTS
        : {
            tags: tags ?? INBOX_FIELD_PARTS.tags,
            useThreadMentions: useThreadMentions ?? INBOX_FIELD_PARTS.useThreadMentions,
            skillRowIcon: skillRowIcon ?? INBOX_FIELD_PARTS.skillRowIcon,
          },
    [tags, useThreadMentions, skillRowIcon],
  );
}
