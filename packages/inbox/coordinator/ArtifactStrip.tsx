import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { INBOX_ARTIFACTS_THREADS_MAX, type InboxArtifactRow } from '@plannotator/core/inbox-artifact-pins';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { inboxApi } from '../api';
import { openHtmlArtifact } from '../htmlArtifactOpen';
import { rowTimeIso } from '../rowDelivery';
import { usePdfPages, WallFace } from '../components/WallFace';
import { nameOf, wallArtifact } from '../components/ArtifactsWall';
import { Tip } from '../components/Tip';
import { writeRoute } from '../app/writeRoute';
import { Icon } from '../icons';
import { useHide } from './useHide';
import type { CoordinatorFile } from './coordinatorFiles';
import type { CoordinatorLines } from './useCoordinatorLines';

/** The newest artifacts of a coordinator's chat and threads, its Key ones first. A strip shows this many at most. */
const STRIP_MAX = 12;

export type StripOpen = (at: { thread_id: string; message_id: string; name: string; file?: CoordinatorFile }) => void;

/** What a press on one of the coordinator's artifacts opens: a file beside the chat, an html block big in its thread, a guided review. */
export function pressArtifact(row: InboxArtifactRow, open: StripOpen): void {
  const name = nameOf(row);
  if (row.attachment) return open({ thread_id: row.thread_id, message_id: row.message_id, name, file: { id: row.attachment.id, version: row.attachment.kind === 'plannotator-diagram' ? 'sent' : 'current', focus: null } });
  if (row.html) {
    openHtmlArtifact(row.thread_id, row.key);
    return open({ thread_id: row.thread_id, message_id: row.message_id, name });
  }
  writeRoute({ page: 'inbox', project: null, thread: row.thread_id, guide: row.message_id });
}

function Tile({ row, open }: { row: InboxArtifactRow; open: StripOpen }) {
  const pages = usePdfPages(row.attachment);
  const artifact = wallArtifact(row);
  const name = nameOf(row);
  const press = () => pressArtifact(row, open);
  return (
    <li>
      <Tip content={`${name} · ${row.thread_title}`}><button type="button" className="ib-co-strip-tile" onClick={press} aria-label={`${name}, in ${row.thread_title}`} data-co-strip-tile={row.key}>
        <span className="ib-wall-stage ib-co-strip-stage">
          <WallFace row={row} guide={artifact.type === 'guide' ? artifact : null} pages={pages} />
        </span>
        <span className="ib-co-strip-name" dir="auto" aria-hidden="true">{name}</span>
      </button></Tip>
    </li>
  );
}

/**
 * A swipe that is mostly up or down moves the Threads list, never the strip: a trackpad's swipe always carries a little
 * sideways, and the browser gave all of it to the strip, which slid a tile over while the list stood still.
 */
function sidewaysOnly(ul: HTMLUListElement | null) {
  if (!ul) return;
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    const list = ul.closest<HTMLElement>('.ib-co-scroll');
    if (!list) return;
    e.preventDefault();
    list.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? list.clientHeight : 1);
  };
  ul.addEventListener('wheel', onWheel, { passive: false });
  return () => ul.removeEventListener('wheel', onWheel);
}

/**
 * Key artifacts at the top of Threads: what the coordinator's chat and its threads made, newest first, the Key ones
 * before them. A press opens one beside the chat. Nothing to show draws nothing.
 */
export function ArtifactStrip({ coordinator, lines, chatAt, visible, open }: {
  coordinator: InboxCoordinator;
  lines: CoordinatorLines;
  /** The chat's newest message: a new one may carry a file. */
  chatAt: string | undefined;
  visible: boolean;
  open: StripOpen;
}) {
  const { threads, stamp } = useMemo(() => {
    const newest = [...lines.lines].sort((a, b) => (rowTimeIso(a.row) < rowTimeIso(b.row) ? 1 : -1));
    const ids = [coordinator.thread_id, ...newest.map((l) => l.id).filter((id) => id !== coordinator.thread_id)].slice(0, INBOX_ARTIFACTS_THREADS_MAX);
    return { threads: ids, stamp: [chatAt ?? '', newest[0] ? rowTimeIso(newest[0].row) : '', ids.length].join('|') };
  }, [lines.lines, coordinator.thread_id, chatAt]);
  const { data } = useQuery({
    queryKey: ['coordinator-artifacts', coordinator.id, stamp],
    enabled: visible,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const ask = (view: 'key' | 'all') => inboxApi.artifacts({ view, threads, archived: true, limit: STRIP_MAX }, signal);
      const [key, all] = await Promise.all([ask('key'), ask('all')]);
      // An older linked Inbox answers without the threads filter: keep only this coordinator's.
      const mine = new Set(threads);
      const seen = new Set<string>();
      return [...(key.artifacts ?? []), ...(all.artifacts ?? [])].filter((row) => mine.has(row.thread_id) && !seen.has(row.key) && !!seen.add(row.key)).slice(0, STRIP_MAX);
    },
  });
  const hide = useHide(coordinator.id);
  if (!data?.length) return null;
  // Folded is kept with the coordinator, on the computer it lives on; an Inbox too old to keep it sends no `hidden`.
  const canFold = !!coordinator.hidden;
  const folded = !!coordinator.hidden?.some((h) => h.kind === 'part' && h.id === 'artifacts');
  const title = <>Artifacts <span className="ib-co-n">{data.length}</span></>;
  return (
    <section className="ib-co-strip" aria-label="Artifacts" data-co-strip="" data-co-strip-folded={folded || undefined}>
      {canFold ? (
        <h3 className="ib-co-gh"><button type="button" className="ib-co-fold" aria-expanded={!folded} onClick={() => hide('part', 'artifacts', !folded)}>
          {title}
          <span className="ib-co-fold-ic" aria-hidden="true"><Icon name={folded ? 'chevR' : 'chevD'} size={12} /></span>
        </button></h3>
      ) : <h3 className="ib-co-gh">{title}</h3>}
      {!folded && <ul ref={sidewaysOnly}>{data.map((row) => <Tile key={`${row.machine ?? ''}:${row.key}`} row={row} open={open} />)}</ul>}
    </section>
  );
}
