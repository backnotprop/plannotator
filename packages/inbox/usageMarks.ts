/**
 * The anonymous usage totals' `ui` group (packages/core/usage-metrics.ts USAGE_USE_FACTS): which of the Inbox's buttons
 * and menu items a window used at least once today. One capture-phase click listener on the document reads a fixed
 * table of controls (USE_MARKS), each found by the `data-*` attribute it carries (inert ones only where two controls
 * share one: the reaction tray's `data-tray-for`, the 👍's and Reply's `data-held`). Only "used today" goes out, once a UTC day per
 * fact per page: never how often, never which thread, project, agent or tag (no text, id or attribute value is read
 * beyond matching the fixed selectors).
 *
 *  - Only a person's own press counts (`event.isTrusted`): a click a script dispatches is not one.
 *  - Nothing under the tour (the window's `data-tour`) counts: its controls are real, its presses a walkthrough's.
 *  - A Base UI menu item opened with Enter or Space dispatches its click from a script (useButton's
 *    `dispatchClickWithModifiers`), so the keydown that did it is what counts there: a trusted Enter or Space on an
 *    element with a menu-item role.
 *  - A disabled control (`disabled`, `aria-disabled="true"`, Base UI's `data-disabled`) counts nothing.
 *  - The nearest listed control around the press counts (a menu item inside a menu inside a header counts as the item).
 *  - Never throws, never stops or changes the event.
 *
 * A selector naming an attribute (or value) no code writes fails usageMarksSource.test.ts; the usageMarks*.test.tsx
 * files press the real controls of the sidebar, the list, a row, a thread's header, menu and foot, and the reply.
 */
import type { UsageUseFact, UsageWindowFact } from '@plannotator/core/usage-metrics';
import { isPhone } from '@plannotator/ui/components/inbox-thread/field/phone';
import { storage } from '@plannotator/ui/utils/storage';
import { SIDEBAR_OPEN_COOKIE } from './app/constants';

/** Each fact and the controls that mark it, nearest first wins; a control matching two rows counts the first. Each
 * attribute value in a selector must be written as that attribute's value somewhere (usageMarksSource.test.ts). */
export const USE_MARKS: readonly (readonly [UsageUseFact, string])[] = [
  // The sidebar.
  ['ui.nav.search', '[data-open-search]'],
  ['ui.nav.compose', '[data-open-compose]'],
  ['ui.nav.inbox', '[data-inbox-nav]'],
  ['ui.nav.board', '[data-board-nav]'],
  ['ui.nav.routines', '[data-scheduled-nav]'],
  ['ui.nav.reviews', '[data-pulls-nav]'],
  ['ui.nav.artifacts', '[data-artifacts-nav]'],
  ['ui.nav.drafts', '[data-drafts-nav]'],
  ['ui.nav.settings', '[data-settings-nav]'],
  ['ui.nav.help', '[data-help-button]'],
  ['ui.nav.help_tour', '[data-help-item="tour"]'],
  ['ui.nav.help_feedback', '[data-help-item="feedback"]'],
  ['ui.nav.theme', '[data-theme-toggle]'],
  ['ui.nav.pinned', '[data-pinned-row]'],
  ['ui.nav.agent', '[data-agent-open]'],
  ['ui.nav.agent_add', '[data-agents-add]'],
  ['ui.nav.agent_rename', '[data-agent-action="rename"], [data-agent-action="reset"]'],
  ['ui.nav.agent_stop', '[data-agent-action="stop"]'],
  ['ui.nav.agent_delete', '[data-agent-action="delete"]'],
  ['ui.nav.project', '[data-project-open]'],
  ['ui.nav.project_new', '[data-pplus]'],
  ['ui.nav.project_rename', '[data-project-action="rename"], [data-project-action="reset"]'],
  ['ui.nav.project_icon', '[data-project-action="picture"], [data-project-action="unpicture"]'],
  ['ui.nav.project_read_all', '[data-project-action="read"]'],
  ['ui.nav.project_archive_all', '[data-project-action="archive"]'],
  ['ui.nav.project_combine', '[data-project-combine]'],
  ['ui.nav.tag', '[data-tag-row], [data-tag-action="open"]'],
  ['ui.nav.tag_menu', '[data-tag-action], [data-tag-menu] [role^="menuitem"]'],
  ['ui.nav.tag_new', '[data-tags-add]'],
  ['ui.nav.fold', '[data-sidebar-section]'],
  ['ui.nav.collapse', '[data-sidebar="trigger"]'],
  ['ui.nav.customize', '[data-sidebar-toggle]'],
  // The list's header and its menu.
  ['ui.list.filter_open', '[data-list-filter]'],
  ['ui.list.more', '[data-tidy-menu]'],
  ['ui.list.select', '[data-select-threads]'],
  ['ui.list.mark_all_read', '[data-list-mark-all-read]'],
  ['ui.list.show_archived', '[data-show-archived-option]'],
  ['ui.list.refresh', '[data-tidy-refresh]'],
  ['ui.list.tidy', '[data-tidy-item]'],
  ['ui.list.section_fold', '[data-use="list.section_fold"]'],
  ['ui.list.section_menu', '[data-band-action]'],
  ['ui.list.new_pill', '[data-list-new-pill]'],
  // A row: its hover buttons and its menu.
  ['ui.row.hover_archive', '[data-row-archive]'],
  ['ui.row.hover_read', '[data-row-mark-read], [data-row-mark-unread]'],
  ['ui.row.hover_snooze', '[data-row-snooze]'],
  ['ui.row.menu_pin', '[data-row-action="pin"], [data-row-action="unpin"]'],
  ['ui.row.menu_copy', '[data-row-action^="copy-"]'],
  ['ui.row.menu_priority', '[data-row-action^="priority-"]'],
  ['ui.row.menu_rename', '[data-row-action="rename"]'],
  ['ui.row.menu_read', '[data-row-action="read"], [data-row-action="mark-unread"]'],
  ['ui.row.menu_snooze', '[data-row-action="snooze"], [data-row-action="unsnooze"]'],
  ['ui.row.menu_archive', '[data-row-action="archive"], [data-row-action="unarchive"]'],
  ['ui.row.menu_open_beside', '[data-row-action="open-beside"], [data-row-action="open-own-tab"]'],
  // Selected threads.
  ['ui.picks.archive', '[data-bulk-action="archive"]'],
  ['ui.picks.read', '[data-bulk-action="read"]'],
  // The bar's Snooze, and Snooze in the menu a right-click on picked rows opens.
  ['ui.picks.snooze', '[data-pick-menu="snooze"], [data-bulk-action="snooze"]'],
  ['ui.picks.tag', '[data-pick-popup] [data-add-tag-item], [data-picked-menu] [data-add-tag-item]'],
  ['ui.picks.combine', '[data-pick-combine]'],
  // A thread's header and its ⋯ menu.
  // Not a phone's "Back to the thread" from the Artifacts view: that one leaves the Artifacts, not the thread.
  ['ui.head.back', '[data-thread-back]:not([data-artifacts-phone-back])'],
  ['ui.head.artifacts', '[data-artifacts-button]'],
  ['ui.head.questions', '[data-questions-only-switch]'],
  ['ui.head.expand', '[data-expand-all]'],
  ['ui.head.close', '[data-thread-close]'],
  ['ui.head.more', '[data-thread-more]'],
  ['ui.tmenu.rename', '[data-thread-rename-item]'],
  // Copy thread from the thread's menu or from a message's (the same copy).
  ['ui.tmenu.copy_thread', '[data-copy-item="thread"]'],
  ['ui.tmenu.copy_link', '[data-thread-menu] [data-copy-item="thread-link"]'],
  ['ui.tmenu.copy_id', '[data-thread-menu] [data-copy-item="thread-id"]'],
  ['ui.tmenu.star', '[data-thread-pin-item]'],
  ['ui.tmenu.priority', '[data-thread-priority-item]'],
  ['ui.tmenu.mark_read', '[data-thread-read-item]'],
  ['ui.tmenu.mark_unread', '[data-thread-unread-item]'],
  ['ui.tmenu.snooze', '[data-thread-snooze-item], [data-thread-unsnooze-item]'],
  ['ui.tmenu.archive', '[data-thread-archive-item]'],
  ['ui.tmenu.export', '[data-thread-export-item], [data-decision-export]'],
  ['ui.tmenu.guide', '[data-thread-guide-request-item]'],
  ['ui.tmenu.add_pull', '[data-thread-add-pull-item]'],
  ['ui.tmenu.tag', '[data-thread-menu] [data-add-tag-item]'],
  // Messages.
  ['ui.msg.more', '[data-message-more]'],
  ['ui.msg.copy', '[data-message-menu] [data-copy-item^="message"]'],
  ['ui.msg.reply', '[data-message-reply], [data-reply-item]'],
  // A message's face, its menu's reactions, and a cell of the tray a message's face opens (ReactionTray `data-tray-for`).
  ['ui.msg.react', '[data-react-face], [data-menu-reaction], [data-tray-for="message"] [data-reaction], [data-tray-for="message"] [data-react-edit]'],
  ['ui.msg.fold', '[data-fold-head], [data-fold-all]'],
  // The open file's Download button; not the Download item of its "Open in" / ⋯ menu.
  ['ui.msg.download', '[data-attachment-download]:not([role^="menuitem"])'],
  // Questions and action items.
  ['ui.ask.other', '[data-question-other]'],
  ['ui.ask.note', '[data-question-note]'],
  ['ui.ask.skip', '[data-question-skip]'],
  ['ui.ask.accept', '[data-question-accept]'],
  ['ui.ask.action_done', '[data-action-done]'],
  ['ui.ask.action_cant', '[data-action-cant]'],
  // Re-ask, at the foot of the open questions' list.
  ['ui.ask.reask', '[data-reask]'],
  // A thread's foot.
  // Not the click that ends a phone's hold on Reply, which opens the tray (holdPress.ts `data-held`).
  ['ui.foot.reply', '[data-reply-button]:not([data-held])'],
  // The one-click 👍 (not the click that ends a hold, which opens the tray: `data-held`), or the 👍 in the foot's tray.
  ['ui.foot.looks_good', '[data-ack]:not([data-held]), [data-tray-for="foot"] [data-reaction="looks-good"]'],
  // Any other cell of the foot's tray (it opens by resting on or holding the 👍, so its opening is no press).
  ['ui.foot.tray', '[data-tray-for="foot"] [data-reaction], [data-tray-for="foot"] [data-react-edit]'],
  ['ui.foot.open_questions', '[data-open-questions], [data-fcomp-questions]'],
  ['ui.foot.steps', '[data-steps-button]'],
  // The reply and a new message.
  ['ui.compose.voice', '[data-voice-mic]'],
  ['ui.compose.attach', '[data-reply-plus-item="attach"]'],
  ['ui.compose.send_elsewhere', '[data-readdress-open]'],
  ['ui.compose.start_new', '[data-compose-start]'],
  ['ui.compose.machine', '[data-compose-switch], [data-compose-machine-more]'],
  ['ui.compose.starts_in', '[data-compose-starts-in]'],
];

/** Every selector of the table as one, so a press asks the page once. */
const ANY_MARK = USE_MARKS.map(([, selector]) => selector).join(', ');
/** The window's root while the tour runs (App.tsx `data-tour`). */
const TOUR = '[data-tour]';

/** The facts already counted today by this page, and that day (UTC). */
let usedDay = '';
const usedToday = new Set<string>();

/** True the first time `fact` is used this UTC day on this page (then it is counted); false after. */
export function firstUseToday(fact: UsageWindowFact, now: number = Date.now()): boolean {
  const day = new Date(now).toISOString().slice(0, 10);
  if (day !== usedDay) {
    usedDay = day;
    usedToday.clear();
  }
  if (usedToday.has(fact)) return false;
  usedToday.add(fact);
  return true;
}

/** The fact a press on `target` marks: its nearest listed control, or null (none, or that control is disabled). */
export function usedFactAt(target: EventTarget | null): UsageUseFact | null {
  const node = target as (Node & { closest?: (s: string) => Element | null; parentElement?: Element | null }) | null;
  const start = node && typeof node.closest === 'function' ? (node as Element) : (node?.parentElement ?? null);
  // The tour draws real controls (its thread's Artifacts, its question cards) under the window's `data-tour`: not use.
  if (start?.closest(TOUR)) return null;
  const hit = start?.closest(ANY_MARK) ?? null;
  if (!hit) return null;
  if ((hit as HTMLButtonElement).disabled === true || hit.getAttribute('aria-disabled') === 'true' || hit.hasAttribute('data-disabled')) return null;
  for (const [fact, selector] of USE_MARKS) if (hit.matches(selector)) return fact;
  return null;
}

const MENU_ITEM = '[role^="menuitem"]';

export interface UsageMarksOptions {
  /** Whether a person made the event (tests pass their own; a page uses `isTrusted`). */
  trusted?: (event: Event) => boolean;
  /** The clock (tests). */
  now?: () => number;
  /** Called on a new UTC day, before that day's first facts are counted: the page sends what waits from the day before. */
  newDay?: () => void;
}

/** The installed listeners' own day marks, so `forgetUsedToday` can make each read the window again. */
const windowDays = new Set<{ day: string }>();

/**
 * Forget what this page counted today, and the day its window facts were read: usage was off and is on again, so what
 * was used while it was off (and counted nothing) counts at its next use, and the window's facts at its next press or
 * showing (usageApi.ts `learn`).
 */
export function forgetUsedToday(): void {
  usedDay = '';
  usedToday.clear();
  for (const mark of windowDays) mark.day = '';
}

/**
 * Listen, once per document, for presses on the listed controls; `count` gets each fact the first time today. Also
 * counts that a window has the Inbox open, and whether in the phone layout or with the sidebar folded away: at once,
 * then again on each new UTC day the page is shown or used, so a window left open for days counts each day.
 * Returns the way to stop listening (tests).
 */
export function installUsageMarks(doc: Document, count: (fact: UsageWindowFact) => void, options: UsageMarksOptions = {}): () => void {
  const trusted = options.trusted ?? ((event: Event) => event.isTrusted === true);
  const now = options.now ?? Date.now;
  const mark = (fact: UsageWindowFact, at: number) => {
    if (firstUseToday(fact, at)) count(fact);
  };
  /** The window's own facts, read once a UTC day: as the page starts, then on its first showing or press of a new day. */
  const windowDay = { day: '' };
  windowDays.add(windowDay);
  const markWindow = (at: number) => {
    const day = new Date(at).toISOString().slice(0, 10);
    if (day === windowDay.day) return;
    // Yesterday's counts in no hurry go now, on their own, not in one batch with today's.
    if (windowDay.day !== '') options.newDay?.();
    windowDay.day = day;
    mark('inbox.window.opened', at);
    if (isPhone()) mark('inbox.window.phone', at);
    if (storage.getItem(SIDEBAR_OPEN_COOKIE) === 'false') mark('inbox.look.sidebar_collapsed', at);
  };
  const markUse = (fact: UsageUseFact) => {
    const at = now();
    markWindow(at);
    mark(fact, at);
  };
  const onClick = (event: Event) => {
    try {
      if (!trusted(event)) return;
      const fact = usedFactAt(event.target);
      if (fact) markUse(fact);
    } catch {
      // A count is never worth an error.
    }
  };
  const onShown = () => {
    try {
      if (doc.visibilityState === 'visible') markWindow(now());
    } catch {
      // Never.
    }
  };
  const onKey = (event: Event) => {
    try {
      const key = (event as KeyboardEvent).key;
      if ((key !== 'Enter' && key !== ' ') || !trusted(event)) return;
      const target = event.target as Element | null;
      if (!target || typeof target.matches !== 'function' || !target.matches(MENU_ITEM)) return;
      const fact = usedFactAt(target);
      if (fact) markUse(fact);
    } catch {
      // Never.
    }
  };
  try {
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('keydown', onKey, true);
    doc.addEventListener('visibilitychange', onShown);
    markWindow(now());
  } catch {
    // Never.
  }
  return () => {
    windowDays.delete(windowDay);
    doc.removeEventListener('click', onClick, true);
    doc.removeEventListener('keydown', onKey, true);
    doc.removeEventListener('visibilitychange', onShown);
  };
}

/** Tests only: forget what this page counted today. */
export function resetUsageMarksForTests(): void {
  usedDay = '';
  usedToday.clear();
}
