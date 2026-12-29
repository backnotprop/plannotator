/**
 * Draft threads (Settings → Capabilities → "New threads as drafts"; docs/agent-guides/inbox-compose.md): a New message
 * written beside the list, in the thread's pane, before there is a thread. The pane stands under the draft's own id
 * (`#thread=drf_…`), as a scheduled New message's does under `ltr_…`: it reads no thread.
 *
 * The form is New message's one form (ComposeDialog.tsx), drawn by the window where it draws the dialog, so both get the
 * same props. A pane only offers it a place on the page (a seat: DraftThreadSlot.tsx), and ComposeShell.tsx puts it
 * there. This file holds the seats and which messages go beside the list; app/useDraftThreads.ts opens and closes them.
 */
import { useSyncExternalStore } from 'react';
import { isInboxLaterId } from '@plannotator/core/inbox-later';
import type { DraftView } from '../api';
import { ASSISTANT_DRAFT_TO } from '../assistant/assistantStore';
import type { ComposeDialogProps, ComposeRequest } from './dialogProps';
import type { HeldWhy } from './heldForms';

/** An unsent new thread's id (`drf_…`): its pane stands under it until the Send. */
export const isDraftThreadId = (id: string | null | undefined): id is string => !!id && /^drf_[0-9A-Z]{26}$/.test(id);

/** What the thread pane shows under this id is no thread yet (an unsent draft, a scheduled New message): nothing to read. */
export const opensNoThread = (id: string | null | undefined): boolean => isDraftThreadId(id) || isInboxLaterId(id);

/** New message as it is written beside the list: where it is drawn, and what the pane does as the form ends. */
export interface ComposeBeside {
  draftId: string;
  /** The form's own element, moved into the pane that shows the draft: the header and the box are drawn into it. */
  seat: HTMLElement;
  /** The project the person was looking at when they started it. */
  current: ComposeDialogProps['current'];
  /** Each save of the draft that landed (null: it was deleted again, emptied). */
  onDraft: (draft: DraftView | null) => void;
  /** Another thread took the pane: the form is off the page, still mounted, until `onLeft`. */
  away: boolean;
  /** The Inbox does not hold this draft any more: it was sent or deleted in another window. */
  removed: boolean;
  /** Away, and nothing of the form can be lost any more (heldForms.ts): it goes. */
  onLeft: () => void;
  /** Away, and the form stays: its row and why, `say`: told in a toast too. No row: it is open again. */
  onHeld: (row: DraftView | null, why: HeldWhy | null, say: boolean) => void;
  /** The form ended itself: it was sent, or its words were kept or deleted on purpose. */
  done: () => boolean;
  /** The form ends and its pane closes; nothing to close when it shows something else by now. */
  close: () => void;
  /** Sent: the pane shows the thread it became, in its place. False when the person is elsewhere by now. */
  became: (threadId: string) => boolean;
}

/**
 * An ordinary New message goes beside the list. One that is for something else keeps the dialog: New review, New
 * coordinator, the Inbox assistant's, a pull request's or a Board card's hand-off, and one another screen waits for.
 */
export function goesBeside(request: ComposeRequest): boolean {
  const { draft } = request;
  if (request.review || request.coordinator || request.pulls || request.onSent) return false;
  return !draft || !(draft.coordinator || draft.pulls || draft.card || draft.to?.session === ASSISTANT_DRAFT_TO.session);
}

let seats: ReadonlyMap<string, HTMLElement> = new Map();
const listeners = new Set<() => void>();
const change = (next: Map<string, HTMLElement>) => {
  seats = next;
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => seats;

/** A pane shows this draft: its section is the form's place until the pane shows something else. */
export function takeSeat(draftId: string, seat: HTMLElement): () => void {
  change(new Map(seats).set(draftId, seat));
  return () => {
    if (seats.get(draftId) !== seat) return;
    const next = new Map(seats);
    next.delete(draftId);
    change(next);
  };
}

/** The panes that show a draft now, by draft. */
export const useSeats = (): ReadonlyMap<string, HTMLElement> => useSyncExternalStore(subscribe, read, read);
