import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { GivenRowMarks, RowAvatar, useAvatarRow, useListAvatarRow } from './rowMarks';
import { inboxListShortcuts } from '../shortcuts/list.shortcuts';
import { shortcutAria, useShortcutAria, withShortcut } from '../shortcuts/hint';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import { inboxAppShortcuts } from '../shortcuts/app.shortcuts';
import { inboxRowArchived, type InboxListGroupId, type InboxListRow, type InboxListSection } from '@plannotator/core/inbox-types';
import { QueueStart } from '../decisions/entry';
import { foldedBand } from '../held';
import { RowTagName, rowTintOf, tintProps, type ListTagColours, type RowTintProps } from '../parts/RowTint';
import { BandCount } from './DoneEnd';
import { isTextCut, ProjectTipText, Tip } from './Tip'; import { ProjectName } from './ProjectName';
import { RowTip } from './RowTip';
import { Icon } from '../icons';
import { PinMark, PinnedWords } from '../parts/RowPin';
import { notePressPointer, pressRow } from '../starPress';
import { ListColumnEdge } from '../shell/ListColumnEdge';
import { PhoneSidebarTrigger, useSidebar } from '../shell/sidebar';
import { useNarrowerThan } from '../narrower';
import { restingLook, rowLabel, scheduledLook, scheduledOf, superLook, superOf, useScheduled, useSuperOn } from '../scheduled/rowLook';
import { HeldNoticeLine, HeldNoticeSaid, noticeLines, type ListNotice } from './HeldNoticeLine';
import { listBarShows } from '../listNewState';
import { useStraightInShow } from '../data/actions/straightIn';
import { ThreadRowMenu, bandMenuId, useRowDragA11y } from './RowMenu';
import type { RowMenuAction } from '../rowMenu';
import { WaitWords, rowHasBadge } from './RowBadge';
import { rowStatus } from './RowStatus';
import { attachPullToRefresh } from '../pullRefresh';
import { RowSwipeLayer, useRowSwipe } from './RowSwipeLayer';
import { leadEmpty } from './rowLead';
import { LeadLine } from './LeadLine';
import { RowPlace } from './rowWriters';
import { OpenReasons, PriorityRow } from '../priorityView/PriorityRow';
import { TidyMenu, type TidyController } from './Tidy';
import { useDesktopHeadFold } from '../shell/WindowStrip';
import { ListHeadSearchCompose } from '../parts/ListHeadSearchCompose';
import { ListFilterButton, ViewSwitchBar, ListViewSaid, useTitleFilterList, type ListFilterSource } from './ListFilter';
import { machineTakes, takesPriority, type MachinesModel } from '../machines';
import { listLookClasses, useListLook } from '../listLook';
import { flatRows, useListSections, useListView, type ListPlaces, type ListSort } from '../listView';
import { useStarredAbove } from '../starredPills';
import { StarredPills } from './StarredPills';
import type { PinnedAction } from './PinnedRow';
import { useListGroups } from '../listGroups';
import type { ListEdge, UnseenRow } from '../showLight';
import { ListNewPill } from './ListNewPill';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { bareKeyAllowed, isComposingKey, keyboardFocused, keyTarget, modalOpen } from '../shortcuts/guards';
import { listKeyTarget, LIST_STOPS, type ListMove } from '../listKeys';
import { useKeyboardFocus } from './useKeyboardFocus';
import { sameListRow, type ListRowProps } from './listRowProps';
import { useListPicks } from './useListPicks';
import { PickBox, PickMark } from './PickBar';
import type { BulkWrites } from '../bulkWrites';
import { FoldedBlocker, GroupBand, newSince } from './GroupBand';
import { QuietBand } from '../super/QuietBand';
import { bandMenuOf, listMarkAllRows } from '../markAllRead';
import { AgentsList } from '../agentsView/AgentsList';
import { LineRow } from '../agentsView/LineRow';
import { useListPreview, cardOf, rowHasCard, SnoozedUntil, RowTime, ListRows, BadgeWords, subjectOf, sentWordsOf, titleOf, RowTitle, countWords, CountWords, ArchivedSaid, EndedMark, LineCount, OpenCounts, shownMarks, PreviewLine, RowWithAction } from './rowParts'; import { rowStepsLeft, StepsMark, StepsWords } from './RowSteps';
import { ArchivedGroup } from './ArchivedGroup';
import { BareRow } from './BareRow';
import { RegionBoundary } from '@plannotator/ui/components/RegionBoundary';
import type { ArchivedGroupHost } from '../data/actions/archivedGroup';
import { ListContext } from '../parts/ListContext';
import { useShowArchived } from '../showArchived';
import { filterThreadKinds, type ThreadKind, type ThreadVisibility } from '@plannotator/core/inbox-thread-visibility';
import { ListWindowContext, useListWindow } from '../listWindow/listWindow';
import { watchListMinute } from '../listMinute';
import { RowPullsMark } from '../threadPulls/ThreadPulls';
import { holdListRows, ListRowsStoreContext, makeListRows, SayListRows, type ListRowsGroup } from '../listRows';
import { useCoveredMarks } from '../agents/motion';
export { rowAgent, titleOf } from './rowParts';
export interface InboxListProps {
  /** Beside an open thread, a click on the list's edge hides the list (the thread in full screen); drag still resizes. Absent: the edge only resizes. */
  onHide?: () => void;
  title: string;
  decisionQueue?: ComponentProps<typeof QueueStart>;
  /** A tag shows its # before the title and its thread and project totals after it. */
  titleMark?: ReactNode;
  titleNote?: string | null;
  /** The project's folder, `~/src/billing-svc`, when one project is shown: in the title's tooltip, never drawn in the header. */
  path: string | null;
  sections: readonly InboxListSection[];
  threadVisibility?: { visible: ThreadVisibility; set: (kind: ThreadKind, on: boolean) => void };
  filtered: boolean; // One project shown, so rows drop the project label.
  /**
   * The window's name for each project (`windowProjectNames`): its folder, the parent added only when two
   * projects on screen share it. Absent, or a project not in it: the server's name.
   */
  projectNames?: ReadonlyMap<string, string>;
  /**
   * A pane is beside the list, a thread's or the empty thread panel's: a
   * column of its own width (380px, or wider where the person dragged its
   * edge), three-line rows until it is wide enough for the wide ones.
   */
  narrow: boolean;
  selectedThreadId: string | null;
  /**
   * The held list's line (HeldNoticeLine.tsx `ListNotice`): how many (held.ts `heldNotice`) and what came (newsWords.ts),
   * one line each, a long name cut with "…", the whole line then in a tooltip. The line sticks to the list's
   * top while it shows (listNewState.ts): held news has no other sign, and no pill.
   */
  notice: ListNotice | null;
  /** The line for news outside a project or filter view: Show all goes to the whole Inbox (newsWords.ts). */
  onShowAll?: () => void;
  /** The list is drawn but out of sight (a thread covers it: a phone, a stacked window, full screen): its pill waits. */
  covered?: boolean;
  /**
   * When the list on screen was last sorted whole (listView.ts `ListSort`): List keeps each row's place between
   * sorts, as the groups do. Absent: every render is a sort (a list that never holds, the tour).
   */
  sort?: ListSort;
  /** This page is older than the Inbox (StalePageNotice, stalePage.ts): at the list's top, above the notifications line. */
  stale?: ReactNode;
  /** The one-time notifications line (record 6.1), above everything else. */
  ask?: ReactNode;
  /** Show. It never scrolls the list. */
  onShowNew: () => void;
  /** The rows Show brought in that are not in view yet (showLight.ts): the pill counts them, and its press is `onGoNew`. */
  unseenNew?: readonly UnseenRow[];
  onGoNew?: (edge: ListEdge) => void;
  /**
   * The title, pressed, refreshes the list it names (click Inbox to refresh):
   * ↻ beside it on hover with the tooltip, one turn on a click. Absent: a plain heading.
   */
  onRefresh?: () => void;
  /**
   * Pull down to refresh, on a phone only (pullRefresh.ts): the same refresh as the title, its promise
   * settling when the read lands (the ↻ spins until then). Absent: no gesture.
   */
  onPullRefresh?: () => Promise<unknown>;
  /** A refresh of this list just ran: the title's icon turns once (the key restarts the turn). */
  refreshSpin?: number | null;
  onOpen: (row: InboxListRow) => void;
  /** The row's hover action (a row that waits on the person): Mark read, without opening it. Absent: no action. */
  onMarkRead?: (row: InboxListRow) => void;
  /** The row's hover action on a read row (markRead.ts `canMarkUnread`): Mark unread, in Mark read's place. Absent: none. */
  onMarkUnread?: (row: InboxListRow) => void;
  /** The row's hover action on a reply waiting on a busy agent that can take it now: Send now. Absent: no action. */
  onSendNow?: (row: InboxListRow) => void;
  /** A phone (phone.ts): the list fills the window and its rows are a mail app's. */
  phone?: boolean;
  /** The column's id: the Inbox's own list is `ib-list`, the skip link's target (App.tsx). */
  columnId?: string;
  /**
   * The live stream is dead (liveStream.ts): one quiet muted line under the list, "Reconnecting…" with its Reload
   * (ReconnectingLine.tsx), gone with the stream's next frame. The live region says it (App.tsx), so the line itself is not live.
   */
  reconnecting?: ReactNode;
  /** The project shown (null: every project). A phone opens another project's list at its top, as a mail app opens another mailbox. */
  scope?: string | null;
  /** Opens search: on a phone, the list header's search icon (inbox.css shows it there only). */
  onSearch?: (opener: HTMLElement) => void;
  /**
   * Opens compose: the list header's compose icon, on a phone beside search, and on a wider window at the
   * header's far right while the main sidebar (which has its own) is closed.
   */
  onCompose?: (opener: HTMLElement) => void;
  /** What an empty list says (one project whose threads are all archived). Drawn only while no row shows. */
  empty?: ReactNode;
  /**
   * The rows Show just brought in (new to the list, or moved or changed by an
   * agent): each lights up briefly where it landed (`data-lit`, inbox.css).
   */
  lit?: ReadonlySet<string>;
  /**
   * The row's right-click menu (Copy link, Copy thread ID, Mark read or
   * Mark unread, Archive). Absent: no menu, the browser's own.
   */
  onRowAction?: (row: InboxListRow, action: RowMenuAction) => unknown;
  /** The picks' actions (bulkWrites.ts): rows can be picked, from the row menu, the ⋮ or ⌘ / Shift and a click. Absent: no picking. */
  bulk?: BulkWrites;
  /** A press on a starred row's star. Absent (an older Inbox keeps no pins): the star is only a mark. */
  onUnstar?: (row: InboxListRow) => void;
  /** Snooze a row until a moment, from its menu (approval "inbox-snooze"). Absent (an older Inbox keeps no snoozes): no Snooze. */
  onSnooze?: (row: InboxListRow, until: string) => void;
  /** Whether a row can be snoozed (a linked machine on an older Inbox keeps no snoozes). Absent: every row can. */
  snoozesOf?: (row: InboxListRow) => boolean;
  /** The machine that must update before this row can be snoozed: Snooze stays, and says so. */
  snoozeBlockedOf?: (row: InboxListRow) => { name: string } | null;
  onSnoozeBlocked?: (row: InboxListRow) => void;
  /**
   * The threads pinned to the sidebar (approval "inbox-pinned-threads"): their
   * rows carry a small pin, and the row menu offers Pin or Unpin. Absent (an
   * older Inbox keeps no pins): neither.
   */
  pinned?: ReadonlySet<string>;
  /**
   * Tidy (2026-10-28): the header's ⋮ menu (Tidy, Refresh) and the run's line
   * at the top of the list. Absent: no menu.
   */
  tidy?: TidyController;
  /**
   * Linked machines (machines.ts): rows of a machine that is away are greyed, a line says since when ("MacBook
   * asleep since 10:42 AM"), and the ⋯ menu offers "Hide offline machines". No machine linked: none of it.
   */
  machines?: MachinesModel;
  /** The machine the list shows (the sidebar's filter): only its own line, if it is away. */
  machineScope?: string | null;
  hideAway?: boolean;
  onHideAway?: (hide: boolean) => void;
  /** The ⋮ menu's thread panel item (threadPanel.ts). Absent (a phone, the tour): no item. */
  threadPanel?: { on: boolean; onChange: (on: boolean) => void };
  /**
   * The person's look options (listLook.ts) and closed groups (listGroups.ts) from this browser. False (the
   * onboarding tour): today's list, every option off and every group at its default, whatever this browser chose,
   * as the tour's sidebar ignores its closed sections.
   */
  rememberLook?: boolean;
  /**
   * The starred threads, in star order (the list model's `pins`), for "Keep starred above the list"
   * (starredPills.ts): with the choice on they are pills above the first section. Absent (an Inbox that keeps no
   * stars, the tour): no pills and no menu item.
   */
  starred?: { rows: readonly InboxListRow[]; onOpen: (row: InboxListRow) => void; onAction: (row: InboxListRow, action: PinnedAction) => void };
  /**
   * The list's filter (listFilter.ts): the funnel in the header, left of Search, New message and ⋮. App filters the
   * sections it hands the list; this is the menu's source. Absent (the tour): no funnel.
   */
  listFilter?: ListFilterSource;
  /** The ⋮ menu's "Customize rows…": Settings → Rows. Absent (the tour): no item. */
  onCustomizeRows?: () => void;
  /** The Archived group under the list and its ⋮ switch (approval "inbox-archived-group"). Absent (the tour): neither. */
  archived?: ArchivedGroupHost;
  /** Tag row colours (parts/RowTint.tsx) and "Show tag colors" in the ⋮. Absent (an older Inbox, the tour): neither. */
  tagColours?: ListTagColours;
}

/**
 * The grey preview under or after the title (approval "inbox-row-latest-preview"): the thread's latest message as
 * the server words it (`latest_preview`: the newest unread agent message, else the newest one, "You: …" for the
 * person's own), under a named and an unnamed thread alike. A named Sent row keeps its own words (who has the reply,
 * a re-ask that waits), as before. Nothing when it only repeats the title. An older Inbox sends no `latest_preview`:
 * a named thread's subject then, as before, and nothing under an unnamed one, whose subject is its title.
 * `message`: the message on a Sent row too, whose tick says who has it.
 */
export function previewOf(row: InboxListRow, message = false): string | null {
  const named = !!row.thread_name?.trim();
  const sentWords = named && !message ? sentWordsOf(row) : null;
  const text = sentWords ?? (row.latest_preview !== undefined ? row.latest_preview : named ? subjectOf(row) : null);
  if (!text?.trim()) return null;
  return text.trim() === ((!named && !message && sentWordsOf(row)) || titleOf(row)).trim() ? null : text;
}

/** A three-line row's grey preview (`previewOf`), cut with "…" (its tooltip shows it whole), or nothing. */
function Preview({ row, off = false, message = false, after = false }: { row: InboxListRow; off?: boolean; message?: boolean; after?: boolean }) {
  const preview = useListPreview(row) ?? (off ? null : previewOf(row, message));
  if (!preview) return null;
  const line = <PreviewLine row={row} text={preview} />;
  return after ? <span className="ib-w-pv"><span className="ib-w-said">{line}</span></span> : line;
}

const guideWord = (row: InboxListRow) => (row.guide_walkthrough ? 'Walkthrough' : 'Guided review');

/** The record's 1.1: a thread that carries a guided review says so after its subject, by its icon (the owner, 2026-12-16: no words); the words are its name and tooltip. */
function GuideMark({ row }: { row: InboxListRow }) {
  if (!row.guide || row.section === 'sent') return null;
  const word = guideWord(row);
  return (
    <RowTip content={word}>
      <span className="ib-att" data-guide-mark="" role="img" aria-label={word}>
        <Icon name="book" size={13} />
      </span>
    </RowTip>
  );
}

/**
 * Below this list width the wide row of every project leaves its title cell
 * too little room when all its marks are present, so the list draws
 * the three-line rows instead.
 */
export const WIDE_ROWS_MIN_LIST_WIDTH = 900;

/**
 * One project's list has no project column, so it keeps the wide row down to this list width: what the row can't
 * give up with the pin's column (303px: its padding, gaps, badge, pin, open counts and time), three tiles and "+99"
 * (73px), the words' floor (62px) and that row's title floor (56px). The default sidebar leaves a 500px list at the
 * narrowest desktop window, so only a wider sidebar reaches this; the list then draws the three-line rows.
 */
export const ONE_PROJECT_WIDE_ROWS_MIN_LIST_WIDTH = 496;

/** From this list width the list takes its panel's whole width (`.ib-fullw`) and a blocked row says so in words. */
export const FULL_LIST_MIN_WIDTH = 1150;

/** Settings → Rows' choices a row reads beyond the list column's classes (listLook.ts). */
/** The list is picking rows (rowPicks.ts): the row is a toggle, filled while picked. */
type PickState = { picking: boolean; picked: boolean };

interface RowLook {
  noPreview: boolean;
  relative: boolean;
  titleFirst: boolean;
  /** The project's picture stands for its agents. */
  pictured: boolean;
  /** Time position "Under the preview" (listLook.ts `timeBelow`): three-line and phone rows. */
  timeBelow: boolean;
  /** Show → Status mark (listLook.ts `statusMark`): one mark in place of the open counts, on every shape. */
  statusMark: boolean;
  /** Show → Agent icons off (listLook.ts `hideAgents`): with no project either, a name-first row's second line is empty. */
  noAgents: boolean;
  /** Pull requests off (listLook.ts `hidePulls`): no PR mark at the row's end, on every shape. */
  noPulls: boolean;
}

type DesktopRowProps = PickState & RowLook & RowTintProps & Pick<ListRowProps,
  'row' | 'project' | 'place' | 'full' | 'keys' | 'away' | 'selected' | 'filtered' | 'lit' | 'pinned' | 'pill' | 'compact'
> & {
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
  narrow: boolean;
  onOpen: () => void;
  onUnstar?: () => void;
};

/** Keep the actual button and its focus while a resize or a scroll replaces its cells. */
function DesktopRow(props: DesktopRowProps) {
  const { buttonRef, narrow, row, away, selected, lit, pinned, keys, picking, picked, onOpen, onUnstar, tint } = props;
  const [kbd, focus] = useKeyboardFocus(rowHasCard(row) || rowStepsLeft(row) !== null);
  const wordsId = useId(), dragA11y = useRowDragA11y(kbd || rowHasBadge(row) ? wordsId : undefined);
  const avatarRow = useListAvatarRow() && narrow;
  return (
    <>
    <button
      ref={buttonRef}
      type="button"
      className={`${narrow ? 'ib-nrow' : 'ib-row'}${row.unread ? ' ib-u' : ''}${row.section === 'sent' ? ' ib-sent' : ''}${selected ? ' ib-sel' : ''}${picked ? ' ib-picked' : ''}`}
      aria-pressed={picking ? picked : undefined}
      data-lm-av={narrow && avatarRow ? '' : undefined}
      onPointerDown={notePressPointer}
      onClick={(event) => pressRow(event, row.thread_id, onOpen, onUnstar)}
      aria-current={selected ? 'true' : undefined}
      data-thread-id={row.thread_id}
      // The row's menu (RowMenu.tsx); a click opens the thread, so no aria-haspopup.
      aria-keyshortcuts={keys}
      data-section={row.section}
      data-away={away ? '' : undefined}
      data-lit={lit ? '' : undefined}
      {...dragA11y}
      {...tintProps(tint)}
      {...focus}
    >
      {narrow ? <NarrowCells {...props} kbd={kbd} /> : <WideCells {...props} kbd={kbd} />}
      {pinned && <PinnedWords />}
      <ArchivedSaid row={row} />
    </button>
    {kbd && !rowHasCard(row) ? <StepsWords row={row} id={wordsId} /> : <BadgeWords row={row} id={wordsId} open={kbd} />}
    </>
  );
}

function WideCells({ row, project, place, full, filtered, pinned, pill, noPreview, relative, pictured, statusMark, noAgents, noPulls, onUnstar, tagName, kbd }: DesktopRowProps & { kbd: boolean }) {
  const bare = !useListAvatarRow() && leadEmpty(filtered, noAgents) && !scheduledOf(row) && !superOf(row);
  // Only a full-width list says a blocked row's state in words too (the owner, 2026-10-29); they open the card on
  // keyboard focus, so the marks do not.
  const words = full && rowHasBadge(row);
  const waits = words && <WaitWords row={row} card={cardOf(row)} open={kbd} />;
  return (
    <>
      <span className="ib-w-proj">
        <RowAvatar row={row} size={24} />
        <LeadLine row={row} project={project} filtered={filtered} picture={pictured} wide />
        {!filtered && <RowPlace row={row} project={project} place={place} pictured={pictured} tip />}
      </span>
      <span className="ib-w-head" data-alone={bare ? '' : undefined}>
        <RowTitle row={row} sentWords={!noPreview && !pictured} className="ib-title" pill={pill} tip />
        {pictured ? waits : <Preview row={row} off={noPreview} />}
        <RowState row={row} tip whole={full}>{!pictured && waits}</RowState>
        {pictured && <Preview row={row} off={noPreview} message after />}
      </span>
      <RowMarkIcons row={row} tagName={tagName} pinned={pinned} onUnstar={onUnstar} noPulls={noPulls} status={statusMark} kbd={kbd && !words} starRoom />
      <span className="ib-t">
        <RowTime row={row} sentWords={!noPreview && !pictured} relative={relative} />
      </span>
    </>
  );
}

/** How a row stands, in words. */
function RowState({ row, tip = false, whole = false, children }: { row: InboxListRow; tip?: boolean; whole?: boolean; children?: ReactNode }) {
  // A delivery's words change with the clock (`CountWords` keeps it): never decided here.
  if (!row.snoozed && !row.session_ended && !scheduledOf(row) && !children && !row.delivery && countWords(row, 0) === null) return null;
  return (
    <span className="ib-lend">
      <SnoozedUntil row={row} />
      <EndedMark row={row} />
      <CountWords row={row} tip={tip} whole={whole} />
      {children}
    </span>
  );
}

/** A row's marks, always in this order. */
function RowMarkIcons({ row, tagName, pinned, onUnstar, noPulls, status, kbd = false, phone = false, starRoom = false }: { row: InboxListRow; tagName?: ReactNode; pinned: boolean; onUnstar?: () => void; noPulls: boolean; status: boolean; kbd?: boolean; phone?: boolean; starRoom?: boolean }) {
  if (!tagName && !row.guide && !row.pulls && !pinned && !status && !shownMarks(row) && !rowStepsLeft(row)) return null;
  return (
    <span className="ib-marks">
      {tagName}
      <GuideMark row={row} />
      <StepsMark row={row} kbd={kbd} />
      <RowPullsMark threadId={row.thread_id} summary={noPulls ? undefined : row.pulls} />
      <OpenCounts row={row} tip={!phone} status={status} card={phone ? undefined : cardOf(row)} open={kbd} />
      {pinned ? <PinMark threadId={row.thread_id} press={!!onUnstar} /> : starRoom && <span className="ib-star-room" />}
    </span>
  );
}

/** The project's name keeps a little room on a full second line; a short one needs none, and room it did not fill would push the computer's name away. */
const roomOf = (project: string, place: string | undefined, filtered: boolean) => (filtered || (place && project.length < 10) ? undefined : '');

/** A name-first row's second line: whose it is, how it stands, how far, its marks. */
function StateLine({ row, project, place, filtered, pictured, phone = false, marks }: { row: InboxListRow; project: string; place?: string; filtered: boolean; pictured: boolean; phone?: boolean; marks: ReactNode }) {
  return (
    <>
      <LeadLine row={row} project={project} filtered={filtered} tip={!phone} picture={pictured} />
      {!filtered && <RowPlace row={row} project={project} place={place} pictured={pictured} tip={!phone} />}
      <span className="ib-l2-gap" />
      <RowState row={row} tip={!phone} />
      {marks}
    </>
  );
}

function NarrowCells({ row, project, place, filtered, pinned, pill, compact, noPreview, relative, titleFirst, pictured, timeBelow, statusMark, noAgents, noPulls, onUnstar, tagName, kbd }: DesktopRowProps & { kbd: boolean }) {
  const lead = <LeadLine row={row} project={wholeName(project, place)} filtered={filtered} picture={pictured} />;
  const time = (
    <span className="ib-t">
      <RowTime row={row} sentWords={!noPreview && !pictured} relative={relative} />
    </span>
  );
  // The row's end: pull requests, a snooze's return, the count (or the status mark), then the pin. At the right of
  // line 3, or with the time under the preview (`timeBelow`) at the right of the time's own line, so the preview has its width.
  const end = (
    <>
      <RowPullsMark threadId={row.thread_id} summary={noPulls ? undefined : row.pulls} />
      <SnoozedUntil row={row} />
      <LineCount row={row} tip status={statusMark} card={cardOf(row)} open={kbd} />
      {pinned && <PinMark threadId={row.thread_id} press={!!onUnstar} />}
    </>
  );
  // No preview to show (Preview off, or none for this row): two lines (approval "inbox-customize-rows"), the guided
  // review mark and the row's end at line 2's right end. With the time under the preview the end has its own line.
  // With the project's picture the message has a line of its own above that one.
  const said = !!(useListPreview(row) ?? (noPreview ? null : previewOf(row, pictured)));
  const twoLines = (pictured || !said) && !compact && !timeBelow;
  return (
    <>
      <RowAvatar row={row} size={30} />
      {/* Three lines (approval "inbox-list-row-v2", 2026-10-30). Line 1: the agents' tiles and the project after
          them, on one line, then the ✓ and the time at the right. Compact rows (approval "inbox-list-options"): the
          title joins line 1, before the time, cut with "…", and line 2 goes. A tag's name sits before the time. */}
      {titleFirst ? (
        // Settings → Rows' First line "Thread name": the name (one line, cut with "…") and the time on line 1, the
        // agents and the project on line 2; compact rows keep one line, the name before the project.
        <>
          <div className="ib-l1" data-tagged={!twoLines && !timeBelow && tagName ? '' : undefined}>
            <RowTitle row={row} sentWords={!noPreview && !pictured} className="ib-title" pill={pill} tip />
            {compact && lead}
            {!twoLines && tagName}
            {!timeBelow && time}
          </div>
          {/* Nothing shows on it with Agent icons and Project both off (`leadEmpty`): it stays for a screen reader (the
              agents' names), but takes no room, so the preview sits under the name (the owner, 2026-11-07, q-dbe4dc80).
              Preview off too (`twoLines`): line 3's marks and counts at line 2's right end, and no line 3, so the
              line draws them and never folds. */}
          {twoLines && said && <div className="ib-l3"><Preview row={row} off={noPreview} message={pictured} /></div>}
          {twoLines ? (
            <div className="ib-l2 ib-l2-lead ib-l2-end" data-room={roomOf(project, place, filtered)}>
              <StateLine row={row} project={project} place={place} filtered={filtered} pictured={pictured} marks={<RowMarkIcons row={row} tagName={tagName} pinned={pinned} onUnstar={onUnstar} noPulls={noPulls} status={statusMark} kbd={kbd} />} />
            </div>
          ) : (
            !compact && (
              <div className="ib-l2 ib-l2-lead" data-lead-empty={leadEmpty(filtered, noAgents) ? '' : undefined}>
                {lead}
              </div>
            )
          )}
        </>
      ) : (
        <>
          <div className="ib-l1" data-tagged={!timeBelow && tagName ? '' : undefined}>
            {lead}
            {compact && <RowTitle row={row} sentWords={!noPreview && !pictured} className="ib-title" pill={pill} tip />}
            {tagName}
            {!timeBelow && time}
          </div>
          {/* The main list cuts long titles on one line. Beside a thread a plain title with a preview can wrap.
              With no preview (`twoLines`) the marks share the title line (rowTwoLines.css, `.ib-l2-end`). */}
          {!compact && (
            <div className={twoLines ? 'ib-l2 ib-l2-end' : 'ib-l2'}>
              <RowTitle row={row} sentWords={!noPreview && !pictured} className="ib-title" pill={pill} tip />
              {twoLines && <span className="ib-lend"><GuideMark row={row} />{end}</span>}
            </div>
          )}
        </>
      )}
      {/* Line 3: the grey preview, cut first, then the guided review mark, and at the right end the badge, the
          count and the pin (inbox-row-byline's line 2 without the marks). Nothing to show: no line. */}
      {!twoLines && (
        <div className="ib-l3">
          <Preview row={row} off={noPreview} />
          <GuideMark row={row} />
          {!timeBelow && end}
        </div>
      )}
      {/* Time position "Under the preview": the time on a line of its own at the left, the row's end at its right. */}
      {timeBelow && (
        <div className="ib-l4" data-time-below="">
          {time}
          {/* One box (display: contents) so the hover action can hide the row's end under it by class. */}
          <span className="ib-l4-end">{end}</span>
        </div>
      )}
    </>
  );
}

/**
 * A row on a phone, read like a mail app's, in the three-line row's order
 * (approval "inbox-list-row-v2", 2026-10-30): the agents' tiles and the
 * project and the time on line 1; the title on line 2; the grey
 * preview with the guided review book, then the badge, the count and the pin
 * at the right end of line 3. A pin with nothing else for line 3 stays at the
 * right end of line 1, before the time.
 */
function PhoneRow({ row, project, place, away, filtered, lit, menu, pinned, keys, pill, compact, noPreview, relative, titleFirst, pictured, timeBelow, statusMark, noAgents, noPulls, picking, picked, onOpen, onUnstar, tint, tagName }: PickState & RowTintProps & { onUnstar?: () => void; row: InboxListRow; project: string; place?: string; away: boolean; filtered: boolean; lit: boolean; menu: boolean; pinned: boolean; keys?: string; pill: boolean; compact: boolean; onOpen: () => void } & RowLook) {
  const wordsId = useId();
  // A phone: the marks only, no card (the thread shows the details).
  const guide = row.guide && row.section !== 'sent';
  const preview = useListPreview(row) ?? (noPreview ? null : previewOf(row, pictured));
  // A pin with nothing else for line 3 (no preview, book, badge or count) stays on line 1, before the time, so the
  // row never grows a line for the pin alone.
  const avatarRow = useAvatarRow();
  // With the time under the preview the pin goes with the row's end, on the time's line.
  // First line "Thread name" with Preview off: two lines, line 3's book, pin, badge and count at line 2's end.
  const twoLines = titleFirst && (pictured || noPreview) && !compact && !timeBelow;
  const pinOnLine1 = !timeBelow && !twoLines && pinned && !preview && !guide && !rowHasBadge(row) && !row.snoozed && countWords(row, 0) === null && row.questions.open < 1 && !(statusMark && rowStatus(row));
  const time = (
    <span className="ib-t">
      <RowTime row={row} sentWords={!noPreview && !pictured} relative={relative} />
    </span>
  );
  const end = (
    <>
      <RowPullsMark threadId={row.thread_id} summary={noPulls ? undefined : row.pulls} />
      <SnoozedUntil row={row} />
      <LineCount row={row} status={statusMark} />
      {pinned && !pinOnLine1 && <PinMark threadId={row.thread_id} press={!!onUnstar} />}
    </>
  );
  return (
    <>
    <button
      type="button"
      className={`ib-mrow${row.unread ? ' ib-u' : ''}${row.section === 'sent' ? ' ib-sent' : ''}${picked ? ' ib-picked' : ''}`}
      aria-pressed={picking ? picked : undefined}
      data-lm-av={avatarRow ? '' : undefined}
      onPointerDown={notePressPointer}
      onClick={(event) => pressRow(event, row.thread_id, onOpen, onUnstar)}
      data-thread-id={row.thread_id}
      // The row's menu (RowMenu.tsx); a click opens the thread, so no aria-haspopup.
      aria-keyshortcuts={keys}
      data-menu={menu ? '' : undefined}
      data-section={row.section}
      data-away={away ? '' : undefined}
      data-lit={lit ? '' : undefined}
      aria-describedby={rowHasBadge(row) ? wordsId : undefined}
      {...tintProps(tint)}
    >
      {picking && <PickMark on={picked} />}
      <RowAvatar row={row} size={30} />
      {titleFirst ? (
        // Settings → Rows' First line "Thread name", as on a three-line row.
        <>
          <span className="ib-m1">
            <RowTitle row={row} sentWords={!noPreview && !pictured} className="ib-m2" pill={pill} />
            {compact && <LeadLine row={row} project={wholeName(project, place)} filtered={filtered} tip={false} picture={pictured} />}
            {pinOnLine1 && <PinMark threadId={row.thread_id} press={!!onUnstar} />}
            {!twoLines && tagName}
            {!timeBelow && time}
          </span>
          {twoLines && preview && <span className="ib-m3"><PreviewLine row={row} text={preview} phone /></span>}
          {!compact && (
            <span className="ib-m1 ib-m1-lead" data-room={twoLines ? roomOf(project, place, filtered) : undefined} data-lead-empty={!twoLines && leadEmpty(filtered, noAgents) ? '' : undefined}>
              {twoLines ? (
                <StateLine row={row} project={project} place={place} filtered={filtered} pictured={pictured} phone marks={<RowMarkIcons row={row} tagName={tagName} pinned={pinned} onUnstar={onUnstar} noPulls={noPulls} status={statusMark} phone />} />
              ) : (
                <LeadLine row={row} project={wholeName(project, place)} filtered={filtered} tip={false} picture={pictured} />
              )}
            </span>
          )}
        </>
      ) : (
        <>
          <span className="ib-m1">
            <LeadLine row={row} project={wholeName(project, place)} filtered={filtered} tip={false} picture={pictured} />
            {compact && <RowTitle row={row} sentWords={!noPreview && !pictured} className="ib-m2" pill={pill} />}
            {pinOnLine1 && <PinMark threadId={row.thread_id} press={!!onUnstar} />}
            {tagName}
            {!timeBelow && time}
          </span>
          {/* A single line for the title, on line 1 in compact rows. */}
          {!compact && <RowTitle row={row} sentWords={!noPreview && !pictured} className="ib-m2" pill={pill} />}
        </>
      )}
      {/* Line 3: the preview (cut first), then the book, the badge, the count and the pin. None on a two-line row. */}
      {!twoLines && (
        <span className="ib-m3">
          {preview && <PreviewLine row={row} text={preview} phone />}
          {guide && (
            <span className="ib-att" data-guide-mark="" role="img" aria-label={guideWord(row)}>
              <Icon name="book" size={13} />
            </span>
          )}
          {!timeBelow && end}
        </span>
      )}
      {/* Time position "Under the preview", as on a three-line row. */}
      {timeBelow && (
        <span className="ib-m4" data-time-below="">
          {time}
          {end}
        </span>
      )}
      {pinned && <PinnedWords />}
      <ArchivedSaid row={row} />
    </button>
    <BadgeWords row={row} id={wordsId} />
    </>
  );
}

/** A linked computer's name leaves the project's and stands at the row's end. */
export const placed = (name: string, machine: string | undefined) => (machine && name.endsWith(` · ${machine}`) ? { project: name.slice(0, -machine.length - 3), place: machine } : { project: name });
/** Where the name has no place of its own on the row. */
const wholeName = (project: string, place: string | undefined) => (place ? `${project} · ${place}` : project);

const NO_UNSEEN: readonly UnseenRow[] = [];

export function InboxList(props: InboxListProps) {
  // Every group closes by a click on its header, this browser's choice (listGroups.ts). Quiet and the Snoozed band
  // under it start closed (approval "inbox-snooze"), every other group open.
  const groups = useListGroups(props.rememberLook !== false);
  // The list's look options in its ⋮ menu (listLook.ts): smaller thread names on by default, the others off.
  const [look, setLook] = useListLook(props.rememberLook !== false);
  // Simple list or Agents (listView.ts), this browser's choice in the same ⋮ menu; Recent activity (`sort.by`) draws the one list whatever it is.
  const [view, setView] = useListView(props.rememberLook !== false);
  const asList = view === 'list' || props.sort?.by !== undefined;
  // Agents (agentsView/): its drawn rows (Select all picks only those), its Shows (each opens the agents rows land under).
  const asAgents = !asList, [agentRows, setAgentRows] = useState<readonly string[] | null>(null), [shows, setShows] = useState(0);
  // The starred threads as pills above the list, or (off, the default) the sidebar's Starred section (starredPills.ts).
  const [starredAbove, setStarredAbove] = useStarredAbove(props.rememberLook !== false);
  const showArchived = useShowArchived();
  const [archivedRows, setArchivedRows] = useState<readonly InboxListRow[]>([]);
  // Settings → Rows' "Project" off: every row drawn as one project's list draws it (no project, its columns).
  const noProject = props.filtered || look.hideProject;
  // Another project on a phone starts at its top. Resizing keeps the scroll and Quiet fold.
  const bodyRef = useRef<HTMLDivElement>(null);
  useCoveredMarks(bodyRef, !!props.covered);
  // Filter by typing (TitleFilter.tsx): the rows narrowed by the typed words, the menu's picks already applied (App).
  // Typing redraws this list, never the window; the field sits under the header, "No threads match" in the body.
  const drawnSections = useListSections(props.sections, asList && !props.sort?.priority);
  const kindSections = useMemo(() => props.threadVisibility ? filterThreadKinds(drawnSections, props.threadVisibility.visible) : drawnSections, [drawnSections, props.threadVisibility?.visible]);
  const { sections, archived, field: titleField, empty: titleEmpty, query: titleQuery } = useTitleFilterList(kindSections, props.archived, props.listFilter !== undefined, props.listFilter?.place ?? '', showArchived ? archivedRows.length : 0);
  const pick = useListPicks({ tag: !!props.titleNote, sections, isOpen: (id) => (asList && !foldedBand(id)) || ((!asAgents || id === 'snoozed') && groups.state(id).open), drawn: asAgents ? agentRows : null, body: bodyRef, bulk: props.bulk, phone: props.phone === true, narrow: props.narrow === true, scope: props.scope ?? null, machines: props.machines, pinned: props.pinned, snoozes: props.onSnooze !== undefined, snoozesOf: props.snoozesOf, sectionOf: (id) => sections.find((section) => section.threads.some((r) => r.thread_id === id))?.id ?? null, archived: archivedRows });
  // The rows on screen and a little past them; it holds the reader's row through every change.
  useEffect(watchListMinute, []);
  const mount = useListWindow(bodyRef, { open: props.selectedThreadId, beside: props.narrow === true, scope: `${props.scope ?? ''}|${props.sort?.priority ? 'priority' : asList ? 'list' : 'agents'}|${titleQuery}`, epoch: `${props.narrow}|${props.phone}|${listLookClasses(look)}` });
  // ↑ ↓ Home End move focus between the rows (listKeys.ts), only while a row or the Quiet band has it.
  const listKey = (move: ListMove) => ({
    when: (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
      const target = keyTarget(event);
      const body = bodyRef.current;
      return !!(target && body?.contains(target) && target.matches(LIST_STOPS)) && !modalOpen();
    },
    handle: (event: KeyboardEvent) => {
      const body = bodyRef.current;
      if (!body) return;
      // ↓ ↑ stop on the groups' headers too; Home End go to the first or last thread (listKeys.ts).
      const key = move === 'next' ? 'down' : move === 'previous' ? 'up' : move;
      const next = listKeyTarget(body, keyTarget(event), key);
      if (!next) return;
      next.focus({ preventScroll: true });
      next.scrollIntoView?.({ block: 'nearest' });
    },
  });
  useShortcutScope({
    scope: inboxListShortcuts,
    handlers: { next: listKey('next'), previous: listKey('previous'), first: listKey('first'), last: listKey('last') },
  });
  // Pull down to refresh: a phone's list, while it is the screen on top (no thread over it).
  const pullRef = useRef<HTMLDivElement>(null);
  const pulls = props.phone === true && props.onPullRefresh !== undefined;
  const pullOn = pulls && props.selectedThreadId === null;
  useEffect(() => {
    const body = bodyRef.current;
    const indicator = pullRef.current;
    if (!pullOn || !body || !indicator) return;
    return attachPullToRefresh(body, indicator, {
      onRefresh: () => latest.current.onPullRefresh?.(),
      reduced: () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
  }, [pullOn]);
  const [listRef, narrowList] = useNarrowerThan(WIDE_ROWS_MIN_LIST_WIDTH, props.narrow, true);
  const [fullRef, shortWords] = useNarrowerThan(FULL_LIST_MIN_WIDTH, props.narrow, true);
  const [thinRef, thinList] = useNarrowerThan(ONE_PROJECT_WIDE_ROWS_MIN_LIST_WIDTH, props.narrow, true);
  const listEl = useCallback(
    (el: HTMLElement | null) => {
      listRef.current = el;
      fullRef.current = el;
      thinRef.current = el;
    },
    [listRef, fullRef, thinRef],
  );
  // Two-line rows in a list too narrow for the wide row's columns: beside an
  // open thread for every list (the column is 380px unless its edge was
  // dragged past the wide rows' width), and in the full list for every
  // project. One project's list keeps the wide row in a narrower list, down to
  // ONE_PROJECT_WIDE_ROWS_MIN_LIST_WIDTH: its words column gives way first
  // (inbox.css), so its title and columns hold at the window's narrowest
  // desktop widths. Past that, which only a wide sidebar reaches, it too draws
  // two-line rows, so no column runs off the row. On the commit that closes a
  // thread `thinList` still holds the 380px column's answer: trusting it would
  // swap every row twice, at the moment the close hands a row its focus.
  const [besideThread, setBesideThread] = useState(props.narrow);
  useLayoutEffect(() => setBesideThread(props.narrow), [props.narrow]);
  const fullList = !props.narrow && !shortWords;
  const twoLine = (narrowList && (props.narrow || !noProject)) || (thinList && (props.narrow || !besideThread));
  // The column beside a pane gets the sidebar's resize edge, except on a phone.
  const { isMobile, open: sidebarDocked } = useSidebar();
  // New message in the header: a phone always has it (its CSS draws it); a wider window only while the
  // main sidebar, which holds its own New message, is closed (the peek does not count as open).
  const headerCompose = isMobile || !sidebarDocked;
  const [headEl, folded] = useDesktopHeadFold(headerCompose && !isMobile);
  const generatedColumnId = useId();
  const columnId = props.columnId ?? generatedColumnId;
  const refreshHintId = useId();
  /** Shift+R's name on the ↻ (approval "inbox-refresh-key"), gone with single keys off. */
  const refreshKeys = useShortcutAria({ scope: inboxAppShortcuts, action: 'refresh' });
  const refreshTip = withShortcut('Refresh', { scope: inboxAppShortcuts, action: 'refresh' });
  /** The name's tooltip without a project: the name while the header cuts it, else the ↻'s own "Refresh ⇧R". */
  const [titleCut, setTitleCut] = useState(false);
  const titleTipWhen = useCallback((trigger: Element) => {
    setTitleCut(isTextCut(trigger));
    return true;
  }, []);
  const resizable = props.narrow && !isMobile;
  const visible = sections.filter((s) => s.threads.length > 0);
  /** Mark all as read (the ⋮'s, a band's menu): these drawn rows, each written as its thread is now (bulkWrites.ts `markAllRead`). */
  const markAllRead = props.bulk ? (rows: readonly InboxListRow[]) => (rows.length > 0 ? props.bulk!.markAllRead(rows) : undefined) : undefined;
  // List's rows (listView.ts): every group's but the Snoozed band's, newest first, each keeping its place until the
  // list is sorted whole (`props.sort`), as the groups keep theirs. Only while List shows: a switch to List is a
  // sort of the whole list (the held list's rows, so nothing behind "N new" comes in).
  const places = useRef<ListPlaces | null>(null);
  const sortEpoch = props.sort?.epoch;
  const sortKeep = props.sort?.keep ?? null;
  const flat = useMemo(
    () => (asList ? flatRows(sections, sortEpoch === undefined ? null : places.current, { epoch: sortEpoch ?? 0, keep: sortKeep, by: props.sort?.by, priority: props.sort?.priority }) : null),
    [asList, sections, sortEpoch, sortKeep, props.sort?.by, props.sort?.priority],
  );
  useLayoutEffect(() => {
    places.current = flat?.places ?? null;
  }, [flat]);
  // List draws the Snoozed and Done bands folded, under the rows. Agents keeps Done rows under their agent.
  const listBands = visible.filter((s) => (asList ? foldedBand(s.id) : s.id === 'snoozed'));
  // The rows as data, for what steps through the list or asks what is in it (listRows.ts).
  const [listRows] = useState(makeListRows);
  useLayoutEffect(() => {
    if (bodyRef.current) holdListRows(bodyRef.current, listRows);
    listRows.titleOf = (id) => { const row = rowOf(id); return row && titleOf(row); };
  });
  const sayList = () => (flat && flat.rows.length > 0 ? [{ at: 'list', name: null, head: null, ids: flat.rows.map((item) => item.row.thread_id) }] : []);
  const sayBands = () => listBands.map((section): ListRowsGroup => ({ at: section.id, name: section.label, head: 'band', ids: groups.state(section.id).open ? section.threads.map((row) => row.thread_id) : [] }));
  // The band comes back folded: it shows only while something is snoozed, and each time it is new.
  const bandShown = visible.some((s) => s.id === 'snoozed');
  const resetGroup = groups.reset;
  useEffect(() => {
    if (!bandShown) resetGroup('snoozed');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bandShown]);
  const queueBar = !pick.on && props.decisionQueue?.count ? props.decisionQueue : null;
  const [openReasons] = useState(() => new Set<string>());
  const [menuRow, setMenuRow] = useState<string | null>(null);
  // Every row the open groups can draw: a screen of them or fewer (`DRAW_ALL`) are all drawn. Agents folds its own groups, so there it is the most they can hold.
  const rowsHeld = (flat ? flat.rows.length + listBands.filter((s) => groups.state(s.id).open).reduce((n, s) => n + s.threads.length, 0) : visible.reduce((n, s) => n + s.threads.length, 0)) + archivedRows.length;
  mount.first(menuRow ? [menuRow] : []);
  const lit = (row: InboxListRow) => props.lit?.has(row.thread_id) === true;
  const heldBar = listBarShows(props.notice?.count ?? 0);
  const bar = noticeLines(props.notice, heldBar, props.onShowAll !== undefined);
  mount.look(`${twoLine}|${bar.lines}`, rowsHeld);
  useStraightInShow(() => void (asAgents && setShows((n) => n + 1)));
  const showNew = () => {
    mount.showNew();
    if (asAgents) setShows((n) => n + 1);
    props.onShowNew();
  };
  // The row whose right-click menu is open: a muted background, as the project row's.
  const rowOf = (threadId: string) => {
    for (const section of sections) {
      const row = section.threads.find((r) => r.thread_id === threadId);
      if (row) return row;
    }
    return props.archived?.rowOf(threadId) ?? null;
  };
  const sectionOf = (threadId: string) => sections.find((section) => section.threads.some((r) => r.thread_id === threadId))?.id ?? (props.archived?.rowOf(threadId) ? 'archived' : null);
  const onRowAction = props.onRowAction;
  // H on a row the keyboard is on (approval "inbox-keyboard-keys-2026-11-07", item 3): its menu opens at the Snooze times, as Shift+F10 then Snooze would; nothing is snoozed until a time is picked. The open thread's own H is Thread.tsx's.
  const [snoozeRequest, setSnoozeRequest] = useState<{ id: string; n: number } | null>(null);
  useShortcutScope({
    scope: inboxThreadShortcuts,
    handlers: {
      snooze: {
        when: (event) => {
          if (!onRowAction || !props.onSnooze || !bareKeyAllowed(event)) return false;
          const target = keyTarget(event);
          if (!target || !bodyRef.current?.contains(target) || !target.matches('[data-thread-id]') || !keyboardFocused(target)) return false;
          const row = rowOf(target.getAttribute('data-thread-id') ?? '');
          return !!row && !inboxRowArchived(row) && (props.snoozesOf?.(row) ?? true);
        },
        handle: (event) => {
          const id = keyTarget(event)?.getAttribute('data-thread-id');
          if (id) setSnoozeRequest((was) => ({ id, n: (was?.n ?? 0) + 1 }));
        },
      },
    },
  });
  // Shift+F10 opens a row's menu (the context-menu key too), named on each row for assistive technology.
  const rowKeys = onRowAction ? shortcutAria({ scope: inboxListShortcuts, action: 'rowMenu' }) : undefined;
  // A group band's menu (markAllRead.ts `bandMenuOf`). Not while picking: the band's box is the picks' then.
  const bands = props.bulk && !pick.on ? bandMenuOf(sections, props.bulk) : undefined;
  // The row callbacks keep one identity for the list's life (they call the latest props), so a row whose
  // data did not change is not rendered again when the list is (ListRow is memoized on its row's content).
  const latest = useRef(props);
  // Written after commit, never during render: a render React throws away (concurrent rendering) must not leave
  // its props behind. The callbacks run only from events, which come after a commit.
  useLayoutEffect(() => {
    latest.current = props;
  });
  const swipeLayerRef = useRowSwipe(bodyRef, latest, onRowAction !== undefined, titleOf);
  const openRow = useCallback((row: InboxListRow) => latest.current.onOpen(row), []);
  const markRead = useCallback((row: InboxListRow) => latest.current.onMarkRead?.(row), []);
  const markUnread = useCallback((row: InboxListRow) => latest.current.onMarkUnread?.(row), []);
  const sendNow = useCallback((row: InboxListRow) => latest.current.onSendNow?.(row), []);
  const unstar = useCallback((row: InboxListRow) => latest.current.onUnstar?.(row), []);
  const unarchive = useCallback((row: InboxListRow) => latest.current.archived?.unarchive(row), []);
  // A row's time reads "8:22 PM" today and "Oct 19" after midnight: a new day renders every row again.
  const day = new Date().toDateString();
  const scheduledRows = useScheduled().rows, superOn = useSuperOn(); // A super thread's row look reads its own row (super/rowLook.tsx).
  /** One row, the same in both views; `drawn` is the group the held list draws it in. */
  const infos = props.sort?.priority;
  const renderRow = (row: InboxListRow, drawn: InboxListGroupId) => (
    <SafeListRow
      {...rowTintOf(props.tagColours, row)}
      key={row.thread_id}
      info={infos?.get(row.thread_id)}
      row={superLook(scheduledLook(row, scheduledRows), superOn)}
      {...placed(props.projectNames?.get(row.project.id) ?? row.project.name, row.machine ? props.machines?.names.get(row.machine) : undefined)}
      away={!!row.machine && (props.machines?.away.has(row.machine) ?? false)}
      drawn={drawn}
      // A phone's row has no hover action (a hover on a touch screen is a first tap): Mark read is in the thread's header there.
      shape={asAgents && drawn !== 'archived' ? (props.phone ? 'phone-line' : 'line') : props.phone ? 'phone' : twoLine ? 'narrow' : 'wide'}
      full={!shortWords}
      filtered={noProject}
      selected={row.thread_id === props.selectedThreadId}
      lit={lit(row)}
      onOpen={openRow}
      onMarkRead={props.onMarkRead ? markRead : undefined}
      onMarkUnread={props.onMarkUnread ? markUnread : undefined}
      onSendNow={props.onSendNow ? sendNow : undefined}
      onUnstar={props.onUnstar ? unstar : undefined}
      onUnarchive={drawn === 'archived' ? unarchive : undefined}
      day={day}
      menu={menuRow === row.thread_id}
      pinned={props.pinned?.has(row.thread_id) === true}
      keys={rowKeys}
      pill={look.highlight}
      compact={look.compact}
      noPreview={look.hidePreview}
      relative={look.relativeTime}
      titleFirst={look.titleFirst}
      pictured={look.projectPicture}
      timeBelow={look.timeBelow}
      statusMark={look.statusMark}
      noAgents={look.hideAgents}
      noPulls={look.hidePulls} agentDoing={look.agentDoing}
      picking={pick.on}
      picked={pick.on && pick.has(row.thread_id)}
      onPick={pick.onRowBox}
    />
  );
  return (
    <section
      ref={listEl}
      id={columnId}
      className={`ib-listcol${props.narrow ? ' ib-narrow' : ''}${resizable ? ' ib-resizable' : ''}${noProject ? ' ib-noproj' : ''}${fullList ? ' ib-fullw' : ''}${listLookClasses(look)}`}
      aria-label={props.title}
      data-three-lines={asAgents || props.phone ? undefined : twoLine ? 'yes' : 'no'}
      data-picking={pick.on ? '' : undefined}
      onClickCapture={pick.onClickCapture}
    >
      {pick.bar}
      <div ref={headEl} className="ib-lhead" hidden={pick.on}>
        <PhoneSidebarTrigger />
        {props.onRefresh ? (
          <h1 dir="auto" className="ib-lhead-h">
            {/* Two tooltips, each on its own part: the name's (a project's full name and folder, never beside the name;
                else the name when the header cuts it, else the ↻'s), and the ↻'s, below it: "Refresh" with Shift+R's
                two keycaps (the owner, on #2911; withShortcut leaves the keys out with single keys or Show keys on
                buttons off, and Tip opens on no touch screen). The ↻'s box takes the gap, so no part of the button
                is without a tooltip. */}
            <button
              type="button"
              className="ib-lhead-title"
              onClick={props.onRefresh}
              aria-describedby={refreshHintId}
              aria-keyshortcuts={refreshKeys}
              data-list-refresh=""
              data-refreshing={props.refreshSpin != null ? '' : undefined}
            >
              {props.titleMark && <span className="ib-lhead-mark">{props.titleMark}</span>}
              {props.path ? (
                <Tip content={<ProjectTipText name={props.title} root={props.path} />}>
                  <span className="ib-lhead-tt"><ProjectName name={props.title} /></span>
                </Tip>
              ) : (
                <Tip content={titleCut ? props.title : refreshTip} when={titleTipWhen} side={titleCut ? 'top' : 'bottom'}>
                  <span className="ib-lhead-tt">{props.title}</span>
                </Tip>
              )}
              <Tip content={refreshTip} side="bottom">
                <span className="ib-lhead-ic" data-list-refresh-icon="">
                  <Icon key={props.refreshSpin ?? 'rest'} name="refresh" size={16} className="ib-ic-refresh" />
                </span>
              </Tip>
            </button>
          </h1>
        ) : (
          <Tip content={props.path ? <ProjectTipText name={props.title} root={props.path} /> : props.title} cut={!props.path}>
            <h1 dir="auto">
              {props.titleMark && <span className="ib-lhead-mark">{props.titleMark}</span>}
              {props.path ? <ProjectName name={props.title} /> : props.title}
            </h1>
          </Tip>
        )}
        {props.titleNote && (
          <span className="ib-lhead-note" data-list-title-note="">
            {props.titleNote}
          </span>
        )}
        {/* The button's description, outside the h1 so the heading reads only the name. */}
        {props.onRefresh && <span id={refreshHintId} hidden>Refresh the list</span>}
        {/* The filter: the funnel alone, at every width (listFilter.ts). */}
        {props.listFilter && <ListFilterButton source={props.listFilter} phone={isMobile} />}
        {headerCompose && !folded && <ListHeadSearchCompose phone={isMobile} onSearch={props.onSearch} onCompose={props.onCompose} />}
        {/* Tidy's ⋮: the header's far right, after Search and New message (the approved frames). */}
        {props.tidy && (
          <TidyMenu
            tidy={props.tidy}
            phone={isMobile}
            className="ib-lhead-more"
            onRefresh={() => props.onRefresh?.()}
            hideAway={(props.machines?.linked.length ?? 0) > 0 && props.onHideAway ? { on: props.hideAway === true, onChange: props.onHideAway } : undefined}
            look={look}
            onLook={(key, on) => setLook({ [key]: on })}
            threadPanel={props.threadPanel}
            onCustomize={props.onCustomizeRows}
            view={props.rememberLook !== false ? { value: view, onChange: setView } : undefined}
            starredAbove={props.rememberLook !== false && props.starred ? { on: starredAbove, onChange: setStarredAbove } : undefined}
            onSelect={pick.start} selectTag={pick.selectTag}
            markAllRead={markAllRead ? { disabled: listMarkAllRows(sections).length === 0, onClick: () => void markAllRead(listMarkAllRows(sections)) } : undefined}
            showArchived={props.archived && props.rememberLook !== false ? { on: showArchived, onChange: props.archived.setOn } : undefined}
            threadVisibility={props.rememberLook !== false ? props.threadVisibility : undefined}
            tagColours={props.tagColours?.setShow ? { on: props.tagColours.show, onChange: props.tagColours.setShow } : undefined}
            folded={folded ? { onSearch: props.onSearch, onCompose: props.onCompose } : undefined}
          />
        )}
      </div>
      {queueBar && <QueueStart {...queueBar} />}{props.listFilter && <ViewSwitchBar source={props.listFilter} picking={pick.on} onRefresh={props.onRefresh} refreshSpin={props.refreshSpin} />}{titleField}{props.listFilter && <ListViewSaid source={props.listFilter} />}
      {starredAbove && props.starred && (
        <StarredPills
          rows={props.starred.rows}
          projectNames={props.projectNames}
          openThreadId={props.selectedThreadId}
          phone={props.phone === true}
          onOpen={props.starred.onOpen}
          onAction={props.starred.onAction}
        />
      )}
      {pulls && (
        // The ↻ a pull reveals under the header, behind the list (pullRefresh.ts moves it). Not for a screen reader:
        // the title is the accessible way, and the live region says the refresh.
        <div ref={pullRef} className="ib-pull" aria-hidden="true" data-pull-indicator="">
          <span className="ib-pull-dot">
            <Icon name="refresh" size={18} />
          </span>
        </div>
      )}
      {/* Before the rows: Tab reaches it from the header, ahead of the list. Only after Show (listNewState.ts). */}
      <ListNewPill covered={props.covered === true} unseen={props.unseenNew ?? NO_UNSEEN} onGo={(edge) => props.onGoNew?.(edge)} />
        <ThreadRowMenu
          ref={bodyRef}
          className="ib-lbody"
          rowOf={rowOf}
          sectionOf={sectionOf}
          canMarkRead={props.onMarkRead !== undefined}
          onSnooze={props.onSnooze}
          snoozesOf={props.snoozesOf}
          snoozeRequest={snoozeRequest}
          snoozeBlockedOf={props.snoozeBlockedOf}
          onSnoozeBlocked={props.onSnoozeBlocked}
          pinnedOf={props.pinned ? (row) => (!props.machines || machineTakes(row, props.machines, 'star') ? props.pinned!.has(row.thread_id) : null) : undefined}
          prioritizesOf={props.machines ? (row) => takesPriority(row, props.machines!) : undefined}
          onTarget={(id) => setMenuRow(id)}
          onAction={(row, action) => onRowAction?.(row, action)}
          disabled={!onRowAction}
          held={props.selectedThreadId !== null}
          phone={props.phone === true}
          picks={pick.menu}
          bands={bands}
        >
          {onRowAction && <RowSwipeLayer ref={swipeLayerRef} />}
          {props.stale}
          {props.ask}
          <ListContext {...props} />
          <HeldNoticeLine here={bar.here} elsewhere={bar.elsewhere} onShow={() => showNew()} onShowAll={props.onShowAll} tip={props.notice?.tip} />
          {/* A folded band alone is an empty list with a band under it: nothing else says the list is clear (Agents draws Done's rows under their agents). */}
          {/* So is a list whose rows are all drawn archived (an archive made here takes its rows away at once). */}
          {visible.every((section) => (asAgents ? section.id === 'snoozed' : foldedBand(section.id)) || section.threads.every(inboxRowArchived)) && (titleEmpty === undefined ? props.empty : titleEmpty)}
          {/* The rows' tooltips mount on first use (RowTip.tsx): drawing every row's at once is most of a redraw. Recent activity's times (`sort.by`). */}
          <ListRowsStoreContext.Provider value={listRows}><SayListRows part="list" groups={sayList} /><SayListRows part="bands" groups={sayBands} /><ListRows timeBy={infos ? undefined : props.sort?.by}><ListWindowContext.Provider value={mount.rows}><OpenReasons.Provider value={openReasons}>
          <div data-list-lead="" aria-hidden="true" />
          {flat && flat.rows.length > 0 && (
            // List: one run of rows, newest first, no bands; each row keeps the group it is drawn in for its actions.
            <div className="ib-group" data-section-id="list" data-flat-list="" data-priority-list={infos ? '' : undefined}>
              {mount.rows(infos ? 'priority' : 'list', flat.rows, (item) => item.row.thread_id, ({ row, drawn }) => renderRow(row, drawn), 'Threads')}
            </div>
          )}
          {asAgents && <AgentsList sections={sections} sort={props.sort} machines={props.machines} selectedThreadId={props.selectedThreadId} phone={props.phone === true} remember={props.rememberLook !== false} renderRow={renderRow} shows={shows} onDrawn={setAgentRows} />}
          {/* List and Agents draw only the folded bands (Agents: Snoozed alone), under the rows. */}
          {listBands.map((section) => {
            const state = groups.state(section.id);
            const open = state.open;
            // Closed, with something new inside since: the count goes bold. The group never opens by itself.
            const fresh = !state.open && newSince(section.threads, state.since);
            return (
              <div key={section.id} className="ib-group" data-section-id={section.id} role="group" aria-label={section.label}>
                {pick.groupBox(section, open)}
                <GroupBand
                  open={open}
                  menu={menuRow === bandMenuId(section.id)}
                  keys={bands && bands.actionsOf(section.id).length > 0 ? rowKeys : undefined}
                  onToggle={(band) => {
                    // Focus in a row of the group that closes goes to its header, not to the page.
                    const active = document.activeElement;
                    if (open && active !== band && band.parentElement?.contains(active)) band.focus({ preventScroll: true });
                    groups.toggle(section.id);
                  }}
                >
                  {section.label}{' '}
                  <span className="ib-n" data-new={fresh ? '' : undefined}>
                    <BandCount section={section} flat={asList} />
                    {fresh && <span className="ib-sr">, new since closed</span>}
                  </span>
                  {!open && <FoldedBlocker rows={section.threads} group={section.id} />}
                </GroupBand>
                {open && mount.rows(section.id, section.threads, (row) => row.thread_id, (row) => renderRow(row, section.id))}
              </div>
            );
          })}
          {/* An agent-curated super thread's list: "Handled quietly", under its brought threads (super/QuietBand.tsx). */}
          {props.listFilter && <QuietBand selected={props.selectedThreadId} />}
          {archived && showArchived && !infos && <ArchivedGroup host={archived} renderRow={renderRow} onRows={setArchivedRows} phone={props.phone === true} onSearch={props.onSearch} />}
          </OpenReasons.Provider></ListWindowContext.Provider></ListRows></ListRowsStoreContext.Provider>
          <div className="ib-settle-end" aria-hidden="true" />
        </ThreadRowMenu>
      {pick.sheet}
      <HeldNoticeSaid words={bar.words} place={`${props.scope ?? ''}\n${props.title}`} />
      {props.reconnecting}
      {resizable && <ListColumnEdge controls={columnId} onCollapse={props.onHide} />}
    </section>
  );
}

export const ListRow = memo(
  function ListRow({ buttonRef, info, row: read, project, place, away, drawn, shape, full, filtered, selected, lit, onOpen, onMarkRead, onMarkUnread, onSendNow, onUnstar, onUnarchive, menu, pinned, keys, pill, compact, noPreview = false, relative = false, titleFirst = false, pictured = false, timeBelow = false, statusMark = false, noAgents = false, noPulls = false, agentDoing = false, picking = false, picked = false, onPick, tint, tintName, tintAlso }: ListRowProps & { buttonRef?: React.RefObject<HTMLButtonElement | null> }) {
    const row = agentDoing ? read : restingLook(read), open = () => onOpen(row), pickState = { picking, picked };
    if (info) return <PriorityRow {...{ info, row, project, place, away, drawn, filtered, selected, lit, relative, menu, keys, picking, picked, tint, onPick, onOpen, onMarkRead, onMarkUnread, onSendNow }} phone={shape === 'phone'} />;
    const unstarRow = onUnstar && pinned ? () => onUnstar(row) : undefined;
    const rowLook: RowLook = { noPreview: !useListPreview(row) && noPreview, relative, titleFirst, pictured, timeBelow, statusMark, noAgents, noPulls }; // Last sent's line (`useListPreview`) is never folded away: the row takes a preview line for it, as with Preview on.
    const tagName = tint && tintName ? <RowTagName tint={tint} tintName={tintName} tintAlso={tintAlso} /> : null;
    if (shape === 'line' || shape === 'phone-line') return <LineRow row={row} drawn={drawn} phone={shape === 'phone-line'} away={away} selected={selected} lit={lit} menu={menu} pinned={pinned} keys={keys} pill={pill} relative={relative} statusMark={statusMark} picking={picking} picked={picked} tint={tint} tagName={tagName} onOpen={open} onUnstar={unstarRow} onPick={onPick} onMarkRead={onMarkRead} onMarkUnread={onMarkUnread} onSendNow={onSendNow} />;
    if (shape === 'phone') return <PhoneRow row={row} project={project} place={place} away={away} filtered={filtered} lit={lit} menu={menu} pinned={pinned} keys={keys} pill={pill} compact={compact} {...rowLook} {...pickState} onOpen={open} onUnstar={unstarRow} tint={tint} tagName={tagName} />;
    const desktop = <DesktopRow buttonRef={buttonRef} narrow={shape === 'narrow'} full={full} row={row} project={project} place={place} away={away} filtered={filtered} lit={lit} pinned={pinned} keys={keys} selected={selected} pill={pill} compact={compact} {...rowLook} {...pickState} onOpen={open} onUnstar={unstarRow} tint={tint} tagName={tagName} />;
    return (
      <RowWithAction row={row} drawn={drawn} menu={menu} picking={picking} tint={tint} onMarkRead={picking ? undefined : onMarkRead} onMarkUnread={picking ? undefined : onMarkUnread} onSendNow={picking ? undefined : onSendNow} onUnarchive={picking ? undefined : onUnarchive}>
        {picking && onPick && <PickBox row state={picked ? 'all' : 'none'} label={`Select ${rowLabel(row, titleOf(row))}`} onPick={(event) => onPick(row, event)} />}
        <GivenRowMarks>{desktop}</GivenRowMarks>
      </RowWithAction>
    );
  },
  sameListRow,
);

/** A row that cannot be drawn costs that row alone. Inside the comparison: a row that did not change runs none of this. */
const safeRow = (Row: typeof ListRow) =>
  memo(function SafeRow(props: ListRowProps) {
    // Tried again on each change of the row or of how it is drawn: the comparison gives new props only then.
    return (
      <RegionBoundary name="List row" resetKey={props} instead={(failed) => <BareRow {...props} {...failed} />}>
        <Row {...props} />
      </RegionBoundary>
    );
  }, sameListRow);
const SafeListRow = safeRow(ListRow);
