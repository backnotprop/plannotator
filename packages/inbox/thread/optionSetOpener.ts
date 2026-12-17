import type { InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import { optionOf, optionSetAddress, optionSetId, optionSetOf } from '../optionSets';
import type { AttachmentStep } from '../stepping';

/**
 * A picture choice's zoom in an ordinary thread: the file viewer over its question's choices, on the choice zoomed,
 * with its comments and pen, as in v0.29.37 (one picture alone is no set: the thread's files). A coordinator's chat
 * and its worker tabs have none (`off`): their zoom opens the lightbox (choicePictures.tsx).
 */
export function optionSetOpener(off: boolean, messages: readonly InboxMessageWire[], steps: readonly AttachmentStep[], open: (image: InboxInlineImage, set: string | null) => void) {
  return off ? null : (messageId: string, key: string, image: InboxInlineImage, choice: number) => {
    const set = optionSetOf(messages, steps, optionSetId(messageId, key));
    const shown = set ? optionOf(set, image.id, choice) : null;
    open(image, set && shown ? optionSetAddress(set, shown.choice.choice) : null);
  };
}
