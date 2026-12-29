/**
 * The held list (the approved Workspaces behaviour): while the person reads,
 * the list on screen does not move. New agent activity waits behind the
 * "N new" notice until they press Show, change folder or page. The person's
 * own reads and actions wait too while a thread is open, and settle when it
 * closes (`settleOwn`; when that happens and how it moves: settle.ts). Pure.
 */

import { inboxGroupWaitsOnPerson, type InboxListGroupId, type InboxListRow, type InboxListSection } from '@plannotator/core/inbox-types';
import { INBOX_SNOOZED_BAND } from '@plannotator/core/inbox-snooze';
import { INBOX_SHIPPING_BAND } from '@plannotator/core/inbox-ship-it';
import { INBOX_DONE_BAND, inboxDoneOrder, inboxRowInDone } from '@plannotator/core/inbox-types';

/**
 * What the list draws from a read: the sections, then the Snoozed and Done bands under Quiet. Only the list
 * goes through here: neither band is a section, so what counts sections (the
 * sidebar, the tab, notifications) counts a row wherever it is drawn. The
 * held rules below treat both as more groups, so a row in either settles,
 * holds and comes back as any other row does.
 */
export function listGroups(model: { sections: readonly InboxListSection[]; snoozed?: readonly InboxListRow[] }): InboxListSection[] {
  const done: InboxListRow[] = [];
  const sections = model.sections.map((section) => {
    if (!section.threads.some(inboxRowInDone)) return section;
    done.push(...section.threads.filter(inboxRowInDone));
    return { ...section, threads: section.threads.filter((row) => !inboxRowInDone(row)) };
  });
  return [...sections, { ...INBOX_SNOOZED_BAND, threads: [...(model.snoozed ?? [])] }, { ...INBOX_DONE_BAND, threads: done.sort(inboxDoneOrder) }];
}

/** The group a row's state puts it in. */
function groupOf(row: InboxListRow): InboxListGroupId {
  if (row.snoozed) return INBOX_SNOOZED_BAND.id;
  if (inboxRowInDone(row)) return INBOX_DONE_BAND.id;
  return row.section;
}

/** The rows in the Done list alone. */
export const doneRowsOf = (sections: readonly InboxListSection[]): readonly InboxListRow[] => sections.find((section) => section.id === INBOX_DONE_BAND.id)?.threads ?? [];

/** Every list but Done: the sections without its rows, the same sections when it holds none. */
export const outsideDone = (sections: InboxListSection[]): InboxListSection[] => (doneRowsOf(sections).length > 0 ? sections.filter((section) => section.id !== INBOX_DONE_BAND.id) : sections);

/** The Done list: its rows alone, each in its own section, so what a row offers there is what it offers anywhere. */
export function doneSections(sections: readonly InboxListSection[]): InboxListSection[] {
  const rows = doneRowsOf(sections);
  return sections.filter((section) => !foldedBand(section.id)).map((section) => ({ ...section, threads: rows.filter((row) => row.section === section.id) }));
}

const quietDone = new WeakMap<InboxListRow, InboxListRow>();
/** A finished row where every thread is listed reads as a read one. */
function asRead(row: InboxListRow): InboxListRow {
  if (!row.unread) return row;
  let quiet = quietDone.get(row);
  if (!quiet) quietDone.set(row, (quiet = { ...row, unread: false }));
  return quiet;
}

/** All: every thread in its own section, the finished too, so one run draws them by their time. The snoozed keep their folded band under it. */
export function allSections(sections: readonly InboxListSection[]): InboxListSection[] {
  const folded = sections.filter((section) => section.id === INBOX_DONE_BAND.id).flatMap((section) => section.threads.map(asRead));
  return sections.filter((section) => section.id !== INBOX_DONE_BAND.id).map((section) => ({ ...section, threads: [...section.threads, ...folded.filter((row) => row.section === section.id)] }));
}

/** The Done list's order (listView.ts `ListSort.by`): when each ended. */
export const doneAt = (row: InboxListRow): string => row.done?.at ?? '';

/** Not one of the list's own rows (Snoozed, Simple list's Shipping, Done): the folded bands under it, and the Done list's. */
export function foldedBand(id: string): id is typeof INBOX_SNOOZED_BAND.id | typeof INBOX_SHIPPING_BAND.id | typeof INBOX_DONE_BAND.id {
  return id === INBOX_SNOOZED_BAND.id || id === INBOX_SHIPPING_BAND.id || id === INBOX_DONE_BAND.id;
}

/** A group's own order: the Snoozed band by return time, the Done band by when each ended, every other newest first. */
function orderOf(id: string): (left: InboxListRow, right: InboxListRow) => number {
  return id === INBOX_SNOOZED_BAND.id ? soonestBack : id === INBOX_DONE_BAND.id ? inboxDoneOrder : newestFirst;
}

export interface HeldNotice {
  count: number;
  /** "1 new in docs-site", or "3 new" across projects; null when nothing waits. */
  text: string | null;
  /** The one project the news is in ("docs-site"), drawn apart so a long name is cut, not wrapped; absent across projects. */
  project?: string;
}

function rowsById(sections: readonly InboxListSection[]): Map<string, InboxListRow> {
  const out = new Map<string, InboxListRow>();
  for (const section of sections) for (const row of section.threads) out.set(row.thread_id, row);
  return out;
}

/**
 * When the row's latest agent message arrived: `last_agent_at`, or, from an
 * Inbox older than that field, `last_at` while the last message is an agent's.
 * The person's replies and the Inbox's own notes (Mark read's set-aside note,
 * a late Undo's reopened note) move `last_at` but are never agent activity,
 * and a note written after an agent message must not hide that message.
 */
function lastAgentAt(row: InboxListRow): string | null {
  if (row.last_agent_at !== undefined) return row.last_agent_at;
  return row.last_author === 'agent' ? row.last_at : null;
}

/**
 * `row` carries agent activity the row on screen (`old`) lacks: a thread an
 * agent started, or a newer agent message (by `lastAgentAt`, so the Inbox's
 * notes never hide one). A row counts only while its last real message is an
 * agent's (`sent` null: `sent` reads past the notes): an agent message the
 * person replied after (in the thread they had open, say) is not news, and
 * neither is a thread unarchived elsewhere whose last word is the person's
 * (Sent, or Quiet after the agent read it). One more exception: a thread not on
 * screen that the person opened in this tab (`openedHere`: a link, a
 * notification, Settings' Unarchive) and whose agent messages they have all
 * seen (`unseen` 0) came in by their own hand (it was archived, say, and they
 * unarchived it). A thread read somewhere else (a phone, another tab) is not
 * exempt: this tab has not shown it, so it stays news here. A snoozed thread
 * is never news, whatever an agent wrote there (approval "inbox-snooze"), and
 * its return is: a row that comes to the top by the clock waits behind "N new"
 * as an agent's message does, so the list never moves under the reader. Nor is
 * a done one, until it needs the person (`inboxRowInDone`).
 */
function hasNewAgentActivity(old: InboxListRow | undefined, row: InboxListRow, openedHere?: ReadonlySet<string>): boolean {
  if (row.snoozed || inboxRowInDone(row)) return false;
  if (row.snooze_back && row.snooze_back !== old?.snooze_back) return true;
  const at = lastAgentAt(row);
  // The person's own reply came after the agent's last message (`sent` reads
  // past the notes): whatever the agent wrote before it, they answered, on
  // screen or not. Without notes this is the old `last_author === 'agent'` rule.
  if (at === null || (row.sent ?? null) !== null) return false;
  if (old === undefined) return !(openedHere?.has(row.thread_id) && row.unseen === 0);
  // An older row on screen without the field: compare with its last_at, as before.
  const before = old.last_agent_at !== undefined ? (old.last_agent_at ?? '') : old.last_at;
  return at > before;
}

/**
 * The thread's row now (`current`) carries agent activity the row drawn on screen (`drawn`) does not show: that news
 * waits behind "N new · Show". Mark all as read (markAllRead.ts) leaves such a thread out, so it stays new. `drawn`
 * undefined: the list on screen has no row for the thread (one an agent wrote in is news).
 */
export function waitsBehindShow(drawn: InboxListRow | undefined, current: InboxListRow): boolean {
  return hasNewAgentActivity(drawn, current);
}

/**
 * The thread the held list treats as open (design record
 * "inbox-new-in-open-thread", approved 2026-10-12): the thread the person
 * has open, or the one they just closed until the list settles. While it is
 * open, whatever arrives there is its own business (`asOf` absent). Once
 * closed, `asOf` is its list row as it stood at the close (null when the list
 * had none): only what arrived while it was open is exempt, and an agent
 * message after the close is news like any other.
 */
export interface OpenThread {
  threadId: string;
  asOf?: InboxListRow | null;
}

/** `row` is the open thread's, and nothing an agent wrote after the close is in it. */
function isOpenRow(row: InboxListRow, open: OpenThread | null | undefined): boolean {
  if (!open || row.thread_id !== open.threadId) return false;
  if (open.asOf === undefined) return true;
  return open.asOf !== null && !hasNewAgentActivity(open.asOf, row);
}

/**
 * The rows of `latest` with agent activity the list on screen does not show:
 * a thread it lacks, or one whose last message is a newer agent message. The
 * person's own picks, replies and looks never count. `open`: the thread the
 * person has open, or just closed until the list settles (design record
 * "inbox-new-in-open-thread", approved 2026-10-12), which is never news here:
 * its own row and its pill say what arrived there. In the list's order.
 */
function newsRows(shown: readonly InboxListSection[], latest: readonly InboxListSection[], openedHere?: ReadonlySet<string>, open?: OpenThread | null): InboxListRow[] {
  const before = rowsById(shown);
  return [...rowsById(latest).values()].filter((row) => !isOpenRow(row, open) && hasNewAgentActivity(before.get(row.thread_id), row, openedHere));
}

/**
 * The news that waits (`newsRows`), each with the row the list on screen has for that thread (undefined: the list
 * lacks it): what the held line's words read (newsWords.ts), new thread, question or reply.
 */
export function heldArrivalRows(
  shown: readonly InboxListSection[],
  latest: readonly InboxListSection[],
  openedHere?: ReadonlySet<string>,
  open?: OpenThread | null,
): { row: InboxListRow; was: InboxListRow | undefined }[] {
  const before = rowsById(shown);
  return newsRows(shown, latest, openedHere, open).map((row) => ({ row, was: before.get(row.thread_id) }));
}

/** What "N new" says of the news that waits (`newsRows`): how many threads, and the one project they are in. */
export function heldNotice(
  shown: readonly InboxListSection[],
  latest: readonly InboxListSection[],
  openedHere?: ReadonlySet<string>,
  open?: OpenThread | null,
  /** The window's project names by id (`windowProjectNames`); a project not in it reads its server name. */
  names?: ReadonlyMap<string, string>,
): HeldNotice {
  const rows = newsRows(shown, latest, openedHere, open);
  const count = rows.length;
  // By id: two projects can share a name ("api" at work and at home), and two
  // projects are never "new in api".
  const projects = new Map<string, string>();
  for (const row of rows) projects.set(row.project.id, names?.get(row.project.id) ?? row.project.name);
  if (count === 0) return { count, text: null };
  if (projects.size !== 1) return { count, text: `${count} new` };
  const project = [...projects.values()][0]!;
  return { count, text: `${count} new in ${project}`, project };
}

/**
 * The rows Show brings in (design record "inbox-polish", item 6): each row of
 * `latest` the list on screen lacks, or that carries agent activity the row on
 * screen does not show (so it moved or changed). A row that stays as it was,
 * or that changed only by the person's own hand (already shown in place), is
 * not one of them.
 */
export function showBroughtIn(shown: readonly InboxListSection[], latest: readonly InboxListSection[]): Set<string> {
  const before = rowsById(shown);
  const out = new Set<string>();
  for (const row of rowsById(latest).values()) {
    const old = before.get(row.thread_id);
    if (old === undefined || hasNewAgentActivity(old, row)) out.add(row.thread_id);
  }
  return out;
}

/**
 * The held list with each row's own state brought up to date in place. The
 * rows keep their sections and their order, which wait for an action; but a
 * row whose thread changed without new agent activity (the reply was
 * delivered, an agent read it, the thread was resolved) shows its state as it
 * now is, so a Sent row stops saying "Saved for" once the agent has the
 * reply. A row with new agent activity keeps what was on screen: that change
 * waits behind "N new". A row whose thread is gone stays as it was here;
 * `goneRows` says which leave (archived or deleted elsewhere).
 */
export function refreshHeldRows(shown: readonly InboxListSection[], latest: readonly InboxListSection[], open?: OpenThread | null): InboxListSection[] {
  const fresh = rowsById(latest);
  // What did not change stays the same objects: a read that changed no row on screen keeps the list drawn as it is.
  let changed = false;
  const sections = shown.map((section) => {
    let moved = false;
    const threads = section.threads.map((row) => {
      const next = fresh.get(row.thread_id);
      // The open thread's row always tells its state, in place: bold when an
      // agent message arrives, not bold once it is seen (it never moves).
      const take = next && (isOpenRow(next, open) || !hasNewAgentActivity(row, next)) ? next : row;
      if (take !== row) moved = true;
      return take;
    });
    if (!moved) return section;
    changed = true;
    return { ...section, threads };
  });
  return changed ? sections : (shown as InboxListSection[]);
}

/** A draft never adds or removes a thread. Refresh its held copy in place without
 * regrouping the list or releasing another thread's activity behind Show. */
export function refreshHeldDraft(shown: InboxListSection[] | null, latest: { sections: InboxListSection[]; snoozed?: InboxListRow[] }, draft: InboxListRow, open: OpenThread | null): InboxListSection[] | null {
  if (!shown || !hasRows(shown)) return listGroups(latest);
  const matches = (r: InboxListRow) => r.thread_id === draft.thread_id;
  for (const section of shown) {
    const index = section.threads.findIndex(matches);
    if (index < 0) continue;
    const row = section.threads[index]!;
    const next = latest.sections.find((s) => s.id === draft.section)?.threads.find(matches) ?? latest.snoozed?.find(matches);
    if (!next || next === row || (!isOpenRow(next, open) && hasNewAgentActivity(row, next))) return shown;
    const threads = section.threads.slice();
    threads[index] = next;
    return shown.map((s) => s === section ? { ...s, threads } : s);
  }
  return shown;
}

/**
 * The rows on screen whose thread the read no longer lists: archived or deleted in another window, on the phone, or
 * by its agent. They leave every window's list at once, as a pin or a snooze from elsewhere moves its row (the
 * owner, 2026-11-10). Two stay: the open thread's (`open`), and a row drawn archived (a thread that came back from
 * the archive), which leaves when the list settles. A thread this window archives has left already (archiveLeave.ts).
 */
export function goneRows(shown: readonly InboxListSection[] | null, latest: readonly InboxListSection[], open: string | null): Set<string> {
  const out = new Set<string>();
  if (!hasRows(shown)) return out;
  const listed = rowsById(latest);
  for (const section of shown!) {
    for (const row of section.threads) if (!listed.has(row.thread_id) && row.thread_id !== open && row.resolved_at == null) out.add(row.thread_id);
  }
  return out;
}

/**
 * What changed elsewhere (another window, the phone, a linked computer) that no "N new" tells of, so the held list
 * takes it at once. `gone`: archived or deleted there (`goneRows`). `back`: an archive undone there, the row as it left,
 * and a thread the list lacks with no agent news in it, as `settleOwn` would put it in: a New message the person sent
 * there, say. An agent's message waits behind "N new" as any does.
 */
export function createLeftRows() {
  const left = new Map<string, InboxListRow>();
  return {
    read(shown: readonly InboxListSection[] | null, latest: readonly InboxListSection[], open: string | null): { gone: Set<string>; back: string[] } {
      const listed = rowsById(latest);
      const back: string[] = [];
      for (const [id, row] of left) {
        const now = listed.get(id);
        if (!now) continue;
        left.delete(id);
        if (!hasNewAgentActivity(row, now)) back.push(id);
      }
      const gone = goneRows(shown, latest, open);
      const drawn = rowsById(shown ?? []);
      for (const id of gone) left.set(id, drawn.get(id)!);
      if (hasRows(shown)) for (const [id, row] of listed) if (!drawn.has(id) && !row.snoozed && !back.includes(id) && !hasNewAgentActivity(undefined, row)) back.push(id);
      return { gone, back };
    },
    clear: () => left.clear(),
  };
}

/** Rows the person reads in place, the Done list's too: a folded band alone holds nothing still, so a read is adopted whole. */
export function hasRows(sections: readonly InboxListSection[] | null): boolean {
  return !!sections && sections.some((s) => (!foldedBand(s.id) || s.id === INBOX_DONE_BAND.id) && s.threads.length > 0);
}

/** The list on screen without these rows; nothing else moves. */
export function withoutRows(shown: readonly InboxListSection[], ids: ReadonlySet<string>): InboxListSection[] {
  // Nothing to take out: the same list, so a no-op set stays one (no new render).
  if (ids.size === 0 || !shown.some((section) => section.threads.some((row) => ids.has(row.thread_id)))) return shown as InboxListSection[];
  return shown.map((section) => (section.threads.some((row) => ids.has(row.thread_id)) ? { ...section, threads: section.threads.filter((row) => !ids.has(row.thread_id)) } : section));
}

/** The list's own order within a section (packages/core/inbox-list.ts): newest first, ties on the thread id. */
function newestFirst(left: InboxListRow, right: InboxListRow): number {
  return right.last_at.localeCompare(left.last_at) || left.thread_id.localeCompare(right.thread_id);
}

/**
 * The list settled for the person's own reads and actions only (design
 * record "inbox-open-stays-put", approved 2026-10-12): every row takes the
 * section and the place `latest` gives it, except what an agent did since the
 * list on screen was drawn, which still waits behind "N new · Show". A thread
 * the list on screen lacks and an agent started stays out; a row with a newer
 * agent message keeps the state it had on screen and the place that state
 * gives it. A thread gone from `latest` leaves (an archived one, archived while
 * it was open). Show adopts `latest` whole. `open`: the thread just closed,
 * which settles as it now is whatever arrived while it was open (design
 * record "inbox-new-in-open-thread", decision 2: an arrival the person did
 * not see brings it back unread).
 */
export function settleOwn(
  shown: readonly InboxListSection[],
  latest: readonly InboxListSection[],
  openedHere?: ReadonlySet<string>,
  open?: OpenThread | null,
): InboxListSection[] {
  const before = rowsById(shown);
  const known = new Set<string>(latest.map((section) => section.id));
  // A row held in a band stays there: its own `section` says where it was, not where it is drawn.
  const inBand = new Set(shown.find((section) => section.id === INBOX_SNOOZED_BAND.id)?.threads.map((row) => row.thread_id));
  const inDone = new Set(shown.find((section) => section.id === INBOX_DONE_BAND.id)?.threads.map((row) => row.thread_id));
  const buckets = new Map<string, InboxListRow[]>();
  const put = (sectionId: string, row: InboxListRow) => {
    const bucket = buckets.get(sectionId);
    if (bucket) bucket.push(row);
    else buckets.set(sectionId, [row]);
  };
  for (const section of latest) {
    for (const row of section.threads) {
      const old = before.get(row.thread_id);
      // The thread just closed settles where its state puts it, an agent
      // message that arrived while it was open included: seen, by its state
      // (often Quiet); not yet seen, back as unread (New, or Waiting when it asks).
      if (isOpenRow(row, open) || !hasNewAgentActivity(old, row, openedHere)) put(section.id, row);
      // Drawn archived (the person's own archive leaves at once, archiveLeave.ts), and an agent wrote in it after
      // the close (an agent message before the close made it the open row, settled above by its state:
      // back unread when not seen): the archive settles (the row leaves) and that message waits behind
      // "N new", like any agent activity.
      else if (old && (old.resolved_at ?? null) !== null && old.back_from_archive !== true) continue;
      // Held: the state on screen, in the section that state sits in.
      else if (old)
        put(
          inBand.has(old.thread_id) && known.has(INBOX_SNOOZED_BAND.id)
            ? INBOX_SNOOZED_BAND.id
            : inDone.has(old.thread_id) && known.has(INBOX_DONE_BAND.id)
              ? INBOX_DONE_BAND.id
              : known.has(old.section)
                ? old.section
                : section.id,
          old,
        );
    }
  }
  return latest.map((section) => ({ ...section, threads: (buckets.get(section.id) ?? []).sort(orderOf(section.id)) }));
}

/** The band's own order (core inbox-snooze.ts): a row a settle leaves there keeps its place by its time. */
function soonestBack(left: InboxListRow, right: InboxListRow): number {
  return (left.snoozed?.until ?? '').localeCompare(right.snoozed?.until ?? '') || left.thread_id.localeCompare(right.thread_id);
}

/**
 * One row settled, the rest of the list held: where the thread covers the
 * list (a phone, a stacked window) the list is shown on Back exactly as the
 * person left it (settle.ts), except the thread they just closed when an
 * agent message arrived there that they did not see: it comes back unread, in
 * the section its state now gives it (New, or Waiting when it asks), at its
 * place there, instead of staying where it was (folded Quiet, say). Nothing
 * else moves. Without a row for it in `latest` the list stays as it is.
 */
export function settleThread(shown: readonly InboxListSection[], latest: readonly InboxListSection[], threadId: string): InboxListSection[] {
  const next = rowsById(latest).get(threadId);
  return next ? settleRow(shown, next) : shown.map((section) => ({ ...section }));
}

/** One row put where its own state places it, the rest of the list held. */
export function settleRow(shown: readonly InboxListSection[], next: InboxListRow): InboxListSection[] {
  const place = groupOf(next);
  return shown.map((section) => {
    const threads = section.threads.filter((row) => row.thread_id !== next.thread_id);
    if (section.id !== place) return { ...section, threads };
    const at = threads.findIndex((row) => orderOf(place)(next, row) < 0);
    threads.splice(at < 0 ? threads.length : at, 0, next);
    return { ...section, threads };
  });
}

/**
 * The thread just closed, settled from a read that came before its own look landed (the look's answer, or the
 * linked machine's frame that carries it, was still on its way): that read placed it while still unseen (New), so it
 * stayed there, drawn read. A later read with its row seen moves it where its state now puts it (Quiet, say), as the
 * settle would have. `undefined`: its look has not landed yet; else the list (unchanged when the row is where it
 * belongs, or when an agent wrote there after the close: that waits behind "N new").
 */
export function settleLateLook(shown: readonly InboxListSection[], latest: readonly InboxListSection[], closed: OpenThread): InboxListSection[] | undefined {
  const next = rowsById(latest).get(closed.threadId);
  if (!next) return shown as InboxListSection[];
  const own = isOpenRow(next, closed);
  if (own && next.unseen > 0) return undefined;
  if (!own || drawnSection(shown, next.thread_id) === groupOf(next)) return shown as InboxListSection[];
  return settleThread(shown, latest, closed.threadId);
}

/**
 * The rows on screen a snooze change moves by itself (`event: snoozes` with no thread open, approval
 * "inbox-list-view", R7): each row drawn in the Snoozed band that the read shows not snoozed, or drawn in its
 * group and now snoozed (another tab or machine snoozed or unsnoozed it). Nothing else moves, and the list is not
 * sorted whole: the person's pending reads and archives keep their places. A snooze run out by the clock is not one:
 * its return is news, which waits behind "N new" (`hasNewAgentActivity`). The person's own snooze and unsnooze have
 * moved their row already, so it is not here either.
 */
export function snoozeChangedRows(shown: readonly InboxListSection[], latest: readonly InboxListSection[]): string[] {
  const fresh = rowsById(latest);
  const out: string[] = [];
  for (const section of shown) {
    for (const row of section.threads) {
      const next = fresh.get(row.thread_id);
      if (!next || (section.id === INBOX_SNOOZED_BAND.id) === !!next.snoozed) continue;
      if (!hasNewAgentActivity(row, next)) out.push(row.thread_id);
    }
  }
  return out;
}

/**
 * Where the thread covers the list, does Back move the thread just closed
 * (`settleThread`) instead of showing it as left? Yes when an agent message
 * there is still unseen (it comes back unread), and when the thread now waits
 * on the person (Stopped, Holding, Waiting: an agent asked while it was open,
 * seen or not) and is drawn in another group, so it is never left folded in
 * Quiet with questions open. A thread only read stays where it was left. A
 * thread snoozed or unsnoozed while it
 * was open goes to its place: that is what the person just asked for. A
 * routine's run that started while it was open (`scheduled_running`) and is
 * drawn in Quiet or Sent comes up under New, as `routineRunsEnter` brings it in
 * for a closed thread; else a phone's Back left it folded for the whole run.
 */
export function settlesOnBack(shown: readonly InboxListSection[], row: InboxListRow): boolean {
  const drawn = shown.find((section) => section.threads.some((other) => other.thread_id === row.thread_id));
  if (drawn && (drawn.id === INBOX_SNOOZED_BAND.id) !== !!row.snoozed) return true;
  if (row.snoozed) return false;
  if (drawn?.id === INBOX_DONE_BAND.id && !inboxRowInDone(row)) return true;
  if (row.scheduled_running === true && (drawn?.id === 'quiet' || drawn?.id === 'sent')) return true;
  if (row.unseen > 0) return true;
  const onYou = inboxGroupWaitsOnPerson;
  if (!onYou(row.section)) return onYou(drawn?.id);
  return drawn?.id !== row.section;
}

/**
 * The held list with threads the person just started (compose's Send) put in
 * (the owner, 2026-10-16: "When I create a new thread and hit send, why
 * doesn't it show up in the Sent list?"). A thread the person started is
 * their own action, like a pick or a Send in the open thread, which the held
 * list shows at once; it is not agent activity, so nothing about it waits
 * behind "N new". Each row `latest` has for `threadIds` and the list on
 * screen lacks goes into its section at its place there (newest first: the
 * top of Sent); every other row keeps its section and its order. A thread
 * already on screen, or not in `latest`, changes nothing. Also a write's own
 * rows that the list on screen lost (App.tsx `afterWrite`: an Undo of Archive
 * after the list settled without the row); a snoozed one goes into the band.
 */
export function addOwnThreads(shown: readonly InboxListSection[], latest: readonly InboxListSection[], threadIds: readonly string[]): InboxListSection[] {
  const fresh = rowsById(latest);
  const onScreen = rowsById(shown);
  const adding = threadIds.map((id) => fresh.get(id)).filter((row): row is InboxListRow => row !== undefined && !onScreen.has(row.thread_id));
  // The list always carries every section its server places rows in (empty ones included), so the row's section is on screen.
  return shown.map((section) => {
    const threads = [...section.threads];
    for (const row of adding) {
      if (groupOf(row) !== section.id) continue;
      const at = threads.findIndex((other) => orderOf(section.id)(row, other) < 0);
      threads.splice(at < 0 ? threads.length : at, 0, row);
    }
    return { ...section, threads };
  });
}

/**
 * Everything `latest` says (Show's adopt), except the thread the person has
 * open: its row stays in the group it is drawn in and at its place there
 * (between the same neighbours, never re-sorted by its time), so a refresh
 * beside an open thread (click Inbox to refresh, the list's title) never
 * takes the selected row out of view. Its state is the read's, or, when the
 * read has no row for it, the row as drawn (also how archiveLeave.ts
 * `rowsBack` puts a row back between its neighbours). It takes its own place
 * when the thread closes. A thread not on screen is the read.
 */
export function adoptKeepingOpen(shown: readonly InboxListSection[], latest: readonly InboxListSection[], threadId: string): InboxListSection[] {
  // The group it is drawn in (a held row's own `section` may already say where it will go).
  const drawn = shown.find((section) => section.threads.some((row) => row.thread_id === threadId));
  if (!drawn) return latest.map((section) => ({ ...section }));
  const at = drawn.threads.findIndex((row) => row.thread_id === threadId);
  const row = rowsById(latest).get(threadId) ?? drawn.threads[at]!;
  return latest.map((section) => {
    const threads = section.threads.filter((other) => other.thread_id !== threadId);
    if (section.id !== drawn.id) return { ...section, threads };
    // Before the nearest row that followed it on screen and is still in this group, else after the nearest that preceded it.
    const here = new Set(threads.map((other) => other.thread_id));
    const after = drawn.threads.slice(at + 1).find((other) => here.has(other.thread_id));
    const before = [...drawn.threads.slice(0, at)].reverse().find((other) => here.has(other.thread_id));
    const index = after
      ? threads.findIndex((other) => other.thread_id === after.thread_id)
      : before
        ? threads.findIndex((other) => other.thread_id === before.thread_id) + 1
        : 0;
    threads.splice(index, 0, row);
    return { ...section, threads };
  });
}

/**
 * The group a thread's row sits in on screen, or null when the list on screen
 * has none for it. While the list holds still this can differ from the row's
 * own `section`, which says where it will settle.
 */
export function drawnSection(shown: readonly InboxListSection[] | null, threadId: string): InboxListGroupId | null {
  return shown?.find((section) => section.threads.some((row) => row.thread_id === threadId))?.id ?? null;
}

/**
 * Undo of a row moved on screen only (Mark read on a seen update held in New,
 * markRead.ts `seenHeldInNew`): the row goes back into the group it was drawn
 * in `before`, between the same neighbours, in its state as it is now; every
 * other row stays as it is on screen. A row no longer on screen stays out.
 */
export function putRowBack(shown: readonly InboxListSection[], before: readonly InboxListSection[], threadId: string): InboxListSection[] {
  if (drawnSection(shown, threadId) === null) return shown.map((section) => ({ ...section }));
  return adoptKeepingOpen(before, shown, threadId);
}

/**
 * Undo of Mark read (App.tsx `markRead`): the row comes back into the group it
 * was drawn in when Mark read was pressed (`before`), between the same
 * neighbours, in its state as it is now (`next`). Only when a settle moved it
 * since (another thread closed and the list tidied: the read row went into
 * folded Quiet), so it is never left hidden there while it waits on the person
 * again. Null when it has not moved, or either list has no row for it.
 */
export function putReadRowBack(shown: readonly InboxListSection[], before: readonly InboxListSection[], next: InboxListRow): InboxListSection[] | null {
  const was = drawnSection(before, next.thread_id);
  const is = drawnSection(shown, next.thread_id);
  if (was === null || is === null || was === is) return null;
  return putRowBack(replaceHeldRow(shown, next), before, next.thread_id);
}

/**
 * The look the window sends when a thread opens has gone out: the open row
 * reads as looked at until the server has taken the look and the list has
 * been read again (App.tsx `looking`), which then gives the server's row. Its
 * news is seen (`unseen` 0), so the row is no longer bold (shared/inbox/list.ts
 * `inboxRowUnread`), in the group it is drawn in, and it offers Mark unread at
 * once, on its hover action, the header's ⋯ and a phone's swipe (markRead.ts
 * `canMarkUnread`): a row in Stopped, Holding up work or Waiting on you too
 * (the owner, 2026-11-25), whose Mark read stays in the row menu, the ⋯ and
 * on `E` while its questions wait. Only picks not sent ("Answered, not sent")
 * keep a row in New bold: it waits on the person's Send, and keeps Mark read.
 */
export function lookedRow(row: InboxListRow): InboxListRow {
  if (row.unseen === 0) return row;
  return { ...row, unseen: 0, unread: row.unread && row.section === 'new' && row.answered_not_sent };
}

/** The list on screen with the rows of `threadIds` read as looked at (`lookedRow`); the group each is drawn in never changes. */
export function markHeldRowLooked(shown: readonly InboxListSection[], threadIds: ReadonlySet<string>): InboxListSection[] {
  return shown.map((section) => ({
    ...section,
    threads: section.threads.map((row) => (threadIds.has(row.thread_id) ? lookedRow(row) : row)),
  }));
}

/**
 * The server's row for a thread in place of the one on screen, in the group it
 * is drawn in (the list holds still). For a write that found the row on screen
 * out of date (Mark unread answering `wrote: false`: an agent wrote there and
 * the held list kept the old row behind "N new"): the row shows what is true
 * now, bold with Mark read, instead of offering the same dead click again.
 */
export function replaceHeldRow(shown: readonly InboxListSection[], next: InboxListRow): InboxListSection[] {
  return shown.map((section) => ({
    ...section,
    threads: section.threads.map((row) => (row.thread_id === next.thread_id ? next : row)),
  }));
}

/** One project's rows only; the sections stay, empty ones included. */
export function filterSections(sections: readonly InboxListSection[], projectId: string | null): InboxListSection[] {
  if (!projectId) return sections.map((s) => ({ ...s }));
  return sections.map((s) => ({ ...s, threads: s.threads.filter((row) => row.project.id === projectId) }));
}

/** The rows that wait on the person (core's `inboxSectionWaitsOnPerson`: Stopped, Holding, Waiting, Tagged you): the sidebar counts. */
export function waitingCount(sections: readonly InboxListSection[], projectId?: string): number {
  let n = 0;
  for (const section of sections) {
    if (!inboxGroupWaitsOnPerson(section.id)) continue;
    for (const row of section.threads) if (!projectId || row.project.id === projectId) n += 1;
  }
  return n;
}

/**
 * The rows on screen once a list read or a record brought `latest`: nothing on screen yet, the whole list; adopted
 * (an action, Show), the whole list, the open thread's row kept where it is (`keep`); else held, each row's own
 * state following at once and the rows `gone` (archived or deleted elsewhere) left out.
 */
export function shownAfter(shown: InboxListSection[] | null, latest: InboxListSection[], how: { adopt: boolean; keep: string | null; open: OpenThread | null; gone: ReadonlySet<string>; back?: readonly string[] }): InboxListSection[] {
  if (shown === null || !hasRows(shown)) return latest;
  if (how.adopt) return how.keep ? adoptKeepingOpen(shown, latest, how.keep) : latest;
  const kept = withoutRows(refreshHeldRows(shown, latest, how.open), how.gone);
  return laterRowsFollow(routineRunsEnter(doneRowsEnter(how.back?.length ? addOwnThreads(kept, latest, how.back) : kept, latest, how.open), latest, how.open), latest);
}

/** A thread whose work ended goes to Done at once, as one archived elsewhere leaves; never while a thread is open. */
export function doneRowsEnter(shown: readonly InboxListSection[], latest: readonly InboxListSection[], open?: OpenThread | null): InboxListSection[] {
  if (open) return shown as InboxListSection[];
  const there = new Set(doneRowsOf(shown).map((row) => row.thread_id));
  const entering = new Set(doneRowsOf(latest).filter((row) => !there.has(row.thread_id)).map((row) => row.thread_id));
  return entering.size === 0 ? (shown as InboxListSection[]) : addOwnThreads(withoutRows(shown, entering), latest, [...entering]);
}

/**
 * Send later's waiting New messages (`row.later`) are the person's own words, wherever they were scheduled (this
 * window, another window, a command): their rows come in and leave at once, never behind "N new".
 */
export function laterRowsFollow(shown: readonly InboxListSection[], latest: readonly InboxListSection[]): InboxListSection[] {
  const fresh = rowsById(latest);
  const gone = new Set([...rowsById(shown).values()].filter((row) => row.later && !fresh.has(row.thread_id)).map((row) => row.thread_id));
  const kept = gone.size > 0 ? withoutRows(shown, gone) : (shown as InboxListSection[]);
  const adding = [...fresh.values()].filter((row) => row.later).map((row) => row.thread_id);
  return adding.length > 0 ? addOwnThreads(kept, latest, adding) : kept;
}

/**
 * A routine's run that starts comes into the held list at once, under New with its Running mark (the owner,
 * 2026-11-24: while a routine's run is going, its thread sits under New until the run ends). Its divider is the
 * person's message, not agent activity, so the held rules would leave it out (a thread not on screen) or folded where
 * it was (Quiet, Sent) until a reload; a run going is shown, not news held back. Only a row the read places in New
 * for its run (`scheduled_running`, shared/inbox/list.ts) moves, and only from Quiet or Sent or from off screen: a row
 * the person snoozed, or one drawn in New or above, stays; the open thread's row never moves under
 * the reader (it settles when it closes); and a row with agent words the list on screen does not show still waits
 * behind "N new", so nothing else comes out of hold this way. When the run ends the row stays where it is on screen
 * until the list settles, as every row does.
 */
export function routineRunsEnter(shown: readonly InboxListSection[], latest: readonly InboxListSection[], open?: OpenThread | null): InboxListSection[] {
  const newRows = latest.find((section) => section.id === 'new')?.threads ?? [];
  if (!newRows.some((row) => row.scheduled_running === true)) return shown as InboxListSection[];
  const drawn = rowsById(shown);
  const entering = new Set<string>();
  for (const section of latest) {
    if (section.id !== 'new') continue;
    for (const row of section.threads) {
      if (row.scheduled_running !== true || row.thread_id === open?.threadId) continue;
      const at = drawnSection(shown, row.thread_id);
      if (at !== null && at !== 'quiet' && at !== 'sent') continue;
      if (waitsBehindShow(drawn.get(row.thread_id), row)) continue;
      entering.add(row.thread_id);
    }
  }
  if (entering.size === 0) return shown as InboxListSection[];
  return addOwnThreads(withoutRows(shown, entering), latest, [...entering]);
}
