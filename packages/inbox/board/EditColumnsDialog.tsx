import { Menu } from '@base-ui/react/menu';
import { useEffect, useRef, useState } from 'react';
import {
  INBOX_BOARD_COLUMN_COLOURS,
  INBOX_BOARD_COLUMN_COLOUR_LABELS,
  INBOX_BOARD_COLUMN_NAME_MAX,
  INBOX_BOARD_COLUMNS_MAX,
  INBOX_CARD_COLUMN_LABELS,
  defaultInboxBoardColumns,
  inboxBoardColumnIsLast,
  inboxBoardColumnName,
  inboxBoardColumnsAreDefault,
  type InboxBoardColumn,
  type InboxBoardColumnColour,
  type InboxBoardColumnState,
  type InboxBoardColumnsWire,
} from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import type { InboxToastModel, ToastShown } from '../components/Toast';
import { Modal } from '../components/Updates';
import { StatusMark } from './StatusMark';
import { saveBoardColumns } from './boardColumns';
import { INBOX_BOARD_COLUMN_STATES, columnEdits } from './boardColumnsModel';

/**
 * Edit columns (the Board's ⋮): the person's columns, each a row to reorder (up and down), colour, rename and point
 * at the state it counts as, and delete; New column at the end; Restore default columns. Every change saves at once
 * (the Tags dialog's way: no Save); a delete and a restore have the toast's Undo. The only column of a state can
 * neither go nor count as another: its controls say why instead of acting. Agents never see any of it.
 */
export interface ColumnsUndo {
  lead: string;
  name?: string;
  back: Pick<InboxBoardColumnsWire, 'columns' | 'placed'>;
}

export function EditColumnsDialog({
  wire,
  phone,
  onSaved,
  onClose,
  onToast,
  undoClosed,
  fallbackFocus,
}: {
  wire: InboxBoardColumnsWire | null;
  phone: boolean;
  onSaved: (wire: InboxBoardColumnsWire) => void;
  onClose: () => void;
  /** The window's toast, which shows over this dialog too; null takes away the one with that id. */
  onToast?: (toast: Omit<InboxToastModel, 'id'> | null, id?: number) => ToastShown;
  /** Its Undo, pressed once this dialog is closed. */
  undoClosed: (undo: ColumnsUndo) => Promise<void>;
  fallbackFocus: () => HTMLElement | null;
}) {
  const saved = wire?.columns ?? defaultInboxBoardColumns();
  const [columns, setColumns] = useState<readonly InboxBoardColumn[]>(saved);
  /** The columns as they are now, for an Undo pressed renders after its toast was made. */
  const now = useRef(columns);
  const draw = (next: readonly InboxBoardColumn[]) => {
    now.current = next;
    setColumns(next);
  };
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** The toasts with an Undo of this editor, while they can be pressed. */
  const offered = useRef(new Map<ColumnsUndo, ToastShown>());
  const open = useRef(true);
  const inner = useRef<HTMLDivElement>(null);
  const [focusTo, setFocusTo] = useState<string | null>(null);
  useEffect(() => {
    if (!focusTo) return;
    inner.current?.querySelector<HTMLElement>(focusTo)?.focus();
    setFocusTo(null);
  }, [focusTo, columns]);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  const offer = (undo: ColumnsUndo) => {
    const { back: _, ...words } = undo;
    offered.current.set(undo, onToast?.({ icon: 'check', ...words, onUndo: () => undoIt(undo), onGone: () => void offered.current.delete(undo) }));
  };
  // The columns' `rev` this editor last saw (opened, or its last save's answer): a save made before another window's
  // change is refused, and the editor shows the columns as they are now. Saves go one after another, each with it.
  const rev = useRef(wire?.rev ?? 0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** Colours the person picked in this editor: those stay when Counts as changes. */
  const picked = useRef(new Set<string>());
  const locked = !!wire?.newer;
  // Bumped on a stale or failed save: the saves queued behind it were made from the view it threw away, so none is sent,
  // and the Undos (made from that view too) go.
  const gen = useRef(0);
  const dropQueued = () => {
    gen.current++;
    for (const id of offered.current.values()) if (id) onToast?.(null, id);
  };
  const send = async (next: readonly InboxBoardColumn[], was: readonly InboxBoardColumn[], placed: InboxBoardColumnsWire['placed'] | undefined, g: number): Promise<boolean> => {
    if (g !== gen.current) return false;
    try {
      const answer = await saveBoardColumns(next, placed, rev.current);
      rev.current = answer.board_columns.rev;
      onSaved(answer.board_columns);
      if (!answer.stale) return true;
      dropQueued();
      draw(answer.board_columns.columns);
      setNote('The columns changed in another window, so your last change wasn’t saved. Here they are now.');
      return false;
    } catch {
      dropQueued();
      draw(was);
      setError('The columns did not change. Try again.');
      return false;
    }
  };
  const save = (next: readonly InboxBoardColumn[], placed?: InboxBoardColumnsWire['placed']): Promise<boolean> => {
    const was = now.current;
    draw(next);
    setError(null);
    setNote(null);
    const g = gen.current;
    const done = queue.current.then(() => send(next, was, placed, g));
    queue.current = done;
    return done;
  };
  const back = (): ColumnsUndo['back'] => ({ columns: [...columns], placed: wire?.placed ?? {} });
  const remove = async (column: InboxBoardColumn) => {
    if (inboxBoardColumnIsLast(columns, column.id)) return setNote(onlyOne(column));
    const before = back();
    const at = columns.findIndex((c) => c.id === column.id);
    if (!(await save(columnEdits.remove(columns, column.id)))) return;
    // Focus goes to the next row's Delete (the one before when it was the last).
    const next = columns[at + 1] ?? columns[at - 1];
    setFocusTo(next ? `[data-column-row="${next.id}"] [data-column-delete]` : '[data-column-new]');
    offer({ lead: 'Column deleted', name: column.name, back: before });
  };
  const restore = async () => {
    const before = back();
    if (!(await save(defaultInboxBoardColumns(), {}))) return;
    setFocusTo('[data-columns-done]');
    offer({ lead: 'Default columns restored', back: before });
  };
  const undoIt = async (undo: ColumnsUndo) => {
    // It puts back all columns as they were then, so what was done after it is undone too: those Undos go.
    const all = [...offered.current];
    for (const [later, id] of all.slice(all.findIndex(([one]) => one === undo) + 1)) {
      offered.current.delete(later);
      if (id) onToast?.(null, id);
    }
    if (!open.current) return undoClosed(undo);
    offered.current.delete(undo);
    if (await save(undo.back.columns, undo.back.placed)) setFocusTo('[data-column-new]');
  };
  const isDefault = inboxBoardColumnsAreDefault(columns);
  return (
    <Modal label="Edit columns" testId="board-columns" onClose={onClose} ownKeys fallbackFocus={fallbackFocus} className={`ib-bcols${phone ? ' ib-bcols-phone' : ''}`}>
      <div ref={inner} className="ib-bcols-in">
        <div className="ib-dlg-head">
          <h2>Edit columns</h2>
          <button type="button" className="ib-ncd-x" aria-label="Close" onClick={onClose}>
            <Icon name="x" size={16} />
          </button>
        </div>
        <fieldset className="ib-bcols-lock" disabled={locked}>
        {/* A phone scrolls this (the list and New column at its end); on a wider screen it lays out as if absent. */}
        <div className="ib-bcols-scroll">
        <ol className="ib-bcols-list" aria-label="Columns">
          {columns.map((column, index) => (
            <ColumnRow
              key={column.id}
              column={column}
              first={index === 0}
              last={index === columns.length - 1}
              only={inboxBoardColumnIsLast(columns, column.id)}
              locked={locked}
              onMove={(by) => {
                void save(columnEdits.move(columns, column.id, by));
                // The row moves; focus stays on the button pressed, or on its pair at an end.
                const end = (by === -1 && index === 1) || (by === 1 && index === columns.length - 2);
                setFocusTo(`[data-column-row="${column.id}"] [data-column-move="${end ? (by === -1 ? 'down' : 'up') : by === -1 ? 'up' : 'down'}"]`);
              }}
              onRename={(name) => void save(columnEdits.rename(columns, column.id, name))}
              onColour={(color) => {
                picked.current.add(column.id);
                void save(columnEdits.recolour(columns, column.id, color));
              }}
              onCountsAs={(state) => void save(columnEdits.countsAs(columns, column.id, state, !picked.current.has(column.id)))}
              onRefused={() => setNote(onlyOne(column))}
              onDelete={() => void remove(column)}
            />
          ))}
        </ol>
        <button
          type="button"
          className="ib-btn ib-sm ib-bcols-new"
          disabled={columns.length >= INBOX_BOARD_COLUMNS_MAX}
          onClick={() => {
            const next = columnEdits.add(columns);
            void save(next);
            setFocusTo(`[data-column-row="${next.at(-1)!.id}"] [data-column-name]`);
          }}
          data-column-new=""
        >
          <Icon name="plus" size={14} />
          New column
        </button>
        </div>
        </fieldset>
        {(note || error || locked) && (
          <p className={error ? 'ib-error ib-bcols-note' : 'ib-bcols-note'} role={error ? 'alert' : 'status'} data-columns-note="">
            {error ?? note ?? NEWER_LINE}
          </p>
        )}
        <div className="ib-acts-row ib-bcols-foot">
          <button type="button" className="ib-lnk" disabled={isDefault || locked} onClick={() => void restore()} data-columns-restore="">
            Restore default columns
          </button>
          <span className="ib-bsp" />
          <button type="button" className="ib-btn ib-pri" onClick={onClose} data-columns-done="">
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** A newer Plannotator wrote the columns: this Inbox shows the defaults and cannot change them. */
const NEWER_LINE = 'A newer Plannotator changed the columns. Update Plannotator to edit them.';

const onlyOne = (column: InboxBoardColumn) => `“${column.name}” is the only column that counts as ${INBOX_CARD_COLUMN_LABELS[column.counts_as]}, so it stays.`;

function ColumnRow({
  column,
  first,
  last,
  only,
  locked,
  onMove,
  onRename,
  onColour,
  onCountsAs,
  onRefused,
  onDelete,
}: {
  column: InboxBoardColumn;
  first: boolean;
  last: boolean;
  only: boolean;
  /** Read-only (a newer Plannotator's columns): the fieldset stops clicks, and the menus, which open on pointer-down, stay shut. */
  locked: boolean;
  onMove: (by: -1 | 1) => void;
  onRename: (name: string) => void;
  onColour: (color: InboxBoardColumnColour) => void;
  onCountsAs: (state: InboxBoardColumnState) => void;
  onRefused: () => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState(column.name);
  useEffect(() => setDraft(column.name), [column.name]);
  const commit = () => {
    const name = inboxBoardColumnName(draft);
    if (!name || name === column.name) return setDraft(column.name);
    onRename(name);
  };
  const portal = () => (document.querySelector('dialog[data-dialog="board-columns"]') as HTMLElement | null) ?? undefined;
  const reason = `The only column that counts as ${INBOX_CARD_COLUMN_LABELS[column.counts_as]}`;
  return (
    <li className="ib-bcols-row" data-column-row={column.id}>
      <span className="ib-bcols-order">
        <Tip content="Move up">
          <button type="button" className="ib-iconbtn" aria-label={`Move ${column.name} up`} disabled={first} onClick={() => onMove(-1)} data-column-move="up">
            <Icon name="chevU" size={14} />
          </button>
        </Tip>
        <Tip content="Move down">
          <button type="button" className="ib-iconbtn" aria-label={`Move ${column.name} down`} disabled={last} onClick={() => onMove(1)} data-column-move="down">
            <Icon name="chevD" size={14} />
          </button>
        </Tip>
      </span>
      <Menu.Root modal={false}>
        <Menu.Trigger disabled={locked} className="ib-iconbtn ib-bcols-swatch" aria-label={`Color of ${column.name}: ${INBOX_BOARD_COLUMN_COLOUR_LABELS[column.color]}`} data-column-colour={column.color}>
          <StatusMark column={column.counts_as} tone={column.color} size={15} />
        </Menu.Trigger>
        <Menu.Portal container={portal()}>
          <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4}>
            <Menu.Popup className="ib-pm" aria-label="Color" data-column-colour-menu="">
              <Menu.RadioGroup value={column.color} onValueChange={(value: InboxBoardColumnColour) => value !== column.color && onColour(value)}>
                {INBOX_BOARD_COLUMN_COLOURS.map((colour) => (
                  <Menu.RadioItem key={colour} value={colour} closeOnClick className="ib-pmi" label={INBOX_BOARD_COLUMN_COLOUR_LABELS[colour]} data-column-colour-pick={colour}>
                    <span className="ib-bcols-dot" data-tone={colour} aria-hidden="true" />
                    {INBOX_BOARD_COLUMN_COLOUR_LABELS[colour]}
                    {colour === column.color && <Icon name="check" size={15} className="ib-pmi-check" />}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <input
        type="text"
        className="ib-inid-in ib-bcols-name"
        aria-label={`Name of ${column.name}`}
        maxLength={INBOX_BOARD_COLUMN_NAME_MAX}
        value={draft}
        dir="auto"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          commit();
        }}
        data-column-name=""
      />
      {only ? (
        <Tip content={reason}>
          <button type="button" className="ib-bcols-as" aria-disabled="true" aria-label={`${column.name} counts as ${INBOX_CARD_COLUMN_LABELS[column.counts_as]}. ${reason}.`} onClick={onRefused} data-column-counts-as={column.counts_as}>
            <CountsAs state={column.counts_as} />
            {/* The arrow's room, kept: the labels line up with the rows that have one. */}
            <span className="ib-bcols-arrow" aria-hidden="true" data-column-arrow-room="" />
          </button>
        </Tip>
      ) : (
        <Menu.Root modal={false}>
          <Menu.Trigger disabled={locked} className="ib-bcols-as" aria-label={`${column.name} counts as ${INBOX_CARD_COLUMN_LABELS[column.counts_as]}`} data-column-counts-as={column.counts_as}>
            <CountsAs state={column.counts_as} />
            <Icon name="chevD" size={13} />
          </Menu.Trigger>
          <Menu.Portal container={portal()}>
            <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={4}>
              <Menu.Popup className="ib-pm" aria-label="Counts as" data-column-counts-as-menu="">
                <Menu.RadioGroup value={column.counts_as} onValueChange={(value: InboxBoardColumnState) => value !== column.counts_as && onCountsAs(value)}>
                  {INBOX_BOARD_COLUMN_STATES.map((state) => (
                    <Menu.RadioItem key={state} value={state} closeOnClick className="ib-pmi" label={INBOX_CARD_COLUMN_LABELS[state]} data-column-counts-as-pick={state}>
                      <StatusMark column={state} size={15} />
                      {INBOX_CARD_COLUMN_LABELS[state]}
                      {state === column.counts_as && <Icon name="check" size={15} className="ib-pmi-check" />}
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
      <Tip content={only ? reason : 'Delete'}>
        <button
          type="button"
          className="ib-iconbtn ib-inid-del"
          aria-label={only ? `Delete ${column.name}. ${reason}.` : `Delete ${column.name}`}
          aria-disabled={only ? 'true' : undefined}
          // The second click of a double click would land on the row that moved up under the pointer.
          onClick={(event) => (only ? onRefused() : event.detail <= 1 && onDelete())}
          data-column-delete=""
        >
          <Icon name="trash" size={15} />
        </button>
      </Tip>
    </li>
  );
}

function CountsAs({ state }: { state: InboxBoardColumnState }) {
  return (
    <>
      <span className="ib-bcols-asl">Counts as</span>
      <StatusMark column={state} size={14} />
      <span className="ib-bcols-ass">{INBOX_CARD_COLUMN_LABELS[state]}</span>
    </>
  );
}
