/**
 * "Not sent yet: Check why the nightly export runs twice · Show both drafts": where an empty message starts, the
 * latest one that was written and never sent. New message keeps its words as a draft when it closes, and a person who
 * did not know that wrote the same message twice.
 *
 * Message drafts only (a reply's draft waits in its own thread), newest first as the Drafts page lists them, from the
 * list the window already holds. The host decides when it shows and where it stands: New message draws it over the foot
 * of its empty field, so it comes and goes without moving anything (unsentDraftLine.css).
 */
import type { DraftView } from '../api';
import { draftIsLeaving } from '../data/queries/drafts';
import { draftTitle } from './model';

/** Every word of the line, in one place: the owner approves them together. */
export const UNSENT_DRAFT_WORDS = {
  lead: 'Not sent yet:',
  open: (title: string) => `Open draft: ${title}`,
  all: (count: number) => (count === 2 ? 'Show both drafts' : `Show all ${count} drafts`),
};

export interface UnsentDrafts {
  /** The window's message drafts, newest first; null: not read yet, so nothing is offered. */
  drafts: readonly DraftView[] | null;
  /** The title was pressed: that draft opens in place of the empty message. */
  onOpen: (draft: DraftView) => void;
  /** The second link: the Drafts page. */
  onShowAll: () => void;
}

export function UnsentDraftLine({ drafts, except, onOpen, onShowAll }: UnsentDrafts & { /** The empty message's own draft id: never offered to itself. */ except?: string }) {
  const unsent = (drafts ?? []).filter((draft) => draft.id !== except && !draftIsLeaving(draft.id));
  // One that says nothing of what it is about is no message to remember.
  const latest = unsent.find((draft) => !draftTitle(draft).untitled);
  if (!latest) return null;
  const { title } = draftTitle(latest);
  return (
    // A press never takes the caret out of the message (a phone's keyboard stays up).
    <p className="ib-udl" data-unsent-draft={latest.id} onMouseDown={(event) => event.preventDefault()}>
      <span className="ib-udl-lead">{UNSENT_DRAFT_WORDS.lead}</span>
      <button type="button" className="ib-udl-open" aria-label={UNSENT_DRAFT_WORDS.open(title)} onClick={() => onOpen(latest)} data-unsent-draft-open="">
        <span dir="auto">{title}</span>
      </button>
      {unsent.length > 1 && (
        <>
          <span aria-hidden="true">·</span>
          <button type="button" className="ib-udl-all" onClick={onShowAll} data-unsent-draft-all="">
            {UNSENT_DRAFT_WORDS.all(unsent.length)}
          </button>
        </>
      )}
    </p>
  );
}
