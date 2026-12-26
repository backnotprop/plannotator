/**
 * The Artifacts page's Archived and Trash (core inbox-artifact-marks.ts), reached from its menu: a tile's Move to
 * trash, Archived (`#artifacts=archived`) and Trash (`#artifacts=trash`): each file's size and days left, Restore,
 * and Empty trash.
 */

import { memo, useEffect, useState, useSyncExternalStore } from 'react';
import { INBOX_ARTIFACTS_PAGE_MAX, type InboxArtifactRow } from '@plannotator/core/inbox-artifact-pins';
import { INBOX_TRASH_DAYS } from '@plannotator/core/inbox-artifact-marks';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@plannotator/ui/components/ui/dropdown-menu';
import { TrashMenuItem } from './TrashMenuItem';
import { ArtifactPinMenuItem } from './ArtifactPinButton';
import { inboxApi } from '../api';
import { writeRoute } from '../app/writeRoute';
import { emptyTrash, setTrashed, trashable, useMarksVersion } from '../data/artifactMarks';
import { formatBytes, plural } from '../format';
import { Icon } from '../icons';
import { linkedMachineFacts, machineOf, selfMachineId } from '../inboxUrl';
import { PhoneSidebarTrigger } from '../shell/sidebar';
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

let hoverQuery: MediaQueryList | null = null;
const hoverNone = () => (hoverQuery ??= typeof window === 'undefined' || !window.matchMedia ? null : window.matchMedia('(hover: none)'));
const noHover = () => !!hoverNone()?.matches;
const onHoverChange = (listener: () => void) => {
  hoverNone()?.addEventListener('change', listener);
  return () => hoverNone()?.removeEventListener('change', listener);
};

/** Pin and Move to trash on a touch screen, where nothing hovers: one ⋯ per tile, a 44 px target (artifactMarks.css). */
export function WallTileMore({ row, name }: { row: InboxArtifactRow; name: string }) {
  // Drawn only where artifactMarks.css shows it: a closed menu on every tile slowed the page's first tiles.
  if (!useSyncExternalStore(onHoverChange, noHover, () => false)) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<button type="button" className="ib-wall-tmore" aria-label={`More: ${name}`} data-wall-tile-more={row.key} />}>
        <Icon name="dots" size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={4} className="min-w-[12rem]" data-wall-tile-menu="">
        <ArtifactPinMenuItem threadId={row.thread_id} artifactKey={row.key} name={name} separator={false} />
        {row.attachment && <TrashMenuItem threadId={row.thread_id} artifactKey={row.key} name={name} trashed={!!row.mark?.trashed_at} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Every row of one view, page after page (a long Trash or Archived reads on as it comes). */
function useShelfRows(view: 'archived' | 'trash', read: typeof inboxApi.artifacts): InboxArtifactRow[] | null {
  const [rows, setRows] = useState<InboxArtifactRow[] | null>(null);
  const marks = useMarksVersion();
  useEffect(() => {
    let live = true;
    void (async () => {
      const got: InboxArtifactRow[] = [];
      let cursor: string | undefined;
      do {
        const page = await read({ view, archived: true, cursor, limit: INBOX_ARTIFACTS_PAGE_MAX });
        if (!live) return;
        got.push(...page.artifacts);
        setRows([...got]);
        cursor = page.next_cursor && page.artifacts.length ? page.next_cursor : undefined;
      } while (cursor);
    })().catch(() => live && setRows((now) => now ?? []));
    return () => void (live = false);
  }, [view, read, marks]);
  return rows;
}

/** Archived or Trash: one header with the way back to Artifacts, then the grid. */
function Shelf({ title, bar, rows, none, render }: { title: string; bar?: React.ReactNode; rows: InboxArtifactRow[] | null; none: string; render: (row: InboxArtifactRow) => React.ReactNode }) {
  return (
    <section className="ib-dpage ib-wall" aria-label={title} data-artifacts-shelf={title.toLowerCase()}>
      <div className="ib-dh ib-wall-h">
        <PhoneSidebarTrigger />
        <Tip content="Artifacts">
          <button type="button" className="ib-wall-back" aria-label="Back to Artifacts" onClick={() => writeRoute({ page: 'artifacts', project: null, thread: null })}>
            <Icon name="chevL" size={16} />
          </button>
        </Tip>
        <h1 tabIndex={-1}>{title}</h1>
      </div>
      {bar}
      {rows === null ? (
        <p className="ib-wall-load" aria-busy="true">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="ib-wall-load" data-shelf-none="">{none}</p>
      ) : (
        <div className="ib-wall-day">
          <ArtifactGrid kind="wall" label={plural(rows.length, 'artifact')} items={rows} keyOf={(row) => row.key} render={(row) => render(row)} />
        </div>
      )}
    </section>
  );
}

/** `#artifacts=archived`: what agents archived (and the person), newest first; it reads nothing until opened. */
export function ArtifactsArchived({ read = inboxApi.artifacts, render }: { read?: typeof inboxApi.artifacts; render: (row: InboxArtifactRow) => React.ReactNode }) {
  const rows = useShelfRows('archived', read);
  return <Shelf title="Archived" rows={rows} none="Nothing archived." render={render} />;
}

function machineName(threadId: string): string | null {
  const machine = machineOf(threadId);
  return machine && machine !== selfMachineId() ? (linkedMachineFacts(machine)?.name ?? null) : null;
}

/** `lined`: some file of the page is a linked computer's, so every tile keeps that line and the rows stay level. */
const TrashTile = memo(function TrashTile({ row, lined }: { row: InboxArtifactRow; lined: boolean }) {
  const name = nameOf(row);
  const pages = usePdfPages(row.attachment);
  const days = row.mark?.days_left ?? INBOX_TRASH_DAYS;
  const where = machineName(row.thread_id);
  const sub = [row.attachment ? formatBytes(row.attachment.size) : null, days === 0 ? 'Removed today' : `${plural(days, 'day')} left`].filter(Boolean).join(' · ');
  return (
    <div className="ib-wall-tile" aria-label={[name, sub, where].filter(Boolean).join(', ')}>
      <span className="ib-wall-stage">
        <WallFace row={row} guide={null} pages={pages} />
      </span>
      <span className="ib-wall-cap">
        <span className="ib-wall-cap-row">
          <span className="ib-wall-cap-nm" dir="auto" data-wall-name={name}>
            {name}
          </span>
          <button type="button" className="ib-wall-restore" onClick={() => void setTrashed(row.thread_id, row.key, name, false)} data-artifact-restore={row.key}>
            Restore
          </button>
        </span>
        <span className="ib-wall-cap-sub" data-trash-left="">
          {sub}
        </span>
        {lined && (
          <span className="ib-wall-cap-sub ib-wall-cap-machine" data-wall-machine="" aria-hidden={where ? undefined : true}>
            {where ?? '\u00a0'}
          </span>
        )}
      </span>
    </div>
  );
});

/** `#artifacts=trash`: every computer's trash, newest trashed first. */
export function ArtifactsTrash({ read = inboxApi.artifacts }: { read?: typeof inboxApi.artifacts }) {
  const rows = useShelfRows('trash', read);
  const [emptying, setEmptying] = useState(false);
  const bar = (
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
  );
  const lined = !!rows?.some((row) => machineName(row.thread_id));
  return <Shelf title="Trash" bar={bar} rows={rows} none="The trash is empty." render={(row) => <TrashTile row={row} lined={lined} />} />;
}
