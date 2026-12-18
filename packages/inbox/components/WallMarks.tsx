/**
 * The Artifacts page's Key, Archived and Trash (core inbox-artifact-marks.ts): a tile's Move to trash, the closed
 * Archived group at the foot (it reads nothing until opened), the Trash line, and the Trash page
 * (`#artifacts=trash`): each file's size and days left, Restore, and Empty trash.
 */

import { memo, useEffect, useState } from 'react';
import type { InboxArtifactRow } from '@plannotator/core/inbox-artifact-pins';
import { INBOX_TRASH_DAYS } from '@plannotator/core/inbox-artifact-marks';
import { inboxApi } from '../api';
import { writeRoute } from '../app/writeRoute';
import { emptyTrash, setTrashed, trashable, useMarksVersion } from '../data/artifactMarks';
import { formatBytes, plural } from '../format';
import { Icon } from '../icons';
import { linkedMachineFacts, machineOf, selfMachineId } from '../inboxUrl';
import { SidebarTrigger } from '../shell/sidebar';
import { ArtifactGrid } from './ArtifactGrid';
import { Tip } from './Tip';
import { WallFace, usePdfPages } from './WallFace';

const nameOf = (row: InboxArtifactRow) => row.attachment?.name ?? row.html?.title ?? row.guide?.title ?? 'File';

/** A file's Move to trash, beside its pin in the tile's one group of actions. Nothing for what cannot go. */
export function WallTrashButton({ row }: { row: InboxArtifactRow }) {
  if (!row.attachment || row.mark === undefined || !trashable(row.thread_id)) return null;
  const name = nameOf(row);
  return (
    <Tip content="Move to trash">
      <button
        type="button"
        className="ib-apin ib-apin-wall ib-wall-trashb"
        aria-label={`Move ${name} to trash`}
        data-artifact-trash={row.key}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void setTrashed(row.thread_id, row.key, name, true);
        }}
      >
        <Icon name="trash" size={16} />
      </button>
    </Tip>
  );
}

/** The Wall's foot: Archived (closed, no count, read when opened) and the line to Trash. */
export function WallFoot({ read, render }: { read: typeof inboxApi.artifacts; render: (rows: InboxArtifactRow[]) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<InboxArtifactRow[] | null>(null);
  const marks = useMarksVersion();
  useEffect(() => {
    if (!open) return;
    let live = true;
    void read({ view: 'archived', archived: true, limit: 200 }).then((page) => live && setRows(page.artifacts), () => live && setRows([]));
    return () => void (live = false);
  }, [open, read, marks]);
  return (
    <div className="ib-wall-foot">
      <section className="ib-wall-arch" aria-label="Archived">
        <button type="button" className="ib-wall-line" aria-expanded={open} onClick={() => setOpen(!open)} data-wall-archived="">
          <span>Archived</span>
          <Icon name={open ? 'chevD' : 'chevR'} size={14} />
        </button>
        {open && (rows === null ? <p className="ib-wall-load" aria-busy="true">Loading…</p> : rows.length === 0 ? <p className="ib-wall-load">Nothing archived.</p> : render(rows))}
      </section>
      <button type="button" className="ib-wall-line" onClick={() => writeRoute({ page: 'artifacts', project: null, thread: null, trash: true })} data-wall-trash="">
        <span>Trash</span>
        <Icon name="chevR" size={14} />
      </button>
    </div>
  );
}

function machineName(threadId: string): string | null {
  const machine = machineOf(threadId);
  return machine && machine !== selfMachineId() ? (linkedMachineFacts(machine)?.name ?? null) : null;
}

const TrashTile = memo(function TrashTile({ row }: { row: InboxArtifactRow }) {
  const name = nameOf(row);
  const pages = usePdfPages(row.attachment);
  const days = row.mark?.days_left ?? INBOX_TRASH_DAYS;
  const where = machineName(row.thread_id);
  const sub = [row.attachment ? formatBytes(row.attachment.size) : null, days === 0 ? 'Removed today' : `${plural(days, 'day')} left`, where].filter(Boolean).join(' · ');
  return (
    <>
      <div className="ib-wall-tile" aria-label={`${name}, ${sub}`}>
        <span className="ib-wall-stage">
          <WallFace row={row} guide={null} pages={pages} />
        </span>
        <span className="ib-wall-cap">
          <span className="ib-wall-cap-nm" dir="auto" data-wall-name={name}>
            {name}
          </span>
          <span className="ib-wall-cap-sub" data-trash-left="">
            {sub}
          </span>
        </span>
      </div>
      <button type="button" className="ib-wall-restore" onClick={() => void setTrashed(row.thread_id, row.key, name, false)} data-artifact-restore={row.key}>
        Restore
      </button>
    </>
  );
});

/** `#artifacts=trash`: every computer's trash, newest trashed first. */
export function ArtifactsTrash({ read = inboxApi.artifacts }: { read?: typeof inboxApi.artifacts }) {
  const [rows, setRows] = useState<InboxArtifactRow[] | null>(null);
  const [emptying, setEmptying] = useState(false);
  const marks = useMarksVersion();
  useEffect(() => {
    let live = true;
    void read({ view: 'trash', archived: true, limit: 200 }).then((page) => live && setRows(page.artifacts), () => live && setRows([]));
    return () => void (live = false);
  }, [read, marks]);
  return (
    <section className="ib-dpage ib-wall" aria-label="Trash" data-artifacts-trash="">
      <div className="ib-dh ib-wall-h">
        <SidebarTrigger />
        <Tip content="Artifacts">
          <button type="button" className="ib-wall-back" aria-label="Back to Artifacts" onClick={() => writeRoute({ page: 'artifacts', project: null, thread: null })}>
            <Icon name="chevL" size={16} />
          </button>
        </Tip>
        <h1 tabIndex={-1}>Trash</h1>
      </div>
      <div className="ib-wall-trashbar">
        <span>Removed for good {INBOX_TRASH_DAYS} days after they were trashed.</span>
        {rows && rows.length > 0 && (
          <button
            type="button"
            className="ib-wall-empty"
            disabled={emptying}
            onClick={() => {
              setEmptying(true);
              void emptyTrash(rows).finally(() => setEmptying(false));
            }}
            data-trash-empty=""
          >
            Empty trash
          </button>
        )}
      </div>
      {rows === null ? (
        <p className="ib-wall-load" aria-busy="true">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="ib-wall-load" data-trash-none="">The trash is empty.</p>
      ) : (
        <ArtifactGrid kind="wall" label={plural(rows.length, 'file')} items={rows} keyOf={(row) => row.key} render={(row) => <TrashTile row={row} />} />
      )}
    </section>
  );
}
