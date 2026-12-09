/**
 * An agent-curated super thread's list (quietList.ts `curatedShown`), drawn by InboxList:
 *
 * - `CuratedLine`, above the rows: one plain line while the agent cannot read (its session ended, or a new agent could
 *   not start: events land as they are meanwhile) with Settings, or while events wait over the hourly cap ("Waiting ·
 *   N") with "Read them now". Nothing otherwise.
 * - `QuietBand`, under the brought threads: "Handled quietly · N", the list's own band, and one row per entry of the
 *   quiet list (the list's three-line row: the source's mark and the super thread's name, the time; the event's one
 *   line; the agent's why). A press opens the entry in the pane (QuietPane.tsx); "Bring to Inbox" shows on the row
 *   under the pointer or the keyboard, and on the open one.
 *
 * Every server read goes through curateApi.ts. Off (the switch), or any other list: nothing.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { inboxHostName } from '@plannotator/core/inbox-types';
import { inboxLaunchNotReadyWords } from '@plannotator/core/inbox-launch-ready';
import { formatCount } from '@plannotator/core/inbox-format';
import { Icon } from '../icons';
import { shortTime } from '../format';
import { GroupBand } from '../components/GroupBand';
import { useListFilter } from '../listFilter';
import { readRoute } from '../app/route';
import { hashOf } from '../app/writeRoute';
import { recordApp, SuperMark } from './rowLook';
import { useSuperOn } from './superOn';
import { useSuperCounts, useSuperThreads, type SuperRecord } from './superStore';
import { openSuperDialog } from './dialogState';
import { curateCountsOf, curateServer, readerPickOf, readerStateOf, type QuietEntry } from './curateApi';
import { InboxApiError } from '../apiError';
import { curatedShown, openQuietEntry, quietOpenId, useQuietOpen } from './quietList';
import { superErrorWords } from './superInput';
import { SUPER_WORDS as W } from './words';

const PAGE = 20;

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

/** The agent's name: the quiet list's own, else the record's reader (a session's host, or the new agent). */
export function readerName(record: SuperRecord): string {
  const pick = readerPickOf(record);
  return pick ? inboxHostName(pick.kind === 'session' ? pick.host : pick.agent) : '';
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
  const left = () => {
    gone.add(entry.id);
    if (quietOpenId() === entry.id) openQuietEntry(null);
    bumpQuiet();
  };
  try {
    const { thread_id } = await curateServer().bring(superId, entry.id);
    const now = quietOpenId();
    left();
    if (now === entry.id || now === was) window.location.hash = hashOf({ ...readRoute(), thread: thread_id });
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
  const [said, setSaid] = useState<string | null>(null);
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
  if (counts.waiting === 0 || !pick) return null;
  const readNow = async () => {
    try {
      await curateServer().readNow(record.id);
      bumpQuiet();
    } catch (error) {
      setSaid(superErrorWords(error));
    }
  };
  return (
    <p className="ib-away sp-qstate" data-super-curated-state="waiting">
      <Icon name="clock" size={14} />
      <span>{said ?? W.waiting(counts.waiting)}</span>
      {!said && (
        <button type="button" className="ib-btn ib-ghost sp-act" onClick={() => void readNow()} data-super-read-now="">
          {W.readNow}
        </button>
      )}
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
  useEffect(() => {
    let live = true;
    curateServer()
      .quiet(record.id, null, PAGE)
      .then(
        // A fresh first page joins the pages Show more already read (they stay, past it, with their own next; an
        // entry a bring took out does not come back with them).
        (read) =>
          live &&
          setPage((had) =>
            had?.id === record.id && read.next !== null ? { id: record.id, items: withOlder(read.items, had.items.filter((e) => !gone.has(e.id))), next: had.next } : { id: record.id, ...read },
          ),
        () => live && setPage((had) => (had?.id === record.id ? had : { id: record.id, items: [], next: null })),
      );
    return () => {
      live = false;
    };
  }, [record.id, reread, counts.quiet]);
  const items = page?.id === record.id ? page.items : [];
  if (items.length === 0) return null;
  const by = (entry: QuietEntry) => entry.by?.name ?? readerName(record);
  const showMore = async () => {
    if (!page?.next) return;
    setMore(true);
    try {
      const read = await curateServer().quiet(record.id, page.next, PAGE);
      setPage({ id: record.id, items: withOlder(page.items, read.items), next: read.next });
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
    if (route.thread) window.location.hash = hashOf({ ...route, thread: null });
  };
  return (
    <div className="ib-group sp-quiet" role="group" aria-label={W.quietBand} data-super-quiet={record.id}>
      <GroupBand open={open} onToggle={() => setOpen((was) => !was)}>
        {W.quietBand} <span className="ib-n">{formatCount(Math.max(counts.quiet, items.length))}</span>
      </GroupBand>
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
      {open && page?.next && (
        <button type="button" className="ib-btn ib-ghost sp-qmore" disabled={more} onClick={() => void showMore()} data-super-quiet-more="">
          {W.recentMore}
        </button>
      )}
    </div>
  );
}
