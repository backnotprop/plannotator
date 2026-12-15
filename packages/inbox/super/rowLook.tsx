/**
 * A super thread's row in the main Inbox list (owner: "rows mixed into the main list like any thread"): its mark
 * (GitHub's, or the icon the person picked) where the agents' marks sit, its name where the project sits, and how
 * many events a thread holds when more than one. Nothing else about the row changes.
 *
 * The owner's one hard rule: "really great performance; can't bottleneck the UI". The row carries its own summary
 * (`InboxListRow.super`, the server's), so the look is one field read per row: no read of the records, no scan, no
 * subscription per row. The drawn row is kept per row object (a WeakMap), so a list that draws again with the same
 * rows hands the memoized rows the same objects. Off (the switch), the row is returned untouched.
 */
import type { ReactNode } from 'react';
import type { InboxListRow, InboxListRowSuper, InboxSuperEventMeta } from '@plannotator/core/inbox-types';
import { useSuperOn } from './superOn';
import { formatCount } from '@plannotator/core/inbox-format';
import { isSourceMarkId, SOURCE_MARK_IDS, SOURCE_NAMES, sourceMark, type SourceMarkId } from '@plannotator/ui/components/icons/SourceMarks';
import { AppLogo, LetterTile } from './AppLogo';

/** A drawn row that `superLook` marked: the field is the window's own (no server sends it), so a memoized row that compares rows by value draws again when the switch turns. */
type SuperLookRow = InboxListRow & { super_look?: true };
const looks = new WeakMap<InboxListRow, InboxListRow>();

/** The icons a super thread can take (the dialog's choice): a source's own logo, never a generic glyph. */
export const SUPER_ICONS: readonly SourceMarkId[] = SOURCE_MARK_IDS;

/** A source's own name ("GitHub"), or null for a source without a mark. */
export const superSourceName = (source: string | null | undefined): string | null => (isSourceMarkId(source) ? SOURCE_NAMES[source] : null);

/** The row as the list draws it: unchanged unless the switch is on and the row is a super thread's. */
export function superLook(row: InboxListRow, on: boolean): InboxListRow {
  if (!on || !row.super) return row;
  const had = looks.get(row);
  if (had) return had;
  const look: SuperLookRow = { ...row, super_look: true };
  looks.set(row, look);
  return look;
}

/** The super thread a drawn row belongs to (only a row `superLook` marked, so only while the switch is on). */
export const superOf = (row: InboxListRow): InboxListRowSuper | undefined => ((row as SuperLookRow).super_look ? row.super : undefined);

/** The mark's inputs: a super thread's source, its picked icon, and the Composio app it watches (slug, name). */
export interface SuperMarkOf {
  source?: string | null;
  icon?: string | null;
  toolkit?: string | null;
  name?: string | null;
  /** The app list's answer: false when the app has no logo (no request is made). */
  logo?: boolean;
}

/**
 * The mark of a super thread: the logo the person picked for it (another source's), else its source's own logo, else
 * the Composio app's own logo (AppLogo.tsx: the server's cached logo over a letter tile), else a letter tile. Never a
 * generic glyph. An icon that names no source (an older generic pick) counts as none.
 */
export function SuperMark({ source, icon, toolkit, name, logo, size = 14 }: SuperMarkOf & { size?: number }) {
  const own = isSourceMarkId(icon) ? icon : isSourceMarkId(source) ? source : isSourceMarkId(toolkit) ? toolkit : null;
  if (own) return sourceMark(own, { size });
  if (toolkit) return <AppLogo slug={toolkit} name={name} size={size} logo={logo} />;
  return <LetterTile seed={source ?? name ?? ''} name={name} size={size} />;
}

/** The Composio app a super thread record watches, for its mark. */
export const recordApp = (record: { triggers?: readonly { kind: string; toolkit?: string; toolkit_name?: string }[] } | null | undefined): { toolkit?: string; name?: string } => {
  // A watch of an app shows that app's mark too.
  const app = record?.triggers?.find((t) => (t.kind === 'composio' || t.kind === 'watch') && !!t.toolkit);
  return app?.toolkit ? { toolkit: app.toolkit, name: app.toolkit_name ?? app.toolkit } : {};
};

/**
 * A super thread event's mark at the head of its message (parts/MessageHead.tsx), in the agents' mark box: drawn only
 * for a message the server wrote as a super thread's event (`super_event`) while the switch is on, so an agent whose
 * host happens to be named "github" keeps its ordinary mark. Off: `otherwise`, the mark it had before.
 */
export function SuperMessageMark({ event, otherwise }: { event: Pick<InboxSuperEventMeta, 'source' | 'icon' | 'toolkit' | 'toolkit_name'>; otherwise: ReactNode }) {
  if (!useSuperOn()) return otherwise;
  return (
    <span className="ib-mk ib-big" data-super-mark={event.source}>
      <SuperMark source={event.source} icon={event.icon} toolkit={event.toolkit} name={event.toolkit_name} size={17} />
    </span>
  );
}

/** The sender's tile in a row: the super thread's mark in place of the agents' marks. */
export function SuperTile({ row }: { row: InboxListRow }) {
  const s = superOf(row);
  if (!s) return null;
  return (
    <span className="sp-tile" role="img" aria-label={superSourceName(s.source) ?? s.toolkit_name ?? 'Super thread'} data-super-tile={s.source ?? ''}>
      <SuperMark source={s.source} icon={s.icon} toolkit={s.toolkit} name={s.toolkit_name} size={s.toolkit && !isSourceMarkId(s.toolkit) ? 16 : 13} />
    </span>
  );
}

/** How many events the thread holds, when more than one (a rolling thread's running count). */
export function SuperCount({ row }: { row: InboxListRow }) {
  const n = superOf(row)?.event_count ?? 0;
  if (n <= 1) return null;
  return (
    <span className="sp-count" data-super-count={n}>
      {formatCount(n)}
      <span className="ib-sr"> events</span>
    </span>
  );
}

/** One super thread as the window's rows show it: its rows' unread count and its events today. */
export interface SuperRowStats {
  id: string;
  name: string;
  source?: string;
  icon?: string;
  /** The Composio app it watches (slug, name), for its mark. */
  toolkit?: string;
  toolkit_name?: string;
  /** The apps it is focused on beside its source's (the record's `apps`), once the records are read. */
  apps?: readonly { toolkit: string; toolkit_name?: string }[];
  /** Rows of this super thread drawn bold (`unread`). */
  unread: number;
  /** Events in its rows that last changed today. */
  today: number;
}

/**
 * Every super thread the rows name, by id: one pass over the rows (the sidebar group and the thread's top line read it
 * per list change, never per row). `dayStart`: this midnight, in ms.
 */
export function superRowStats(rows: readonly InboxListRow[], dayStart: number): Map<string, SuperRowStats> {
  const out = new Map<string, SuperRowStats>();
  for (const row of rows) {
    const s = row.super;
    if (!s) continue;
    let stats = out.get(s.id);
    if (!stats) {
      stats = { id: s.id, name: s.name ?? 'Super thread', ...(s.source ? { source: s.source } : {}), ...(s.icon ? { icon: s.icon } : {}), ...(s.toolkit ? { toolkit: s.toolkit, toolkit_name: s.toolkit_name ?? s.toolkit } : {}), unread: 0, today: 0 };
      out.set(s.id, stats);
    }
    if (row.unread) stats.unread += 1;
    if (Date.parse(row.last_at) >= dayStart) stats.today += Math.max(1, s.event_count ?? 1);
  }
  return out;
}

/** This midnight (local), in ms. */
export function todayStart(now = Date.now()): number {
  const at = new Date(now);
  at.setHours(0, 0, 0, 0);
  return at.getTime();
}
