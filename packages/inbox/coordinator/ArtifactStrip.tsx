import { useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { INBOX_ARTIFACTS_THREADS_MAX, type InboxArtifactRow } from '@plannotator/core/inbox-artifact-pins';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { inboxApi } from '../api';
import { machineOf } from '../inboxUrl';
import { openHtmlArtifact } from '../htmlArtifactOpen';
import { rowTimeIso } from '../rowDelivery';
import { usePdfPages, WallFace } from '../components/WallFace';
import { nameOf, wallArtifact } from '../components/wallRows';
import { Tip } from '../components/Tip';
import { writeRoute } from '../app/writeRoute';
import { Icon } from '../icons';
import { useHide } from './useHide';
import type { CoordinatorFile } from './coordinatorFiles';
import type { CoordinatorLines } from './useCoordinatorLines';

/** The newest artifacts of a coordinator's chat and threads, its Key ones first. A strip shows this many at most. */
const STRIP_MAX = 12;

export type StripOpen = (at: { thread_id: string; message_id: string; name: string; file?: CoordinatorFile }) => void;

/** The coordinators whose strip showed when last read here. Theirs keeps its place from the first draw, so the rows under it never move down. */
const SHOWN_KEY = 'plannotator-inbox-coordinator-strips';
const shownBefore = (): string[] => {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
};
function rememberShown(id: string, shown: boolean): void {
  const ids = shownBefore();
  if (ids[0] === id ? shown : !shown && !ids.includes(id)) return;
  const rest = ids.filter((other) => other !== id);
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify(shown ? [id, ...rest].slice(0, 50) : rest));
  } catch {
    // No storage: the strip comes in with its answer.
  }
}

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

/** A tile's room, for the strip's height until its rows are here. */
const HeldTile = () => (
  <li aria-hidden="true" style={{ visibility: 'hidden' }}>
    <span className="ib-co-strip-tile">
      <span className="ib-wall-stage ib-co-strip-stage" />
      <span className="ib-co-strip-name">&nbsp;</span>
    </span>
  </li>
);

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
  const cache = useQueryClient();
  const { data } = useQuery({
    queryKey: ['coordinator-artifacts', coordinator.id, stamp],
    enabled: visible,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    queryFn: async ({ signal }) => {
      const ask = (view: 'key' | 'all') => inboxApi.artifacts({ view, threads, archived: true, limit: STRIP_MAX }, signal);
      const [key, all] = await Promise.all([ask('key'), ask('all')]);
      // An older linked Inbox answers without the threads filter: keep only this coordinator's.
      const mine = new Set(threads);
      const seen = new Set<string>();
      const rows = [...(key.artifacts ?? []), ...(all.artifacts ?? [])].filter((row) => mine.has(row.thread_id) && !seen.has(row.key) && !!seen.add(row.key)).slice(0, STRIP_MAX);
      // Empty with one of its computers away is no answer: that computer may hold some.
      if (!rows.length && threads.some((id) => all.machines?.[machineOf(id) ?? '']?.away)) throw new Error('a computer is away');
      return rows;
    },
  });
  const hide = useHide(coordinator.id);
  const answered = data && data.length > 0;
  useEffect(() => { if (answered !== undefined) rememberShown(coordinator.id, answered); }, [coordinator.id, answered]);
  const held = useMemo(() => shownBefore().includes(coordinator.id), [coordinator.id]);
  // No answer (yet, or the read failed): the chat's last one, also when it was closed since, for the key moves with every message.
  const rows = data ?? (cache.getQueryCache().findAll({ queryKey: ['coordinator-artifacts', coordinator.id] })
    .filter((q) => q.state.data !== undefined).sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)[0]?.state.data as InboxArtifactRow[] | undefined);
  if (rows ? !rows.length : !held) return null;
  // Folded is kept with the coordinator, on the computer it lives on; an Inbox too old to keep it sends no `hidden`.
  const canFold = !!coordinator.hidden;
  const folded = !!coordinator.hidden?.some((h) => h.kind === 'part' && h.id === 'artifacts');
  const title = <>Artifacts <span className="ib-co-n">{rows?.length}</span></>;
  return (
    <section className="ib-co-strip" aria-label="Artifacts" data-co-strip="" data-co-strip-folded={folded || undefined}>
      {canFold ? (
        <h3 className="ib-co-gh"><button type="button" className="ib-co-fold" aria-expanded={!folded} onClick={() => hide('part', 'artifacts', !folded)}>
          {title}
          <span className="ib-co-fold-ic" aria-hidden="true"><Icon name={folded ? 'chevR' : 'chevD'} size={12} /></span>
        </button></h3>
      ) : <h3 className="ib-co-gh">{title}</h3>}
      {!folded && <ul ref={sidewaysOnly}>{!rows ? <HeldTile /> : rows.map((row) => <Tile key={`${row.machine ?? ''}:${row.key}`} row={row} open={open} />)}</ul>}
    </section>
  );
}
