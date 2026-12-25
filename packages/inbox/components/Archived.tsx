import { useCallback, useEffect, useRef, useState } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxApi, type ArchivedModel } from '../api';
import { useListLook } from '../listLook';
import { rowMachine, type MachinesModel } from '../machines';
import { AwayLines } from '../parts/ListContext';
import { projectMachineLabels } from '../projectLabels';
import { dayWords, formatCount, plural } from '../format';
import { rowAgentName, rowWho } from '../scriptAuthor';
import { AuthorMark, Icon } from '../icons';
import { Tip } from './Tip';
import { shipItOn } from '@plannotator/core/inbox-ship-it';

/** Rows the block reads at a time ("Show more" reads the next ones). The server allows up to 200 per read. */
export const ARCHIVED_PAGE = 50;
const READ_MAX = 200;

export interface ArchivedBlockProps {
  /**
   * Where the stores stand as the window last read them (`archivedKey`): when one moves (an agent
   * wrote, the person archived from a thread, a linked computer woke), the block reads again.
   */
  refreshKey: string | null;
  /** The linked computers: their archived threads are listed too. */
  machines: MachinesModel;
  /**
   * Unarchive: the thread goes back to the list, in whatever section its
   * state puts it, and the window opens it there. Resolves false when the
   * Inbox refused (the window has already said why), so the row stays.
   */
  onUnarchive: (row: InboxListRow) => Promise<boolean>;
}

interface Loaded {
  projects: ArchivedModel['projects'];
  total: number;
  rows: InboxListRow[];
  /** More are archived than could be read now: their computer is away. */
  short: boolean;
  /** This Inbox's alone, while the linked computers answer: it never says "Nothing archived". */
  partial: boolean;
}

const newRows = (had: readonly InboxListRow[], page: readonly InboxListRow[]) => {
  const seen = new Set(had.map((row) => row.thread_id));
  return page.filter((row) => !seen.has(row.thread_id));
};

/** Read the first `count` archived rows, as many reads as the server's page limit needs. */
async function readArchived(count: number, machines: boolean): Promise<Loaded> {
  const rows: InboxListRow[] = [];
  let model: ArchivedModel;
  let read = 0;
  do {
    model = await inboxApi.archived({ offset: read, limit: Math.min(READ_MAX, count - read), machines });
    rows.push(...newRows(rows, model.threads));
    read += model.threads.length;
  } while (read < count && read < model.total && model.threads.length > 0);
  return { projects: model.projects, total: model.total, rows, short: read < Math.min(count, model.total), partial: false };
}

/** One archived thread: no project label, since a header names it when several projects have some, or its computer. */
function ArchivedRow({ row, away, busy, onUnarchive }: { row: InboxListRow; away: boolean; busy: boolean; onUnarchive: () => void }) {
  const subject = row.subject ?? '(no subject)';
  return (
    <li className="ib-srow ib-arcrow" data-archived-thread={row.thread_id} data-away={away ? '' : undefined}>
      <AuthorMark author={rowWho(row, row.author)} />
      <span className="ib-arcinfo">
        <span className="ib-arcsub">
          {row.thread_name && (
            <span className="ib-key">
              <Tip content={row.thread_name} cut>
                <span className="ib-keyt" dir="auto">{row.thread_name}</span>
              </Tip>
            </span>
          )}
          <Tip content={subject} cut>
            <span className="ib-st" dir="auto">{subject}</span>
          </Tip>
        </span>
        <span className="ib-d">
          {/* Ship it (core inbox-ship-it.ts): archived while it ships, or shipped. */}
          {rowAgentName(row, row.author)} · {row.ship_it?.shipped ? 'Shipped' : shipItOn(row.ship_it) ? 'Shipping · Archived' : 'Archived'} {row.resolved_at ? dayWords(row.resolved_at) : ''} · {plural(row.message_count, 'message')}
        </span>
      </span>
      <span className="ib-r">
        <button
          type="button"
          className="ib-btn ib-sm"
          disabled={busy}
          aria-label={`Unarchive ${subject}`}
          data-archived-unarchive=""
          onClick={onUnarchive}
        >
          Unarchive
        </button>
      </span>
    </li>
  );
}

/** The loaded rows grouped by project, a group per project in the order its newest archived row appears. */
function groupByProject(rows: readonly InboxListRow[]): { id: string; name: string; rows: InboxListRow[] }[] {
  const groups = new Map<string, { id: string; name: string; rows: InboxListRow[] }>();
  for (const row of rows) {
    const group = groups.get(row.project.id) ?? { id: row.project.id, name: row.project.name, rows: [] };
    group.rows.push(row);
    groups.set(row.project.id, group);
  }
  return [...groups.values()];
}

/** Each project's name, a linked computer's with that computer, by the rule the list's rows follow. */
function projectNamesOf(projects: ArchivedModel['projects'], machines: MachinesModel, short: boolean): Map<string, string> {
  const groups = new Map<string, Map<string, string>>();
  for (const { id, name, machine = '' } of projects) groups.set(machine, (groups.get(machine) ?? new Map<string, string>()).set(id, name));
  return projectMachineLabels([...groups].map(([machine, names]) => ({ names, machine: machines.names.get(machine) })), short);
}

/**
 * Settings → Archived (owner ruling 2026-10-12; drawn as the Archived
 * section of the design of record `.product/approved/inbox-settings-tabs/`,
 * whose heading and lede the section supplies): archived threads leave
 * the list altogether and are listed here, newest archived first. When
 * several projects have some, the rows sit under a small header per project
 * with its count ("billing · 2"); a linked computer's always do, named as the
 * list's rows name them ("billing · Laptop"). Unarchive puts the thread back in the list
 * and opens it there.
 */
export function ArchivedBlock({ refreshKey, machines, onUnarchive }: ArchivedBlockProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  // How many rows the person has asked to see: a refresh reads that many again.
  const want = useRef(ARCHIVED_PAGE);
  const generation = useRef(0);
  const merged = machines.linked.length > 0;
  const [look] = useListLook();

  const load = useCallback(async () => {
    const mine = ++generation.current;
    try {
      // This Inbox's own first, so a slow computer does not hold them back.
      if (merged) void readArchived(want.current, false).then((own) => mine === generation.current && setLoaded((current) => current ?? { ...own, partial: true }), () => {});
      const next = await readArchived(want.current, merged);
      if (mine !== generation.current) return;
      setLoaded(next);
      setError(null);
    } catch (cause) {
      if (mine === generation.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [merged]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const showMore = async () => {
    if (!loaded) return;
    setMore(true);
    try {
      const page = await inboxApi.archived({ offset: loaded.rows.length, limit: ARCHIVED_PAGE, machines: merged });
      const rows = [...loaded.rows, ...newRows(loaded.rows, page.threads)];
      want.current = Math.max(want.current, rows.length);
      setLoaded({ projects: page.projects, total: page.total, rows, short: page.threads.length < Math.min(ARCHIVED_PAGE, page.total - loaded.rows.length), partial: false });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setMore(false);
    }
  };

  const unarchive = async (row: InboxListRow) => {
    setBusy(row.thread_id);
    const done = await onUnarchive(row);
    setBusy(null);
    if (!done) {
      if (row.machine) void load();
      return;
    }
    // The window has usually moved to the thread by now; if not, the row leaves here.
    setLoaded((current) =>
      current
        ? {
            ...current,
            projects: current.projects
              .map((p) => (p.id === row.project.id ? { ...p, archived: p.archived - 1 } : p))
              .filter((p) => p.archived > 0),
            total: Math.max(0, current.total - 1),
            rows: current.rows.filter((r) => r.thread_id !== row.thread_id),
          }
        : current,
    );
  };

  const grouped = (loaded?.projects.length ?? 0) > 1 || !!loaded?.rows.some((row) => rowMachine(row, machines));
  const names = projectNamesOf(loaded?.projects ?? [], machines, look.hideMachineNames);
  const left = loaded ? loaded.total - loaded.rows.length : 0;
  const renderRows = (rows: readonly InboxListRow[], label: string) => (
    <ul className="ib-arclist ib-card" aria-label={label}>
      {rows.map((row) => (
        <ArchivedRow key={row.thread_id} row={row} away={machines.away.has(row.machine ?? '')} busy={busy !== null} onUnarchive={() => void unarchive(row)} />
      ))}
    </ul>
  );
  return (
    <div className="ib-arcblock" data-settings-archived={loaded ? loaded.total : ''}>
      <AwayLines machines={machines} />
      {loaded && loaded.total > 0 && (
        <p className="ib-arcnone" data-archived-count="">
          {plural(loaded.total, 'archived thread')}
        </p>
      )}
      {loaded && !loaded.partial && refreshKey !== null && loaded.total === 0 && (
        <div className="ib-card ib-sempty" data-archived-empty="">
          <Icon name="archive" />
          Nothing archived. Archive a thread from its header to move it here.
        </div>
      )}
      {loaded && loaded.rows.length > 0 && !grouped && renderRows(loaded.rows, 'Archived threads')}
      {loaded &&
        grouped &&
        groupByProject(loaded.rows).map((group) => {
          const count = loaded.projects.find((p) => p.id === group.id)?.archived ?? group.rows.length;
          const name = names.get(group.id) ?? group.name;
          return (
            <section key={group.id} className="ib-arcgroup" data-archived-group={group.id} aria-label={`${name}, ${plural(count, 'archived thread')}`}>
              <h3 className="ib-arcghead">
                <span dir="auto">{name}</span> <span className="ib-d">· {formatCount(count)}</span>
              </h3>
              {renderRows(group.rows, `Archived in ${name}`)}
            </section>
          );
        })}
      {loaded && left > 0 && (
        <div className="ib-srow">
          <span className="ib-d" data-archived-shown="">
            Showing {formatCount(loaded.rows.length)} of {formatCount(loaded.total)}
          </span>
          {!loaded.short && <span className="ib-r">
            <button type="button" className="ib-btn ib-sm" disabled={more} data-archived-more="" onClick={() => void showMore()}>
              Show {Math.min(ARCHIVED_PAGE, left)} more
            </button>
          </span>}
        </div>
      )}
      {error && <div className="ib-error">{error}</div>}
    </div>
  );
}
