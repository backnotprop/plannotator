/**
 * An agent-curated super thread's list (quietList.ts `curatedShown`), drawn by InboxList:
 *
 * - `CuratedLine`, above the rows: one plain line while the agent cannot read (its session ended, or a new agent could
 *   not start: events land as they are meanwhile) with Settings, or while the hourly cap holds events back ("N events
 *   wait for <agent>", `counts.capped`: never the ones about to go with the next batch) with "Read them now". Nothing
 *   otherwise.
 * - `QuietBand`, under the brought threads: "Handled quietly · N" (the server's total; "Handled quietly today · N"
 *   from a server without one), the list's own band, and one row per entry of the quiet list (the list's three-line
 *   row: the source's mark and the super thread's name, the time; the event's one line; the agent's why). A press
 *   opens the entry in the pane (QuietPane.tsx); "Bring to Inbox" shows on the row under the pointer or the
 *   keyboard, and on the open one. A read that fails says so in a plain line: the first page with Try again, a Show
 *   more under which its button stays.
 *
 * Every server read goes through curateApi.ts. Off (the switch), or any other list: nothing.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { inboxLaunchNotReadyWords } from '@plannotator/core/inbox-launch-ready';
import { formatCount } from '@plannotator/core/inbox-format';
import { Icon } from '../icons';
import { shortTime } from '../format';
import { GroupBand } from '../components/GroupBand';
import { QUIET, useSayListRows, type ListRowsGroup } from '../listRows';
import { useListFilter } from '../listFilter';
import { readRoute } from '../app/route';
import { hashOf, writeRoute } from '../app/writeRoute';
import { recordApp, SuperMark } from './rowLook';
import { useSuperOn } from './superOn';
import { useSuperCounts, useSuperThreads, type SuperRecord } from './superStore';
import { openSuperDialog } from './dialogState';
import { curateCountsOf, curateServer, readerPickOf, readerStateOf, type QuietEntry } from './curateApi';
import { InboxApiError } from '../apiError';
import { curatedShown, openQuietEntry, quietOpenId, useQuietOpen } from './quietList';
import { superErrorWords } from './superInput';
import { byName, readerName, useReaderName } from './readerName';
import { SUPER_WORDS as W } from './words';

const PAGE = 20;

/** Its header is a stop of the list's keys; its entries are no threads. */
const sayBand = (): readonly ListRowsGroup[] => [{ at: QUIET, name: W.quietBand, head: 'band', ids: [] }];
const sayNothing = (): readonly ListRowsGroup[] => [];

/** `newer`, then the entries of `older` it does not already hold (by id). */
const withOlder = (newer: readonly QuietEntry[], older: readonly QuietEntry[]): QuietEntry[] => {
  const ids = new Set(newer.map((e) => e.id));
  return [...newer, ...older.filter((e) => !ids.has(e.id))];
};

/** The list's agent-curated super thread, or null (the switch off, or any other list). */
function useCurated(): SuperRecord | null {
  const on = useSuperOn();
  const [filter] = useListFilter();
  const { records } = useSuperThreads(on && (filter.supers?.length ?? 0) === 1);
  return on ? curatedShown(filter.supers, records) : null;
}

// A bring or a read asks the band to read the quiet list again (the entry has left it).
let epoch = 0;
const epochListeners = new Set<() => void>();
const bumpQuiet = () => {
  epoch += 1;
  for (const listener of [...epochListeners]) listener();
};
const useQuietEpoch = () =>
  useSyncExternalStore(
    (listener) => (epochListeners.add(listener), () => void epochListeners.delete(listener)),
    () => epoch,
    () => 0,
  );

// The entries a bring took out of the quiet list (brought, or already gone): the band drops them from pages it keeps.
const gone = new Set<string>();
// The entries whose bring is on its way: a second press (the row's, the pane's, or the same twice) sends nothing.
const bringing = new Set<string>();

/**
 * Bring to Inbox: the entry becomes a thread, which opens in its place; a failure says so and the entry stays. An
 * entry already gone (brought elsewhere, or trimmed: `super_quiet_not_found`) closes and leaves the band, saying
 * nothing. An answer that comes after the person opened another entry leaves them where they are.
 */
export async function bringQuiet(superId: string, entry: QuietEntry): Promise<string | null> {
  if (bringing.has(entry.id)) return null;
  bringing.add(entry.id);
  const was = quietOpenId();
  // The thread open at the press: one opened from the list meanwhile is where the person went, and stays.
  const threadWas = readRoute().thread;
  const left = () => {
    gone.add(entry.id);
    if (quietOpenId() === entry.id) openQuietEntry(null);
    bumpQuiet();
  };
  try {
    const { thread_id } = await curateServer().bring(superId, entry.id);
    const now = quietOpenId();
    left();
    if (now === entry.id || (now === was && readRoute().thread === threadWas)) window.location.hash = hashOf({ ...readRoute(), thread: thread_id });
    return null;
  } catch (error) {
    if (error instanceof InboxApiError && error.code === 'super_quiet_not_found') {
      left();
      return null;
    }
    return superErrorWords(error);
  } finally {
    bringing.delete(entry.id);
  }
}

export function CuratedLine() {
  const record = useCurated();
  return record ? <CuratedLineOf record={record} /> : null;
}

function CuratedLineOf({ record }: { record: SuperRecord }) {
  const counts = curateCountsOf(useSuperCounts(record.id));
  const state = readerStateOf(record);
  const name = useReaderName(record);
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  // A failure is about the events held then: once the held count changes (drained, or held again later), it is gone.
  useEffect(() => setFailed(false), [counts.capped]);
  const pick = readerPickOf(record);
  if (state.state !== 'ok') {
    const words = state.state === 'ended' ? W.readerEnded : W.readerCantStart(inboxLaunchNotReadyWords({ agent: readerName(record), code: state.code ?? 'unknown', machine: null }).line);
    return (
      <p className="ib-away sp-qstate" data-super-curated-state={state.state}>
        <Icon name="warn" size={14} />
        <span>{words}</span>
        <button type="button" className="ib-btn ib-ghost sp-act" onClick={() => openSuperDialog({ kind: 'edit', id: record.id, name: record.name })} data-super-curated-act="settings">
          {W.settings}
        </button>
      </p>
    );
  }
  // Only the events the hourly cap holds back: never the ones about to go with the next batch (`waiting` counts those
  // too, and a line for them would come and go above the rows for every normal batch).
  if (counts.capped === 0 || !pick) return null;
  const readNow = async () => {
    setFailed(false);
    setAsking(true);
    try {
      await curateServer().readNow(record.id);
      bumpQuiet();
    } catch {
      setFailed(true);
    } finally {
      setAsking(false);
    }
  };
  return (
    <p className="ib-away sp-qstate" data-super-curated-state="waiting">
      <Icon name="clock" size={14} />
      <span>{failed ? W.readNowFailed : W.waiting(counts.capped, name)}</span>
      <button type="button" className="ib-btn ib-ghost sp-act" disabled={asking} onClick={() => void readNow()} data-super-read-now="">
        {W.readNow}
      </button>
    </p>
  );
}

export function QuietBand({ selected }: { selected: string | null }) {
  const record = useCurated();
  // A thread opened from the list takes the pane: the open entry closes. So does leaving this list.
  useEffect(() => {
    if (selected) openQuietEntry(null);
  }, [selected]);
  useEffect(() => () => openQuietEntry(null), [record?.id]);
  return record ? <QuietBandOf record={record} /> : null;
}

function QuietBandOf({ record }: { record: SuperRecord }) {
  const counts = curateCountsOf(useSuperCounts(record.id));
  const reread = useQuietEpoch();
  const shown = useQuietOpen();
  const [page, setPage] = useState<{ id: string; items: QuietEntry[]; next: string | null } | null>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState(true);
  const [failed, setFailed] = useState<{ id: string; words: string } | null>(null);
  // A read that failed says so: the first page (with Try again, `retry` reads it again), or a Show more (its button stays).
  const [unread, setUnread] = useState<{ id: string; more: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const reader = useReaderName(record);
  const total = counts.quietTotal ?? counts.quiet;
  useEffect(() => {
    let live = true;
    curateServer()
      .quiet(record.id, null, PAGE)
      .then(
        // A fresh first page joins the pages Show more already read (they stay, past it, with their own next; an
        // entry a bring took out does not come back with them).
        (read) => {
          if (!live) return;
          setUnread((had) => (had?.more ? had : null));
          setPage((had) =>
            had?.id === record.id && read.next !== null ? { id: record.id, items: withOlder(read.items, had.items.filter((e) => !gone.has(e.id))), next: had.next } : { id: record.id, ...read },
          );
        },
        // A read again that fails keeps the entries already shown; with none, the band says it could not read them.
        () => live && setUnread((had) => (had?.more ? had : { id: record.id, more: false })),
      );
    return () => {
      live = false;
    };
  }, [record.id, reread, total, retry]);
  const items = page?.id === record.id ? page.items : [];
  const said = unread?.id === record.id && (unread.more || items.length === 0) ? unread : null;
  useSayListRows('quiet', items.length === 0 && !said ? sayNothing : sayBand);
  if (items.length === 0 && !said) return null;
  const by = (entry: QuietEntry) => byName(entry.by, record, reader);
  const showMore = async () => {
    if (!page?.next) return;
    setMore(true);
    setUnread(null);
    try {
      const read = await curateServer().quiet(record.id, page.next, PAGE);
      setPage({ id: record.id, items: withOlder(page.items, read.items), next: read.next });
    } catch {
      setUnread({ id: record.id, more: true });
    } finally {
      setMore(false);
    }
  };
  const bring = async (entry: QuietEntry) => {
    setFailed(null);
    const words = await bringQuiet(record.id, entry);
    if (words) setFailed({ id: entry.id, words });
  };
  const openEntry = (entry: QuietEntry) => {
    openQuietEntry({ superId: record.id, entry, by: by(entry) });
    const route = readRoute();
    if (route.thread) writeRoute({ ...route, thread: null });
  };
  return (
    <div className="ib-group sp-quiet" role="group" aria-label={W.quietBand} data-super-quiet={record.id}>
      <GroupBand open={open} onToggle={() => setOpen((was) => !was)}>
        {/* The server's total; an older server's today's count, said as today's: never the rows loaded so far. */}
        {counts.quietTotal !== null ? W.quietBand : W.quietBandToday} <span className="ib-n">{formatCount(total)}</span>
      </GroupBand>
      {open && said && !said.more && (
        <p className="ib-away sp-qstate" data-super-quiet-unread="">
          <span>{W.quietUnread}</span>
          <button type="button" className="ib-btn ib-ghost sp-act" onClick={() => setRetry((n) => n + 1)} data-super-quiet-retry="">
            {W.tryAgain}
          </button>
        </p>
      )}
      {open &&
        items.map((entry) => {
          const on = shown?.entry.id === entry.id;
          return (
            <div key={entry.id} className="sp-qrow" data-open={on ? '' : undefined}>
              <button type="button" className={`ib-nrow${on ? ' ib-sel' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => openEntry(entry)} data-super-quiet-entry={entry.id}>
                <div className="ib-l1">
                  <span className="ib-from sp-qfrom">
                    <span className="ib-atile" aria-hidden="true">
                      <SuperMark source={entry.source} icon={record.icon} {...recordApp(record)} size={14} />
                    </span>
                    <span className="ib-p" dir="auto">
                      {record.name}
                    </span>
                  </span>
                  <span className="ib-t">{shortTime(entry.at)}</span>
                </div>
                <div className="ib-l2">
                  <span className="ib-title" dir="auto">
                    {entry.title}
                  </span>
                </div>
                <div className="ib-l3">
                  <span className={failed?.id === entry.id ? 'ib-pv sp-bad' : 'ib-pv'} dir="auto">
                    {failed?.id === entry.id ? failed.words : entry.why}
                  </span>
                </div>
              </button>
              <button type="button" className="sp-qbring" onClick={() => void bring(entry)} data-super-bring-entry={entry.id}>
                <Icon name="arrowUp" size={13} />
                {W.bringToInbox}
              </button>
            </div>
          );
        })}
      {open && said?.more && (
        <p className="ib-away sp-qstate" data-super-quiet-unread="more">
          <span>{W.quietMoreUnread}</span>
        </p>
      )}
      {open && page?.next && (
        <button type="button" className="ib-btn ib-ghost sp-qmore" disabled={more} onClick={() => void showMore()} data-super-quiet-more="">
          {W.recentMore}
        </button>
      )}
    </div>
  );
}
