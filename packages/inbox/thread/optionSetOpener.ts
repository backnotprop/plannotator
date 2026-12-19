import type { InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { inboxQuestionWaitsOnPerson } from '@plannotator/core/inbox-questions';
import { optionOf, optionSetAddress, optionSetId, optionSetOf, type OptionSet } from '../optionSets';
import type { AttachmentStep } from '../stepping';

/**
 * A picture choice's zoom in an ordinary thread: the full screen viewer over its question's choices, on the choice
 * zoomed, with its comments and pen (one picture alone is no set: the thread's files). A coordinator's chat and its
 * agents' tabs have none (`off`): their zoom opens the lightbox (choicePictures.tsx).
 */
export function optionSetOpener(off: boolean, messages: readonly InboxMessageWire[], steps: readonly AttachmentStep[], open: (image: InboxInlineImage, set: string | null) => void) {
  return off ? null : (messageId: string, key: string, image: InboxInlineImage, choice: number) => {
    const set = optionSetOf(messages, steps, optionSetId(messageId, key));
    const shown = set ? optionOf(set, image.id, choice) : null;
    open(image, set && shown ? optionSetAddress(set, shown.choice.choice) : null);
  };
}

/** Picking the choice on screen from the viewer, as its card's row picks it. Null: no set, or the question no longer waits. */
export interface OptionPick {
  picked: (index: number) => boolean;
  pick: (index: number) => void;
}

export function optionPick(
  set: OptionSet | null,
  messages: readonly InboxMessageWire[],
  answerOf: (id: string) => QuestionAnswer | null,
  save: (messageId: string, key: string, answer: QuestionAnswer | null, from: 'card') => void,
): OptionPick | null {
  const q = set && messages.find((m) => m.id === set.messageId)?.questions?.find((x) => x.key === set.questionKey);
  if (!set || !q || !inboxQuestionWaitsOnPerson(q)) return null;
  const id = `${set.messageId}/${set.questionKey}`;
  const labelAt = (index: number) => set.choices[index]?.label;
  const selected = () => answerOf(id)?.selected ?? [];
  return {
    picked: (index) => selected().includes(labelAt(index) ?? '\0'),
    pick: (index) => {
      const label = labelAt(index);
      if (label === undefined) return;
      const now = answerOf(id);
      const { skipped: _s, other: _o, ...rest } = now ?? { v: 1 as const, key: q.key, kind: q.kind as QuestionAnswer['kind'], prompt: q.prompt, selected: [] };
      if (q.kind !== 'multi') return void (rest.selected.includes(label) || save(set.messageId, q.key, { ...rest, selected: [label] }, 'card'));
      const order = q.choices.map((c) => c.label);
      const next = rest.selected.includes(label) ? rest.selected.filter((l) => l !== label) : [...rest.selected, label];
      save(set.messageId, q.key, { ...rest, selected: next.sort((a, b) => order.indexOf(a) - order.indexOf(b)) }, 'card');
    },
  };
}
