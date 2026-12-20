import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { INBOX_ARTIFACTS_PAGE, INBOX_ARTIFACTS_THREADS_MAX, type InboxArtifactRow } from '@plannotator/core/inbox-artifact-pins';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { inboxApi } from '../api';
import { plural } from '../format';
import { Icon } from '../icons';
import { ArtifactGrid } from '../components/ArtifactGrid';
import { useGridSize } from '../components/ArtifactSize';
import { dayOf, nameOf, WallTile } from '../components/ArtifactsWall';
import { MiniArtifact } from '../components/MiniArtifact';
import { heldEntries } from './useCoordinatorLines';

type Read = typeof inboxApi.artifacts;
export type ArtifactRowOpen = (row: InboxArtifactRow) => void;

interface FirstPage {
  key: InboxArtifactRow[];
  rows: InboxArtifactRow[];
  next: string | null;
  /** Every artifact of the coordinator's chat and threads, Key ones included. */
  count: number;
}

/** The chat first, then its threads, the newest taken first. */
function threadsOf(coordinator: InboxCoordinator): string[] {
  const held = heldEntries(coordinator).map((e) => e.thread_id).reverse();
  return [coordinator.thread_id, ...held.filter((id) => id !== coordinator.thread_id)].slice(0, INBOX_ARTIFACTS_THREADS_MAX);
}

/** An older linked Inbox answers without the threads filter: only this coordinator's rows, each once. */
function mineOnly(threads: readonly string[]) {
  const mine = new Set(threads);
  const seen = new Set<string>();
  return (rows: readonly InboxArtifactRow[]) => rows.filter((row) => mine.has(row.thread_id) && !seen.has(`${row.machine ?? ''}:${row.key}`) && !!seen.add(`${row.machine ?? ''}:${row.key}`));
}

/**
 * The coordinator's artifacts: the header button's count and the first page of its Artifacts view, one read for both.
 * Read again when the chat gets a message or the coordinator takes or lets go of a thread, and each time the view opens.
 */
export function useCoordinatorArtifacts(coordinator: InboxCoordinator | null, chatAt: string | undefined, read: Read = inboxApi.artifacts) {
  const joined = coordinator ? threadsOf(coordinator).join(',') : '';
  const threads = useMemo(() => (joined ? joined.split(',') : []), [joined]);
  const query = useQuery({
    queryKey: ['coordinator-artifacts-view', coordinator?.id, joined, chatAt ?? ''],
    enabled: !!coordinator,
    staleTime: 30_000,
    gcTime: 10 * 60_000,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }): Promise<FirstPage> => {
      const [key, all] = await Promise.all([
        read({ view: 'key', threads, archived: true, limit: INBOX_ARTIFACTS_PAGE }, signal),
        read({ view: 'all', threads, archived: true, limit: INBOX_ARTIFACTS_PAGE }, signal),
      ]);
      const keep = mineOnly(threads);
      const keyRows = keep(key.artifacts ?? []);
      const rows = keep(all.artifacts ?? []);
      const honored = (all.artifacts ?? []).every((row) => threads.includes(row.thread_id));
      return { key: keyRows, rows, next: all.next_cursor, count: honored && all.counts ? all.counts.all : keyRows.length + rows.length };
    },
  });
  return { threads, page: query.data ?? null, failed: query.isError && !query.data, refetch: query.refetch };
}

export interface CoordinatorArtifactsProps {
  threads: readonly string[];
  page: FirstPage | null;
  failed: boolean;
  refetch: () => void;
  open: ArtifactRowOpen;
  read?: Read;
}

/** The coordinator's Artifacts view, in the chat's place: Key artifacts, then the rest by day, as the Artifacts wall draws them. */
export const CoordinatorArtifacts = forwardRef<HTMLHeadingElement, CoordinatorArtifactsProps>(function CoordinatorArtifacts(
  { threads, page, failed, refetch, open, read = inboxApi.artifacts },
  heading,
) {
  const size = useGridSize();
  useEffect(() => void refetch(), []); // eslint-disable-line react-hooks/exhaustive-deps
  // Later pages stay through a new first page (a message in the chat): the list never shrinks under the person.
  const [more, setMore] = useState<{ threads: string; rows: InboxArtifactRow[]; next: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const extra = more && more.threads === threads.join(',') ? more : null;
  const next = extra ? extra.next : (page?.next ?? null);
  const latest = useRef({ next, loading, rows: extra?.rows ?? [] });
  latest.current = { next, loading, rows: extra?.rows ?? [] };
  const loadMore = useCallback(() => {
    const { next: cursor, loading: busy, rows: kept } = latest.current;
    if (!cursor || busy) return;
    setLoading(true);
    void read({ view: 'all', threads, archived: true, cursor }).then(
      (answer) => {
        setLoading(false);
        setMore({ threads: threads.join(','), rows: [...kept, ...(answer.artifacts ?? [])], next: answer.next_cursor });
      },
      () => setLoading(false),
    );
  }, [read, threads]);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || !next || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && loadMore(), { rootMargin: '600px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [next, loadMore]);

  const { keyRows, rows } = useMemo(() => {
    const keep = mineOnly(threads);
    const keyRows = keep(page?.key ?? []);
    return { keyRows, rows: keep([...(page?.rows ?? []), ...(extra?.rows ?? [])]) };
  }, [threads, page, extra]);
  const days: { day: string; rows: InboxArtifactRow[] }[] = [];
  for (const row of rows) {
    const day = dayOf(row.at);
    const last = days.at(-1);
    if (last && last.day === day) last.rows.push(row);
    else days.push({ day, rows: [row] });
  }
  const tile = (row: InboxArtifactRow, defer: boolean) =>
    size === 'mini' ? (
      <MiniArtifact wall id={row.key} name={nameOf(row)} file={row.attachment} threadId={row.thread_id} label={`${nameOf(row)}, in ${row.thread_title}`} defer={defer} onOpen={() => open(row)} />
    ) : (
      <WallTile row={row} onOpen={open} />
    );
  const keyOf = (row: InboxArtifactRow) => `${row.machine ?? ''}:${row.key}`;

  return (
    <section className="ib-art ib-wall ib-co-arts" aria-labelledby="ib-co-arts-h" data-size={size} data-co-artifacts="">
      <h2 id="ib-co-arts-h" ref={heading} className="ib-sr" tabIndex={-1}>
        Artifacts
      </h2>
      {page === null ? (
        failed ? (
          <p className="ib-wall-load" role="alert">
            The artifacts could not be read.{' '}
            <button type="button" className="ib-wall-linkbtn" onClick={() => refetch()}>
              Try again
            </button>
          </p>
        ) : (
          <p className="ib-wall-load" aria-busy="true">
            Loading the artifacts…
          </p>
        )
      ) : keyRows.length === 0 && rows.length === 0 ? (
        <div className="ib-art-empty" data-artifacts-empty="">
          <span className="ib-art-empty-ic">
            <Icon name="artifacts" size={28} />
          </span>
          <b>No artifacts yet</b>
          <span>Files, pictures and pages from this chat and its threads show here.</span>
        </div>
      ) : (
        <>
          {keyRows.length > 0 && (
            <section className="ib-wall-day ib-wall-key" aria-label="Key artifacts" data-wall-key="">
              <h3 className="ib-wall-sec-h">Key artifacts</h3>
              <ArtifactGrid kind="wall" label={plural(keyRows.length, 'artifact')} items={keyRows} keyOf={keyOf} render={tile} />
            </section>
          )}
          {keyRows.length > 0 && rows.length > 0 && <h3 className="ib-wall-sec-h ib-wall-all-h">All</h3>}
          {days.map((d) => (
            <section key={d.day} className="ib-wall-day" aria-label={d.day}>
              <h4 className="ib-wall-day-h">{d.day}</h4>
              <ArtifactGrid kind="wall" label={plural(d.rows.length, 'artifact')} items={d.rows} keyOf={keyOf} render={tile} />
            </section>
          ))}
          <div ref={end} className="ib-wall-more">
            {next && (
              <button type="button" className="ib-wall-linkbtn ib-wall-morebtn" onClick={loadMore} disabled={loading} aria-busy={loading || undefined}>
                <span data-off={loading ? '' : undefined}>Show more</span>
                <span data-off={loading ? undefined : ''}>Loading…</span>
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
});
