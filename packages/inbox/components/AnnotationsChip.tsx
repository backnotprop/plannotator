import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { annotationOf, pictureMarks, recordQuote, recordTag } from '../attachments';
import { plural } from '../format';
import { saveAgain, saveAsNew, waitingWords, type ShownComment } from '../unsavedComments';
import { Icon } from '../icons';
import { isEditableTarget } from '../shortcuts/guards';
import { useConfigValue } from '@plannotator/ui/config';
import { isCommentSubmitKey, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';

/** The list is open, at this comment (null: from the top). The thread holds it: a highlight opens the list too. */
export interface CommentsListAt {
  at: string | null;
  /** Counts the presses on a highlight: one more on the same highlight brings its comment back into view. */
  press?: number;
  /** Opened from the full-screen card, which draws it. Not "in full screen": a Markdown file there has no card. */
  card?: boolean;
}

/** A comment being edited in the list. Held with the list, not in it: however the list closes, the words come back with it. */
export interface CommentEdit {
  id: string;
  text: string;
}

export interface AnnotationsListProps {
  records: readonly ShownComment[];
  /** All of the thread's waiting comments, where `records` are some of them (attachments.ts `pictureMarks`). */
  all?: readonly InboxAnnotationRecord[];
  attachments: readonly InboxAttachmentState[];
  onEdit: (record: InboxAnnotationRecord, text: string) => Promise<void>;
  onRemove: (record: InboxAnnotationRecord) => Promise<void>;
  /** The file name: open the file at that annotation (or, for a comment on a message's text, show that passage). */
  onOpen: (record: InboxAnnotationRecord) => void;
  /** A comment on a message's text: the row's name ("Claude Code's message, 2:58 PM"). */
  messageName?: (record: InboxAnnotationRecord) => string;
  /** Comments whose words were not found where they were made: tagged "Unanchored". */
  unanchored?: ReadonlySet<string>;
  editing: CommentEdit | null;
  onEditing: (next: CommentEdit | null) => void;
}

/** What opens the list, and marks a press on it as not a click outside: a press there toggles the list itself. */
const OPENS_THE_LIST = '[data-comments-link], .ib-body [data-bind-id], .ib-body [data-highlight-id]';

/** The person types in a field outside the reply: a Send that stops may open the list meanwhile, and their focus stays. */
const typesElsewhere = () => {
  const field = document.activeElement;
  return isEditableTarget(field) && !field!.closest('[data-comments-list], .ib-pfoot:not([data-next-reply]), [data-fcomp]');
};

const focusNoScroll = (element: HTMLElement | null | undefined) => element?.focus({ preventScroll: true });

/**
 * The list of the comments going with the next Send, each with its file, quote
 * and comment; a comment edits in place, Remove deletes it, the file name opens
 * the file at that place. Mounted only while open. Four ways in: the reply
 * box's chip, the closed foot's "N comments" and a highlight in a message
 * (Thread.tsx), and the full-screen card's chip (FullScreenComposer.tsx). A
 * phone draws it as a sheet.
 *
 * Escape or a click outside closes it (`onClose`: `back` is whether focus goes
 * back to what opened it). Inside an attached HTML page neither reaches this
 * window: a click there shows as focus leaving for the frame, and its Escape
 * climbs the pane's ladder (escapeLadder.ts, rung `popover`).
 */
export function AnnotationsList({
  records,
  all = records,
  attachments,
  onEdit,
  onRemove,
  onOpen,
  messageName,
  unanchored,
  editing: held,
  onEditing,
  at,
  press,
  onClose,
  fit = false,
}: AnnotationsListProps & {
  at: string | null;
  press?: number;
  onClose: (back: boolean) => void;
  /** Keep it in the window by moving it from where it opened (the reply box's chip); elsewhere the CSS places it. */
  fit?: boolean;
}) {
  // A comment that has gone (a Send took it, another window removed it) is not being edited.
  const editing = held && records.some((record) => record.id === held.id) ? held : null;
  const [busy, setBusy] = useState(false);
  const enterSavesComment = useConfigValue('enterSavesComment');
  const popRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // A dialog takes focus as it opens, without scrolling anything behind it (back at an edit, the edit has it already).
  const opening = useRef(true);
  const leaveFocus = opening.current && at !== null && typesElsewhere();
  // Where focus last was. Not `document.activeElement`: when what held it goes, in the list or out, it falls to the body.
  const focusHere = useRef(true);
  useEffect(() => {
    opening.current = false;
    if (leaveFocus) focusHere.current = false;
    else if (!popRef.current?.contains(document.activeElement)) focusNoScroll(popRef.current);
  }, []);
  // A button that held it went (Try again, Remove, an edit's Cancel): the list keeps it, so Tab, Escape and Mod+Enter carry on from here.
  useEffect(() => {
    if (focusHere.current && (!document.activeElement || document.activeElement === document.body)) focusNoScroll(popRef.current);
  });

  // Opened from a highlight, or back at an edit: that comment, in the list's own scroll (scrollIntoView would move
  // what is behind it too). Under the header, which stays.
  const showRow = at ?? editing?.id ?? null;
  useLayoutEffect(() => {
    const pop = popRef.current;
    const row = showRow ? pop?.querySelector<HTMLElement>(`[data-annotation-row="${CSS.escape(showRow)}"]`) : null;
    // One taller than the list shows its top: its name, why it is not saved, and its buttons.
    const header = pop?.querySelector<HTMLElement>('.ib-aph')?.offsetHeight ?? 0;
    if (pop && row) pop.scrollTop = row.offsetTop - Math.max(header, (pop.clientHeight - row.offsetHeight) / 2);
  }, [at, press]);

  // Read at the key press, not from the render that bound the listener: an Escape that lands right after a
  // Save (before the effect re-binds) must close the list, not "close" an edit that already ended.
  const editingRef = useRef(editing);
  editingRef.current = editing;
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element;
      if (popRef.current?.contains(target) || target.closest?.(OPENS_THE_LIST)) return;
      closeRef.current(false);
    };
    const onBlur = () => {
      if (document.activeElement instanceof HTMLIFrameElement) closeRef.current(false);
    };
    const onFocus = (event: FocusEvent) => {
      focusHere.current = !!popRef.current?.contains(event.target as Node);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeCompositionKey(event)) return;
      event.stopPropagation();
      if (editingRef.current) {
        editingRef.current = null;
        onEditing(null);
      } else closeRef.current(!typesElsewhere());
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focusin', onFocus);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focusin', onFocus);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onEditing]);

  // The last comment went. Focus goes back only if the list had it: a Send that took them has its own place for focus.
  useEffect(() => {
    if (records.length === 0) closeRef.current(focusHere.current);
  }, [records.length]);

  // From the chip, the list opens at the chip; where that would run past the window's right edge it lines up with
  // the reply box's right edge instead (and never past the window's left edge).
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (!fit) return;
    const place = () => {
      const pop = popRef.current;
      const chip = pop?.parentElement;
      if (!pop || !chip || getComputedStyle(pop).position !== 'absolute') {
        setShift(0);
        return;
      }
      const margin = 8;
      const chipLeft = chip.getBoundingClientRect().left;
      const width = pop.getBoundingClientRect().width;
      // The thread's own pane bounds the list: with a file open beside it, the file pane covers everything past it.
      const paneRight = chip.closest('.ib-pane')?.getBoundingClientRect().right ?? Number.POSITIVE_INFINITY;
      const viewRight = Math.min(document.documentElement.clientWidth, paneRight) - margin;
      let left = chipLeft;
      if (left + width > viewRight) {
        const boxRight = chip.closest('.ib-rbox')?.getBoundingClientRect().right ?? viewRight;
        left = Math.min(boxRight, viewRight) - width;
      }
      setShift(Math.round(Math.max(margin, left) - chipLeft));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [fit]);

  const name = (record: InboxAnnotationRecord) =>
    record.message
      ? (messageName?.(record) ?? 'Message')
      : record.live
        ? `${record.live.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}${record.live.page_url ?? ''} (live)`
        : record.guide
          ? record.guide.scope === 'general'
            ? record.guide.title
            : record.path
        : (attachments.find((a) => a.id === record.attachment_id) ?? attachments.find((a) => a.path === record.path))?.name ?? record.path;

  const marks = useMemo(() => pictureMarks(all), [all]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = () => {
    const record = records.find((one) => one.id === editing?.id);
    if (!editing || !record) return;
    void run(async () => {
      await onEdit(record, editing.text);
      onEditing(null);
    });
  };

  return (
    <div
      ref={popRef}
      className="ib-annpop"
      // With an edit open, the key that saves it does so from its buttons too: it never sends the words from before.
      onKeyDown={(event) => {
        if (!editing || event.defaultPrevented || !isCommentSubmitKey(event, false)) return;
        event.preventDefault();
        if (!busy) saveEdit();
      }}
      role="dialog"
      tabIndex={-1}
      aria-label={plural(records.length, 'comment')}
      data-comments-list=""
      style={shift ? ({ '--ib-annpop-shift': `${shift}px` } as CSSProperties) : undefined}
    >
      <div className="ib-aph">
        <b>{plural(records.length, 'comment')}</b>
        <span className="ib-sp" />
        <button type="button" className="ib-iconbtn" onClick={() => closeRef.current(true)} aria-label="Close the list">
          <Icon name="x" />
        </button>
      </div>
      {records.map((record) => {
        const annotation = annotationOf(record);
        const tag = recordTag(record);
        const mark = marks.get(record.id);
        const words = recordQuote(record);
        // A comment on a whole picture quotes the picture's name, which the row already says.
        const quote = words === name(record) ? '' : words;
        const isEditing = editing?.id === record.id;
        return (
          <div className={`ib-arow${isEditing ? ' ib-ed' : ''}${at === record.id ? ' ib-at' : ''}`} key={record.id} data-annotation-row={record.id} aria-current={at === record.id || undefined}>
            <div className="ib-a1">
              <button
                type="button"
                className="ib-af"
                onClick={() => {
                  closeRef.current(false);
                  onOpen(record);
                }}
              >
                {name(record)}
                {record.guide ? ' (guided review)' : record.version !== 'current' ? ' (sent)' : ''}
              </button>
              {tag && <span className="ib-mini">{tag}</span>}
              {unanchored?.has(record.id) && (
                <span className="ib-mini" data-unanchored="">
                  Unanchored
                </span>
              )}
              {record.unsaved === 'failed' && <span className="ib-mini" data-comment-not-saved="">{record.closed ? 'Already sent' : 'Not saved'}</span>}
              {record.unsaved === 'held' && <span className="ib-mini">{waitingWords(record)}</span>}
              {!isEditing && (
                <>
                  <span className="ib-sp" />
                  {record.unsaved === 'failed' && !record.closed && (
                    <button type="button" className="ib-aa" data-comment-try-again="" onClick={() => saveAgain(record.id)}>
                      Try again
                    </button>
                  )}
                  {record.unsaved === 'failed' && record.closed && (
                    <button type="button" className="ib-aa" data-comment-save-as-new="" onClick={() => saveAsNew(record.id)}>
                      Save as new
                    </button>
                  )}
                  <button type="button" className="ib-aa" onClick={() => onEditing({ id: record.id, text: annotation.text ?? '' })}>
                    Edit
                  </button>
                  <button type="button" className="ib-aa" disabled={busy} onClick={() => void run(() => onRemove(record))}>
                    Remove
                  </button>
                </>
              )}
            </div>
            {record.unsaved === 'failed' && record.why && <p className="ib-awhy">{record.why}</p>}
            {mark ? <p className="ib-aq" data-picture-mark="">{mark}</p> : quote && <p className="ib-aq">"{quote}"</p>}
            {isEditing ? (
              <>
                <textarea
                  className="ib-aed"
                  aria-label="Edit the comment"
                  value={editing.text}
                  autoFocus={!leaveFocus}
                  rows={2}
                  onChange={(event) => onEditing({ id: record.id, text: event.target.value })}
                  onKeyDown={(event) => {
                    if (isCommentSubmitKey(event, enterSavesComment)) {
                      event.preventDefault();
                      saveEdit();
                    }
                  }}
                />
                <div className="ib-abt">
                  <button type="button" className="ib-del-l" disabled={busy} onClick={() => void run(() => onRemove(record))}>
                    Remove
                  </button>
                  <span className="ib-sp" />
                  <button type="button" className="ib-btn ib-sm ib-ghost" onClick={() => onEditing(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="ib-btn ib-sm ib-pri"
                    disabled={busy}
                    onClick={saveEdit}
                  >
                    Save
                  </button>
                </div>
              </>
            ) : (
              annotation.text && <p className="ib-ac">{annotation.text}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * "N comments" inside the reply box (record 2.6 to 2.8): a click opens the list.
 * With none there is no chip. `list` and `onList`, `editing` and
 * `onEditing`: a host that opens the list from elsewhere too holds them; without
 * them the chip does.
 */
export function AnnotationsChip({
  list: held = null,
  onList: hold,
  editing: heldEdit = null,
  onEditing: holdEdit,
  ...props
}: Omit<AnnotationsListProps, 'editing' | 'onEditing'> &
  Partial<Pick<AnnotationsListProps, 'editing' | 'onEditing'>> & { list?: CommentsListAt | null; onList?: (next: CommentsListAt | null) => void }) {
  const [own, setOwn] = useState<CommentsListAt | null>(null);
  const [ownEdit, setOwnEdit] = useState<CommentEdit | null>(null);
  const list = hold ? held : own;
  const onList = hold ?? setOwn;
  const chipRef = useRef<HTMLButtonElement>(null);
  const count = props.records.length;
  // No comments, no chip (the owner, 2026-11-02: "not sure if worth it to even show 0 comments, it takes up
  // space"). The list open as the last comment goes stays until it has closed itself, focus back in the box.
  if (count === 0 && !list) return null;
  return (
    <div className="ib-annchip">
      <button
        ref={chipRef}
        type="button"
        className={`ib-rchip ib-ann${list ? ' ib-on' : ''}${count === 0 ? ' ib-none' : ''}`}
        data-annotations-chip=""
        data-comments-link=""
        aria-expanded={list !== null}
        aria-haspopup="dialog"
        disabled={count === 0}
        onClick={() => onList(list ? null : { at: null })}
      >
        <Icon name="comment" size={13} />
        {count > 0 ? plural(count, 'comment') : 'No comments'}
      </button>
      {list && (
        <AnnotationsList
          {...props}
          editing={holdEdit ? heldEdit : ownEdit}
          onEditing={holdEdit ?? setOwnEdit}
          at={list.at}
          press={list.press}
          fit
          onClose={(back) => {
            onList(null);
            if (!back) return;
            // With no comment left the chip is disabled and cannot take focus.
            const chip = chipRef.current;
            focusNoScroll(chip?.disabled ? chip.closest('.ib-rbox')?.querySelector('textarea') : chip);
          }}
        />
      )}
    </div>
  );
}
