/**
 * The Artifacts wall (approval "inbox-artifact-stars", the Wall; the word is
 * Pin): every thread's artifacts on one page, newest first, by day, a dense
 * picture wall with the name on hover. The sidebar's Artifacts row opens it on
 * All (`#artifacts`); Pinned (`#artifacts=pinned`) shows the pinned ones.
 * Type chips (Images, Pages, Documents, Other files), three sizes (Mini, Standard,
 * Large), and the filter menu's "Show archived" (archived threads are out by
 * default). One server read per page (`GET /api/inbox/artifacts`); more load as
 * the person nears the end. A tile opens what its card in the thread opens.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { INBOX_ARTIFACTS_PAGE, INBOX_ARTIFACTS_PAGE_MAX, type InboxArtifactRow, type InboxArtifactsPage, type InboxArtifactType } from '@plannotator/core/inbox-artifact-pins';
import { inboxApi } from '../api';
import type { Route } from '../app/route';
import { keepWallPlace, wallPlace } from '../app/wallReturn';
import { holdWallScroll } from '../app/wallScroll';
import { htmlArtifactName, originOf, type Artifact } from '../artifacts';
import { openHtmlArtifact } from '../htmlArtifactOpen';
import { useArtifactPins } from '../artifactPins';
import { dayWords, formatCount, plural } from '../format';
import { Icon } from '../icons';
import { PhoneSidebarTrigger } from '../shell/sidebar';
import { ArtifactPinButton } from './ArtifactPinButton';
import { ArtifactSizes, ArtifactSizeContext, useArtifactSize } from './ArtifactSize';
import { MiniArtifact } from './MiniArtifact';
import { ArtifactGrid } from './ArtifactGrid';
import { usePdfPages, WallFace } from './WallFace';
import { wallTypeLabel } from '../wallFaceText';
import { Tip } from './Tip';
import { ArtifactsArchived, ArtifactsTrash, WallTileMore, WallTrashButton } from './WallMarks';
import { writeRoute } from '../app/writeRoute';
import { useMarksVersion, wallReadAt, withoutPressedTrash } from '../data/artifactMarks';

const TYPES: { id: InboxArtifactType; name: string }[] = [
  { id: 'images', name: 'Images' },
  { id: 'videos', name: 'Videos' },
  { id: 'pages', name: 'Pages' },
  { id: 'documents', name: 'Documents' },
  { id: 'other', name: 'Other files' },
];

/**
 * Where a tile opens: its file, or its guided review, in its thread (a linked machine's thread opens there). An html
 * block: its thread at its message, where the block opens big (`openWallRow`).
 */
export function wallRowRoute(row: InboxArtifactRow): Route {
  if (row.attachment) return { page: 'inbox', project: null, thread: row.thread_id, file: { id: row.attachment.id, version: row.attachment.kind === 'plannotator-diagram' ? 'sent' : 'current', focus: null } };
  if (row.html) return { page: 'inbox', project: null, thread: row.thread_id, msg: row.message_id };
  return { page: 'inbox', project: null, thread: row.thread_id, guide: row.message_id };
}

/** A row of the Wall as a tile of the thread's grid draws it. */
export function wallArtifact(row: InboxArtifactRow): Artifact {
  const origin = originOf({ id: row.message_id, author: row.author, created_at: row.at });
  if (row.attachment) return { type: 'file', ...origin, attachment: row.attachment, inline: row.inline, alsoIds: [] };
  if (row.html) return { type: 'html', ...origin, key: row.key, title: row.html.title, size: row.html.size, source: null };
  return { type: 'guide', ...origin, guide: row.guide! };
}

export function nameOf(row: InboxArtifactRow): string {
  if (row.html) return htmlArtifactName(row.html);
  return row.attachment ? row.attachment.name : (row.guide?.title ?? 'Guided review');
}

/** A tile's press: an html block is asked to open big first, so its thread opens on it (closing comes back here). */
function openWallRow(row: InboxArtifactRow, onOpen: (row: InboxArtifactRow) => void): void {
  if (row.html && !row.attachment) openHtmlArtifact(row.thread_id, row.key, { fromWall: true });
  onOpen(row);
}

/** "Today", "Yesterday", "Nov 5": the day a row's message came. */
export function dayOf(iso: string): string {
  const words = dayWords(iso);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const WallTile = memo(function WallTile({ row, onOpen }: { row: InboxArtifactRow; onOpen: (row: InboxArtifactRow) => void }) {
  const artifact = wallArtifact(row);
  const name = nameOf(row);
  const pages = usePdfPages(row.attachment);
  const type = wallTypeLabel(row, pages);
  return (
    <>
      <button type="button" className="ib-wall-tile" onClick={() => onOpen(row)} aria-label={`${name}, ${type}, in ${row.thread_title}, ${artifact.sender} at ${artifact.sentAt}`}>
        <span className="ib-wall-stage">
          <WallFace row={row} guide={artifact.type === 'guide' ? artifact : null} pages={pages} />
        </span>
        <span className="ib-wall-cap" aria-hidden="true">
          <span className="ib-wall-cap-nm" dir="auto" data-wall-name={name}>
            {name}
          </span>
          <span className="ib-wall-cap-sub" dir="auto">
            <span className="ib-wall-cap-ty" data-wall-type-label="">
              {type}
            </span>
            <span className="ib-wall-cap-th"> · {row.thread_title}</span>
          </span>
        </span>
      </button>
      <span className="ib-wall-acts">
        <ArtifactPinButton threadId={row.thread_id} artifactKey={row.key} name={name} surface="wall" />
        <WallTrashButton row={row} />
        <WallTileMore row={row} name={name} />
      </span>
    </>
  );
});

/**
 * A Show button's count. Its slot is there, at its width (inbox.css `.ib-wall-n`), before the count comes, so the
 * buttons and the type chips after them never move when it does.
 */
function WallCount({ n }: { n: number | undefined }) {
  return <span className="ib-wall-n">{n === undefined ? '' : formatCount(n)}</span>;
}

/** The list-filter glyph, as the Board's filter draws it. */
function FilterGlyph({ size }: { size: number }) {
  return (
    <svg className="ib-ic" viewBox="0 0 24 24" style={{ width: size, height: size }} aria-hidden="true" focusable="false">
      <path d="M3 6h18M7 12h10M10 18h4" />
    </svg>
  );
}

function WallFilterMenu({ archived, onArchived, phone }: { archived: boolean; onArchived: (on: boolean) => void; phone: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  return (
    <Menu.Root modal={false}>
      <Tip content="Filter">
        <Menu.Trigger ref={trigger} className="ib-bflt-btn ib-wall-fbtn" aria-label={archived ? 'Filter: showing archived' : 'Filter'} data-on={archived ? '' : undefined} data-wall-filter="">
          <FilterGlyph size={phone ? 20 : 16} />
        </Menu.Trigger>
      </Tip>
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup className="ib-pm ib-bflt-menu" aria-label="Filter" data-wall-filter-menu="">
            <Menu.CheckboxItem className="ib-pmi" label="Show archived" checked={archived} onCheckedChange={(on: boolean) => onArchived(on)} data-wall-show-archived="">
              <span className="ib-pmi-box" aria-hidden="true" data-on={archived ? '' : undefined}>
                {archived && <Icon name="check" size={11} />}
              </span>
              <span className="ib-pmi-l">Show archived</span>
            </Menu.CheckboxItem>
            <Menu.Separator className="ib-pm-sep" />
            {(['archived', 'trash'] as const).map((shelf) => (
              <Menu.Item key={shelf} className="ib-pmi" label={SHELF_NAME[shelf]} onClick={() => writeRoute({ page: 'artifacts', project: null, thread: null, shelf })} data-wall-open={shelf}>
                <Icon name={shelf === 'trash' ? 'trash' : 'archive'} size={15} />
                <span className="ib-pmi-l">{SHELF_NAME[shelf]}</span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

const SHELF_NAME = { archived: 'Archived', trash: 'Trash' } as const;

export interface ArtifactsWallProps {
  /** `#artifacts=archived` or `#artifacts=trash`: the archived artifacts, or the Trash page. */
  shelf?: 'archived' | 'trash';
  /** `#artifacts=pinned`: only the pinned ones. */
  pinned: boolean;
  onPinned: (pinned: boolean) => void;
  onOpen: (row: InboxArtifactRow) => void;
  phone: boolean;
  /** Tests: the page read (inboxApi.artifacts). */
  read?: typeof inboxApi.artifacts;
}

export function ArtifactsWall(props: ArtifactsWallProps) {
  if (props.shelf === 'trash') return <ArtifactsTrash read={props.read} />;
  if (props.shelf === 'archived') return <ArtifactsArchived read={props.read} render={(row) => <WallTile row={row} onOpen={(at) => openWallRow(at, props.onOpen)} />} />;
  return <ArtifactsWallMain {...props} />;
}

function ArtifactsWallMain({ pinned, onPinned, onOpen, phone, read = inboxApi.artifacts }: ArtifactsWallProps) {
  const back = useRef(wallPlace());
  const [type, setType] = useState<InboxArtifactType | null>(back.current?.type ?? null);
  const [archived, setArchived] = useState(back.current?.archived ?? false);
  const { size, pick } = useArtifactSize(true);
  const [readPage, setPage] = useState<{ rows: InboxArtifactRow[]; next: string | null } | null>(null);
  // The Show buttons' counts outlive a read (a filter, a pin, back from a tile): the last ones stay until the next come.
  const [counts, setCounts] = useState<InboxArtifactsPage['counts'] | null>(back.current?.counts ?? null);
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState(false);
  const loaded = useRef(0);
  const reads = useRef(0);
  const { pins } = useArtifactPins();
  const marks = useMarksVersion();
  // Key artifacts first (not under Pinned): their own read, the rest come under All.
  const view = pinned ? undefined : ('all' as const);
  const [readKeyRows, setKeyRows] = useState<InboxArtifactRow[] | null>(null);
  const [page, keyRows] = useMemo(() => [readPage && { ...readPage, rows: withoutPressedTrash(readPage.rows) }, readKeyRows && withoutPressedTrash(readKeyRows)] as const, [readPage, readKeyRows, marks]);
  useEffect(() => {
    if (pinned) return setKeyRows(null);
    let live = true;
    void read({ view: 'key', type, archived, limit: INBOX_ARTIFACTS_PAGE_MAX }).then((answer) => live && setKeyRows(answer.artifacts), () => live && setKeyRows([]));
    return () => void (live = false);
  }, [read, pinned, type, archived, marks]);

  // The first page (and as many rows as are shown, after a pin changes): a filter change starts again.
  const load = useCallback(
    (limit: number) => {
      const at = ++reads.current;
      const drawn = wallReadAt();
      // Back can be many pages deep. Each read is capped, not the restored list.
      const loadPages = async () => {
        const rows: InboxArtifactRow[] = [];
        let cursor: string | undefined;
        do {
          const answer = await read({ pinned, view, type, archived, cursor, limit: Math.min(INBOX_ARTIFACTS_PAGE_MAX, Math.max(INBOX_ARTIFACTS_PAGE, limit - rows.length)) });
          if (at !== reads.current) return;
          rows.push(...answer.artifacts);
          if (limit <= INBOX_ARTIFACTS_PAGE_MAX || rows.length >= limit || !answer.next_cursor || !answer.artifacts.length || answer.next_cursor === cursor) {
            loaded.current = rows.length;
            setFailed(false);
            drawn();
            setPage({ rows, next: answer.next_cursor });
            setCounts(answer.counts);
            return;
          }
          cursor = answer.next_cursor;
        } while (cursor);
      };
      void loadPages().catch(() => at === reads.current && setFailed(true));
    },
    [read, pinned, view, type, archived],
  );
  const latestLoad = useRef(load);
  latestLoad.current = load;
  useEffect(() => {
    setPage(null);
    load(back.current?.shown ?? INBOX_ARTIFACTS_PAGE);
  }, [load]);
  const scroller = useRef<HTMLElement>(null);
  const stopHold = useRef<(() => void) | null>(null);
  useEffect(() => () => stopHold.current?.(), []);
  const restore = (tile: HTMLElement | null) => {
    const place = back.current;
    const wall = scroller.current;
    if (!place || !wall) return;
    back.current = null;
    stopHold.current = holdWallScroll(wall, place.top, tile);
    (tile ?? wall.querySelector<HTMLElement>('h1'))?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (page && back.current && !page.rows.some(row => row.key === back.current?.key)) restore(null);
  }, [page]);
  const open = (row: InboxArtifactRow) => {
    keepWallPlace({ type, archived, shown: loaded.current, top: scroller.current?.scrollTop ?? 0, key: row.key, counts });
    onOpen(row);
  };
  // A pin changed (here, another window, a phone): the counts and the Pinned list follow. The pins' first read is no change.
  const pinsSeen = pins && pins.map((pin) => `${pin.machine ?? ''}:${pin.key}`).join(' ');
  const seen = useRef({ pins: pinsSeen, marks });
  useEffect(() => {
    const before = seen.current;
    seen.current = { pins: pinsSeen, marks };
    if ((before.pins === null || before.pins === pinsSeen) && before.marks === marks) return;
    const timer = setTimeout(() => latestLoad.current(loaded.current), 120);
    return () => clearTimeout(timer);
  }, [pinsSeen, marks]);

  const loadMore = useCallback(() => {
    if (!page?.next || more) return;
    setMore(true);
    const at = reads.current;
    void read({ pinned, view, type, archived, cursor: page.next }).then(
      (answer) => {
        setMore(false);
        if (at !== reads.current) return;
        setPage((now) => (now ? { rows: [...now.rows, ...answer.artifacts], next: answer.next_cursor } : now));
        setCounts(answer.counts);
        loaded.current += answer.artifacts.length;
      },
      () => setMore(false),
    );
  }, [page, more, read, pinned, view, type, archived]);

  // More load as the end comes near.
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || !page?.next || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && loadMore(), { rootMargin: '600px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [page, loadMore]);

  const days: { day: string; rows: InboxArtifactRow[] }[] = [];
  for (const row of page?.rows ?? []) {
    const day = dayOf(row.at);
    const last = days.at(-1);
    if (last && last.day === day) last.rows.push(row);
    else days.push({ day, rows: [row] });
  }

  const tile = (row: InboxArtifactRow, defer: boolean) =>
    size === 'mini' ? (
      <MiniArtifact wall id={row.key} name={nameOf(row)} file={row.attachment} threadId={row.thread_id} label={`${nameOf(row)}, in ${row.thread_title}`} defer={defer} onOpen={() => openWallRow(row, open)} />
    ) : (
      <WallTile row={row} onOpen={(at) => openWallRow(at, open)} />
    );

  return (
    <section ref={scroller} className="ib-dpage ib-wall" aria-label="Artifacts" data-artifacts-wall="" data-size={size} data-phone={phone ? '' : undefined}>
      <div className="ib-dh ib-wall-h">
        <PhoneSidebarTrigger />
        <h1 tabIndex={-1}>Artifacts</h1>
        {phone && <ArtifactSizes size={size} pick={pick} />}
      </div>
      <div className="ib-wall-bar" role="toolbar" aria-label="Filter artifacts">
        <div className="ib-seg" role="group" aria-label="Show">
          <button type="button" className="ib-seg-o" aria-pressed={!pinned} data-on={!pinned ? '' : undefined} onClick={() => onPinned(false)} data-wall-show="all">
            All
            <WallCount n={counts?.all} />
          </button>
          <button type="button" className="ib-seg-o" aria-pressed={pinned} data-on={pinned ? '' : undefined} onClick={() => onPinned(true)} data-wall-show="pinned">
            Pinned
            <WallCount n={counts?.pinned} />
          </button>
        </div>
        <div className="ib-wall-types" role="group" aria-label="Type">
          {TYPES.map((t) => (
            <button key={t.id} type="button" className="ib-wall-type" aria-pressed={type === t.id} data-on={type === t.id ? '' : undefined} onClick={() => setType(type === t.id ? null : t.id)} data-wall-type={t.id}>
              {t.name}
            </button>
          ))}
        </div>
        <div className="ib-wall-end">
          {!phone && <ArtifactSizes size={size} pick={pick} />}
          <WallFilterMenu archived={archived} onArchived={setArchived} phone={phone} />
        </div>
      </div>
      {page === null ? (
        failed ? (
          <p className="ib-wall-load" role="alert">
            The artifacts could not be read.{' '}
            <button type="button" className="ib-wall-linkbtn" onClick={() => load(INBOX_ARTIFACTS_PAGE)}>
              Try again
            </button>
          </p>
        ) : (
          <p className="ib-wall-load" aria-busy="true">
            Loading the artifacts…
          </p>
        )
      ) : page.rows.length === 0 && !keyRows?.length && type !== null && Object.values(counts?.types ?? {}).some((n) => n > 0) ? (
        // Only the kind filter is empty: All and Pinned count under the filter, each kind under the view alone.
        <div className="ib-art-empty" data-wall-empty="filtered" />
      ) : page.rows.length === 0 && !keyRows?.length ? (
        <div className="ib-art-empty" data-wall-empty="">
          <span className="ib-art-empty-ic">
            <Icon name={pinned ? 'pin' : 'artifacts'} size={28} />
          </span>
          <b>{pinned ? 'No pinned artifacts yet' : 'No artifacts yet'}</b>
          <span>{pinned ? 'Pin a file in a thread’s Artifacts, or in the viewer, and it shows here.' : 'Files, images and guided reviews from your threads show here.'}</span>
        </div>
      ) : (
        <ArtifactSizeContext.Provider value={size}>
          {!!keyRows?.length && (
            <section className="ib-wall-day ib-wall-key" aria-label="Key artifacts" data-wall-key="">
              <h2 className="ib-wall-sec-h">Key artifacts</h2>
              <ArtifactGrid kind="wall" label={plural(keyRows.length, 'artifact')} items={keyRows} keyOf={(row) => row.key} render={(row, defer) => tile(row, defer)} />
            </section>
          )}
          {!!keyRows?.length && page.rows.length > 0 && <h2 className="ib-wall-sec-h ib-wall-all-h">All</h2>}
          {days.map((d) => (
            <section key={d.day} className="ib-wall-day" aria-label={d.day}>
              <h2 className="ib-wall-day-h">{d.day}</h2>
              <ArtifactGrid
                kind="wall"
                label={plural(d.rows.length, 'artifact')}
                items={d.rows}
                keyOf={row => row.key}
                render={(row, defer) => tile(row, defer)}
                restore={back.current ? { index: d.rows.findIndex(row => row.key === back.current?.key), top: back.current.top, ready: restore } : undefined}
              />
            </section>
          ))}
          <div ref={end} className="ib-wall-more">
            {page.next && (
              // Both words in one cell, the other one hidden: the button is as wide as the wider, so it holds still.
              <button type="button" className="ib-wall-linkbtn ib-wall-morebtn" onClick={loadMore} disabled={more} aria-busy={more || undefined}>
                <span data-off={more ? '' : undefined}>Show more</span>
                <span data-off={more ? undefined : ''}>Loading…</span>
              </button>
            )}
          </div>
        </ArtifactSizeContext.Provider>
      )}
    </section>
  );
}
