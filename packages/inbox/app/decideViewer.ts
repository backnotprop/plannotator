/**
 * A picture Decide or a passed-up card opens: its thread's own full screen viewer (its comments, the pen, Pick on a picture choice), with
 * the dialog tucked under it. Its entry is the only one pushed, so ×, Escape and Back all go Back to where the person
 * was, and the dialog is back on the same card, its picks and note kept (useDecideSitting.ts).
 */
import { optionSetId } from '../optionSets';

/** What a card asks for: a captured picture of the thread, on its choice when it is one (`set=` names it). */
export interface DecidePicture {
  picture: string;
  set: string | null;
  /** A comment on it to open at (the card's comments list). */
  focus?: string | null;
}

let open: string | null = null;
// The person's own Back (or the close's) leaves that entry: nothing to go Back from after it.
if (typeof window !== 'undefined') window.addEventListener('popstate', () => void (open = null));

export function decidePicture(fileId: string, set?: { messageId: string; key: string; choice: number } | string | null, focus: string | null = null): DecidePicture {
  return { picture: fileId, set: typeof set === 'object' && set ? `${optionSetId(set.messageId, set.key)}@${set.choice}` : (set ?? null), focus };
}

/** A picture of `thread` opened full screen over the place the person was (Decide, a passed-up card): its close is Back. */
export function viewerOpenedOver(thread: string): void {
  open = thread;
}

/** That viewer is closed by the person (×, Escape): Back to the entry under it. False: not that viewer. */
export function viewerClosesBack(thread: string | null | undefined): boolean {
  if (!open || open !== thread) return false;
  open = null;
  window.history.back();
  return true;
}

export function viewerGone(): void {
  open = null;
}
