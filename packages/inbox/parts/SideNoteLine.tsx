/**
 * One of Claude Code's "You should know" notes, in the conversation where it came (issue #6574; core
 * inbox-side-notes.ts): a quiet line with the headline, and Learn more opens the explanation under it with a Reply
 * that quotes the note. It is no message: no author row, no fold, nothing waits on it.
 */
import { useId, useState } from 'react';
import type { InboxSideNote } from '@plannotator/core/inbox-folding';
import { ContextMarkdown } from '../components/ContextMarkdown';
import { Tip } from '../components/Tip';
import { fullTime, whenTime } from '../format';
import { Icon } from '../icons';

export function SideNoteLine({
  note,
  isNew,
  arrival,
  sighted,
  refRepo,
  onReply,
}: {
  note: InboxSideNote;
  /** Not seen when the thread opened, or since: what the "↓ N new" pill and seen-on-sight read, as on a message. */
  isNew: boolean;
  arrival: boolean;
  sighted: boolean;
  refRepo?: { display: string; host?: string } | null;
  onReply: () => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <aside className="ib-snote" tabIndex={-1} aria-label={note.label} data-side-note={note.id} data-new={isNew ? '' : undefined} data-arrival={arrival ? '' : undefined} data-sighted={sighted ? '' : undefined}>
      <Icon name="bulb" size={17} />
      <div className="ib-snote-t">
        <p dir="auto">
          <b>{note.label}</b> · {note.line}{' '}
          {note.explanation && (
            <button type="button" className="ib-snote-act" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
              {open ? 'Show less' : 'Learn more'}
            </button>
          )}
        </p>
        {open && (
          <div id={id}>
            <ContextMarkdown className="ib-body ib-snote-body" markdown={note.explanation} refRepo={refRepo} />
            <p className="ib-snote-foot">
              <button type="button" className="ib-snote-act" onClick={onReply}>
                Reply
              </button>
              <Tip content={fullTime(note.at)}>
                <span>{whenTime(note.at)}</span>
              </Tip>
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
