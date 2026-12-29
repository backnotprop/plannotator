/**
 * Context notes (approval "inbox-context-notes"): each note starts open under its lines, the writer's name and its
 * words; the name or the arrow (a button) folds it to one row and opens it again. A note has no reply, edit, count
 * or Post. A stale one is grey, starts folded and says the code changed, with Ask again.
 *
 * The diff draws the rows through review-editor's `contextNotes` seam: the
 * reader gets the anchors and `renderContextNote(id)`, which draws a row that
 * reads its note from this module's context, so a note that opens, moves or
 * goes stale redraws without the diff rebuilding.
 */
import { createContext, Fragment, useCallback, useContext, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { cleanInline } from '@plannotator/core/inbox-folding';
import { InlineMarkdown } from '@plannotator/ui/components/InlineMarkdown';
import type { ContextNoteAnchor } from '@plannotator/review-editor/utils/contextNoteAnchor';
import { HostMark } from '../icons';
import { noteTime, staleWords, writerWord, type ContextNote } from './model';

/** What a host does for a note's actions. Absent: that action is not offered. */
export interface ContextNoteActions {
  /** A stale answer: ask about these lines again (the Ask window, its box filled). */
  onAskAgain?: (note: ContextNote) => void;
}

interface NotesApi extends ContextNoteActions {
  byId: ReadonlyMap<string, ContextNote>;
  isOpen: (note: ContextNote) => boolean;
  setOpen: (id: string, open: boolean) => void;
}

const NotesContext = createContext<NotesApi | null>(null);

/** The host's notes and the state of each row; `renderContextNote` and `anchors` go to the reader. */
export function useContextNotes(notes: readonly ContextNote[], actions: ContextNoteActions) {
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const byId = useMemo(() => new Map(notes.map((note) => [note.id, note] as const)), [notes]);
  const isOpen = useCallback((note: ContextNote) => chosen.get(note.id) ?? !note.stale, [chosen]);
  const setOpen = useCallback((id: string, open: boolean) => setChosen((was) => (was.get(id) === open ? was : new Map(was).set(id, open))), []);
  // The anchors are kept by identity while the places are the same, so the diff republishes only what moved.
  const anchorKey = notes.map((n) => `${n.id}\u0000${n.file}\u0000${n.side}\u0000${n.lineStart}-${n.lineEnd}`).join('\n');
  const anchors = useMemo<ContextNoteAnchor[]>(
    () => notes.map((note) => ({ id: note.id, filePath: note.file, side: note.side, lineStart: note.lineStart, lineEnd: note.lineEnd })),
    [anchorKey], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const api = useMemo<NotesApi>(
    () => ({
      byId,
      isOpen,
      setOpen,
      ...(actions.onAskAgain ? { onAskAgain: (note: ContextNote) => actionsRef.current.onAskAgain?.(note) } : {}),
    }),
    [byId, isOpen, setOpen, !!actions.onAskAgain], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const renderContextNote = useCallback((id: string) => <ContextNoteRow id={id} />, []);
  /** Open a note and bring its row into view (it may still be drawing: a file that just opened, a chapter scrolled to). */
  const show = useCallback((id: string) => {
    setOpen(id, true);
    let tries = 0;
    const look = () => {
      const row = document.querySelector<HTMLElement>(`[data-context-note="${CSS.escape(id)}"]`);
      if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      else if (tries++ < 60) setTimeout(look, 100);
    };
    setTimeout(look, 60);
  }, []);
  return { api, anchors, renderContextNote, show };
}

export function ContextNotesProvider({ api, children }: { api: NotesApi; children: ReactNode }) {
  return <NotesContext.Provider value={api}>{children}</NotesContext.Provider>;
}

function Quote({ children }: { children: ReactNode }) {
  return <span className="ib-ctxn-q">“{children}”</span>;
}

/**
 * Who wrote the note and why it is there, in words: what the open note says after the writer, as its parts (each
 * drawn after a "·"). Only the approved words: a risk place with no rule of the person's, or an answer to nothing
 * the person said, says nothing more (an answer still says when it came); nothing at all is no part.
 */
function noteByParts(note: ContextNote): ReactNode[] {
  if (note.writer === 'guide') return [<>{note.agent ?? 'The agent'}, in its review</>];
  if (note.writer === 'risk') return note.rule ? [<>your rule <Quote>{note.rule}</Quote></>] : [];
  const time = noteTime(note.at);
  return [...(note.asked ? [<>you asked <Quote>{note.asked}</Quote></>] : []), ...(time ? [time] : [])];
}

/**
 * The open note's words after the writer, on the writer's line: "Claude Code · 12:34 PM". Each "·" is held to the
 * words before it (a no-break space), so a line that wraps (a long name, a phone) ends on a "·" and never starts with
 * one. Screen readers get these words once, in the open body (`NoteByForReaders`); here they are hidden from them.
 */
function NoteByInline({ note }: { note: ContextNote }) {
  if (note.writer === 'guide') return null;
  const parts = noteByParts(note);
  if (parts.length === 0) return null;
  return (
    <span className="ib-ctxn-by" dir="auto" aria-hidden="true" data-context-note-by="">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {'\u00a0· '}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/** The same words for screen readers, where they were: at the start of the open note, before its text. */
function NoteByForReaders({ note }: { note: ContextNote }) {
  const parts = noteByParts(note);
  if (parts.length === 0) return null;
  return (
    <span className="sr-only">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 ? ' · ' : '· '}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/** Risk's own mark (the owner, option A · Gauge): 12 px, in the row's muted colour (the risk bars' card has it too). */
export function RiskGauge() {
  return (
    <svg className="ib-ctxn-risk-mark" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 11.5a5.5 5.5 0 1 1 11 0" />
      <path d="M8 11.5l3-4" />
      <circle cx="8" cy="11.5" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** The agent's own icon and name start the row (the owner, 2026-12-28, on q-6ae9d642). Risk, its own family, has a gauge. */
function NoteHead({ note, open }: { note: ContextNote; open: boolean }) {
  return (
    <span className="ib-ctxn-h">
      {note.writer === 'risk' && <RiskGauge />}
      {note.face && <HostMark host={note.face.host} agent={note.face.session} tip={false} />}
      <b>{writerWord(note)}</b>
      {note.writer === 'risk' && (
        <span className="ib-risk ib-ctxn-risk" data-risk="high">
          High
        </span>
      )}
      {open && <NoteByInline note={note} />}
    </span>
  );
}

function NoteActions({ note, api }: { note: ContextNote; api: NotesApi }) {
  const stale = staleWords(note);
  if (stale) {
    return (
      <div className="ib-ctxn-stale" data-context-note-stale="">
        <span>{stale}</span>
        {note.writer === 'thread' && api.onAskAgain && (
          <button type="button" className="ib-btn ib-ctxn-act" onClick={() => api.onAskAgain?.(note)} data-context-note-ask-again="">
            Ask again
          </button>
        )}
      </div>
    );
  }
  return null;
}

/** One note's row under its lines: the writer and its first words; open, all of it. */
export function ContextNoteRow({ id }: { id: string }) {
  const api = useContext(NotesContext);
  const bodyId = useId();
  const note = api?.byId.get(id);
  if (!api || !note) return null;
  const open = api.isOpen(note);
  return (
    <div
      className="ib-ctxn ib-ctxn-line"
      data-writer={note.writer}
      data-open={open ? '' : undefined}
      data-stale={note.stale ? '' : undefined}
      data-context-note-row={id}
      // A press in a note is the note's: never the diff's line selection under it.
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onMouseUp={(event) => event.stopPropagation()}
    >
      <button type="button" className="ib-ctxn-row" aria-expanded={open} aria-controls={bodyId} onClick={() => api.setOpen(id, !open)}>
        <NoteHead note={note} open={open} />
        {!open && (
          <span className="ib-ctxn-first" dir="auto">
            {note.stale ? 'Changed since · ' : ''}
            {cleanInline(note.text)}
          </span>
        )}
        <svg className="ib-ctxn-chev" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path d="M5 6l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div className="ib-ctxn-open" id={bodyId} hidden={!open}>
        {open && (
          <>
            <NoteByForReaders note={note} />
            <div className="ib-ctxn-t" dir="auto">
              <InlineMarkdown text={note.text} />
            </div>
            <NoteActions note={note} api={api} />
          </>
        )}
      </div>
    </div>
  );
}

/** The thread's chip for a `:::note` block: where it is pinned, and the way to it. */
export function ContextNoteChip({ file, lines, onOpen }: { file: string; lines: string; onOpen?: () => void }) {
  const name = file.slice(file.lastIndexOf('/') + 1);
  // An answer's chip: no mark, as its row has none (q-9ad31b4e).
  const body = (
    <>
      <span>
        On <span className="ib-ctxn-chip-f">{name}</span> {lines}
      </span>
      {onOpen && <span className="ib-ctxn-chip-go">· Open in the review</span>}
    </>
  );
  return onOpen ? (
    <button type="button" className="ib-ctxn-chip" onClick={onOpen} title={file} data-context-note-chip="">
      {body}
    </button>
  ) : (
    <span className="ib-ctxn-chip" title={file} data-context-note-chip="">
      {body}
    </span>
  );
}
