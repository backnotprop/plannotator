/**
 * The Inbox's own pieces of the composer field (ui inbox-thread/field/ComposerFieldBase.tsx `parts`): the `@` agent
 * picker and its notes (TagPicker, tags.ts), thread mentions (replyMentions.tsx), the `[[` thread picker
 * (threadPickerPart.tsx) and the Plannotator mark on a
 * built-in skill's row. One object for the window's life: the mentions part is a hook the field calls on every render.
 * No voice code here: voice comes with its own parts (VoiceMic.tsx `fieldVoiceParts`).
 */
import { useMemo } from 'react';
import type { FieldParts } from '@plannotator/ui/components/inbox-thread/reply';
import { TAG_UPDATE_WORDS, tagPeople, tagPickedWords } from '../tags';
import { atList } from '../atList';
import { isNewAgent } from '../thread/newAgents';
import { useReplyMentions } from '../replyMentions';
import type { ThreadMentions } from '../threadMentions';
import { builtinSkillIcon } from './BuiltinSkillIcon';
import { TagNotes, TagPicker } from './TagPicker';
import { INBOX_THREAD_PICKER } from './threadPickerPart';

export type InboxFieldParts = FieldParts<ThreadMentions>;

export const INBOX_FIELD_PARTS: InboxFieldParts = {
  tags: { people: tagPeople, match: atList, pickedWords: (option) => (isNewAgent(option) ? `${option.label} ${option.detail}, when you send.` : tagPickedWords(option)), updateWords: TAG_UPDATE_WORDS, Picker: TagPicker, Notes: TagNotes },
  useThreadMentions: useReplyMentions,
  skillRowIcon: builtinSkillIcon,
  threadPicker: INBOX_THREAD_PICKER,
};

/**
 * The parts an Inbox field gets: each one a caller passes, the Inbox's own for the rest (passing one never drops the
 * others). None passed: `INBOX_FIELD_PARTS` itself. The result keeps its identity while the members do.
 */
export function useInboxFieldParts(parts: InboxFieldParts | undefined): InboxFieldParts {
  const tags = parts?.tags;
  const useThreadMentions = parts?.useThreadMentions;
  const skillRowIcon = parts?.skillRowIcon;
  const threadPicker = parts?.threadPicker;
  return useMemo(
    () =>
      !tags && !useThreadMentions && !skillRowIcon && !threadPicker
        ? INBOX_FIELD_PARTS
        : {
            tags: tags ?? INBOX_FIELD_PARTS.tags,
            useThreadMentions: useThreadMentions ?? INBOX_FIELD_PARTS.useThreadMentions,
            skillRowIcon: skillRowIcon ?? INBOX_FIELD_PARTS.skillRowIcon,
            threadPicker: threadPicker ?? INBOX_FIELD_PARTS.threadPicker,
          },
    [tags, useThreadMentions, skillRowIcon, threadPicker],
  );
}
