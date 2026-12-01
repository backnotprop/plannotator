import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { INBOX_LANE_KINDS, INBOX_LANE_KIND_LABELS, INBOX_TAG_SWATCHES, type InboxLane, type InboxLaneKind } from '@plannotator/core/inbox-types';
import { resetBoardLanes, setBoardLanes, type BoardLaneEdit } from '../data/boardLanesApi';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { Modal } from '../components/Updates';
import { boardRefusal, cleanLaneName, INBOX_LANE_NAME_MAX, INBOX_LANES_MAX, laneNameTaken, moveLane } from './boardColumns';
import type { BoardColumns } from './model';

/** One column in the dialog's draft: an existing one (`id`) or one made here (no id yet). */
interface Row {
  key: string;
  id?: string;
  name: string;
  color: string | null;
  kind: InboxLaneKind;
  /** Deleted in this draft: its cards (`count`) go to the column `to` (a row key). */
  removed: boolean;
  to: string;
}

const DRAG_TYPE = 'application/x-plannotator-lane';
let nextKey = 0;

/**
 * Edit columns: the Board's whole column list in one place (the header's Edit columns button, and what a phone uses
 * for everything the lane menus do on a desktop): rename, colour, reorder by drag or by its Up and Down buttons,
 * which built-in column's rules a column follows, where New cards start, Delete (a column with cards says where they
 * go) and Restore default columns. One Save sends the whole list, so it lands or does not, and a list that changed
 * somewhere else since it was opened is refused, never overwritten.
 */
export function EditColumnsDialog({
  board,
  counts,
  phone,
  onClose,
  onSaved,
}: {
  board: BoardColumns;
  /** Cards in each column (Cancelled left out), by lane id. */
  counts: ReadonlyMap<string, number>;
  phone: boolean;
  onClose: () => void;
  /** The Board's columns were saved (or found changed): read the cards and the columns again. */
  onSaved: () => void;
}) {
  // The list this draft was made from: a save made after the columns changed elsewhere is refused, never laid over the newer list.
  const openedRev = useRef(board.rev);
  const [rows, setRows] = useState<Row[]>(() => board.lanes.map((lane) => ({ key: `r${nextKey++}`, id: lane.id, name: lane.name, color: lane.color, kind: lane.kind, removed: false, to: '' })));
  const [start, setStart] = useState<string>(() => rows[0] && board.lanes.find((l) => l.id === board.default_lane) ? (rows.find((r) => r.id === board.default_lane)?.key ?? '') : '');
  const [adding, setAdding] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const live = rows.filter((row) => !row.removed);
  const patch = (key: string, change: Partial<Row>) => setRows((now) => now.map((row) => (row.key === key ? { ...row, ...change } : row)));
  const defaultKey = live.some((r) => r.key === start && r.kind !== 'done') ? start : (live.find((r) => r.kind !== 'done')?.key ?? '');
  const move = (key: string, delta: number) => {
    setRows((now) => {
      const from = now.findIndex((r) => r.key === key);
      return moveLane(now, from, from + delta);
    });
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-lane-row="${key}"] [data-lane-${delta < 0 ? 'up' : 'down'}]`)?.focus());
  };
  const names = useMemo(() => live.map((r) => ({ id: r.key, name: r.name })), [live]);
  const problem = (() => {
    for (const row of live) {
      if (!cleanLaneName(row.name)) return 'Every column needs a name.';
      if (laneNameTaken(names, cleanLaneName(row.name)!, row.key)) return `There is already a column named ${cleanLaneName(row.name)}.`;
    }
    if (live.length === 0) return 'Keep at least one column.';
    if (!live.some((r) => r.kind === 'done')) return 'Keep a Done column, so finished cards have a place.';
    return null;
  })();
  const add = () => {
    const name = cleanLaneName(adding);
    if (!name) return;
    if (laneNameTaken(names, name, null)) return setError(`There is already a column named ${name}.`);
    if (live.length >= INBOX_LANES_MAX) return setError(`A Board has at most ${INBOX_LANES_MAX} columns.`);
    setError(null);
    const at = rows.findIndex((r) => !r.removed && r.kind === 'done');
    const row: Row = { key: `r${nextKey++}`, name, color: null, kind: 'in_progress', removed: false, to: '' };
    setRows((now) => [...now.slice(0, at < 0 ? now.length : at), row, ...now.slice(at < 0 ? now.length : at)]);
    setAdding('');
  };
  const remove = (row: Row) => {
    const others = live.filter((r) => r.key !== row.key);
    patch(row.key, { removed: true, to: (others.find((r) => r.kind === row.kind) ?? others[0])?.key ?? '' });
  };
  const save = async () => {
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const lanes: BoardLaneEdit[] = live.map((row) => ({ ...(row.id ? { id: row.id } : {}), name: cleanLaneName(row.name)!, color: row.color, kind: row.kind }));
      // A removed column's cards go to the column they chose (its id, or its name for a column made in this edit).
      const target = (key: string) => live.find((r) => r.key === key);
      const move_to: Record<string, string> = {};
      for (const row of rows) {
        if (!row.removed || !row.id || (counts.get(row.id) ?? 0) === 0) continue;
        const to = target(row.to);
        if (!to) return setError(`Choose where the cards of ${row.name} go.`);
        move_to[row.id] = to.id ?? cleanLaneName(to.name)!;
      }
      const chosen = target(defaultKey);
      await setBoardLanes({ lanes, default_lane: chosen?.id ?? cleanLaneName(chosen?.name ?? '') ?? undefined, if_rev: openedRev.current, move_to });
      onSaved();
      onClose();
    } catch (cause) {
      const refusal = boardRefusal(cause);
      setError(refusal.line);
      if (refusal.stale) onSaved();
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    setBusy(true);
    setError(null);
    try {
      await resetBoardLanes(openedRev.current);
      onSaved();
      onClose();
    } catch (cause) {
      setError(boardRefusal(cause).line);
      setConfirmReset(false);
    } finally {
      setBusy(false);
    }
  };
  const dragOver = (event: DragEvent, key: string) => {
    if (!dragKey || dragKey === key) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  };
  const drop = (event: DragEvent, key: string) => {
    event.preventDefault();
    if (!dragKey || dragKey === key) return;
    setRows((now) => moveLane(now, now.findIndex((r) => r.key === dragKey), now.findIndex((r) => r.key === key)));
    setDragKey(null);
  };
  const list = useRef<HTMLUListElement>(null);
  // The list fades at its bottom edge while more is below it (a long list on a short screen).
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const read = () => setMore(el.scrollHeight - el.clientHeight - el.scrollTop > 4);
    read();
    el.addEventListener('scroll', read, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', read);
      observer?.disconnect();
    };
  }, [rows.length]);
  return (
    <Modal label="Edit columns" testId="edit-columns" onClose={onClose} ownKeys initialFocus="[data-lane-name]" className={`ib-inid ib-lanes-dlg${phone ? ' ib-inid-phone' : ''}`}>
      <div className="ib-dlg-in">
        <div className="ib-dlg-head">
          <h2>Edit columns</h2>
          <button type="button" className="ib-ncd-x" aria-label="Close" onClick={onClose}>
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="ib-lanes-head" aria-hidden="true">
          <span>Name</span>
          <span>Color</span>
          <span>Counts as</span>
          <span>Start</span>
          <span>Move</span>
        </div>
        <ul className="ib-lanes-list" aria-label="Columns" ref={list} data-scrolls={more ? '' : undefined}>
          {rows.map((row, at) => {
            const cards = row.id ? (counts.get(row.id) ?? 0) : 0;
            const others = live.filter((r) => r.key !== row.key);
            return (
              <li
                key={row.key}
                className="ib-lanes-row"
                data-lane-row={row.key}
                data-lane-id={row.id}
                data-removed={row.removed ? '' : undefined}
                data-dragging={dragKey === row.key ? '' : undefined}
                onDragOver={(event) => dragOver(event, row.key)}
                onDrop={(event) => drop(event, row.key)}
              >
                {row.removed ? (
                  <div className="ib-lanes-gone">
                    <span className="ib-lanes-gonel">
                      <s dir="auto">{row.name}</s> will be deleted
                    </span>
                    {cards > 0 && (
                      <label className="ib-lanes-to">
                        {cards === 1 ? 'Its card goes to' : `Its ${cards} cards go to`}
                        <select className="ib-lane-select" value={row.to} onChange={(event) => patch(row.key, { to: event.target.value })} data-lane-move-to="" aria-label={`Where the cards of ${row.name} go`}>
                          {others.map((r) => (
                            <option key={r.key} value={r.key}>
                              {cleanLaneName(r.name) ?? '…'}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <button type="button" className="ib-lnk" onClick={() => patch(row.key, { removed: false })} data-lane-undo-delete="">
                      Keep it
                    </button>
                  </div>
                ) : (
                  <>
                    <span
                      className="ib-lanes-grip"
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.setData(DRAG_TYPE, row.key);
                        event.dataTransfer.effectAllowed = 'move';
                        setDragKey(row.key);
                      }}
                      onDragEnd={() => setDragKey(null)}
                      aria-hidden="true"
                      data-lane-grip=""
                    >
                      <Icon name="dots" size={14} />
                    </span>
                    <input
                      type="text"
                      className="ib-inid-in ib-lanes-name"
                      aria-label={`Name of column ${at + 1}`}
                      maxLength={INBOX_LANE_NAME_MAX}
                      value={row.name}
                      dir="auto"
                      onChange={(event) => patch(row.key, { name: event.target.value })}
                      data-lane-name=""
                    />
                    <ColorPick value={row.color} label={row.name} onPick={(color) => patch(row.key, { color })} />
                    <select className="ib-lane-select ib-lanes-kind" aria-label={`${row.name} counts as`} value={row.kind} onChange={(event) => patch(row.key, { kind: event.target.value as InboxLaneKind })} data-lane-kind="">
                      {INBOX_LANE_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {INBOX_LANE_KIND_LABELS[kind]}
                        </option>
                      ))}
                    </select>
                    <Tip content="New cards start here">
                      <label className="ib-lanes-start">
                        <input type="radio" name="ib-lanes-start" checked={defaultKey === row.key} disabled={row.kind === 'done'} onChange={() => setStart(row.key)} aria-label={`New cards start in ${row.name}`} data-lane-start="" />
                      </label>
                    </Tip>
                    <span className="ib-lanes-move" role="group" aria-label={`Move ${row.name}`}>
                      <Tip content="Move up">
                        <button type="button" className="ib-iconbtn" aria-label={`Move ${row.name} up`} disabled={at === 0} onClick={() => move(row.key, -1)} data-lane-up="">
                          <Icon name="chevU" size={15} />
                        </button>
                      </Tip>
                      <Tip content="Move down">
                        <button type="button" className="ib-iconbtn" aria-label={`Move ${row.name} down`} disabled={at === rows.length - 1} onClick={() => move(row.key, 1)} data-lane-down="">
                          <Icon name="chevD" size={15} />
                        </button>
                      </Tip>
                    </span>
                    <Tip content="Delete">
                      <button type="button" className="ib-iconbtn" aria-label={`Delete ${row.name}`} disabled={live.length <= 1 || (row.kind === 'done' && live.filter((r) => r.kind === 'done').length <= 1)} onClick={() => remove(row)} data-lane-delete="">
                        <Icon name="trash" size={15} />
                      </button>
                    </Tip>
                    <span className="ib-lanes-n" aria-label={cards > 0 ? `${cards} cards` : undefined}>
                      {cards > 0 ? cards : ''}
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <form
          className="ib-inid-add"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <span className="ib-bflt-ico" aria-hidden="true">
            <Icon name="plus" size={14} />
          </span>
          <input type="text" className="ib-inid-in" placeholder="New column" aria-label="New column" maxLength={INBOX_LANE_NAME_MAX} value={adding} dir="auto" onChange={(event) => setAdding(event.target.value)} data-lanes-new-name="" />
          <button type="submit" className="ib-btn ib-sm" disabled={!adding.trim()} data-lanes-add="">
            Add
          </button>
        </form>
        {error && (
          <p className="ib-error ib-inid-err" role="alert" data-lane-error="">
            {error}
          </p>
        )}
        {confirmReset ? (
          <div className="ib-lanes-reset" role="group" aria-label="Restore the default columns">
            <p>Restore Backlog, Todo, In progress, In review and Done? Every card moves to the default column of its kind; none is lost.</p>
            <div className="ib-acts-row">
              <button type="button" className="ib-btn ib-sm" onClick={() => setConfirmReset(false)}>
                Cancel
              </button>
              <button type="button" className="ib-btn ib-sm ib-pri" disabled={busy} onClick={() => void reset()} data-lanes-reset-confirm="">
                Restore defaults
              </button>
            </div>
          </div>
        ) : (
          <div className="ib-acts-row ib-lanes-foot">
            <button type="button" className="ib-lnk" onClick={() => setConfirmReset(true)} data-lanes-reset="">
              Restore default columns
            </button>
            <span className="ib-grow" />
            <button type="button" className="ib-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="ib-btn ib-pri" disabled={busy || problem !== null} onClick={() => void save()} data-lanes-save="">
              Save
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** The swatches as one row of radio buttons (the same twelve as a tag's colour, and none). */
function ColorPick({ value, label, onPick }: { value: string | null; label: string; onPick: (color: string | null) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="ib-lanes-color">
      <button type="button" className="ib-lane-swb" aria-label={`Color of ${label}`} aria-expanded={open} onClick={() => setOpen((now) => !now)} data-lane-color-open="">
        <span className="ib-lane-sw" style={value ? { background: value } : undefined} data-none={value ? undefined : ''} aria-hidden="true" />
      </button>
      {open && (
        <span className="ib-lanes-sws" role="radiogroup" aria-label={`Color of ${label}`}>
          <button type="button" role="radio" aria-checked={value === null} aria-label="None" className="ib-lane-swb" onClick={() => (onPick(null), setOpen(false))} data-lane-color="">
            <span className="ib-lane-sw" data-none="" aria-hidden="true" />
          </button>
          {INBOX_TAG_SWATCHES.map((swatch) => (
            <button key={swatch.hex} type="button" role="radio" aria-checked={value === swatch.hex} aria-label={swatch.name} className="ib-lane-swb" onClick={() => (onPick(swatch.hex), setOpen(false))} data-lane-color={swatch.hex}>
              <span className="ib-lane-sw" style={{ background: swatch.hex }} aria-hidden="true" />
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

export type { InboxLane };
