/**
 * Parts every thread row draws the same in each shape of the list (InboxList.tsx): its title, its time, its counts and
 * marks, its hover action. Moved out of InboxList.tsx unchanged so the Agents view's one-line row (agentsView/) draws
 * them the same.
 */
import { createContext, useContext, useState, type Dispatch, type PointerEvent, type ReactNode, type SetStateAction } from 'react';
import { HueDot, LetterMark, ListRowMarks, showsThreads, useGivenRowMarks, useRowMarks, type MarksChoice } from '../letterMarks';
import { RowHoverActs, type RowPrimary } from './RowHoverActs';
import type { InboxListGroupId, InboxListRow } from '@plannotator/core/inbox-types';
import { inboxSnoozeWhen } from '@plannotator/core/inbox-snooze';
import { shipItOn } from '@plannotator/core/inbox-ship-it';
import { inboxWaitingWords } from '@plannotator/core/inbox-waiting';
import { INBOX_ASSISTANT_WAITING_HOST, inboxSectionWaitsOnPerson } from '@plannotator/core/inbox-types';
import { fullTime, shortTime, whenTime } from '../format';
import { rowRecipientName, rowWho } from '../scriptAuthor';
import { inboxAge, reaskRowLine, sentRowLine, undeliveredLabel } from '../deliveryLine';
import { sentRecipientsWords, tagsOnlyToWords } from '../tags';
import { TagStack } from './TagPicker';
import { LazyRowTips, opensTips, RowPointed, RowTip } from './RowTip';
import { RowSlotNames, useListSessionLabels } from './RowSlot';
import { labelOf, type SessionLabels } from '../sessionLabels';
import { ListAgentFacesScope } from '../agents/listFaces';
import { ListPlacesScope } from '../agents/placeMark';
import { ListOhMyPiScope } from '../agents/ohMyPiMark';
import { AuthorMark, Icon } from '../icons'; import { LaterPreview } from '../compose/LaterRow';
import { canMarkUnread, offersRowMarkRead } from '../markRead';
import { inboxHasUnsent, inboxRowArchived } from '@plannotator/core/inbox-types';
import { rowLabel, ScheduledBadge } from '../scheduled/rowLook';
import { DraftLabel, rowUnsent, unsentWords } from './DraftLabel';
import { rowTimeIso, rowWait } from '../rowDelivery';
import { previewForSort } from '../listSentView';
import { useKnownProjects } from '../projectPictures';
import { UndeliveredBadge, useMinuteClock } from './Undelivered';
import { TimeWithTick } from './DeliveryTick';
import { ActionBadge, QuestionMark, STEP_RANK, rowHasBadge, rowMarks, type RowMarks } from './RowBadge';
import { OpenCard, OpenCardWords, openCardModel, openCardWords, type OpenKind } from './OpenCard';
import { StatusMark } from './RowStatus';
import { relativeTime, relativeWords, useRelativeClock } from '../relativeTime';
import { InArchivedGroup } from './ArchivedGroup';

/**
 * Whom a row is about: the agent that wrote the thread, or, for a thread the
 * person started (compose), the agent it is addressed to (`addressee`), so the
 * row draws that agent's mark and name, never the person's.
 */
export function rowAgent(row: InboxListRow): InboxListRow['author'] {
  return row.addressee ? { kind: 'agent', host: row.addressee.host, session: row.addressee.session, name: null } : row.author;
}

/**
 * The row's words for whom a reply goes to or who writes next (scriptAuthor.ts `rowRecipientName`): in a thread a
 * script started and a session took over, that session, never "Script" or the script's "An agent".
 */
export function rowRecipient(row: InboxListRow): string {
  return rowRecipientName(row, rowAgent(row));
}

export function slotSession(row: InboxListRow): string | null {
  const agent = rowAgent(row);
  return agent.kind === 'agent' ? (agent.session ?? null) : null;
}

/**
 * The badge card's footer mark: the agent's, or, when several agents are in the thread, their marks overlapping
 * (Lines). The row itself draws its agents before the project, on tiles: `RowAgents`
 * on a wide row, `RowAgentTiles` on a three-line or phone row.
 */
export function RowMark({ row }: { row: InboxListRow }) {
  // Agent icons off (Settings → Rows) takes the agent's mark off the card too; its name stays in words beside it.
  const { hideAgents } = useRowMarks();
  if (hideAgents) return null;
  if ((row.participants?.length ?? 0) > 1) return <TagStack participants={row.participants!} />;
  return <AuthorMark author={rowWho(row, rowAgent(row))} tip={false} />;
}

/** A row whose marks or words open a card: something is open, or its agent is blocked. */
export const rowHasCard = (row: InboxListRow) => row.questions.open > 0 || rowHasBadge(row);

/** Its hover card (wide and three-line rows), or undefined. `only`: the one kind its mark counts. */
export function cardOf(row: InboxListRow, only?: OpenKind): ReactNode | undefined {
  if (!rowHasCard(row)) return undefined;
  return <RowCard row={row} only={only} />;
}

/** Built when it opens: a list draws its rows without it. */
function RowCard({ row, only }: { row: InboxListRow; only?: OpenKind }) {
  const marks = rowMarks(row);
  const glyph = only ?? (marks.questions > 0 && STEP_RANK[marks.question] >= STEP_RANK[marks.action] ? 'question' : 'action');
  return <OpenCard row={row} only={only} glyph={glyph} agent={rowRecipient(row)} mark={<RowMark row={row} />} time={shortTime(rowTimeIso(row))} />;
}

/** A snoozed row's return time, with the clock: where the row's words go (approval "inbox-snooze"). */
export function SnoozedUntil({ row }: { row: InboxListRow }) {
  if (!row.snoozed) return null;
  return (
    <span className="ib-zwhen" data-snoozed-until={row.snoozed.until} title={fullTime(row.snoozed.until)}>
      <Icon name="clock" size={13} />
      <span className="ib-sr">Snoozed until </span>
      {inboxSnoozeWhen(row.snoozed.until)}
    </span>
  );
}

/**
 * The time a list's rows show in place of their own (`rowTimeIso`), or null. Recent activity's (listFilterRecent.ts,
 * the list's `ListSort.by`): when the person last acted in the thread, the time the list is sorted by, so the times
 * read in order down the list. A row it gives no time keeps its own.
 */
export const RowTimeBy = createContext<((row: InboxListRow) => string) | null>(null);

/**
 * The grey preview a list's rows show in place of their own, or null. Last sent's (listSentView.ts): the person's
 * last message, under the list sorted by it. A row it gives none (an Archived group's row never sent in) keeps its own.
 */
const RowPreviewBy = createContext<((row: InboxListRow) => string | null) | null>(null);

/** The row's preview from its list (`RowPreviewBy`; '' is none at all), or null: then the row's own (InboxList.tsx `previewOf`). */
export function useListPreview(row: InboxListRow): string | null {
  return useContext(RowPreviewBy)?.(row) ?? null;
}

/**
 * Around a list's rows: their tooltips mounted on first use (`LazyRowTips`, RowTip.tsx), the time they show
 * (`RowTimeBy`) and their preview (`RowPreviewBy`), and what every row reads from a store, read once for the list: the session names their slots and
 * agent tiles show (`RowSlotNames`, RowSlot.tsx), their letter marks (`ListRowMarks`, letterMarks.tsx) and the
 * agents' faces on their icons (`ListAgentFacesScope`, agents/listFaces.tsx), and which sessions run in Oh My Pi (`ListOhMyPiScope`, agents/ohMyPiMark.ts).
 */
export function ListRows({ timeBy, children }: { timeBy?: ((row: InboxListRow) => string) | null; children: ReactNode }) {
  return (
    <LazyRowTips.Provider value={true}>
      <RowTimeBy.Provider value={timeBy ?? null}>
        <RowPreviewBy.Provider value={previewForSort(timeBy)}>
          <RowSlotNames>
            <ListRowMarks>
              <ListAgentFacesScope>
                <ListOhMyPiScope><ListPlacesScope><ListKnownProjects>{children}</ListKnownProjects></ListPlacesScope></ListOhMyPiScope>
              </ListAgentFacesScope>
            </ListRowMarks>
          </RowSlotNames>
        </RowPreviewBy.Provider>
      </RowTimeBy.Provider>
    </LazyRowTips.Provider>
  );
}

/** The projects' pictures and icons, heard once for the list (`RowPicture` reads this). */
export const KnownProjectsRead = createContext<number | null>(null);
function ListKnownProjects({ children }: { children: ReactNode }) {
  return <KnownProjectsRead.Provider value={useKnownProjects()}>{children}</KnownProjectsRead.Provider>;
}

/** The row's time. A thread back from a snooze shows a small clock before it until the person reads it. `sentWords`: the row draws a Sent row's words itself (`RowTitle`), so its glyph need not say them. */
export function RowTime({ row, relative = false, sentWords = false }: { row: InboxListRow; relative?: boolean; sentWords?: boolean }) {
  const timeBy = useContext(RowTimeBy);
  const iso = timeBy?.(row) || rowTimeIso(row);
  // Relative time off (the default): no clock at all in the row, on any of the ~2,200 rows a large Inbox mounts.
  const time = relative ? <RelativeTime iso={iso} /> : shortTime(iso);
  return (
    <>
      {row.snooze_back && (
        <span className="ib-zback" data-snooze-back-mark="" role="img" aria-label="Back from snooze">
          <Icon name="clock" size={13} />
        </span>
      )}
      <TimeWithTick delivery={row.delivery} time={time} words={sentWords ? copiesOf(row) : sentWordsOf(row)} />
    </>
  );
}

/** A relative time: it moves on by itself, the shared minute clock renders it again. */
function RelativeTime({ iso }: { iso: string }) {
  const now = useRelativeClock(true);
  // A screen reader hears "4 minutes ago" (never "4m"), and the pointer's tooltip gives the clock time.
  return (
    <span className="ib-trel" data-relative-time="" title={whenTime(iso)}>
      <span aria-hidden="true">{relativeTime(iso, now)}</span>
      <span className="ib-sr">{relativeWords(iso, now)}</span>
    </span>
  );
}

/** The badge card's words for a screen reader, beside the row (the row names it in `aria-describedby`). */
export function BadgeWords({ row, id, open = false }: { row: InboxListRow; id: string; open?: boolean }) {
  // `open`: its card is, with keyboard focus. A row that blocks nothing has no words until then.
  if (!(open || rowHasBadge(row))) return null;
  const known = open ? null : openCardModel(row, null);
  return (
    <span hidden id={id}>
      {open ? <OpenCardWords row={row} /> : known && openCardWords(known)}
    </span>
  );
}

/** The subject cell's words. A row keeps its own subject: the delivery glyph by its time says where the person's reply is (approval "inbox-row-delivery"). */
export function subjectOf(row: InboxListRow): string {
  return row.subject ?? '(no subject)';
}

/** How many of its agents have the person's last reply, and who waits; null for a reply to one agent. */
const copiesOf = (row: InboxListRow) => (row.section === 'sent' && !row.addressee && row.sent?.recipients?.length ? sentRecipientsWords(row.sent.recipients) : null);

/** Where a Sent row's reply is, in words, or null: said by its delivery glyph, and drawn in a list that shows previews (an unnamed thread's title, a named one's preview). */
export function sentWordsOf(row: InboxListRow): string | null {
  if (row.section !== 'sent') return null;
  // A thread the person started keeps its own subject in Sent; its count cell says whom it went to.
  // A reply that tags agents (approval "inbox-tag-agents", Lines): how many have it, and who waits.
  const copies = copiesOf(row);
  if (copies) return copies;
  // A Re-ask note waits on the agent to ask again (approval "inbox-reask"): its own words, beside the delivery tick.
  if (row.reask_pending) return reaskRowLine(rowRecipient(row), row.sent?.checked_at ?? null, row.sent?.wakes);
  if (!row.addressee && !row.delivery) return sentRowLine(rowRecipient(row), row.sent?.wakes);
  return null;
}

/**
 * The row's title (approval "list-rows-mail-icons", 2026-10-30): the thread's name, or its subject when it has none.
 * A starred pill is labelled with it too (StarredPills.tsx), so a pill and its row never name a thread differently.
 */
export function titleOf(row: InboxListRow): string {
  return row.thread_name?.trim() ? row.thread_name : subjectOf(row);
}

/**
 * A row's title (`titleOf`), plain, or with "Highlight thread subject" on (approval
 * "inbox-list-options") in the thread chip's pill (`.ib-key`, the open thread's pill), at the title's own size and
 * cut to one line. `className` is the shape's title class (`ib-title`, `ib-m2`). `tip`: a title that can be cut
 * (a wide row's, one in its pill, or one on a compact row's line 1) shows its whole text in a tooltip while it is
 * cut (`ClipText`). `sentWords`: a list that shows previews says where an unnamed thread's reply is in the title's place.
 */
export function RowTitle({ row, className, pill, tip = false, sentWords = false }: { row: InboxListRow; className: string; pill: boolean; tip?: boolean; sentWords?: boolean }) {
  const cls = pill ? `ib-keyt ${className}` : className;
  const name = (sentWords && !row.thread_name?.trim() && sentWordsOf(row)) || titleOf(row);
  const words = name === row.subject ? (row.subject_line ?? name) : name;
  const title = tip ? (
    <ClipText className={cls} text={words} />
  ) : (
    <span className={cls} dir="auto">
      {words}
    </span>
  );
  const out = pill ? <span className="ib-key ib-rowkey">{title}</span> : title;
  return <TitleMark row={row}>{out}</TitleMark>;
}

/** Letter marks (letterMarks.tsx), style "Inline": a 20 px tile before the title; style "Dot": the thread's hue alone. */
export function TitleMark(props: { row: InboxListRow; children: ReactNode }) {
  // In a list's rows, the list's marks (letterMarks.tsx `ListRowMarks`); anywhere else the row reads them itself.
  const given = useGivenRowMarks();
  return given ? drawTitleMark(props, given.marks) : <OwnTitleMark {...props} />;
}

function OwnTitleMark(props: { row: InboxListRow; children: ReactNode }) {
  return drawTitleMark(props, useRowMarks().marks);
}

function drawTitleMark({ row, children }: { row: InboxListRow; children: ReactNode }, marks: MarksChoice) {
  if (marks.style === 'avatar' || !showsThreads(marks.what)) return <>{children}</>;
  return (
    <span className="ib-lm-tt" data-take={marks.style}>
      {marks.style === 'inline' ? <LetterMark name={titleOf(row)} seed={row.thread_id} size={20} /> : <HueDot seed={row.thread_id} />}
      {children}
    </span>
  );
}

/** A Quiet row the person marked read: it draws no words, as any row with nothing to say. */
const rowMarkedRead = (row: InboxListRow) => row.section === 'quiet' && (row.read_at ?? null) !== null;

/**
 * A row whose words went (the owner, 2026-12-16: Read, 👍 Looks good, Archived, Shipped, Answered, To <its agent>): it
 * draws none, and its open counts stay hidden as they were behind those words.
 */
const rowWordsGone = (row: InboxListRow) => rowMarkedRead(row) || inboxRowArchived(row) || row.answered_not_sent || (row.section === 'sent' && !!row.addressee);

/**
 * What the count says in words (approval "inbox-row-byline"), or null: the open counts (`OpenCounts`) or nothing. A
 * three-line or phone row draws `short` in its 124 px slot (option A, 2026-10-29) and says `full` in the tooltip and its
 * name; a wide row draws `long`, the full words (the owner, 2026-10-29: full words in full-width mode). Open action
 * items are no longer words here (approval "inbox-row-action-icon", 2026-10-29): they are the action pill beside `?N`.
 */
export function countWords(row: InboxListRow, now: number, labels: SessionLabels | null = null): { short: ReactNode; long?: ReactNode; full: string; spoken?: string } | null {
  const same = (words: string) => ({ short: words, full: words });
  // A reply waiting on a busy agent (approval "inbox-busy-agent-reply"): how long, in place of the count.
  const wait = rowWait(row.delivery, now);
  if (wait) {
    // The tick names the queue and recipient. The badge adds only the elapsed wait to that name.
    const age = inboxAge(wait.since, now);
    return {
      short: <UndeliveredBadge wait={wait} now={now} />,
      full: undeliveredLabel(wait.since, now),
      spoken: age ? `Waiting ${age.spoken}` : '',
    };
  }
  // Ship it (core inbox-ship-it.ts): while it ships the row says so, archived too, unless its agent asks the person
  // something (its own words then).
  const shipping = !shipItOn(row.ship_it) ? null : row.ship_it.stuck ? 'Stuck' : inboxSectionWaitsOnPerson(row.section) ? null : 'Shipping';
  if (shipping) return same(shipping);
  // Archived (or shipped) and settling, or marked read (with 👍 Looks good too): no words, the preview takes the room.
  // The fade, the toast and the row leaving say it (the owner, 2026-12-16).
  if (inboxRowArchived(row)) return null;
  // What the person has not sent (approval "inbox-reply-drafts"): "Draft", and "Draft · Your reply, 2 picks" in full.
  if (row.unsent && inboxHasUnsent(row.unsent)) return { short: <DraftLabel unsent={row.unsent} short />, long: <DraftLabel unsent={row.unsent} />, full: `Draft · ${unsentWords(rowUnsent(row.unsent))}` };
  if (rowMarkedRead(row)) return null;
  // An agent the person started from New message (launch): one muted word while it starts or works.
  if (row.run) return same(row.run === 'starting' ? 'Starting' : row.run === 'cloning' ? 'Cloning' : 'Working');
  // At rest, but background work it started still runs (the agent's own record, inbox-waiting-jobs.ts): what, how long.
  if (row.waiting_on) {
    const words = inboxWaitingWords(row.waiting_on, now);
    // A narrow row has no tooltip on a phone: it names the job too, cut, with the time kept.
    return { short: <span className="ib-waiton"><span>{words.what}</span>{words.time && <span>{words.time}</span>}</span>, full: words.long };
  }
  if (row.combining) return { short: <span className="ib-combining">Combining…</span>, full: 'Combining…' };
  // A message only its tagged agents get (Add an agent): whom it went to, not the thread's first agent. A session with
  // a name of its own (the list's labels, as the row's agent tiles read them) by that name where the thread names its
  // sessions so, with two or more agents (thread/authorNames.tsx); one agent's thread says its agent, as it does.
  const named = (session: string | null | undefined) => (labels && (row.participants?.length ?? 0) > 1 ? labelOf(labels, session) : null);
  // The thread's own agent goes unsaid: its icon says it (the owner, 2026-12-16).
  if (row.section !== 'sent' || !row.addressee) return null;
  const tagged = tagsOnlyToWords(row.sent?.recipients, named);
  if (tagged) return same(tagged);
  const name = named(row.addressee.session);
  return name ? same(`To ${name}`) : null;
}

/** A group's count: its rows but those archived and waiting for the list to settle without them, as the sidebar counts. */
export function liveCount(rows: readonly InboxListRow[]): number {
  let n = 0;
  for (const row of rows) if (!inboxRowArchived(row)) n += 1;
  return n;
}

/**
 * The count in words (`countWords`), nothing when the count is `?N` or there is none: the short form, its full words for a
 * screen reader and, with `tip`, in the tooltip.
 */
/** `whole`: a full-width row, which has the room to say what a draft holds. */
type CountWordsProps = { row: InboxListRow; tip?: boolean; whole?: boolean };

export function CountWords(props: CountWordsProps) {
  const archivedGroup = useContext(InArchivedGroup);
  const labels = useListSessionLabels();
  // Only a reply waiting on a busy agent and an agent waiting on its own background work count minutes: the other rows (nearly all of the ~2,200 a large Inbox
  // mounts) keep no clock. `countWords` reads the time for those two alone.
  if (rowWait(props.row.delivery) !== null) return <TimedCountWords {...props} archivedGroup={archivedGroup} labels={labels} />;
  if (props.row.waiting_on) return <WaitingCountWords {...props} archivedGroup={archivedGroup} labels={labels} />;
  return drawCountWords(props, archivedGroup, 0, labels);
}

/** What a resting agent still waits on: on the window's one shared clock, never a timer per row. */
function WaitingCountWords({ archivedGroup, labels, ...props }: CountWordsProps & { archivedGroup: boolean; labels: SessionLabels | null }) {
  return drawCountWords(props, archivedGroup, useRelativeClock(true), labels);
}

function TimedCountWords({ archivedGroup, labels, ...props }: CountWordsProps & { archivedGroup: boolean; labels: SessionLabels | null }) {
  return drawCountWords(props, archivedGroup, useMinuteClock(true), labels);
}

function drawCountWords({ row, tip = false, whole = false }: CountWordsProps, archivedGroup: boolean, now: number, labels: SessionLabels | null) {
  const words = archivedGroup && inboxRowArchived(row) ? null : countWords(row, now, labels);
  if (!words) return null;
  const quiet = row.section === 'quiet' ? ' ib-qlabel' : '';
  const said = (whole && words.long) || words.short;
  const cell = (
    <span className={`ib-c ib-cwords${quiet}`} data-count-words={words.full} data-whole={said === words.short ? undefined : ''}>
      <span className="ib-cs" aria-hidden="true">
        {typeof said === 'string' ? <span className="ib-cst">{said}</span> : said}
      </span>
      <span className="ib-sr">{words.spoken ?? words.full}</span>
    </span>
  );
  return tip ? <RowTip content={words.full}>{cell}</RowTip> : cell;
}

/** An archived row settling in its old place writes no word but is faded (`data-archived`): a screen reader still hears why. */
export function ArchivedSaid({ row }: { row: InboxListRow }) {
  const archivedGroup = useContext(InArchivedGroup);
  if (archivedGroup || !inboxRowArchived(row)) return null;
  return <span className="ib-sr">{row.ship_it?.shipped ? ', shipped' : ', archived'}</span>;
}

/** "Session ended": the session this row's thread would reach has ended (the server's `session_ended`; only a host that can tell). */
export function EndedMark({ row }: { row: InboxListRow }) {
  // A message the Inbox assistant could not place never had a session to end: it waits for the person, not a resume.
  if (!row.session_ended || row.addressee?.host === INBOX_ASSISTANT_WAITING_HOST) return <ScheduledBadge row={row} />;
  return (
    <span className="ib-gone ib-rended" data-row-ended="">
      Session ended
    </span>
  );
}

/**
 * The row's count (approval "inbox-row-byline", 2026-10-29): at the right end of a three-line or phone row's line 3.
 * What waits on the person is the action pill and `?N` (`OpenCounts`); anything else in words (`CountWords`).
 */
export function LineCount({ row, tip = false, status = false, card, open = false }: { row: InboxListRow; tip?: boolean; status?: boolean; card?: ReactNode; open?: boolean }) {
  return (
    <>
      <EndedMark row={row} />
      <CountWords row={row} tip={tip} />
      <OpenCounts row={row} tip={tip} status={status} card={card} open={open} />
    </>
  );
}

/**
 * What the row's marks draw (`OpenCounts`): both, from the row's open action items and questions, when the row has
 * no words (and Settings → Rows' Status mark is off); otherwise only the filled ones (a blocked row keeps its state).
 */
export function shownMarks(row: InboxListRow, status = false): RowMarks | null {
  const marks = rowMarks(row);
  if (!status && row.questions.open > 0 && countWords(row, 0) === null && !rowWordsGone(row)) return marks;
  const filled: RowMarks = {
    questions: marks.question === 'open' ? 0 : marks.questions,
    question: marks.question,
    actions: marks.action === 'open' ? 0 : marks.actions,
    action: marks.action,
  };
  return filled.questions > 0 || filled.actions > 0 ? filled : null;
}

/**
 * What waits on the person (approvals "inbox-row-action-icon", 2026-10-29, and "inbox-question-mark", 2026-11-08):
 * the open action items' box (`ActionBadge`, A2), then the open questions' `?N` (`QuestionMark`), each in its fill
 * step. A row with words (a draft, Undelivered …) or Settings → Rows' Status mark draws its words or the status mark
 * instead, and keeps only a filled mark, before the status mark, so a blocked row always says so. The first filled
 * mark opens the row's card on keyboard focus (`open`), unless the row's words do (`open` false then).
 */
export function OpenCounts({ row, tip = false, status = false, card, open = false }: { row: InboxListRow; tip?: boolean; status?: boolean; card?: ReactNode; open?: boolean }) {
  const marks = shownMarks(row, status);
  const statusMark = status ? <StatusMark row={row} tip={tip} /> : null;
  if (!marks) return statusMark;
  // The card opens on the stronger mark, the question mark when both are as strong.
  const onQuestion = marks.questions > 0 && (marks.actions < 1 || STEP_RANK[marks.question] >= STEP_RANK[marks.action]);
  return (
    <>
      <ActionBadge row={row} marks={marks} tip={tip} card={card && cardOf(row, 'action')} open={open && !onQuestion} />
      <QuestionMark row={row} marks={marks} tip={tip} card={card && cardOf(row, 'question')} open={open && onQuestion} />
      {/* Settings → Rows' Status mark: one mark in place of the open counts, their words its name and tooltip. */}
      {statusMark}
    </>
  );
}

/**
 * One line of text the row may cut with "…": ui's tooltip shows it whole on
 * hover (`Tip`; the window's provider sets the delays), only while it is cut. Never a
 * focus stop, and nothing for a screen reader to add: the row's name already
 * holds the whole text.
 */
export function ClipText({ className, text }: { className: string; text: string }) {
  return (
    <RowTip content={text} cut>
      <span className={className} dir="auto">
        {text}
      </span>
    </RowTip>
  );
}

/** Keep the count next to the command, even when the folder and effects have to give way. */
export function PreviewLine({ row, text, phone = false }: { row: InboxListRow; text: string; phone?: boolean }) {
  // A scheduled New message (Send later): its time with the waiting line's clock, read in this reader's zone.
  if (row.later) return <LaterPreview later={row.later} />;
  const end = text === row.latest_preview && row.latest_command;
  if (!end) return phone ? <span className="ib-pv" dir="auto">{text}</span> : <ClipText className="ib-pv" text={text} />;
  const rest = text.slice(end);
  const count = /^ · \+\d+ lines?\b/.exec(rest)?.[0] ?? '';
  const line = (
    <span className="ib-pv ib-pv-command" dir="ltr">
      <code className="ib-mono">{text.slice(0, end)}</code>
      {count && <span>{count}</span>}
      <span>{rest.slice(count.length)}</span>
    </span>
  );
  return phone ? line : <RowTip content={text} when={commandCut}>{line}</RowTip>;
}

function commandCut(trigger: Element): boolean {
  return trigger.scrollWidth > trigger.clientWidth || Array.from(trigger.children).some((part) => part.scrollWidth > part.clientWidth);
}

/** The row the pointer is on now (`RowWithAction`), known by its state's setter: at most one row holds actions for the pointer. */
let pointedRow: Dispatch<SetStateAction<number>> | null = null;
/** Where the last press on a row went down. */
let pressedAt = { x: -1, y: -1 };
/** The action both ends of a press were on. WebKit can show a row that came under a resting pointer its actions only as the press goes down: down on the row, up on the action, and the click on neither. */
function pressedAction(wrapper: HTMLElement, x: number, y: number): HTMLElement | null {
  const action = wrapper.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>('.ib-racti');
  if (!action || !wrapper.contains(action)) return null;
  const box = action.getBoundingClientRect();
  return pressedAt.x >= box.left && pressedAt.x <= box.right && pressedAt.y >= box.top && pressedAt.y <= box.bottom ? action : null;
}
/** What draws a row's actions (`RowWithAction`'s one state): the pointer on it, focus in it, a menu the pointer opened. */
const HOVER = 1;
/** A pointer that hovers has been on the row; never cleared. */
const SEEN = 8;
const FOCUS = 2;
const HELD = 4;

/**
 * A row and its quiet hover actions (RowHoverActs.tsx): Archive and Snooze where the row's menu offers them, and its
 * own action, Mark read on a bold row that waits on the person, Mark unread on a read row (markRead.ts
 * `canMarkUnread`), Send now, or Unarchive, shown on hover or keyboard focus where the count and time are. They
 * never open the thread. They are the row's siblings (a button cannot hold a button).
 */
export function RowWithAction({
  row,
  drawn,
  menu,
  onMarkRead,
  onMarkUnread,
  onSendNow,
  onUnarchive,
  picking = false,
  tint,
  children,
  after,
}: {
  row: InboxListRow;
  /** The group the row sits in on screen (markRead.ts `seenHeldInNew`). */
  drawn: InboxListGroupId;
  menu: boolean;
  /** Picking rows (rowPicks.ts): a click picks, so the row draws no actions. */
  picking?: boolean;
  /** A wide or three-line row's tag colour (threadTags.css): the actions' ground is its fill. */
  tint?: string;
  onMarkRead?: (row: InboxListRow) => void;
  onMarkUnread?: (row: InboxListRow) => void;
  onSendNow?: (row: InboxListRow) => void;
  onUnarchive?: (row: InboxListRow) => void;
  children: ReactNode;
  /** Past the actions, so Tab goes from the row to them and then here. */
  after?: ReactNode;
}) {
  // The action toggles (owner, 2026-10-31): on a read row (the row menu's rule, `canMarkUnread`) it is Mark unread.
  // That includes a row the person read that the list still holds in New (the thread open, or the one just left;
  // markRead.ts `seenHeldInNew`): the owner, 2026-11-02, "I opened it. I still want the ability to mark it unread."
  // And an opened row whose questions still wait (the owner, 2026-11-25). Mark read stays in the row menu and the header.
  const unread = !onUnarchive && onMarkUnread && canMarkUnread(row);
  const offer = !onUnarchive && !unread && onMarkRead && offersRowMarkRead(row, drawn);
  // A reply waiting on a busy agent that can take it now: Send now, on hover and keyboard focus as Mark read.
  const sendNow = onSendNow && !offer && !unread && row.delivery?.send_now === true && rowWait(row.delivery) !== null;
  const primary: RowPrimary | null = onUnarchive ? 'unarchive' : sendNow ? 'send' : offer ? 'read' : unread ? 'unread' : null;
  // The actions are drawn only while a pointer that hovers is on the row or focus is in it (a list holds thousands of
  // rows; none of them holds a button it does not show). A touch never draws them: on iPadOS a tap's hover that makes
  // a button appear takes the tap (rowActionTouch.test.ts), and a phone's row has its swipe. A press already down
  // (a pen's first touch, a drag) draws nothing either: a button drawn under it would take its click.
  // ONE hook and no effect per row (rowWatchers.test.tsx counts them): the flags. A row gone while pointed leaves
  // `pointedRow` a setter that does nothing, until the next row.
  const [on, setOn] = useState(0);
  // A menu opened while the pointer was on the row (the clock's Snooze times, a right-click) keeps them drawn until
  // it closes, as it keeps the row's hover fill (`data-menu`): the pointer leaving then holds them.
  if (on & HELD && !menu) setOn(on & ~HELD);
  const unpoint = () => {
    setOn((f) => (f & (FOCUS | SEEN)) | (f & (HOVER | HELD) && menu ? HELD : 0));
    if (pointedRow === setOn) pointedRow = null;
  };
  const pointed = (event: PointerEvent<HTMLDivElement>) => {
    if ((on & HOVER && !picking) || event.buttons !== 0 || !opensTips(event)) return;
    if (picking) {
      if (!(on & SEEN)) setOn((f) => f | SEEN);
      return;
    }
    // One row is pointed at: the one before lets its actions go, even if it never heard the pointer leave.
    if (pointedRow && pointedRow !== setOn) pointedRow((f) => f & ~HOVER);
    pointedRow = setOn;
    setOn((f) => (f | HOVER | SEEN) & ~HELD);
  };
  // Focus a touch gave (Chromium focuses a tapped button, after the lift) draws nothing: with the tap's `:hover` that
  // sticks on a touch screen that also hovers, the buttons would stay up. The press is marked on the element
  // (`data-touch-focus`, no state), cleared when focus leaves the row or a key is pressed in it.
  const TOUCH = 'data-touch-focus';
  return (
    <div
      className="ib-rw"
      data-sends={sendNow && !picking ? '' : undefined}
      data-row={row.thread_id}
      // Archived, waiting for the list to settle without it (approval "inbox-list-view", R7): faded in place.
      data-archived={inboxRowArchived(row) && drawn !== 'archived' ? '' : undefined}
      data-menu={menu ? '' : undefined}
      onPointerEnter={pointed}
      onPointerMove={pointed}
      onPointerLeave={unpoint}
      // A scroll under a pointer at rest moves the row away with only the mouse's boundary events (Chrome sends no
      // pointerleave then), or none at all: the row lets its actions go on either, and on the next row's entry.
      onMouseLeave={unpoint}
      onPointerDown={(event) => {
        event.currentTarget.toggleAttribute(TOUCH, event.pointerType === 'touch');
        pressedAt = { x: event.clientX, y: event.clientY };
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) pressedAction(event.currentTarget, event.clientX, event.clientY)?.click();
      }}
      onFocus={(event) => {
        if (!event.currentTarget.hasAttribute(TOUCH)) setOn((f) => f | FOCUS);
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        event.currentTarget.removeAttribute(TOUCH);
        setOn((f) => f & ~FOCUS);
      }}
      onKeyDown={(event) => {
        // A key on a row a touch focused: the keyboard's now.
        if (event.currentTarget.hasAttribute(TOUCH)) {
          event.currentTarget.removeAttribute(TOUCH);
          setOn((f) => f | FOCUS);
        }
        // Tab from the row onto its own action, its one Tab stop (Archive and Snooze are not: Tab costs a row what its
        // one pill did) (focus fix 1): the actions show only while the row has keyboard focus, and focus leaves the
        // row before it reaches them, so the browser's own Tab finds them gone and drops focus on the page. The
        // wrapper holds them shown (`data-action-focus`) until focus leaves them; Shift+Tab back is the browser's.
        if (event.key !== 'Tab' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
        if (!(event.target instanceof HTMLElement) || !event.target.matches('[data-thread-id]')) return;
        const wrapper = event.currentTarget;
        const actions = wrapper.querySelector<HTMLElement>(':scope > .ib-racts');
        const first = actions?.querySelector<HTMLElement>('button:not([tabindex="-1"])');
        if (!actions || !first) return;
        event.preventDefault();
        wrapper.setAttribute('data-action-focus', '');
        const left = (out: FocusEvent) => {
          if (actions.contains(out.relatedTarget as Node | null)) return;
          wrapper.removeAttribute('data-action-focus');
          actions.removeEventListener('focusout', left);
        };
        actions.addEventListener('focusout', left);
        first.focus();
        if (document.activeElement !== first) left(new FocusEvent('focusout'));
      }}
    >
      <RowPointed.Provider value={(on & SEEN) !== 0}>{children}</RowPointed.Provider>
      {((on & (HOVER | FOCUS)) !== 0 || (menu && (on & HELD) !== 0)) && !picking && !row.later && (
        <RowHoverActs
          row={row}
          label={rowLabel(row, titleOf(row))}
          recipient={rowRecipient(row)}
          primary={primary}
          tint={tint}
          onPrimary={() => {
            if (primary === 'unarchive') onUnarchive?.(row);
            else if (primary === 'send') onSendNow?.(row);
            else if (primary === 'read') onMarkRead?.(row);
            else if (primary === 'unread') onMarkUnread?.(row);
          }}
        />
      )}
      {after}
    </div>
  );
}
